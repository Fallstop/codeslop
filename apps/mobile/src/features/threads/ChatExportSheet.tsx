import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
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
import { T, useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Platform, ScrollView, Share, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { shareGeneratedAttachment } from "../../lib/attachmentDownload";
import { useDeadlinePassed } from "../../lib/clock";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { appAtomRegistry } from "../../state/atom-registry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails } from "../../state/threads";
import { useEnvironmentScope } from "../../state/session";
import { useShareDuration } from "./useShareDuration";

export function ChatExportSheet({ route }: StaticScreenProps<ScopedThreadRef>) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { environmentId, threadId } = route.params;
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canShareLive = useAtomValue(serverEnvironment.canShareLiveAtom(environmentId));
  const [section, setSection] = useState<"live" | "file">(canShareLive ? "live" : "file");
  const [format, setFormat] = useState<ChatExportFormat>("prompts");
  const [agents, setAgents] = useState(true);
  const [media, setMedia] = useState(true);
  const [revision, setRevision] = useState(0);
  const includeSubagents = format !== "prompts" && agents;
  const includeMedia = format === "html" && media && canReadFiles;
  const close = () => navigation.goBack();
  const content = (
    <ScrollView
      nestedScrollEnabled
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      className="flex-1"
      contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
      contentContainerClassName="gap-4 px-5 pt-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      {canShareLive ? (
        <SegmentedControl<"live" | "file">
          size="large"
          selected={section}
          options={[
            { value: "live", label: gt`Live link` },
            { value: "file", label: gt`Export file` },
          ]}
          onSelect={setSection}
        />
      ) : null}
      {canShareLive && section === "live" ? (
        <LiveLink threadRef={route.params} />
      ) : (
        <>
          <SegmentedControl<ChatExportFormat>
            size="large"
            selected={format}
            options={[
              { value: "prompts", label: gt`My prompts` },
              { value: "markdown", label: gt`Markdown` },
              { value: "html", label: gt`Web page` },
            ]}
            onSelect={setFormat}
          />
          <Text className="text-sm leading-normal text-foreground-secondary">
            {format === "prompts"
              ? gt`Your text prompts in the order you sent them.`
              : format === "markdown"
                ? gt`Messages and plans as Markdown. Attachments are listed by name.`
                : gt`A read-only HTML file. This copy won’t update with the chat.`}
          </Text>
          {format !== "prompts" ? (
            <View className="gap-3">
              <View className="flex-row items-center justify-between">
                <Text className="text-base text-foreground">
                  <T>Subagents</T>
                </Text>
                <ThemedSwitch
                  value={agents}
                  accessibilityLabel={gt`Subagents`}
                  onValueChange={setAgents}
                />
              </View>
              {format === "html" && canReadFiles ? (
                <View className="flex-row items-center justify-between">
                  <Text className="text-base text-foreground">
                    <T>Media</T>
                  </Text>
                  <ThemedSwitch
                    value={media}
                    accessibilityLabel={gt`Media`}
                    onValueChange={setMedia}
                  />
                </View>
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
    </ScrollView>
  );
  const title = gt`Share chat`;
  if (Platform.OS === "ios")
    return (
      <View collapsable={false} className="flex-1 bg-sheet">
        <SheetHeader presentation="native" title={title} onClose={close} />
        {content}
      </View>
    );
  return (
    <View collapsable={false} className="flex-1 bg-header">
      <NativeStackScreenOptions options={{ sheetCornerRadius: 28 }} />
      <AppBar sheet title={title} hideBottomBorder onBack={close} />
      <ScreenContent>{content}</ScreenContent>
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
  const gt = useGT();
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the link may have been revoked on another device while this sheet was closed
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
    <>
      <View className="gap-2 rounded-2xl border border-input-border bg-input px-4 py-3">
        <Text className="text-base font-semibold text-foreground">{gt`Read-only link`}</Text>
        <Text className="text-sm leading-normal text-foreground-secondary">{gt`Viewers see past and future messages, attachments, agent reasoning, subagent activity, and command output.`}</Text>
        <Text className="text-sm leading-normal text-foreground-secondary">{gt`Keep this host online. You can revoke the link here at any time.`}</Text>
      </View>
      {state === null ? (
        <>
          <Text className="text-sm leading-normal text-foreground-secondary">{gt`Could not update the link.`}</Text>
          <Button
            size="large"
            label={gt`Try again`}
            disabled={busy}
            onPress={() => void update({ _tag: "status" })}
          />
        </>
      ) : null}
      {state?.availability !== "available" && state ? (
        <Text className="text-sm leading-normal text-foreground-secondary">
          {state.availability === "disabled"
            ? gt`To create a link, turn on Guest links in Settings → Labs.`
            : gt`Connect this host to Slop Connect to create a link.`}
        </Text>
      ) : null}
      {current ? (
        <Text className="text-sm leading-normal text-foreground-secondary">{gt`Expires ${{ time: new Date(current.expiresAt).toLocaleString() }}`}</Text>
      ) : null}
      {url ? (
        <View className="flex-row gap-3">
          <View className="flex-1">
            <Button
              size="large"
              fullWidth
              icon={copied ? "checkmark" : "doc.on.doc"}
              label={copied ? gt`Copied` : gt`Copy link`}
              disabled={busy}
              onPress={() =>
                void tryCopyTextWithHaptic(url, { target: "guest link" }).then((ok) => {
                  if (ok) setCopied(true);
                  else Dialog.alert(gt`Copy failed`);
                })
              }
            />
          </View>
          <View className="flex-1">
            <Button
              size="large"
              tone="primary"
              fullWidth
              icon="square.and.arrow.up"
              label={gt`Share`}
              disabled={busy}
              onPress={() =>
                void Share.share(Platform.OS === "ios" ? { url } : { message: url }).catch(() =>
                  Dialog.alert(gt`Could not share link`),
                )
              }
            />
          </View>
        </View>
      ) : state?.availability === "available" ? (
        <>
          {duration.field}
          <Button
            size="large"
            tone="primary"
            fullWidth
            icon="link"
            label={current ? gt`Replace link` : gt`Create live link`}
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
          size="large"
          tone="text"
          fullWidth
          label={gt`Revoke link`}
          disabled={busy}
          onPress={() => void update({ _tag: "revoke", id: current.id })}
        />
      ) : null}
    </>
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
  const gt = useGT();
  const [preview, setPreview] = useState<ChatExportPreview | null | undefined>();
  const [sharing, setSharing] = useState(false);
  const [copied, setCopied] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the host export on format change or dismissal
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
    const shared = await shareGeneratedAttachment({
      bytes: new TextEncoder().encode(file.content),
      attachment: { name: file.name, mimeType: file.mime },
      signal: new AbortController().signal,
    }).catch(() => false);
    setSharing(false);
    if (!shared) Dialog.alert(gt`Could not share file`);
  };
  const copy = async () => {
    if (!file) return;
    if (await tryCopyTextWithHaptic(file.content, { target: "chat export" })) setCopied(true);
    else Dialog.alert(gt`Copy failed`);
  };
  return preview === null ? (
    <>
      <Text className="text-sm text-foreground-secondary">
        <T>Could not load this chat for export.</T>
      </Text>
      <Button label={gt`Try again`} onPress={retry} />
    </>
  ) : !preview ? (
    <Text className="text-sm text-foreground-muted">
      <T>Preparing preview…</T>
    </Text>
  ) : !file ? (
    <Text className="text-sm text-foreground-muted">
      {format === "prompts"
        ? gt`No text prompts from you in this chat.`
        : gt`No messages to export.`}
    </Text>
  ) : (
    <>
      <View className="gap-2 rounded-2xl border border-input-border bg-input px-4 py-3">
        <Text className="text-sm font-semibold text-foreground">{file.name}</Text>
        {format === "html" ? (
          <Text className="text-sm text-foreground-secondary">{gt`Messages · ${{ count: preview.messageCount }}   Media · ${{ media: preview.mediaCount }}`}</Text>
        ) : (
          <Text selectable numberOfLines={6} className="text-sm text-foreground-secondary">
            {file.content.length > 1200 ? file.content.slice(0, 1200) + "…" : file.content}
          </Text>
        )}
        {preview.omittedMediaCount ? (
          <Text className="text-sm text-foreground-muted">{gt`Files shown as labels only · ${{ count: preview.omittedMediaCount }}`}</Text>
        ) : null}
      </View>
      <View className="flex-row gap-3">
        {format !== "html" ? (
          <View className="flex-1">
            <Button
              size="large"
              fullWidth
              icon={copied ? "checkmark" : "doc.on.doc"}
              label={copied ? gt`Copied` : gt`Copy`}
              onPress={() => void copy()}
            />
          </View>
        ) : null}
        <View className="flex-1">
          <Button
            size="large"
            fullWidth
            icon="square.and.arrow.up"
            label={gt`Share`}
            tone="primary"
            loading={sharing}
            onPress={() => void share()}
          />
        </View>
      </View>
    </>
  );
}
