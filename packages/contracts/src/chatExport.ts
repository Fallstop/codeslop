import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, ThreadId } from "./baseSchemas.ts";
import { ShareDurationMinutes } from "./guestShare.ts";

export const ChatExportFormat = Schema.Literals(["prompts", "markdown", "html"]);
export type ChatExportFormat = typeof ChatExportFormat.Type;

export const ChatExportOptions = Schema.Struct({
  format: ChatExportFormat,
  includeSubagents: Schema.Boolean,
  includeMedia: Schema.Boolean,
});
export type ChatExportOptions = typeof ChatExportOptions.Type;

export const ChatExportPreview = Schema.Struct({
  title: Schema.String,
  messageCount: NonNegativeInt,
  subagentCount: NonNegativeInt,
  mediaCount: NonNegativeInt,
  omittedMediaCount: NonNegativeInt,
  body: Schema.Union([
    Schema.TaggedStruct("prompts", {
      prompts: Schema.Array(Schema.Struct({ position: NonNegativeInt, text: Schema.String })),
    }),
    Schema.TaggedStruct("markdown", { text: Schema.String }),
    Schema.TaggedStruct("html", { html: Schema.String, digest: Schema.String }),
  ]),
});
export type ChatExportPreview = typeof ChatExportPreview.Type;

const ShareId = Schema.String.check(Schema.isUUID());
export const ChatShareInput = Schema.Struct({
  threadId: ThreadId,
  action: Schema.Union([
    Schema.TaggedStruct("status", {}),
    Schema.TaggedStruct("publish", {
      digest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
      includeSubagents: Schema.Boolean,
      includeMedia: Schema.Boolean,
      replaces: Schema.NullOr(ShareId),
      durationMinutes: Schema.optionalKey(ShareDurationMinutes),
    }),
    Schema.TaggedStruct("revoke", { id: ShareId }),
  ]),
});
export type ChatShareInput = typeof ChatShareInput.Type;

export const ChatShareState = Schema.Struct({
  availability: Schema.Literals(["disabled", "offline", "available"]),
  current: Schema.NullOr(
    Schema.Struct({
      id: ShareId,
      expiresAt: IsoDateTime,
      url: Schema.NullOr(Schema.String),
      digest: Schema.String,
    }),
  ),
});
export type ChatShareState = typeof ChatShareState.Type;

export class ChatShareError extends Schema.TaggedError<ChatShareError>()("ChatShareError", {
  reason: Schema.Literals(["unavailable", "changed", "storage"]),
}) {
  override get message(): string {
    switch (this.reason) {
      case "changed":
        return "The chat or its link changed. Review a fresh preview before sharing.";
      case "unavailable":
        return "This chat is unavailable for sharing.";
      case "storage":
        return "The server could not save or read this shared chat.";
    }
  }
}

export const CHAT_SHARE_ROUTE = "/api/guest/shared-chat";
