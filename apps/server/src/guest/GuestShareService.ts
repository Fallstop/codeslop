import {
  type ChatAttachment,
  ChatAttachmentId,
  CommandId,
  DEFAULT_SHARE_DURATION_MINUTES,
  GuestMessageId,
  GuestShareCreateError,
  type GuestShareCreateInput,
  type GuestShareCreateResult,
  GuestShareId,
  type GuestRedeemRequest,
  type GuestStreamEvent,
  type GuestSubmitRequest,
  type LiveShareInput,
  type LiveShareState,
  type OrchestrationV2AppThread,
  type OrchestrationV2CommandOutputFrame,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2GetTurnItemResult,
  type OrchestrationV2ThreadHistoryPage,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { isAbsolutePath, isNetworkPath } from "@t3tools/shared/path";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { base64UrlDecodeUtf8, base64UrlEncode, timingSafeEqualBase64Url } from "../auth/utils.ts";
import { openMediaFile, readMediaFileHeader, type OpenMediaFile } from "../assets/MediaFile.ts";
import * as HistoryReads from "../diagnostics/HistoryReads.ts";
import * as PayloadSigner from "../auth/PayloadSigner.ts";
import {
  attachmentFileExtension,
  createAttachmentId,
  removeAttachmentFiles,
  resolveAttachmentPath,
  resolveAttachmentPathById,
  threadHtmlRenderAttachmentIds,
} from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { CloudManagedEndpointRuntime } from "../cloud/ManagedEndpointRuntime.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import { GUEST_FAILURE } from "../orchestration-v2/GuestShareDecider.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import {
  buildBoundedThreadProjection,
  projectedRowEncodedBytes,
  THREAD_HISTORY_PAGE_POLICY,
  THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
} from "../orchestration-v2/threadHistoryPaging.ts";
import { coalesceThreadLiveStream } from "../orchestration-v2/ThreadLiveEventCoalescer.ts";
import {
  boundedSnapshotResponseFields,
  withLiveTextDeltas,
} from "../orchestration-v2/ThreadStream.ts";
import {
  compactHistoryPageForWire,
  compactThreadStreamItemForWire,
  makeLiveBodyDeduper,
  projectThreadProjectionForWire,
  projectTurnItemForDetail,
  projectTurnItemForWire,
  threadStreamEventItem,
} from "../orchestration-v2/WireProjection.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import { guestShareView, guestThreadModel } from "./guestView.ts";
import {
  classifyGuestUploads,
  GUEST_UPLOAD_HEADER_BYTES,
  guestHostMediaType,
  type GuestUpload,
  isChatMedia,
  repliesShowMedia,
} from "./guestAttachments.ts";

const SIGNING_SECRET_NAME = "guest-share-signing-key";
const SHARE_ID_BYTES = 16;
const INVITE_SIGNATURE_BYTES = 16;
// Shares with no open guest stream whose sent media replies are still kept.
const SHARED_THREAD_REPLIES_LIMIT = 64;
// How soon an open read notices that its link stopped working, such as Connect no longer serving
// the host. Closing or replacing the link ends the main stream at once.
const ACCESS_RECHECK_INTERVAL = Duration.seconds(30);

const GUEST_ACCESS_MESSAGES = {
  ...GUEST_FAILURE,
  invalid: "This guest link is not valid.",
  stale_page: "This page is for an older guest link. Reload it to continue.",
  unavailable: "This item is not available.",
  rejected: "The owner's server rejected this request.",
  empty: "Write a message or attach a file.",
  too_many_files: "Attach up to 4 files to a message.",
  too_large: "Attached files can total up to 10 MB per message.",
  unsupported_file: "This file cannot be attached. Images must be PNG, JPEG, GIF, or WebP.",
  files_busy: GUEST_FAILURE.filesBusy,
} as const;

/** What a guest is told. The message comes from `reason`, never from a cause. */
export class GuestShareAccessError extends Schema.TaggedError<GuestShareAccessError>()(
  "GuestShareAccessError",
  {
    reason: Schema.Literals([
      "invalid",
      "inactive",
      "used",
      "busy",
      "stale_page",
      "unavailable",
      "rejected",
      "empty",
      "too_many_files",
      "too_large",
      "unsupported_file",
      "files_busy",
    ]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return GUEST_ACCESS_MESSAGES[this.reason];
  }
}

const guestFailureReason = (cause: unknown): GuestShareAccessError["reason"] =>
  cause === GUEST_FAILURE.inactive
    ? "inactive"
    : cause === GUEST_FAILURE.used
      ? "used"
      : cause === GUEST_FAILURE.busy
        ? "busy"
        : cause === GUEST_FAILURE.filesBusy
          ? "files_busy"
          : "rejected";

const SessionClaims = Schema.Struct({
  kind: Schema.Literals(["session", "viewer"]),
  threadId: ThreadId,
  shareId: GuestShareId,
});
type SessionClaims = typeof SessionClaims.Type;
const decodeSessionClaims = Schema.decodeUnknownOption(Schema.fromJsonString(SessionClaims));

const inactive = new GuestShareAccessError({ reason: "inactive" });

export class GuestShareService extends Context.Service<
  GuestShareService,
  {
    readonly create: (
      input: GuestShareCreateInput,
    ) => Effect.Effect<GuestShareCreateResult, GuestShareCreateError>;
    readonly manageLive: (
      input: LiveShareInput,
    ) => Effect.Effect<LiveShareState, GuestShareCreateError>;
    /** A viewer link can open in multiple browsers. Only a named guest spends an invite. */
    readonly redeem: (
      request: GuestRedeemRequest,
    ) => Effect.Effect<
      { readonly token: string; readonly shareId: GuestShareId; readonly expiresAt: string },
      GuestShareAccessError
    >;
    /** Succeeds while the session can still open its share. */
    readonly check: (
      session: string,
      access?: "submit",
    ) => Effect.Effect<void, GuestShareAccessError>;
    /** Stores the guest's files as the thread's attachments and records the message with them. */
    readonly submit: (
      session: string,
      request: GuestSubmitRequest,
      uploads: ReadonlyArray<GuestUpload>,
    ) => Effect.Effect<void, GuestShareAccessError>;
    readonly stream: (
      session: string,
      options?: {
        readonly compactTurnItems?: boolean;
        readonly dedupeBodies?: boolean;
        readonly compactIds?: boolean;
        readonly textDeltas?: boolean;
        readonly compactItemBodies?: boolean;
        readonly pruneOffWindowMessages?: boolean;
      },
    ) => Effect.Effect<Stream.Stream<GuestStreamEvent>, GuestShareAccessError>;
    /** The file of an HTML render in the shared thread, and its title. */
    readonly render: (
      session: string,
      itemId: string,
    ) => Effect.Effect<{ readonly path: string; readonly title: string }, GuestShareAccessError>;
    /** One item of the shared thread, as the owner's expanded row loads it, without file diffs. */
    readonly item: (
      session: string,
      itemId: string,
    ) => Effect.Effect<OrchestrationV2GetTurnItemResult, GuestShareAccessError>;
    /** Older turns of the shared thread, as the owner's client pages them. */
    readonly history: (
      session: string,
      cursor: string,
      options?: { readonly compactItemBodies?: boolean },
    ) => Effect.Effect<OrchestrationV2ThreadHistoryPage, GuestShareAccessError>;
    /** A command's output frames, as the owner's expanded row gets them, until the link ends. */
    readonly commandOutput: (
      session: string,
      itemId: string,
    ) => Effect.Effect<Stream.Stream<OrchestrationV2CommandOutputFrame>, GuestShareAccessError>;
    /** A file in the shared thread or one of the share's messages, never a dismissed one's. */
    readonly attachment: (
      session: string,
      attachmentId: string,
    ) => Effect.Effect<
      { readonly path: string; readonly attachment: ChatAttachment; readonly file?: OpenMediaFile },
      GuestShareAccessError,
      Scope.Scope
    >;
    /** Verified media from an agent reply sent to this share. */
    readonly media: (
      session: string,
      path: string,
    ) => Effect.Effect<
      { readonly path: string; readonly mimeType: string; readonly file: OpenMediaFile },
      GuestShareAccessError,
      Scope.Scope
    >;
  }
>()("t3/guest/GuestShareService") {}

/** A reply a guest's stream sent, with its media sources once a media request parsed them. */
interface SentReply {
  readonly text: string;
  sources?: ReadonlyArray<string>;
}

/** The thread record an event carries, for the share and the view. */
const threadOf = (event: OrchestrationV2DomainEvent): OrchestrationV2AppThread | null => {
  switch (event.type) {
    case "thread.guest-share-updated":
    case "thread.metadata-updated":
    case "thread.model-selection-updated":
    case "thread.provider-switched":
      return event.payload;
    default:
      return null;
  }
};

const hasThreadRecord = (
  event: OrchestrationV2DomainEvent,
): event is Extract<OrchestrationV2DomainEvent, { readonly payload: OrchestrationV2AppThread }> =>
  "lineage" in event.payload && "modelSelection" in event.payload;

// Share state travels separately in the view. In particular, a viewer must never get a
// collaborating guest's waiting or dismissed messages, even in a thread metadata event.
const guestThread = (thread: OrchestrationV2AppThread): OrchestrationV2AppThread => {
  const { guestShare: _guest, liveShare: _live, opens: _opens, ...shown } = thread;
  return shown;
};

/** A guest sees that a file changed, never the text of the change, whatever its status. */
const withoutFileText = (item: OrchestrationV2TurnItem): OrchestrationV2TurnItem => {
  if (item.type !== "file_change") return item;
  const { diffStr: _diff, oldStr: _old, newStr: _new, ...shown } = item;
  return shown;
};
const rowWithoutFileText = <Row extends { readonly item: OrchestrationV2TurnItem }>(
  row: Row,
): Row => ({ ...row, item: withoutFileText(row.item) });

const make = Effect.gen(function* () {
  const observe = yield* HistoryReads.HistoryReads;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const paths = yield* Path.Path;
  const commandOutputs = yield* CommandOutputHub.CommandOutputHub;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const managedEndpoint = yield* CloudManagedEndpointRuntime;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const analytics = yield* AnalyticsService.AnalyticsService;
  const documents = yield* DocumentText.DocumentText;
  const signer = yield* PayloadSigner.make(SIGNING_SECRET_NAME);
  /** A truncated HMAC keeps invite links short. 128 bits is still far beyond guessing range. */
  const inviteSignature = (shareId: string, readOnly: boolean) =>
    signer.sign(readOnly ? `guest-view:${shareId}` : `guest-invite:${shareId}`).pipe(
      Effect.orDie,
      Effect.map((signature) =>
        base64UrlEncode(Buffer.from(signature, "base64url").subarray(0, INVITE_SIGNATURE_BYTES)),
      ),
    );

  // Tokens are derived from the share id, so nothing secret is stored and replacing or closing
  // the share in the thread projection revokes every token for it. An invite is
  // `<shareId>.<signature>` and the thread is looked up by share id; a session token carries
  // signed claims.
  const signInvite = (shareId: GuestShareId, readOnly = false) =>
    inviteSignature(shareId, readOnly).pipe(Effect.map((signature) => `${shareId}.${signature}`));
  const signSession = (claims: SessionClaims) => {
    const payload = base64UrlEncode(JSON.stringify(claims));
    return signer.sign(payload).pipe(
      Effect.orDie,
      Effect.map((signature) => `${payload}.${signature}`),
    );
  };
  const splitToken = (token: string) => {
    const [payload, signature, extra] = token.split(".");
    return payload && signature && extra === undefined ? { payload, signature } : null;
  };
  const verifyInvite = Effect.fn("GuestShareService.verifyInvite")(function* (
    token: string,
    readOnly: boolean,
  ) {
    const parts = splitToken(token);
    if (parts === null) return Option.none<SessionClaims>();
    const expected = yield* inviteSignature(parts.payload, readOnly);
    if (!timingSafeEqualBase64Url(parts.signature, expected)) {
      return Option.none<SessionClaims>();
    }
    const shareId = GuestShareId.make(parts.payload);
    const threadId = yield* orchestrator
      .findGuestShareThreadId(shareId)
      .pipe(Effect.mapError(() => inactive));
    return threadId === null
      ? Option.none<SessionClaims>()
      : Option.some<SessionClaims>({ kind: readOnly ? "viewer" : "session", threadId, shareId });
  });
  // Untraced: runs on every guest request, like the Effect.map it replaced.
  const verifySession = Effect.fnUntraced(function* (token: string) {
    const parts = splitToken(token);
    if (parts === null) return Option.none<SessionClaims>();
    if (!(yield* signer.verify(parts.payload, parts.signature).pipe(Effect.orDie))) {
      return Option.none<SessionClaims>();
    }
    return decodeSessionClaims(base64UrlDecodeUtf8(parts.payload));
  });

  // Concurrent requests share one in-flight inspection, never a finished one, so a host that stops
  // serving the link is noticed on the next request. Uninterruptible between publishing the
  // Deferred and settling it: one left unsettled would hang every later guest request.
  let inFlightHostname: Deferred.Deferred<string | null, "retry"> | null = null;
  const connectHostname: Effect.Effect<string | null> = Effect.uninterruptibleMask((restore) => {
    if (inFlightHostname !== null) {
      // The leading request was interrupted: inspect again rather than fail this one.
      return restore(Deferred.await(inFlightHostname)).pipe(
        Effect.catch(() => restore(connectHostname)),
      );
    }
    const deferred = Deferred.makeUnsafe<string | null, "retry">();
    inFlightHostname = deferred;
    return restore(managedEndpoint.inspectConnector).pipe(
      Effect.map((facts) => facts?.hostname ?? null),
      Effect.onExit((exit) => {
        inFlightHostname = null;
        return Exit.isSuccess(exit)
          ? Deferred.succeed(deferred, exit.value)
          : Deferred.fail(deferred, "retry");
      }),
    );
  });
  // A beta: while it is off, no link opens and every guest request is refused.
  const sharingEnabled = serverSettings.getSettings.pipe(
    Effect.map((settings) => settings.guestSharingEnabled),
    Effect.orElseSucceed(() => false),
  );

  const dispatchGuestCommand = (
    command: Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0],
  ) =>
    orchestrator.dispatch(command).pipe(
      Effect.mapError(
        (error) =>
          new GuestShareAccessError({
            reason: guestFailureReason("cause" in error ? error.cause : undefined),
          }),
      ),
    );

  const commandId = (label: string) =>
    random.uuidV4().pipe(
      Effect.map((uuid) => CommandId.make(`server:guest-share:${label}:${uuid}`)),
      Effect.orDie,
    );

  /** Checks a token against the live share: same id, not expired, and Connect still serving it. */
  const authorize = Effect.fn("GuestShareService.authorize")(function* (
    token: string,
    access: "invite" | "view" | "session" | "submit",
  ) {
    const claims = yield* access === "invite" || access === "view"
      ? verifyInvite(token, access === "view")
      : verifySession(token);
    if (Option.isNone(claims)) {
      return yield* new GuestShareAccessError({ reason: "invalid" });
    }
    const readOnly = claims.value.kind === "viewer";
    if (access === "submit" && readOnly) return yield* inactive;
    const { thread } = yield* orchestrator
      .getThreadRecords(claims.value.threadId, [])
      .pipe(Effect.mapError(() => inactive));
    const share = readOnly ? thread.liveShare : thread.guestShare;
    const now = yield* DateTime.now;
    if (
      !(yield* sharingEnabled) ||
      !share ||
      share.id !== claims.value.shareId ||
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      DateTime.toEpochMillis(now) >= Date.parse(share.expiresAt) ||
      (!readOnly && access !== "invite" && thread.guestShare?.guestName == null) ||
      (yield* connectHostname) !== share.host
    ) {
      return yield* inactive;
    }
    return { thread, share, readOnly };
  });

  const newLink = Effect.fn("GuestShareService.newLink")(function* (
    host: string,
    durationMinutes = DEFAULT_SHARE_DURATION_MINUTES,
  ) {
    const now = yield* DateTime.now;
    return {
      id: GuestShareId.make(base64UrlEncode(yield* random.randomBytes(SHARE_ID_BYTES))),
      host,
      createdAt: DateTime.formatIso(now),
      expiresAt: DateTime.formatIso(DateTime.add(now, { minutes: durationMinutes })),
    };
  });

  const manageLive = Effect.fn("GuestShareService.manageLive")(function* ({
    threadId,
    action,
  }: LiveShareInput) {
    const enabled = yield* sharingEnabled;
    const host = enabled ? yield* connectHostname : null;
    const availability: LiveShareState["availability"] = !enabled
      ? "disabled"
      : host
        ? "available"
        : "offline";
    const { thread } = yield* orchestrator.getThreadRecords(threadId, []).pipe(
      // oxlint-disable-next-line t3code/require-error-cause -- only the reason code crosses the RPC boundary
      Effect.mapError(() => new GuestShareCreateError({ reason: "read_failed" })),
    );
    if (thread.deletedAt !== null || thread.archivedAt !== null) {
      return yield* new GuestShareCreateError({ reason: "thread_unavailable" });
    }
    const link = thread.liveShare;
    let current =
      link && Date.parse(link.expiresAt) > DateTime.toEpochMillis(yield* DateTime.now)
        ? link
        : null;
    if (action._tag !== "status") {
      if (action._tag === "create" && !host) {
        return yield* new GuestShareCreateError({
          reason: enabled ? "connect_unavailable" : "disabled",
        });
      }
      const replaces = action._tag === "revoke" ? action.id : action.replaces;
      current =
        action._tag === "create" && host ? yield* newLink(host, action.durationMinutes) : null;
      yield* orchestrator
        .dispatch({
          type: "thread.guest-share.set-live",
          threadId,
          commandId: yield* commandId("live"),
          replaces,
          share: current,
        })
        .pipe(
          // oxlint-disable-next-line t3code/require-error-cause -- only the reason code crosses the RPC boundary
          Effect.mapError(() => new GuestShareCreateError({ reason: "changed" })),
        );
    }
    if (!current) return { availability, current: null };
    const { id, expiresAt } = current;
    const url =
      host === current.host ? `https://${host}/guest#view=${yield* signInvite(id, true)}` : null;
    return { availability, current: { id, expiresAt, url } };
  });

  const create = Effect.fn("GuestShareService.create")(function* (input: GuestShareCreateInput) {
    if (!(yield* sharingEnabled)) {
      return yield* new GuestShareCreateError({ reason: "disabled" });
    }
    const host = yield* connectHostname;
    if (host === null) {
      return yield* new GuestShareCreateError({ reason: "connect_unavailable" });
    }
    const { id: shareId, expiresAt } = yield* newLink(host, input.durationMinutes);
    yield* orchestrator
      .dispatch({
        type: "thread.guest-share.open",
        commandId: yield* commandId("open"),
        threadId: input.threadId,
        shareId,
        host,
        expiresAt,
      })
      .pipe(
        // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error that carries only a reason code clients match on
        Effect.mapError(() => new GuestShareCreateError({ reason: "thread_unavailable" })),
      );
    const { thread } = yield* orchestrator.getThreadRecords(input.threadId, []).pipe(
      // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error that carries only a reason code clients match on
      Effect.mapError(() => new GuestShareCreateError({ reason: "read_failed" })),
    );
    if (!thread.guestShare || thread.guestShare.id !== shareId) {
      return yield* new GuestShareCreateError({ reason: "changed" });
    }
    const credential = yield* signInvite(shareId);
    return { url: `https://${host}/guest#${credential}`, share: thread.guestShare };
  });

  const redeem = Effect.fn("GuestShareService.redeem")(function* (request: GuestRedeemRequest) {
    if ("readOnly" in request) {
      const { thread, share } = yield* authorize(request.credential, "view");
      const token = yield* signSession({ kind: "viewer", threadId: thread.id, shareId: share.id });
      return { token, shareId: share.id, expiresAt: share.expiresAt };
    }
    const { thread, share } = yield* authorize(request.credential, "invite");
    yield* dispatchGuestCommand({
      type: "thread.guest-share.redeem",
      commandId: yield* commandId("redeem"),
      threadId: thread.id,
      shareId: share.id,
      guestName: request.name,
    });
    // Guests have no client connection, so their events carry no surface.
    yield* analytics.record("feature.used", { feature: "guest_share.join" });
    const token = yield* signSession({ kind: "session", threadId: thread.id, shareId: share.id });
    return { token, shareId: share.id, expiresAt: share.expiresAt };
  });

  const check = Effect.fn("GuestShareService.check")(function* (
    session: string,
    access?: "submit",
  ) {
    yield* authorize(session, access ?? "session");
  });

  const uploadFailed = new GuestShareAccessError({ reason: "rejected" });
  const removeStored = (attachments: ReadonlyArray<ChatAttachment>) =>
    Effect.forEach(
      attachments,
      (attachment) => {
        const path = resolveAttachmentPath({ attachmentsDir, attachment });
        return path === null
          ? Effect.void
          : removeAttachmentFiles(fileSystem, path).pipe(Effect.ignore);
      },
      { discard: true },
    );

  /**
   * Checks the files and stores them as the thread's attachments, so a message can wait longer
   * than the day the pending-upload sweep allows. Send uses them as they are; dismissing the
   * message or ending the share deletes them.
   */
  const storeUploads = Effect.fn("GuestShareService.storeUploads")(function* (
    threadId: ThreadId,
    uploads: ReadonlyArray<GuestUpload>,
  ) {
    const inspected = yield* Effect.forEach(uploads, (upload) =>
      Effect.gen(function* () {
        const info = yield* fileSystem.stat(upload.path);
        const file = yield* fileSystem.open(upload.path, { flag: "r" });
        const header = Option.getOrElse(
          yield* file.readAlloc(GUEST_UPLOAD_HEADER_BYTES),
          () => new Uint8Array(),
        );
        return { ...upload, sizeBytes: Number(info.size), header };
      }).pipe(
        Effect.scoped,
        Effect.mapError(() => uploadFailed),
      ),
    );
    const classified = classifyGuestUploads(inspected);
    if (!classified.ok) return yield* new GuestShareAccessError({ reason: classified.reason });
    const stored: Array<ChatAttachment> = [];
    yield* Effect.forEach(
      classified.attachments,
      (draft, index) =>
        Effect.gen(function* () {
          const id = createAttachmentId(
            threadId,
            draft.type === "file" ? attachmentFileExtension(draft.name) : undefined,
          );
          if (id === null) return yield* uploadFailed;
          const attachment: ChatAttachment = { ...draft, id: ChatAttachmentId.make(id) };
          const path = resolveAttachmentPath({ attachmentsDir, attachment });
          if (path === null) return yield* uploadFailed;
          yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true });
          yield* fileSystem.copyFile(uploads[index]!.path, path);
          stored.push(attachment);
          yield* documents.ensure(path);
        }).pipe(Effect.mapError(() => uploadFailed)),
      { discard: true },
    ).pipe(Effect.onError(() => removeStored(stored)));
    return stored;
  });

  const submit = Effect.fn("GuestShareService.submit")(function* (
    session: string,
    request: GuestSubmitRequest,
    uploads: ReadonlyArray<GuestUpload>,
  ) {
    const { thread, share } = yield* authorize(session, "submit");
    if (request.shareId !== share.id) {
      return yield* new GuestShareAccessError({ reason: "stale_page" });
    }
    if (request.text === "" && uploads.length === 0) {
      return yield* new GuestShareAccessError({ reason: "empty" });
    }
    const attachments = yield* storeUploads(thread.id, uploads);
    yield* dispatchGuestCommand({
      type: "thread.guest-message.submit",
      commandId: yield* commandId("submit"),
      threadId: thread.id,
      shareId: share.id,
      guestMessageId: GuestMessageId.make(yield* random.uuidV4()),
      text: request.text,
      ...(attachments.length === 0 ? {} : { attachments }),
    }).pipe(Effect.onError(() => removeStored(attachments)));
    yield* analytics.record("feature.used", {
      feature: "guest_message.submit",
      variant: attachments.length === 0 ? "text_only" : "with_files",
    });
  });

  const endsShareFor =
    (shareId: GuestShareId, readOnly: boolean) => (event: OrchestrationV2DomainEvent) => {
      if (event.type === "thread.archived" || event.type === "thread.deleted") return true;
      const updated = threadOf(event);
      return (
        updated !== null && (readOnly ? updated.liveShare : updated.guestShare)?.id !== shareId
      );
    };

  /** Completes once the session no longer opens its share, so open reads end with it. */
  const untilRevoked = (session: string) =>
    authorize(session, "session").pipe(
      Effect.repeat(Schedule.spaced(ACCESS_RECHECK_INTERVAL)),
      Effect.ignore,
    );

  // The media replies each share's guest stream has sent, in its opening snapshot or live, so an
  // embed loads while the guest's page can show its reply, inherited ones included. Keyed by
  // share, so a new link on the thread starts empty. A share with an open stream keeps its
  // record; past the limit, closed ones are dropped.
  const sentMediaReplies = new Map<
    GuestShareId,
    { openStreams: number; readonly replies: Map<string, SentReply> }
  >();
  const sentRecord = (shareId: GuestShareId) => {
    let record = sentMediaReplies.get(shareId);
    if (record === undefined) {
      record = { openStreams: 0, replies: new Map() };
      sentMediaReplies.set(shareId, record);
      for (const [id, other] of sentMediaReplies) {
        if (sentMediaReplies.size <= SHARED_THREAD_REPLIES_LIMIT) break;
        if (other.openStreams === 0 && id !== shareId) sentMediaReplies.delete(id);
      }
    }
    return record;
  };
  const rememberSent = (shareId: GuestShareId, items: Iterable<OrchestrationV2TurnItem>) => {
    for (const item of items) {
      if (item.type !== "assistant_message") continue;
      const key = `${item.threadId}\u0000${item.id}`;
      // Only replies with image syntax can show an image. One edited to drop its images stops
      // allowing them.
      if (item.text.includes("![") || /<img/i.test(item.text)) {
        sentRecord(shareId).replies.set(key, { text: item.text });
      } else {
        sentMediaReplies.get(shareId)?.replies.delete(key);
      }
    }
  };

  const unavailable = new GuestShareAccessError({ reason: "unavailable" });

  // The live snapshot is paged backwards. A viewer reads forwards from the first message,
  // so fetch one bounded page at a time and stop where it meets the live window.
  const viewerPage = Effect.fn("GuestShareService.viewerPage")(function* (
    threadId: ThreadId,
    snapshotSequence: number,
    afterPosition?: number,
    stopAt?: OrchestrationV2ProjectedTurnItem,
  ) {
    const page = yield* orchestrator
      .getTimelinePage(threadId, {
        view: "activity",
        limit: THREAD_HISTORY_PAGE_POLICY.maxItems,
        ...(afterPosition === undefined ? {} : { afterPosition }),
      })
      .pipe(Effect.mapError(() => unavailable));
    const items: OrchestrationV2ProjectedTurnItem[] = [];
    let bytes = 0;
    let more = page.hasMore;
    for (const row of page.items) {
      if (
        row.sourceThreadId === stopAt?.sourceThreadId &&
        row.sourceItemId === stopAt.sourceItemId
      ) {
        more = false;
        break;
      }
      const shown = { ...row, item: projectTurnItemForWire(withoutFileText(row.item)) };
      bytes += projectedRowEncodedBytes(shown);
      if (items.length > 0 && bytes > THREAD_HISTORY_PAGE_POLICY.maxEncodedBytes) {
        more = true;
        break;
      }
      items.push(shown);
    }
    const last = items.at(-1);
    const nextCursor = more && last ? `${snapshotSequence}:${last.position}` : null;
    return { items, snapshotSequence, nextCursor, hasMoreHistory: nextCursor !== null };
  });

  /** The same bounded snapshot and coalesced events the owner's thread subscription sends. */
  const stream = Effect.fn("GuestShareService.stream")(function* (
    session: string,
    options?: {
      readonly compactTurnItems?: boolean;
      readonly dedupeBodies?: boolean;
      readonly compactIds?: boolean;
      readonly textDeltas?: boolean;
      readonly compactItemBodies?: boolean;
      readonly pruneOffWindowMessages?: boolean;
    },
  ) {
    const { thread, share, readOnly } = yield* authorize(session, "session");
    const dedupeBodies = options?.dedupeBodies === true;
    const textDeltas = options?.textDeltas === true;
    const compactItemBodies = options?.compactItemBodies === true;
    const pruneOffWindowMessages = options?.pruneOffWindowMessages === true;
    const snapshot = yield* orchestrator
      .getThreadSnapshotWindow(thread.id, {
        rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
        userTurnLimit: THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
        pruneOffWindowMessages,
      })
      .pipe(Effect.mapError(() => inactive));
    // The share can end between authorize and this read; the live tail starts after it.
    const currentThread = snapshot.projection.thread;
    if (
      (readOnly ? currentThread.liveShare : currentThread.guestShare)?.id !== share.id ||
      snapshot.projection.thread.archivedAt !== null ||
      snapshot.projection.thread.deletedAt !== null
    ) {
      return yield* inactive;
    }
    // Read once; a provider configured mid-share shows after the guest reconnects.
    const providers = yield* providerRegistry.getProviders;
    const viewOf = (current: OrchestrationV2AppThread) =>
      guestShareView(current, guestThreadModel(current.modelSelection, providers), readOnly);
    const initialView = viewOf(snapshot.projection.thread);
    if (initialView === null) return yield* inactive;
    observe?.("guestWindow", snapshot.projection.visibleTurnItems);

    const ended: GuestStreamEvent = { type: "ended" };
    const endsShare = endsShareFor(share.id, readOnly);
    const liveThreadItems: Stream.Stream<OrchestrationV2ThreadStreamItem> = orchestrator
      .streamStoredEventsFrom({ threadId: thread.id, afterSequence: snapshot.snapshotSequence })
      .pipe(
        Stream.map(threadStreamEventItem),
        // Ending the source here flushes what the coalescer holds, so `ended` is not held back.
        Stream.takeUntil((item) => endsShare(item.event)),
        coalesceThreadLiveStream,
        Stream.filter(
          (item): item is Extract<OrchestrationV2ThreadStreamItem, { readonly kind: "event" }> =>
            item.kind === "event",
        ),
        Stream.map((item) => {
          if (endsShare(item.event)) return item;
          if (item.event.type === "turn-item.updated") rememberSent(share.id, [item.event.payload]);
          return item.event.type === "turn-item.updated"
            ? { ...item, event: { ...item.event, payload: withoutFileText(item.event.payload) } }
            : item;
        }),
        // A failed read closes the response without `ended`: the browser reconnects, and
        // `authorize` decides whether the link still works.
        Stream.catchCause(() => Stream.empty),
      );
    const bounded = buildBoundedThreadProjection({
      snapshotSequence: snapshot.snapshotSequence,
      projection: projectThreadProjectionForWire({
        ...snapshot.projection,
        thread: guestThread(currentThread),
        turnItems: snapshot.projection.turnItems.map(withoutFileText),
        visibleTurnItems: snapshot.projection.visibleTurnItems.map(rowWithoutFileText),
      }),
      pruneOffWindowMessages,
    });
    const openingSnapshot: OrchestrationV2ThreadStreamItem = {
      kind: "snapshot",
      snapshotSequence: snapshot.snapshotSequence,
      ...boundedSnapshotResponseFields({
        bounded,
        compactTurnItems: options?.compactTurnItems === true,
        dedupeBodies,
        compactIds: options?.compactIds === true,
        compactItemBodies,
      }),
    };
    const beginning =
      readOnly && bounded.hasMoreHistory
        ? yield* viewerPage(
            thread.id,
            snapshot.snapshotSequence,
            undefined,
            bounded.projection.visibleTurnItems[0],
          )
        : undefined;
    if (beginning) yield* authorize(session, "session");
    const untilExpiry = Effect.sleep(
      Math.max(0, Date.parse(share.expiresAt) - DateTime.toEpochMillis(yield* DateTime.now)),
    );
    const withWireEncoding = <E, R>(
      items: Stream.Stream<OrchestrationV2ThreadStreamItem, E, R>,
    ) => {
      const withDeltas = textDeltas ? withLiveTextDeltas(items) : items;
      const compacted = compactItemBodies
        ? Stream.map(withDeltas, compactThreadStreamItemForWire)
        : withDeltas;
      return dedupeBodies
        ? Stream.suspend(() => Stream.map(compacted, makeLiveBodyDeduper()))
        : compacted;
    };
    const live: Stream.Stream<GuestStreamEvent> = Stream.succeed(openingSnapshot).pipe(
      Stream.concat(liveThreadItems),
      withWireEncoding,
      // `openingSnapshot` is emitted in `opening` below; passing it through here seeds delta/dedupe state.
      Stream.drop(1),
      Stream.map((item): ReadonlyArray<GuestStreamEvent> => {
        if (item.kind === "event") {
          if (endsShare(item.event)) return [ended];
          const updated = threadOf(item.event);
          const view = updated === null ? null : viewOf(updated);
          // Strip only here: the share and view above read the full thread record.
          const shown = hasThreadRecord(item.event)
            ? { ...item, event: { ...item.event, payload: guestThread(item.event.payload) } }
            : item;
          if (view !== null) {
            return [
              { type: "thread", item: shown },
              { type: "view", view },
            ];
          }
          return [{ type: "thread", item: shown }];
        }
        return [{ type: "thread", item }];
      }),
      Stream.flattenIterable,
    );
    const opening: ReadonlyArray<GuestStreamEvent> = [
      { type: "view", view: initialView },
      { type: "thread", item: openingSnapshot, ...(beginning ? { beginning } : {}) },
    ];
    const events = Stream.fromIterable(opening).pipe(
      Stream.concat(
        Stream.merge(live, Stream.fromEffect(Effect.as(untilExpiry, ended)), {
          haltStrategy: "either",
        }),
      ),
      Stream.takeUntil((event) => event.type === "ended"),
      // Unlinking T3 Connect closes it quietly, so a tunnel that comes back on the same host
      // keeps the guest in. Turning the beta off closes it the same way. Closing and expiry end
      // it above, with `ended`.
      Stream.interruptWhen(
        Effect.all([connectHostname, sharingEnabled]).pipe(
          Effect.repeat({
            schedule: Schedule.spaced(ACCESS_RECHECK_INTERVAL),
            until: ([host, enabled]) => host !== share.host || !enabled,
          }),
        ),
      ),
    );
    // The record is opened and counted when the stream runs, paired with its release, so a
    // response whose body never runs (HEAD) touches nothing.
    return Stream.unwrap(
      Effect.acquireRelease(
        Effect.sync(() => {
          const record = sentRecord(share.id);
          record.openStreams += 1;
          // Register before `dedupeBodies` blanks matching assistant reply text on the wire.
          rememberSent(
            share.id,
            bounded.projection.visibleTurnItems.map((row) => row.item),
          );
          if (beginning)
            rememberSent(
              share.id,
              beginning.items.map((row) => row.item),
            );
          return record;
        }),
        (record) =>
          Effect.sync(() => {
            record.openStreams -= 1;
          }),
      ).pipe(Effect.as(events)),
    );
  });

  /** An item of the shared thread, read after the session check. */
  const threadItem = Effect.fn("GuestShareService.threadItem")(function* (
    session: string,
    itemId: string,
  ) {
    const { thread, share, readOnly } = yield* authorize(session, "session");
    const id = TurnItemId.make(itemId);
    const item =
      (yield* orchestrator
        .getTurnItem({ threadId: thread.id, itemId: id })
        .pipe(Effect.mapError(() => unavailable))) ??
      // A fork shows its source's earlier items, which stay in the source thread.
      (thread.forkedFrom === null
        ? null
        : yield* orchestrator.getTimelinePage(thread.id, { itemId: id, limit: 1 }).pipe(
            Effect.map((page) => page.items[0]?.item ?? null),
            Effect.mapError(() => unavailable),
          ));
    return item === null ? yield* unavailable : { thread, share, readOnly, item };
  });

  const render = Effect.fn("GuestShareService.render")(function* (session: string, itemId: string) {
    const { item } = yield* threadItem(session, itemId);
    if (item.type !== "dynamic_tool") return yield* unavailable;
    const reference = htmlRenderFromToolItem(item);
    const [attachmentId] = threadHtmlRenderAttachmentIds(item.threadId, [item]);
    const path =
      attachmentId === undefined
        ? null
        : resolveAttachmentPathById({ attachmentsDir, attachmentId });
    if (reference === undefined || path === null) return yield* unavailable;
    return { path, title: reference.title };
  });

  const item = Effect.fn("GuestShareService.item")(function* (session: string, itemId: string) {
    const { item } = yield* threadItem(session, itemId);
    const detail = projectTurnItemForDetail(withoutFileText(item));
    observe?.("guestDetail", [detail]);
    return { item: detail };
  });

  const history = Effect.fn("GuestShareService.history")(function* (
    session: string,
    cursor: string,
    options?: { readonly compactItemBodies?: boolean },
  ) {
    const { thread, share, readOnly } = yield* authorize(session, "session");
    const forward = /^(\d{1,15}):(\d{1,10})$/.exec(cursor);
    if (readOnly && !forward) return yield* unavailable;
    const page: OrchestrationV2ThreadHistoryPage = yield* readOnly && forward
      ? viewerPage(thread.id, Number(forward[1]), Number(forward[2]))
      : orchestrator
          .getThreadHistoryPage(thread.id, cursor)
          .pipe(Effect.mapError(() => unavailable));
    rememberSent(
      share.id,
      page.items.map((row) => row.item),
    );
    observe?.("guestHistory", page.items);
    const stripped = { ...page, items: page.items.map(rowWithoutFileText) };
    return options?.compactItemBodies === true ? compactHistoryPageForWire(stripped) : stripped;
  });

  const commandOutput = Effect.fn("GuestShareService.commandOutput")(function* (
    session: string,
    itemId: string,
  ) {
    const { thread, share, readOnly, item } = yield* threadItem(session, itemId);
    if (item.type !== "command_execution") return yield* unavailable;
    const afterSequence = yield* orchestrator
      .getThreadEventSequence(thread.id)
      .pipe(Effect.mapError(() => unavailable));
    // A share that ends before the cursor is read fails this check; one that ends after it ends
    // `shareEnded`.
    yield* authorize(session, "session");
    const endsShare = endsShareFor(share.id, readOnly);
    const shareEnded = orchestrator
      .streamStoredEventsFrom({ threadId: thread.id, afterSequence })
      .pipe(
        Stream.filter((stored) => endsShare(stored.event)),
        Stream.runHead,
        Effect.ignore,
      );
    const untilExpiry = Effect.sleep(
      Math.max(0, Date.parse(share.expiresAt) - DateTime.toEpochMillis(yield* DateTime.now)),
    );
    return commandOutputs.subscribe({ threadId: item.threadId, itemId: item.id }).pipe(
      // A lost hub stream ends the output; the row reloads it when reopened.
      Stream.catchCause(() => Stream.empty),
      Stream.interruptWhen(Effect.raceAll([shareEnded, untilExpiry, untilRevoked(session)])),
    );
  });

  // Respond with the descriptor whose bytes we verified, including for video range requests.
  const verifiedMedia = Effect.fn("GuestShareService.verifiedMedia")(function* (
    path: string,
    mime: string,
  ) {
    const canonical = yield* fileSystem.realPath(path).pipe(Effect.mapError(() => unavailable));
    if (isNetworkPath(canonical)) return yield* unavailable;
    const file = yield* openMediaFile(canonical).pipe(Effect.mapError(() => unavailable));
    if (!file) return yield* unavailable;
    const header = yield* readMediaFileHeader(canonical, file, GUEST_UPLOAD_HEADER_BYTES).pipe(
      Effect.mapError(() => unavailable),
    );
    if (!isChatMedia(mime, header)) return yield* unavailable;
    return file;
  });

  const attachment = Effect.fn("GuestShareService.attachment")(function* (
    session: string,
    attachmentId: string,
  ) {
    const { thread, readOnly } = yield* authorize(session, "session");
    // Only the guest who submitted a waiting message can see its files.
    const fromShare = (readOnly ? [] : (thread.guestShare?.messages ?? []))
      .flatMap((message) => (message.status === "dismissed" ? [] : (message.attachments ?? [])))
      .find((candidate) => candidate.id === attachmentId);
    const found =
      fromShare ??
      (yield* orchestrator.getThreadRecords(thread.id, ["messages"]).pipe(
        Effect.map(({ messages }) =>
          messages
            .flatMap((message) => message.attachments ?? [])
            .find((candidate) => candidate.id === attachmentId),
        ),
        Effect.mapError(() => unavailable),
      )) ??
      // A fork shows its source's earlier messages, which stay in the source thread.
      (thread.forkedFrom === null
        ? undefined
        : yield* orchestrator.getTimelinePage(thread.id, { attachmentId, limit: 1 }).pipe(
            Effect.map(({ items }) =>
              items
                .flatMap(({ item }) => (item.type === "user_message" ? item.attachments : []))
                .find((candidate) => candidate.id === attachmentId),
            ),
            Effect.mapError(() => unavailable),
          ));
    const path =
      found === undefined ? null : resolveAttachmentPath({ attachmentsDir, attachment: found });
    if (found === undefined || path === null) return yield* unavailable;
    if (/^(audio|video)\//.test(found.mimeType)) {
      const file = yield* verifiedMedia(path, found.mimeType).pipe(Effect.option);
      if (Option.isSome(file)) return { path, attachment: found, file: file.value };
    }
    const exists = yield* fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false));
    return exists ? { path, attachment: found } : yield* unavailable;
  });

  const media = Effect.fn("GuestShareService.media")(function* (session: string, source: string) {
    const { thread, share, readOnly } = yield* authorize(session, "session");
    const sent = [...(sentMediaReplies.get(share.id)?.replies.values() ?? [])];
    if (sent.length === 0) return yield* unavailable;
    const { chatMarkdownImageSources } = yield* Effect.promise(
      () => import("@t3tools/shared/markdownPipeline"),
    );
    // Each sent reply is parsed once, on the first request that needs it.
    if (
      !repliesShowMedia(
        source,
        sent,
        (reply) => (reply.sources ??= chatMarkdownImageSources(reply.text)),
      )
    ) {
      return yield* unavailable;
    }

    let path = source;
    if (!isAbsolutePath(source)) {
      if (!readOnly || !source.startsWith("./")) return yield* unavailable;
      const root =
        thread.worktreePath ??
        (yield* projects.get(thread.projectId).pipe(
          Effect.map(Option.getOrNull),
          Effect.mapError(() => unavailable),
        ))?.workspaceRoot;
      if (!root || isNetworkPath(root)) return yield* unavailable;
      path = paths.join(root, source);
    }
    const mimeType = guestHostMediaType(path);
    // Older, interactive guest invites only granted absolute host images.
    if (!mimeType || (!readOnly && !mimeType.startsWith("image/"))) return yield* unavailable;
    const file = yield* verifiedMedia(path, mimeType);
    return { path, mimeType, file };
  });

  return GuestShareService.of({
    create,
    manageLive,
    redeem,
    check,
    submit,
    stream,
    render,
    item,
    history,
    commandOutput,
    attachment,
    media,
  });
});

export const layer = Layer.effect(GuestShareService, make);
