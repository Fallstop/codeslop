import type {
  ChatAttachment,
  ChatExportOptions,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { assistantCitationsToPlainText } from "@t3tools/shared/assistantCitations";
import {
  composerContextProviderTextForDisplay,
  replaceComposerContextReferences,
  stripAttachmentOnlyBootstrapPrompt,
} from "@t3tools/shared/composerContextReferences";
import { markdownForDocument } from "@t3tools/shared/markdownPipeline";
import * as DateTime from "effect/DateTime";

type UserItem = Extract<OrchestrationV2TurnItem, { type: "user_message" }>;

export interface ChatEntry {
  readonly speaker: string;
  readonly kind: "prompt" | "reply" | "guest" | "task" | "subagent";
  readonly text: string;
  readonly time: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly status?: string;
  readonly result?: string;
  readonly children: Array<ChatEntry>;
}

function isOwnPrompt(item: UserItem) {
  return (
    item.createdBy === "user" &&
    item.creationSource !== "mcp" &&
    !item.context?.guest &&
    !item.senderThreadId &&
    !item.linkedSender &&
    !item.scheduledTaskId &&
    !item.idleCompaction &&
    !item.workflowScript &&
    item.parentItemId === null
  );
}

function promptText(text: string) {
  const clean = composerContextProviderTextForDisplay(stripAttachmentOnlyBootstrapPrompt(text));
  const visible = replaceComposerContextReferences(clean, ({ kind, label }) =>
    kind === "image" || kind === "file" ? "" : label,
  );
  return assistantCitationsToPlainText(clean === visible ? clean : visible.trim());
}

function exportFiles(attachments: ReadonlyArray<ChatAttachment>) {
  return attachments.map(({ type, id, name, mimeType, sizeBytes }) => ({
    type,
    id,
    name,
    mimeType,
    sizeBytes,
  }));
}

function entryOf(item: OrchestrationV2TurnItem): ChatEntry | null {
  const base = {
    time: DateTime.formatIso(item.startedAt ?? item.updatedAt),
    attachments: [],
    children: [],
  };
  switch (item.type) {
    case "user_message": {
      if (item.idleCompaction || item.createdBy === "system") return null;
      const guest = item.context?.guest;
      const kind = guest ? "guest" : isOwnPrompt(item) ? "prompt" : "task";
      const speaker = guest
        ? `Guest · ${guest.name}`
        : kind === "prompt"
          ? "You"
          : item.scheduledTaskId
            ? "Scheduled task"
            : item.workflowScript
              ? "Workflow"
              : "Agent instruction";
      return {
        ...base,
        kind,
        speaker,
        text: guest?.text ?? promptText(item.text),
        attachments: exportFiles(item.attachments),
      };
    }
    case "assistant_message":
      return {
        ...base,
        kind: "reply",
        speaker: "Assistant",
        text: item.text,
        attachments: exportFiles(item.attachments ?? []),
      };
    case "proposed_plan":
      return { ...base, kind: "reply", speaker: "Proposed plan", text: item.markdown };
    case "subagent":
      return {
        ...base,
        kind: "subagent",
        speaker: item.title?.trim() ? `Subagent · ${item.title.trim()}` : "Subagent",
        text: promptText(item.prompt),
        status: item.status,
        ...(item.result ? { result: item.result } : {}),
      };
    default:
      return null;
  }
}

// A task's public prompt and result belong to its parent. A linked child is a separate
// conversation and can contain unrelated history, private tools and follow-ups.
export function chatTranscript(options: ChatExportOptions) {
  const prompts: Array<{ position: number; text: string; node: string | null }> = [];
  const rows: Array<{ entry: ChatEntry; parent: string | null; node: string | null }> = [];
  const tasks = new Map<string, ChatEntry>();
  const nodes = new Map<string, ChatEntry | null>();
  const includeTasks = options.format !== "prompts" && options.includeSubagents;
  let size = 0;
  const append = ({
    item,
    visibility,
    sourceThreadId,
    position,
  }: OrchestrationV2ProjectedTurnItem) => {
    if (visibility === "synthetic") return;
    const key = (id: string) => `${sourceThreadId.length}:${sourceThreadId}${id}`;
    const node = item.nodeId && key(item.nodeId);
    if (item.type === "subagent" && !includeTasks) {
      nodes.set(key(item.subagentId), null);
      return;
    }
    if (options.format === "prompts") {
      if (item.type !== "user_message" || !isOwnPrompt(item)) return;
      const text = promptText(item.text);
      if (text.trim()) {
        size += Buffer.byteLength(text);
        prompts.push({ position, text, node });
      }
      return;
    }
    if (
      !options.includeSubagents &&
      (item.parentItemId ||
        (item.type === "user_message" && (item.senderThreadId || item.linkedSender)))
    )
      return;
    const entry = entryOf(item);
    if (!entry) return;
    if (item.type === "subagent") {
      tasks.set(key(item.id), entry);
      nodes.set(key(item.subagentId), entry);
    } else if (!entry.attachments.length && !entry.text.trim()) return;
    size +=
      Buffer.byteLength(entry.text) +
      Buffer.byteLength(entry.result ?? "") +
      Buffer.byteLength(entry.speaker) +
      entry.attachments.reduce((n, file) => n + Buffer.byteLength(file.name), 0);
    rows.push({ entry, parent: item.parentItemId && key(item.parentItemId), node });
  };

  // A child can precede its task or land on another page. Resolve both IDs after paging.
  const finish = () => {
    const entries: Array<ChatEntry> = [];
    for (const { entry, parent, node } of rows) {
      if (!options.includeSubagents && node && nodes.has(node)) continue;
      const owner = (parent && tasks.get(parent)) || (node && nodes.get(node));
      if (owner && owner !== entry) {
        if (
          entry.kind !== "subagent" &&
          !entry.attachments.length &&
          (entry.text === owner.result || entry.text === owner.text)
        )
          continue;
        owner.children.push(
          entry.kind === "prompt"
            ? { ...entry, kind: "task", speaker: "Agent instruction" }
            : entry,
        );
      } else entries.push(entry);
    }
    return {
      entries,
      subagentCount: tasks.size,
      prompts: prompts
        .filter(({ node }) => !node || !nodes.has(node))
        .map(({ position, text }) => ({ position, text })),
    };
  };
  return {
    append,
    finish,
    get count() {
      return rows.length + prompts.length + (includeTasks ? 0 : nodes.size);
    },
    get size() {
      return size;
    },
  };
}

function plainMarkdown(text: string) {
  return text.replace(/([\\`*_[\]{}<>#+!|~])/g, "\\$1").replace(/[\r\n]+/g, " ");
}

function promptBlock(text: string) {
  const ticks = text.match(/`{3,}/g) ?? [];
  const fence = "`".repeat(ticks.reduce((max, run) => Math.max(max, run.length + 1), 3));
  return `${fence}text\n${text}\n${fence}`;
}

// Very long messages are commonly pasted output. Leave them literal in both formats.
export const MAX_MARKDOWN_LENGTH = 200_000;
const replyBlock = (text: string) =>
  text.length > MAX_MARKDOWN_LENGTH ? promptBlock(text) : markdownForDocument(text);

export function chatMarkdown(title: string, entries: ReadonlyArray<ChatEntry>) {
  const lines = [`# ${plainMarkdown(title)}`];
  const write = (entry: ChatEntry, depth: number) => {
    const heading = "#".repeat(Math.min(6, depth + 2));
    const name = plainMarkdown(entry.speaker);
    const speaker = entry.kind === "subagent" ? `${name} (${entry.status})` : name;
    lines.push(`${heading} ${speaker}`);
    if (entry.text)
      lines.push(entry.kind === "reply" ? replyBlock(entry.text) : promptBlock(entry.text));
    for (const file of entry.attachments) lines.push(`*Attachment · ${plainMarkdown(file.name)}*`);
    for (const child of entry.children) write(child, depth + 1);
    if (entry.result)
      lines.push(`${"#".repeat(Math.min(6, depth + 3))} Result`, replyBlock(entry.result));
  };
  for (const entry of entries) write(entry, 0);
  return lines.join("\n\n") + "\n";
}
