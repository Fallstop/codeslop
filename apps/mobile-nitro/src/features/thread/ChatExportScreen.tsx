import { useAtomValue } from "@effect/atom-react";
import { chatExportFile } from "@t3tools/client-runtime/state/chat-export";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  type ChatExportFormat,
  type ChatExportOptions,
  type ChatExportPreview,
  type LiveShareInput,
  type LiveShareState,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { useEffect, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { useDeadlinePassed } from "../../state/threadList.ts";
import { environmentThreadDetails } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, copyText, shareFile, shareUrl } from "../../ui/uikit.ts";
import { ToggleRow } from "../settings/controls.tsx";
import { useShareDuration } from "./useShareDuration.tsx";

export function ChatExportScreen() {
  const theme = useTheme();
  const m = useMessages();
  const threadRef = useRoute().params as DetailRoutes["ChatExport"];
  const { environmentId, threadId } = threadRef;
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canShareLive = useAtomValue(serverEnvironment.canShareLiveAtom(environmentId));
  const [section, setSection] = useState<"live" | "file">(canShareLive ? "live" : "file");
  const [format, setFormat] = useState<ChatExportFormat>("prompts");
  const [agents, setAgents] = useState(true);
  const [media, setMedia] = useState(true);
  const [revision, setRevision] = useState(0);
  const includeSubagents = format !== "prompts" && agents;
  const includeMedia = format === "html" && media && canReadFiles;
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <ScrollPage gap={16} paddingTop={16} paddingBottom={24} paddingHorizontal={20}>
        {canShareLive ? (
          <SegmentedControl<"live" | "file">
            height={48}
            selected={section}
            options={[
              { value: "live", label: m(msg("Live link")) },
              { value: "file", label: m(msg("Export file")) },
            ]}
            onSelect={setSection}
          />
        ) : null}
        {canShareLive && section === "live" ? (
          <LiveLink threadRef={threadRef} />
        ) : (
          <>
            <SegmentedControl<ChatExportFormat>
              height={48}
              selected={format}
              options={[
                { value: "prompts", label: m(msg("My prompts")) },
                { value: "markdown", label: m(msg("Markdown")) },
                { value: "html", label: m(msg("Web page")) },
              ]}
              onSelect={setFormat}
            />
            <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
              {format === "prompts"
                ? m(msg("Your text prompts in the order you sent them."))
                : format === "markdown"
                  ? m(msg("Messages and plans as Markdown. Attachments are listed by name."))
                  : m(msg("A read-only HTML file. This copy won’t update with the chat."))}
            </Text>
            {format !== "prompts" ? (
              <View key="filters" style={{ background: theme.card, cornerRadius: 16 }}>
                <ToggleRow title={m(msg("Subagents"))} value={agents} onChange={setAgents} />
                {format === "html" && canReadFiles ? (
                  <ToggleRow title={m(msg("Media"))} value={media} onChange={setMedia} />
                ) : null}
              </View>
            ) : null}
            <FilePreview
              key={`${format}-${includeSubagents}-${includeMedia}-${revision}`}
              environmentId={environmentId}
              threadId={threadId}
              format={format}
              includeSubagents={includeSubagents}
              includeMedia={includeMedia}
              retry={() => setRevision(revision + 1)}
            />
          </>
        )}
      </ScrollPage>
    </View>
  );
}

function LiveLink({ threadRef }: { threadRef: ScopedThreadRef }) {
  const linkId = useAtomValue(
    environmentThreadDetails.quietThreadAtom(threadRef),
    (thread) => thread?.projection.thread.liveShare?.id,
  );
  return <LiveLinkControls key={linkId} {...threadRef} />;
}

function LiveLinkControls({ environmentId, threadId }: ScopedThreadRef) {
  const m = useMessages();
  const theme = useTheme();
  const [state, setState] = useState<LiveShareState | null>();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const duration = useShareDuration(environmentId, busy);
  const expired = useDeadlinePassed(state?.current ? Date.parse(state.current.expiresAt) : null);
  const current = expired ? null : state?.current;
  const url = current?.url;
  const update = async (action: LiveShareInput["action"]) => {
    if (busy) return;
    setBusy(true);
    setCopied(false);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.manageLiveShare,
      { environmentId, input: { threadId, action } },
      { reportFailure: false },
    );
    setBusy(false);
    setState(result._tag === "Success" ? result.value : null);
  };

  useEffect(() => {
    const controller = new AbortController();
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.manageLiveShare,
      { environmentId, input: { threadId, action: { _tag: "status" } } },
      { signal: controller.signal, reportFailure: false },
    ).then((result) => {
      if (!controller.signal.aborted) setState(result._tag === "Success" ? result.value : null);
    });
    return () => controller.abort();
  }, [environmentId, threadId]);

  return (
    <View key="live" layout={{ gap: 16 }}>
      <View layout={{ gap: 8, padding: 16 }} style={{ background: theme.card, cornerRadius: 16 }}>
        <Text fontSize={16} color={theme.foreground} numberOfLines={0}>
          {m(msg("Read-only link"))}
        </Text>
        <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
          {m(
            msg(
              "Viewers see past and future messages, attachments, agent reasoning, subagent activity, and command output.",
            ),
          )}
        </Text>
        <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
          {m(msg("Keep this host online. You can revoke the link here at any time."))}
        </Text>
      </View>
      {state === null ? (
        <>
          <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
            {m(msg("Could not update the link."))}
          </Text>
          <Button
            label={m(msg("Try again"))}
            disabled={busy}
            onPress={() => void update({ _tag: "status" })}
          />
        </>
      ) : null}
      {state?.availability !== "available" && state ? (
        <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
          {state.availability === "disabled"
            ? m(msg("To create a link, turn on Guest links in Settings → Labs."))
            : m(msg("Connect this host to Slop Connect to create a link."))}
        </Text>
      ) : null}
      {current ? (
        <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
          {m(msg`Expires ${{ time: new Date(current.expiresAt).toLocaleString() }}`)}
        </Text>
      ) : null}
      {url ? (
        <View layout={{ flexDirection: "row", gap: 12 }}>
          <View layout={{ flex: 1 }}>
            <Button
              fullWidth
              icon={copied ? "checkmark" : "doc.on.doc"}
              label={copied ? m(msg("Copied")) : m(msg("Copy link"))}
              disabled={busy}
              onPress={() => {
                copyText(url);
                setCopied(true);
              }}
            />
          </View>
          <View layout={{ flex: 1 }}>
            <Button
              tone="primary"
              fullWidth
              icon="square.and.arrow.up"
              label={m(msg("Share"))}
              disabled={busy}
              onPress={() => shareUrl(url)}
            />
          </View>
        </View>
      ) : state?.availability === "available" ? (
        <>
          {duration.field}
          <Button
            tone="primary"
            fullWidth
            icon="link"
            label={current ? m(msg("Replace link")) : m(msg("Create live link"))}
            disabled={busy || !duration.input}
            onPress={() => {
              if (duration.input)
                void update({ _tag: "create", replaces: current?.id ?? null, ...duration.input });
            }}
          />
        </>
      ) : null}
      {current ? (
        <Button
          tone="text"
          fullWidth
          label={m(msg("Revoke link"))}
          disabled={busy}
          onPress={() => void update({ _tag: "revoke", id: current.id })}
        />
      ) : null}
    </View>
  );
}

function FilePreview({
  environmentId,
  threadId,
  format,
  includeSubagents,
  includeMedia,
  retry,
}: ChatExportOptions & ScopedThreadRef & { retry: () => void }) {
  const m = useMessages();
  const theme = useTheme();
  const [preview, setPreview] = useState<ChatExportPreview | null | undefined>();
  const [sharing, setSharing] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void runAtomCommand(
      appAtomRegistry,
      orchestrationEnvironment.chatExport,
      { environmentId, input: { threadId, options: { format, includeSubagents, includeMedia } } },
      { signal: controller.signal, reportFailure: false },
    ).then((result) => {
      if (!controller.signal.aborted) setPreview(result._tag === "Success" ? result.value : null);
    });
    return () => controller.abort();
  }, [environmentId, threadId, format, includeSubagents, includeMedia]);
  const file = preview?.messageCount ? chatExportFile(preview) : null;
  const share = async () => {
    if (!file || sharing) return;
    setSharing(true);
    try {
      await shareFile(new TextEncoder().encode(file.content), file.name);
    } catch {
      alert(m(msg("Could not share file")), file.name);
    } finally {
      setSharing(false);
    }
  };
  return preview === null ? (
    <View key="error" layout={{ gap: 10 }}>
      <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
        {m(msg("Could not load this chat for export."))}
      </Text>
      <Button label={m(msg("Try again"))} onPress={retry} />
    </View>
  ) : !preview ? (
    <Text fontSize={14} color={theme.muted}>
      {m(msg("Preparing preview…"))}
    </Text>
  ) : !file ? (
    <Text fontSize={14} color={theme.muted} numberOfLines={0}>
      {format === "prompts"
        ? m(msg("No text prompts from you in this chat."))
        : m(msg("No messages to export."))}
    </Text>
  ) : (
    <View key="preview" layout={{ gap: 16 }}>
      <View
        layout={{ gap: 8, padding: 14, borderWidth: 1 }}
        style={{
          background: theme.inputBackground,
          borderColor: theme.inputBorder,
          cornerRadius: 16,
        }}
      >
        <Text fontSize={14} color={theme.foreground} numberOfLines={2}>
          {file.name}
        </Text>
        <Text fontSize={14} color={theme.secondary} numberOfLines={6}>
          {format === "html"
            ? m(
                msg`Messages · ${{ count: preview.messageCount }}   Media · ${{ media: preview.mediaCount }}`,
              )
            : file.content.length > 1200
              ? file.content.slice(0, 1200) + "…"
              : file.content}
        </Text>
        {preview.omittedMediaCount ? (
          <Text fontSize={14} color={theme.muted} numberOfLines={0}>
            {m(msg`Files shown as labels only · ${{ count: preview.omittedMediaCount }}`)}
          </Text>
        ) : null}
      </View>
      <View layout={{ flexDirection: "row", gap: 12 }}>
        {format !== "html" ? (
          <View layout={{ flex: 1 }}>
            <Button
              fullWidth
              icon={copied ? "checkmark" : "doc.on.doc"}
              label={copied ? m(msg("Copied")) : m(msg("Copy"))}
              onPress={() => {
                copyText(file.content);
                setCopied(true);
              }}
            />
          </View>
        ) : null}
        <View layout={{ flex: 1 }}>
          <Button
            tone="primary"
            fullWidth
            icon="square.and.arrow.up"
            label={m(msg("Share"))}
            disabled={sharing}
            onPress={() => void share()}
          />
        </View>
      </View>
    </View>
  );
}
