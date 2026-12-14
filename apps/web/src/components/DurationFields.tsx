import { msg, useGT, useMessages, plural, type Msg } from "gt-react";

import { commitNumberFieldOnEnter } from "./settings/commitNumberFieldOnEnter";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "./ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";

type DurationUnit = "minutes" | "hours" | "days";
const UNIT_LABELS: Record<DurationUnit, (values: { count: number }) => string | Msg> = {
  minutes: ({ count }: { count: number }) =>
    msg`${plural({ count }, { one: "minute", other: "minutes" })}`,
  hours: ({ count }: { count: number }) =>
    msg`${plural({ count }, { one: "hour", other: "hours" })}`,
  days: ({ count }: { count: number }) =>
    msg({
      context: "after In, as in: In 2 days",
    })`${plural({ count }, { one: "day", other: "days" })}`,
};

export function DurationFields(props: {
  amount: number | null;
  unit: DurationUnit;
  maxAmount: number;
  disabled?: boolean;
  allowOutOfRange?: boolean;
  invalid?: boolean;
  onAmountChange: (value: number | null) => void;
  onAmountCommitted?: (value: number | null) => void;
  onUnitChange: (unit: DurationUnit) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const count = props.amount ?? 0;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <NumberField
        size="sm"
        className="w-32"
        disabled={props.disabled === true}
        min={1}
        max={props.maxAmount}
        allowOutOfRange={props.allowOutOfRange}
        step={1}
        value={props.amount}
        onValueChange={props.onAmountChange}
        onValueCommitted={props.onAmountCommitted}
      >
        <NumberFieldGroup>
          <NumberFieldDecrement aria-label={gt`Decrease`} />
          <NumberFieldInput
            aria-label={gt`Amount`}
            aria-invalid={props.invalid}
            onKeyDown={commitNumberFieldOnEnter}
          />
          <NumberFieldIncrement aria-label={gt`Increase`} />
        </NumberFieldGroup>
      </NumberField>
      <Select
        disabled={props.disabled === true}
        value={props.unit}
        items={Object.fromEntries(
          (Object.keys(UNIT_LABELS) as DurationUnit[]).map((value) => [
            value,
            m(UNIT_LABELS[value]({ count })),
          ]),
        )}
        onValueChange={(value) => {
          if (value === "minutes" || value === "hours" || value === "days") {
            props.onUnitChange(value);
          }
        }}
      >
        <SelectTrigger
          size="sm"
          className="w-28"
          aria-label={gt({ context: "unit of time" })`Unit`}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectPopup>
          {(Object.keys(UNIT_LABELS) as DurationUnit[]).map((value) => (
            <SelectItem hideIndicator key={value} value={value}>
              {m(UNIT_LABELS[value]({ count }))}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}
