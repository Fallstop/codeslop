import { useAtomValue } from "@effect/atom-react";
import {
  defaultShareDuration,
  shareDurationInput,
} from "@t3tools/client-runtime/state/guest-share";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Clock3Icon } from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "~/state/server";
import { DurationFields } from "../DurationFields";

export function useShareDuration(environmentId: EnvironmentId, disabled: boolean) {
  const gt = useGT();
  const enabled = useAtomValue(serverEnvironment.canSetShareDurationAtom(environmentId));
  const [draft, setDraft] = useState(defaultShareDuration);
  if (!enabled) return { input: {}, field: null };
  const { input, max } = shareDurationInput(draft);
  const label = gt`Expires in`;
  const field = (
    <div role="group" aria-label={label} className="space-y-1">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-foreground">
        <span className="flex items-center gap-2">
          <Clock3Icon className="size-4 text-muted-foreground" aria-hidden />
          {label}
        </span>
        <DurationFields
          amount={draft.amount === "" ? null : Number(draft.amount)}
          unit={draft.unit}
          maxAmount={max}
          disabled={disabled}
          allowOutOfRange
          invalid={input === null}
          onAmountChange={(value) =>
            setDraft((current) => ({ ...current, amount: value?.toString() ?? "" }))
          }
          onUnitChange={(unit) => setDraft((current) => ({ ...current, unit }))}
        />
      </div>
      {input === null ? (
        <p role="alert" className="text-xs text-destructive">
          {gt`Enter a whole number from 1 to ${{ max }}.`}
        </p>
      ) : null}
    </div>
  );
  return { input, field };
}
