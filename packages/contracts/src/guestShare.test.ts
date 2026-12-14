import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { GuestRedeemRequest, ShareDurationMinutes } from "./guestShare.ts";

it("accepts only whole link durations between a minute and 30 days", () => {
  const valid = Schema.is(ShareDurationMinutes);
  for (const value of [1, 90, 7 * 24 * 60, 30 * 24 * 60]) expect(valid(value)).toBe(true);
  for (const value of [-1, 0, 1.5, 30 * 24 * 60 + 1, Infinity, "60", null]) {
    expect(valid(value)).toBe(false);
  }
});

const isRedeem = Schema.is(GuestRedeemRequest);

describe("GuestRedeemRequest", () => {
  it("accepts a one-line name and rejects names that break the attribution line", () => {
    expect(isRedeem({ credential: "invite", name: "Maya Chen" })).toBe(true);
    for (const name of [
      "Maya\nowner",
      "Maya owner",
      "Maya owner",
      "Maya\u0007",
      "Theo\u202E (owner)",
      "Theo\u2066x",
    ]) {
      expect(isRedeem({ credential: "invite", name })).toBe(false);
    }
  });
});
