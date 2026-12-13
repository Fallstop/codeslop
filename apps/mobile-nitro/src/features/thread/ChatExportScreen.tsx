import { chatExportFile } from "@t3tools/client-runtime/state/chat-export";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  type ChatExportFormat,
  type ChatExportOptions,
  type ChatExportPreview,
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
import { useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, copyText, shareFile } from "../../ui/uikit.ts";
import { ToggleRow } from "../settings/controls.tsx";

export function ChatExportScreen() {
  const theme = useTheme();
  const m = useMessages();
  const { environmentId, threadId } = useRoute().params as DetailRoutes["ChatExport"];
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const [format, setFormat] = useState<ChatExportFormat>("prompts");
  const [agents, setAgents] = useState(true);
  const [media, setMedia] = useState(true);
  const [revision, setRevision] = useState(0);
  const includeSubagents = format !== "prompts" && agents;
  const includeMedia = format === "html" && media && canReadFiles;
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <ScrollPage gap={16} paddingTop={16} paddingBottom={24} paddingHorizontal={20}>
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
      </ScrollPage>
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
