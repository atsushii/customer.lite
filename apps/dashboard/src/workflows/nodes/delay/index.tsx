// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from "react";
import { issuesOf, type StepOf, type StepProps } from "../../definition";
import { IssueList, NumberField, sameNumber, SelectField } from "../../fields";
import { InLive } from "../../InLive";
import type { StepNode } from "../contract";

type Delay = StepOf<"delay">;

const DELAY_UNITS = [
  { seconds: 86_400, one: "day", many: "days", label: "Days" },
  { seconds: 3_600, one: "hour", many: "hours", label: "Hours" },
  { seconds: 60, one: "minute", many: "minutes", label: "Minutes" },
  { seconds: 1, one: "second", many: "seconds", label: "Seconds" },
] as const;

/** The largest unit that divides `seconds` evenly. */
function delayUnit(seconds: number): (typeof DELAY_UNITS)[number] {
  return DELAY_UNITS.find((unit) => seconds % unit.seconds === 0) ?? DELAY_UNITS[3];
}

const NUMBER = new Intl.NumberFormat("en");

/** How long a wait of `seconds` is, in its largest whole unit: "3 days". */
export function delayLength(seconds: number): string {
  const unit = delayUnit(seconds);
  const amount = seconds / unit.seconds;
  return `${NUMBER.format(amount)} ${amount === 1 ? unit.one : unit.many}`;
}

function describeDelay(seconds: number): string {
  return `Wait ${delayLength(seconds)}`;
}

function DelaySummary({ step }: { step: Delay }) {
  return Number.isFinite(step.seconds) ? describeDelay(step.seconds) : "Wait";
}

export function DelayStep({ step, mode, onChange, issues, live }: StepProps<Delay>) {
  // The unit chosen, and the wait it was chosen with. A wait that changed elsewhere, not through
  // this form, gets the unit that suits it again.
  const [unit, setUnit] = useState<{ seconds: number; forWait: number }>(() => ({
    seconds: delayUnit(step.seconds).seconds,
    forWait: step.seconds,
  }));
  if (!sameNumber(unit.forWait, step.seconds)) {
    setUnit({ seconds: delayUnit(step.seconds).seconds, forWait: step.seconds });
  }
  const unitSeconds = unit.seconds;
  const emit = (amount: number, nextUnit: number) => {
    // `+ 0` turns -0 into 0.
    const seconds = Math.round(amount * nextUnit) + 0;
    setUnit({ seconds: nextUnit, forWait: seconds });
    onChange?.({ ...step, seconds });
  };
  return (
    <div className="step-content">
      <p className="step-summary">
        <DelaySummary step={step} />
      </p>
      {live === undefined || sameNumber(live.step.seconds, step.seconds) ? null : (
        <InLive version={live.version}>
          <DelaySummary step={live.step} />
        </InLive>
      )}
      {mode === "edit" ? (
        <div className="step-fields step-fields-inline">
          <NumberField
            label="Wait"
            value={step.seconds / unitSeconds}
            issues={issuesOf(issues, "seconds")}
            onChange={(amount) => emit(amount, unitSeconds)}
          />
          <SelectField
            label="Unit"
            value={String(unitSeconds)}
            issues={[]}
            options={DELAY_UNITS.map((unit) => ({
              value: String(unit.seconds),
              label: unit.label,
            }))}
            onChange={(value) => emit(step.seconds / unitSeconds, Number(value))}
          />
        </div>
      ) : (
        <IssueList issues={issuesOf(issues, "seconds")} />
      )}
    </div>
  );
}

export const delayNode: StepNode<Delay> = {
  type: "delay",
  waits: true,
  label: "Delay",
  about: "Waits before the next step.",
  fields: ["id", "type", "seconds"],
  read: (step) => (typeof step.seconds === "number" ? (step as Delay) : null),
  create: (id) => ({ id, type: "delay", seconds: 86_400 }),
  inWords: (step) => `a wait of ${delayLength(step.seconds)}`,
  unreadableInWords: "a Delay step this dashboard cannot read",
  Summary: DelaySummary,
  Content: DelayStep,
};
