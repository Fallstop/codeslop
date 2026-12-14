import { useAtomValue } from "@effect/atom-react";
import {
  defaultShareDuration,
  shareDurationInput,
  type ShareDurationDraft,
} from "@t3tools/client-runtime/state/guest-share";
import type { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";
import { useGT } from "gt-react-native";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { serverEnvironment } from "../../state/server";

export function useShareDuration(environmentId: EnvironmentId, disabled: boolean) {
  const gt = useGT();
  const enabled = useAtomValue(serverEnvironment.canSetShareDurationAtom(environmentId));
  const [draft, setDraft] = useState(defaultShareDuration);
  if (!enabled) return { input: {}, field: null };
  const { input, max } = shareDurationInput(draft);
  const label = gt`Expires in`;
  const field = (
    <View className="gap-2" pointerEvents={disabled ? "none" : "auto"}>
      <Text className="text-sm font-semibold text-foreground">{label}</Text>
      <View className="flex-row items-center gap-2">
        <TextInput
          className="h-[48px] w-[80px] rounded-xl border border-input-border bg-input px-2 text-center text-base text-foreground"
          accessibilityLabel={label}
          selectTextOnFocus
          keyboardType="number-pad"
          value={draft.amount}
          editable={!disabled}
          onChangeText={(amount) => setDraft((current) => ({ ...current, amount }))}
        />
        <SegmentedControl<ShareDurationDraft["unit"]>
          size="large"
          className="flex-1"
          selected={draft.unit}
          options={[
            { value: "minutes", label: gt`Minutes` },
            { value: "hours", label: gt`Hours` },
            { value: "days", label: gt`Days` },
          ]}
          onSelect={(unit) => setDraft((current) => ({ ...current, unit }))}
        />
      </View>
      {input === null ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {gt`Enter a whole number from 1 to ${{ max }}.`}
        </Text>
      ) : null}
    </View>
  );
  return { input, field };
}
