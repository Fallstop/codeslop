import type { ChatExportOptions, ChatExportPreview, ThreadId } from "@t3tools/contracts";
import { isAbsolutePath, isNetworkPath } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import { ServerConfig } from "../config.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import {
  ThreadManagementService,
  ThreadTranscriptTooLargeError,
} from "../orchestration-v2/ThreadManagementService.ts";
import { chatTranscript, chatMarkdown } from "./chatExport.ts";
import { chatPageParts, mediaMarkup, type ChatMediaSource } from "./chatExportPage.ts";
import { guestHostMediaType, isChatMedia } from "./guestAttachments.ts";

const MAX_TEXT_BYTES = 8 * 1024 * 1024;
const MAX_MEDIA_BYTES = 32 * 1024 * 1024;
const MAX_MEDIA_READS = 512;
const MAX_ENTRIES = 10_000;

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService;
  const projects = yield* ProjectStoreV2;
  const fs = yield* FileSystem.FileSystem;
  const { attachmentsDir } = yield* ServerConfig;
  const hash = yield* Digest.Digest;
  const exports = yield* Semaphore.make(2);

  const loadMedia = Effect.fn("ChatExportService.loadMedia")(
    function* (source: ChatMediaSource, remaining: number) {
      const path =
        source.type === "embed"
          ? source.path
          : resolveAttachmentPath({ attachmentsDir, attachment: source.file });
      if (!path || !isAbsolutePath(path) || isNetworkPath(path)) return null;
      const mime =
        source.type === "attachment"
          ? source.file.mimeType.toLowerCase()
          : guestHostMediaType(path);
      if (!mime || !/^(image|audio|video)\//.test(mime)) return null;
      const stat = yield* fs.stat(path);
      if (stat.type !== "File" || Number(stat.size) > remaining || !stat.size) return null;
      const file = yield* fs.open(path, { flag: "r" });
      const info = yield* file.stat;
      if (info.type !== "File" || info.size !== stat.size) return null;
      const bytes = new Uint8Array(Number(info.size));
      let read = 0;
      while (read < bytes.length) {
        const n = yield* file.read(bytes.subarray(read));
        if (!n) return null;
        read += n;
      }
      return isChatMedia(mime, bytes) ? { mime, bytes } : null;
    },
    Effect.scoped,
    Effect.orElseSucceed(() => null),
  );

  const preview = Effect.fn("ChatExportService.preview")(function* (
    threadId: ThreadId,
    options: ChatExportOptions,
  ) {
    const shell = yield* threads.getThreadShell(threadId);
    if (shell === null || shell.deletedAt !== null) return null;
    const title = shell.title;
    const transcript = chatTranscript(options);
    let afterPosition = -1;
    do {
      const page = yield* threads.getTimelinePage(threadId, {
        afterPosition,
        limit: 128,
        view: options.format === "prompts" ? "prompts" : "export",
      });
      for (const row of page.items) {
        transcript.append(row);
        if (transcript.size > MAX_TEXT_BYTES || transcript.count > MAX_ENTRIES)
          return yield* new ThreadTranscriptTooLargeError({ threadId });
      }
      const last = page.items.at(-1);
      if (!page.hasMore || !last || last.position <= afterPosition) break;
      afterPosition = last.position;
    } while (true);

    const { entries, subagentCount, prompts } = transcript.finish();
    const base = { title, mediaCount: 0, omittedMediaCount: 0, subagentCount: 0 };
    if (options.format === "prompts") {
      return {
        ...base,
        messageCount: prompts.length,
        body: { _tag: "prompts", prompts },
      } satisfies ChatExportPreview;
    }
    const summary = { ...base, messageCount: entries.length, subagentCount };
    if (options.format === "markdown") {
      return {
        ...summary,
        body: { _tag: "markdown", text: chatMarkdown(title, entries) },
      } satisfies ChatExportPreview;
    }
    let workspaceRoot = shell.worktreePath;
    if (options.includeMedia && !workspaceRoot) {
      const project = yield* projects.get(shell.projectId).pipe(
        Effect.map(Option.getOrNull),
        Effect.orElseSucceed(() => null),
      );
      workspaceRoot = project?.workspaceRoot ?? null;
    }
    const chunks: Array<string> = [];
    let remaining = MAX_MEDIA_BYTES;
    let mediaReads = 0;
    for (const part of chatPageParts(title, entries, workspaceRoot)) {
      if (typeof part === "string") {
        chunks.push(part);
        continue;
      }
      const local = part.type === "attachment" || part.path !== null;
      const read = options.includeMedia && local && remaining > 0 && mediaReads < MAX_MEDIA_READS;
      if (read) mediaReads++;
      const media = read ? yield* loadMedia(part, remaining) : null;
      if (media) {
        remaining -= media.bytes.length;
        summary.mediaCount++;
      } else summary.omittedMediaCount++;
      chunks.push(mediaMarkup(part, media));
    }
    const html = chunks.join("");
    const digest = yield* hash.digestHex(Digest.sha256, new TextEncoder().encode(html));
    return { ...summary, body: { _tag: "html", html, digest } } satisfies ChatExportPreview;
  }, exports.withPermits(1));

  return { preview };
});

export class ChatExportService extends Context.Service<
  ChatExportService,
  Effect.Success<typeof make>
>()("t3/guest/ChatExportService") {}
export const layer = Layer.effect(ChatExportService, make);
