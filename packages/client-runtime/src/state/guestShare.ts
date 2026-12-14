import {
  DEFAULT_SHARE_DURATION_MINUTES,
  managedCapabilityDenial,
  MAX_SHARE_DURATION_MINUTES,
  type ServerConfig,
} from "@t3tools/contracts";

const UNIT_MINUTES = { minutes: 1, hours: 60, days: 24 * 60 } as const;

export interface ShareDurationDraft {
  readonly amount: string;
  readonly unit: keyof typeof UNIT_MINUTES;
}

export const defaultShareDuration: ShareDurationDraft = {
  amount: String(DEFAULT_SHARE_DURATION_MINUTES / UNIT_MINUTES.days),
  unit: "days",
};

export function shareDurationInput(draft: ShareDurationDraft) {
  const max = Math.floor(MAX_SHARE_DURATION_MINUTES / UNIT_MINUTES[draft.unit]);
  const amount = /^\d+$/.test(draft.amount.trim()) ? Number(draft.amount) : 0;
  return {
    max,
    input:
      amount >= 1 && amount <= max ? { durationMinutes: amount * UNIT_MINUTES[draft.unit] } : null,
  };
}

/**
 * Whether an environment offers "Share with guest": the user may create links there, and its
 * Guest links beta is on (Settings > Labs). The server refuses links while the beta is off.
 * Guests arrive through T3 Connect, so a policy that turns Connect off hides sharing too.
 */
export function canShareWithGuest(
  permitted: boolean,
  config:
    | {
        readonly settings: Pick<ServerConfig["settings"], "guestSharingEnabled">;
        readonly managedPolicy?: ServerConfig["managedPolicy"];
      }
    | undefined,
) {
  return (
    permitted &&
    config?.settings.guestSharingEnabled === true &&
    managedCapabilityDenial(config.managedPolicy, "connect") === undefined
  );
}
