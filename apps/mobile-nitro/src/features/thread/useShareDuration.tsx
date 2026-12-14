import { useAtomValue } from "@effect/atom-react";
import {
  defaultShareDuration,
  shareDurationInput,
  type ShareDurationDraft,
} from "@t3tools/client-runtime/state/guest-share";
import type { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { serverEnvironment } from "../../state/server.ts";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";

export function useShareDuration(environmentId: EnvironmentId, disabled: boolean) {
  const m = useMessages();
  const theme = useTheme();
  const enabled = useAtomValue(serverEnvironment.canSetShareDurationAtom(environmentId));
  const [draft, setDraft] = useState(defaultShareDuration);
  if (!enabled) return { input: {}, field: null };
  const { input, max } = shareDurationInput(draft);
  const field = (
    <View layout={{ gap: 8 }} isUserInteractionEnabled={!disabled}>
      <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
        {m(msg("Expires in"))}
      </Text>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View
          layout={{ width: 88, paddingHorizontal: 8, borderWidth: 1 }}
          style={{
            background: theme.inputBackground,
            borderColor: theme.inputBorder,
            cornerRadius: 12,
          }}
        >
          <TextInput
            placeholder={m(msg("Duration"))}
            defaultValue={draft.amount}
            layout={{ height: 48 }}
            onTextChanged={({ text: amount }) => setDraft((current) => ({ ...current, amount }))}
          />
        </View>
        <SegmentedControl<ShareDurationDraft["unit"]>
          height={48}
          flex={1}
          selected={draft.unit}
          options={[
            { value: "minutes", label: m(msg("Minutes")) },
            { value: "hours", label: m(msg("Hours")) },
            { value: "days", label: m(msg("Days")) },
          ]}
          onSelect={(unit) => setDraft((current) => ({ ...current, unit }))}
        />
      </View>
      {input === null ? (
        <Text fontSize={14} color={theme.danger} numberOfLines={0}>
          {m(msg`Enter a whole number from 1 to ${{ max }}.`)}
        </Text>
      ) : null}
    </View>
  );
  return { input, field };
}
