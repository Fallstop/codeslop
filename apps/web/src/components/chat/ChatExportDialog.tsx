import { useAtomValue } from "@effect/atom-react";
import { chatExportFile } from "@t3tools/client-runtime/state/chat-export";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  type ChatExportFormat,
  type ChatExportOptions,
  type ChatExportPreview,
  type ChatShareInput,
  type ChatShareState,
  type LiveShareInput,
  type LiveShareState,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  RadioTowerIcon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  LinkIcon,
  RefreshCwIcon,
  RadioIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useDeadlinePassed } from "~/hooks/useDeadline";
import { useStableCallback } from "~/hooks/useStableCallback";
import { downloadTextFile } from "~/lib/downloadTextFile";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { useQuietThreadProjection } from "~/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { DialogWindow } from "../DialogWindow";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { useShareDuration } from "./useShareDuration";
import { chatExportDialog } from "./chatExportDialogState";

export function ChatExportDialogHost() {
  const request = useAtomValue(chatExportDialog.atom);
  if (!request) return null;
  const close = () => chatExportDialog.close(request);
  return (
    <DialogWindow key={request.id} onWindowClosed={close}>
      <ChatExportDialog threadRef={request.threadRef} onClose={close} />
    </DialogWindow>
  );
}

function CopyButton({
  text,
  label,
  compact = false,
}: {
  text: string;
  label: string;
  compact?: boolean;
}) {
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => setFailed(true),
    onCopy: () => setFailed(false),
  });
  const title = failed ? gt`Copy failed` : isCopied ? gt`Copied` : label;
  return (
    <Button
      size={compact ? "icon-xs" : "sm"}
      variant={compact ? "ghost" : "default"}
      aria-label={title}
      title={title}
      disabled={!text}
      onClick={() => copyToClipboard(text)}
    >
      {isCopied ? <CheckIcon /> : <CopyIcon />}
      {compact ? null : title}
    </Button>
  );
}

function PromptList({
  prompts,
  excluded,
  onChange,
}: {
  prompts: Extract<ChatExportPreview["body"], { _tag: "prompts" }>["prompts"];
  excluded: ReadonlySet<number>;
  onChange: (value: ReadonlySet<number>) => void;
}) {
  const gt = useGT();
  const [limit, setLimit] = useState(60);
  const count = prompts.length - excluded.size;
  const total = prompts.length;
  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{gt`${{ count }} of ${{ total }} selected`}</span>
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            onChange(new Set(excluded.size ? [] : prompts.map((prompt) => prompt.position)))
          }
        >
          {excluded.size ? gt`Select all` : gt`Deselect all`}
        </Button>
      </div>
      <div className="max-h-[43dvh] divide-y overflow-auto rounded-lg border">
        {prompts.slice(0, limit).map(({ text, position }, index) => (
          <div key={position} className="flex items-start gap-2 px-3 py-3">
            <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 text-sm leading-relaxed">
              <span className="flex pt-1">
                <Checkbox
                  checked={!excluded.has(position)}
                  aria-label={gt`Include prompt ${{ number: index + 1 }}`}
                  onCheckedChange={(checked) => {
                    const next = new Set(excluded);
                    if (checked) next.delete(position);
                    else next.add(position);
                    onChange(next);
                  }}
                />
              </span>
              <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</span>
            </label>
            <CopyButton compact text={text} label={gt`Copy prompt ${{ number: index + 1 }}`} />
          </div>
        ))}
        {limit < total ? (
          <div className="flex justify-center p-2">
            <Button variant="ghost" size="sm" onClick={() => setLimit(limit + 60)}>
              <T>Show more</T>
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

type LinkRequest =
  | { kind: "live"; action: LiveShareInput["action"] }
  | { kind: "snapshot"; action: ChatShareInput["action"] };

function ShareLink({
  threadRef,
  snapshot,
  refresh,
  onClose,
}: {
  threadRef: ScopedThreadRef;
  snapshot?: { options: ChatExportOptions; digest: string | null };
  refresh: () => void;
  onClose: () => void;
}) {
  const live = snapshot === undefined;
  const gt = useGT();
  const view = useOwnerWindow();
  const openSettings = () => {
    if (view !== window) void window.desktopBridge?.revealWindow();
    onClose();
  };
  const manage = useStableCallback(
    useAtomCommand(serverEnvironment.manageChatShare, { reportFailure: false }),
  );
  const manageLive = useStableCallback(
    useAtomCommand(serverEnvironment.manageLiveShare, { reportFailure: false }),
  );
  const [state, setState] = useState<ChatShareState | LiveShareState | null>(null);
  const [busy, setBusy] = useState(false);
  const duration = useShareDuration(threadRef.environmentId, busy);
  const [error, setError] = useState<string | null>(null);
  const expired = useDeadlinePassed(state?.current ? Date.parse(state.current.expiresAt) : null);
  const current = expired ? null : state?.current;
  const run = useStableCallback(async (request: LinkRequest, signal?: AbortSignal) => {
    setBusy(true);
    setError(null);
    const { environmentId, threadId } = threadRef;
    const result =
      request.kind === "live"
        ? await manageLive(
            { environmentId, input: { threadId, action: request.action } },
            { signal },
          )
        : await manage({ environmentId, input: { threadId, action: request.action } }, { signal });
    if (signal?.aborted) return;
    setBusy(false);
    if (result._tag === "Success") setState(result.value);
    else {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : gt`Could not update the link.`);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the host owns the link and may have replaced it since this dialog was last opened
  useEffect(() => {
    const controller = new AbortController();
    void run({ kind: live ? "live" : "snapshot", action: { _tag: "status" } }, controller.signal);
    return () => controller.abort();
  }, [live, run]);

  const available = state?.availability === "available";
  const changed =
    current && "digest" in current && snapshot?.digest && current.digest !== snapshot.digest;
  const canReplace = available && (live || snapshot.digest) && (changed || !current?.url);
  const publish = () => {
    if (!duration.input) return;
    if (live) {
      const replaces = current && !("digest" in current) ? current.id : null;
      void run({ kind: "live", action: { _tag: "create", replaces, ...duration.input } });
    } else if (snapshot.digest) {
      void run({
        kind: "snapshot",
        action: {
          _tag: "publish",
          ...duration.input,
          digest: snapshot.digest,
          includeMedia: snapshot.options.includeMedia,
          includeSubagents: snapshot.options.includeSubagents,
          replaces: current?.id ?? null,
        },
      });
    }
  };
  const revoke = () => {
    if (!current) return;
    if ("digest" in current)
      void run({ kind: "snapshot", action: { _tag: "revoke", id: current.id } });
    else void run({ kind: "live", action: { _tag: "revoke", id: current.id } });
  };
  return (
    <div className="space-y-2 text-xs text-muted-foreground">
      {!state && !error ? <Spinner size="sm" /> : null}
      {available && (!current || canReplace) ? duration.field : null}
      {current ? (
        <>
          {current.url ? (
            <div className="flex items-center gap-2">
              <Input
                readOnly
                aria-label={gt`Read-only link`}
                value={current.url}
                onFocus={(event) => event.currentTarget.select()}
              />
              <CopyButton text={current.url} label={gt`Copy link`} />
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1">
              {changed
                ? gt`The link shows an earlier snapshot.`
                : gt`Expires ${{ time: new Date(current.expiresAt).toLocaleString() }}`}
            </span>
            {canReplace ? (
              <Button
                variant="outline"
                size="sm"
                disabled={busy || !duration.input}
                onClick={publish}
              >
                <T>Replace link</T>
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" disabled={busy} onClick={revoke}>
              <T>Revoke link</T>
            </Button>
          </div>
        </>
      ) : available ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-40 flex-1">
            {live ? (
              <T>You can revoke the link here at any time.</T>
            ) : (
              <T>Anyone with the link can view this copy while this host is online.</T>
            )}
          </p>
          <Button
            size="sm"
            disabled={busy || !duration.input || (!live && !snapshot.digest)}
            onClick={publish}
          >
            {busy ? <Spinner /> : <LinkIcon />}
            {live ? gt`Create live link` : gt`Create link`}
          </Button>
        </div>
      ) : null}
      {state?.availability === "disabled" ? (
        <Link
          to="/settings/labs"
          search={{ machine: threadRef.environmentId }}
          hash="guest-links"
          onClick={openSettings}
          className="underline underline-offset-2"
        >
          <T>To create a link, turn on Guest links in Settings → Labs.</T>
        </Link>
      ) : state?.availability === "offline" ? (
        <Link
          to="/settings/access"
          search={{ machine: threadRef.environmentId }}
          onClick={openSettings}
          className="underline underline-offset-2"
        >
          <T>Connect this host to Slop Connect to create a link.</T>
        </Link>
      ) : null}
      {error ? (
        <div className="flex items-center gap-2">
          <span role="alert" className="flex-1 text-destructive">
            {error}
          </span>
          <Button variant="outline" size="sm" onClick={refresh}>
            <RefreshCwIcon />
            <T>Refresh</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function LiveSharePanel({
  threadRef,
  onClose,
}: {
  threadRef: ScopedThreadRef;
  onClose: () => void;
}) {
  const thread = useQuietThreadProjection(threadRef)?.projection.thread;
  const [revision, setRevision] = useState(0);
  return (
    <DialogPanel>
      <div className="space-y-4">
        <div className="divide-y rounded-xl border">
          <div className="flex items-start gap-3 p-4">
            <EyeIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0 space-y-1">
              {thread ? (
                <p className="truncate text-sm font-medium" dir="auto">
                  {thread.title}
                </p>
              ) : null}
              <p className="text-sm leading-relaxed text-muted-foreground">
                <T>
                  Viewers see past and future messages, attachments, agent reasoning, subagent
                  activity, and command output.
                </T>
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 px-4 py-3 text-xs text-muted-foreground">
            <RadioTowerIcon className="size-4 shrink-0" aria-hidden />
            <T>The link works while this host is online.</T>
          </div>
        </div>
        <ShareLink
          key={`${thread?.liveShare?.id ?? ""}:${revision}`}
          threadRef={threadRef}
          onClose={onClose}
          refresh={() => setRevision((value) => value + 1)}
        />
      </div>
    </DialogPanel>
  );
}

interface PromptSelection {
  readonly preview: ChatExportPreview;
  readonly excluded: ReadonlySet<number>;
}

const noneExcluded = new Set<number>();

function ExportPreview({
  threadRef,
  options,
  refresh,
  onClose,
  selection,
  onSelection,
}: {
  threadRef: ScopedThreadRef;
  options: ChatExportOptions;
  refresh: () => void;
  onClose: () => void;
  selection: PromptSelection | null;
  onSelection: (selection: PromptSelection) => void;
}) {
  const gt = useGT();
  const load = useStableCallback(
    useAtomCommand(orchestrationEnvironment.chatExport, { reportFailure: false }),
  );
  const canManage = useAtomValue(
    serverEnvironment.manageChatShare.permissionAtom(threadRef.environmentId),
  );
  // Switching formats must not add new prompts to a selection the user already reviewed.
  const [preview, setPreview] = useState<ChatExportPreview | null>(selection?.preview ?? null);
  const [failed, setFailed] = useState(false);
  const excluded = selection?.excluded ?? noneExcluded;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the host's export request on close or when the requested format changes
  useEffect(() => {
    if (preview) return;
    const controller = new AbortController();
    void load(
      { environmentId: threadRef.environmentId, input: { threadId: threadRef.threadId, options } },
      { signal: controller.signal },
    ).then((result) => {
      if (controller.signal.aborted) return;
      if (result._tag === "Success") setPreview(result.value);
      else setFailed(true);
    });
    return () => controller.abort();
  }, [threadRef, load, options, preview]);
  const body = preview?.body;
  const file = preview?.messageCount ? chatExportFile(preview, excluded) : null;
  const suffix =
    options.format === "prompts" ? "txt" : options.format === "markdown" ? "md" : "html";
  const download = () => {
    if (file?.content) downloadTextFile(file.name, file.content, `${file.mime};charset=utf-8`);
  };
  return (
    <>
      <DialogPanel>
        {failed ? (
          <div role="alert" className="flex items-center justify-between gap-2 text-sm">
            <T>Could not load this chat for export.</T>
            <Button size="sm" variant="outline" onClick={refresh}>
              <T>Try again</T>
            </Button>
          </div>
        ) : !preview ? (
          <div className="flex h-36 items-center justify-center gap-2 text-muted-foreground text-sm">
            <Spinner size="sm" />
            <T>Preparing preview…</T>
          </div>
        ) : !preview.messageCount ? (
          <div className="py-8 text-center text-muted-foreground text-sm">
            {options.format === "prompts"
              ? gt`No text prompts from you in this chat.`
              : gt`No messages to export.`}
          </div>
        ) : body?._tag === "prompts" ? (
          <PromptList
            prompts={body.prompts}
            excluded={excluded}
            onChange={(next) => onSelection({ preview, excluded: next })}
          />
        ) : body?._tag === "markdown" ? (
          <pre className="max-h-[42dvh] select-text overflow-auto whitespace-pre-wrap rounded-lg border bg-muted/30 p-4 font-mono text-xs leading-relaxed [overflow-wrap:anywhere]">
            {body.text}
          </pre>
        ) : body?._tag === "html" ? (
          <div className="space-y-2">
            <iframe
              sandbox=""
              referrerPolicy="no-referrer"
              title={gt`Read-only page preview`}
              srcDoc={body.html}
              className="block h-[40dvh] w-full rounded-lg border"
            />
            {preview.omittedMediaCount ? (
              <p className="text-xs text-muted-foreground">{gt`Files shown as labels only · ${{ count: preview.omittedMediaCount }}`}</p>
            ) : null}
          </div>
        ) : null}
        {options.format === "html" && canManage ? (
          <ShareLink
            threadRef={threadRef}
            snapshot={{
              options,
              digest: file?.content && body?._tag === "html" ? body.digest : null,
            }}
            refresh={refresh}
            onClose={onClose}
          />
        ) : null}
      </DialogPanel>
      <DialogFooter>
        <Button
          size="sm"
          variant={options.format === "html" ? "default" : "outline"}
          disabled={!file?.content}
          onClick={download}
        >
          <DownloadIcon />
          {gt`Save .${{ suffix }}`}
        </Button>
        {options.format === "html" ? null : (
          <CopyButton
            key={excluded.size}
            text={file?.content ?? ""}
            label={options.format === "markdown" ? gt`Copy Markdown` : gt`Copy prompts`}
          />
        )}
      </DialogFooter>
    </>
  );
}

function ChatExportDialog({
  threadRef,
  onClose,
}: {
  threadRef: ScopedThreadRef;
  onClose: () => void;
}) {
  const gt = useGT();
  const canIncludeMedia = useEnvironmentScope(threadRef.environmentId, AuthFilesystemReadScope);
  const [selection, setSelection] = useState<PromptSelection | null>(null);
  const canShareLive = useAtomValue(serverEnvironment.canShareLiveAtom(threadRef.environmentId));
  const [selected, setFormat] = useState<ChatExportFormat | "live">(
    canShareLive ? "live" : "prompts",
  );
  const format = selected === "live" && !canShareLive ? "prompts" : selected;
  const [includeSubagents, setSubagents] = useState(true);
  const [includeMedia, setMedia] = useState(true);
  const [revision, setRevision] = useState(0);
  const options = {
    format: format === "live" ? ("prompts" as const) : format,
    includeSubagents: format !== "prompts" && includeSubagents,
    includeMedia: format === "html" && includeMedia && canIncludeMedia,
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>Share chat</T>
          </DialogTitle>
          <DialogDescription>
            {format === "live"
              ? gt`Anyone with the link can follow this chat live. Viewers can’t send messages or control the agent.`
              : format === "prompts"
                ? gt`Choose your prompts in the order you sent them.`
                : format === "markdown"
                  ? gt`Messages and plans as Markdown. Attachments are listed by name.`
                  : gt`Review messages and media before sharing. This copy won’t update with the chat.`}
          </DialogDescription>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <ToggleGroup
              className="max-w-full flex-wrap"
              aria-label={gt`Export format`}
              value={[format]}
              onValueChange={([next]) => {
                if (next === "prompts" || next === "markdown" || next === "html" || next === "live")
                  setFormat(next);
              }}
            >
              {canShareLive ? (
                <ToggleGroupItem value="live">
                  <RadioIcon className="hidden sm:block" aria-hidden />
                  <T>Live link</T>
                </ToggleGroupItem>
              ) : null}
              <ToggleGroupItem value="prompts">
                <T>My prompts</T>
              </ToggleGroupItem>
              <ToggleGroupItem value="markdown">
                <T>Markdown</T>
              </ToggleGroupItem>
              <ToggleGroupItem value="html">
                <T>HTML</T>
              </ToggleGroupItem>
            </ToggleGroup>
            {format !== "prompts" && format !== "live" ? (
              <div className="flex flex-wrap items-center gap-4 text-xs">
                <label className="flex cursor-pointer items-center gap-1.5">
                  <Checkbox checked={includeSubagents} onCheckedChange={setSubagents} />
                  <T>Subagents</T>
                </label>
                {format === "html" && canIncludeMedia ? (
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <Checkbox checked={includeMedia} onCheckedChange={setMedia} />
                    <T>Media</T>
                  </label>
                ) : null}
              </div>
            ) : null}
          </div>
        </DialogHeader>
        {format === "live" ? (
          <LiveSharePanel threadRef={threadRef} onClose={onClose} />
        ) : (
          <ExportPreview
            threadRef={threadRef}
            options={options}
            onClose={onClose}
            selection={format === "prompts" ? selection : null}
            onSelection={setSelection}
            key={`${format}-${includeSubagents}-${options.includeMedia}-${revision}`}
            refresh={() => setRevision((r) => r + 1)}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}
