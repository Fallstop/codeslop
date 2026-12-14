import { describe, expect, it } from "vite-plus/test";

import { canShareWithGuest, defaultShareDuration, shareDurationInput } from "./guestShare.ts";

it("converts the selected unit without clamping an invalid link duration", () => {
  expect(shareDurationInput(defaultShareDuration).input).toEqual({ durationMinutes: 7 * 24 * 60 });
  expect(shareDurationInput({ amount: "31", unit: "days" })).toEqual({ max: 30, input: null });
  expect(shareDurationInput({ amount: "31", unit: "hours" }).input).toEqual({
    durationMinutes: 31 * 60,
  });
  for (const amount of ["", "0", "0.5", "-1", "1e3", "43201"]) {
    expect(shareDurationInput({ amount, unit: "minutes" }).input).toBeNull();
  }
});

describe("canShareWithGuest", () => {
  it("requires permission and the beta, and respects the environment's Connect policy", () => {
    const enabled = { settings: { guestSharingEnabled: true } };
    expect(canShareWithGuest(true, enabled)).toBe(true);
    expect(canShareWithGuest(false, enabled)).toBe(false);
    expect(canShareWithGuest(true, undefined)).toBe(false);
    expect(canShareWithGuest(true, { settings: { guestSharingEnabled: false } })).toBe(false);
    expect(
      canShareWithGuest(true, {
        ...enabled,
        managedPolicy: {
          organization: "Example",
          lockedSettings: [],
          limits: { connect: false },
        },
      }),
    ).toBe(false);
    expect(
      canShareWithGuest(true, {
        ...enabled,
        managedPolicy: { organization: "Example", lockedSettings: [] },
      }),
    ).toBe(true);
  });
});
