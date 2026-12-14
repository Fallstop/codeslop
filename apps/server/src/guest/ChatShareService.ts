import {
  CHAT_SHARE_ROUTE,
  ChatShareError,
  type ChatShareInput,
  type ChatShareState,
  DEFAULT_SHARE_DURATION_MINUTES,
  IsoDateTime,
  ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as PayloadSigner from "../auth/PayloadSigner.ts";
import { CloudManagedEndpointRuntime } from "../cloud/ManagedEndpointRuntime.ts";
import { ServerConfig } from "../config.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { ChatExportService } from "./ChatExportService.ts";

const Header = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  threadId: ThreadId,
  host: Schema.String,
  expiresAt: IsoDateTime,
  digest: Schema.String,
});
const encodeHeader = Schema.encodeEffect(Schema.fromJsonString(Header));
const decodeHeader = Schema.decodeUnknownEffect(Schema.fromJsonString(Header));
const unavailable = new ChatShareError({ reason: "unavailable" });
const changed = new ChatShareError({ reason: "changed" });
const storage = new ChatShareError({ reason: "storage" });

const make = Effect.gen(function* () {
  const threadManagement = yield* ThreadManagementService;
  const exporter = yield* ChatExportService;
  const settings = yield* ServerSettingsService;
  const endpoint = yield* CloudManagedEndpointRuntime;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.join((yield* ServerConfig).stateDir, "shared-chats");
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const signer = yield* PayloadSigner.make("chat-snapshot-signing-key");
  const lock = yield* Semaphore.make(1);
  const encoder = new TextEncoder();
  const filename = (key: string) => path.join(dir, `${key}.snapshot`);
  const keyFor = (threadId: ThreadId) => digest.digestHex(Digest.sha256, encoder.encode(threadId));
  const linkHost = Effect.gen(function* () {
    const enabled = yield* settings.getSettings.pipe(
      Effect.map((current) => current.guestSharingEnabled),
      Effect.orElseSucceed(() => false),
    );
    if (!enabled) return { availability: "disabled", host: null } as const;
    const host = (yield* endpoint.inspectConnector)?.hostname;
    return host
      ? ({ availability: "available", host } as const)
      : ({ availability: "offline", host: null } as const);
  });

  // One atomic file per thread. A status check only reads the first line, even for large videos.
  const header = Effect.fn("ChatShareService.header")(
    function* (key: string) {
      const file = filename(key);
      if (!(yield* fs.exists(file))) return null;
      const first = yield* fs.open(file, { flag: "r" }).pipe(
        Effect.flatMap((handle) => handle.readAlloc(8192)),
        Effect.scoped,
      );
      if (Option.isNone(first)) return yield* storage;
      const line = new TextDecoder().decode(first.value).split("\n", 1)[0];
      const record = yield* decodeHeader(line);
      if (Date.parse(record.expiresAt) <= (yield* Clock.currentTimeMillis)) {
        yield* fs.remove(file, { force: true });
        return null;
      }
      return record;
    },
    Effect.mapError(() => storage),
  );

  const active = Effect.fn("ChatShareService.active")(function* (threadId: ThreadId) {
    const shell = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(Effect.mapError(() => unavailable));
    return shell !== null && shell.archivedAt === null && shell.deletedAt === null;
  });

  const manage = Effect.fn("ChatShareService.manage")(function* ({
    threadId,
    action,
  }: ChatShareInput) {
    const key = yield* keyFor(threadId);
    const { availability, host } = yield* linkHost;
    let record = yield* header(key);
    if (action._tag === "revoke") {
      if (record && record.id !== action.id) return yield* changed;
      if (record)
        yield* fs.remove(filename(key), { force: true }).pipe(Effect.mapError(() => storage));
      record = null;
    }
    if (action._tag === "publish") {
      if (!host || !(yield* active(threadId))) return yield* unavailable;
      if (action.replaces !== (record?.id ?? null)) return yield* changed;
      const preview = yield* exporter
        .preview(threadId, {
          format: "html",
          includeMedia: action.includeMedia,
          includeSubagents: action.includeSubagents,
        })
        .pipe(Effect.mapError(() => unavailable));
      if (!preview || preview.body._tag !== "html" || !preview.messageCount)
        return yield* unavailable;
      if (preview.body.digest !== action.digest) return yield* changed;
      const id = yield* random.uuidV4().pipe(Effect.mapError(() => storage));
      record = {
        id,
        host,
        threadId,
        digest: action.digest,
        expiresAt: DateTime.formatIso(
          DateTime.add(yield* DateTime.now, {
            minutes: action.durationMinutes ?? DEFAULT_SHARE_DURATION_MINUTES,
          }),
        ),
      };
      const temp = path.join(dir, `${key}.tmp`);
      yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 }).pipe(
        Effect.andThen(
          fs.writeFileString(
            temp,
            `${yield* encodeHeader(record).pipe(Effect.mapError(() => storage))}\n${preview.body.html}`,
            {
              mode: 0o600,
            },
          ),
        ),
        Effect.andThen(fs.rename(temp, filename(key))),
        Effect.ensuring(fs.remove(temp, { force: true }).pipe(Effect.ignore)),
        Effect.mapError(() => storage),
      );
    }
    if (record === null) return { availability, current: null } satisfies ChatShareState;
    const { id, expiresAt, digest: checksum } = record;
    const payload = `${key}.${id}`;
    const signature = yield* signer.sign(payload).pipe(Effect.mapError(() => storage));
    const url =
      host === record.host && (yield* active(threadId))
        ? `https://${host}${CHAT_SHARE_ROUTE}#${payload}.${signature}`
        : null;
    return {
      availability,
      current: { id, expiresAt, digest: checksum, url },
    } satisfies ChatShareState;
  }, lock.withPermits(1));

  // A snapshot credential cannot be exchanged for a guest session or scoped environment access.
  const read = Effect.fn("ChatShareService.read")(function* (credential: string) {
    const match = /^([a-f0-9]{64})\.([a-f0-9-]{36})\.([a-zA-Z0-9_-]{43})$/.exec(credential);
    if (!match) return yield* unavailable;
    const [, key, id, signature] = match;
    if (!(yield* signer.verify(`${key}.${id}`, signature!).pipe(Effect.orElseSucceed(() => false))))
      return yield* unavailable;
    const record = yield* header(key!);
    if (
      !record ||
      record.id !== id ||
      record.host !== (yield* linkHost).host ||
      !(yield* active(record.threadId))
    )
      return yield* unavailable;
    const bytes = yield* fs.readFile(filename(key!)).pipe(Effect.mapError(() => unavailable));
    const html = bytes.subarray(bytes.indexOf(10) + 1);
    if ((yield* digest.digestHex(Digest.sha256, html)) !== record.digest) return yield* unavailable;
    return html;
  }, lock.withPermits(1));

  const sweep = Effect.gen(function* () {
    if (!(yield* fs.exists(dir))) return;
    for (const name of yield* fs.readDirectory(dir)) {
      const match = /^([a-f0-9]{64})\.(snapshot|tmp)$/.exec(name);
      if (!match) continue;
      if (match[2] === "snapshot") {
        // The header carries the individual deadline and removes expired snapshots.
        yield* header(match[1]!).pipe(Effect.ignore);
      } else {
        // The sweep holds the same lock as publish, so a temporary file was left by a crash.
        yield* fs.remove(path.join(dir, name), { force: true }).pipe(Effect.ignore);
      }
    }
  }).pipe(lock.withPermits(1), Effect.ignore);
  yield* sweep.pipe(Effect.repeat(Schedule.spaced("1 hour")), Effect.forkScoped);
  return { manage, read };
});

export class ChatShareService extends Context.Service<
  ChatShareService,
  Effect.Success<typeof make>
>()("t3/guest/ChatShareService") {}
export const layer = Layer.effect(ChatShareService, make);

export const layerDisabled = Layer.succeed(ChatShareService, {
  manage: Effect.fn("ChatShareService.manage")(() =>
    Effect.succeed({ availability: "disabled" as const, current: null }),
  ),
  read: Effect.fn("ChatShareService.read")(() => Effect.fail(unavailable)),
});
