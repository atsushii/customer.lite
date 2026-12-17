// SPDX-License-Identifier: AGPL-3.0-only
import { AuthorText } from "../../AuthorText";
import {
  isScalar,
  issuesOf,
  sameDefinition,
  type Issue,
  type StepOf,
  type StepProps,
} from "../../definition";
import { IssueList, NumberField, SelectField, TextField } from "../../fields";
import { InLive } from "../../InLive";
import type { StepNode } from "../contract";

type Condition = StepOf<"condition">;
type Operator = Condition["operator"];
type ConditionValue = NonNullable<Condition["value"]>;

/** Each condition operator in the dashboard's words; its keys are the operators the engine knows. */
const OPERATOR_WORDS: Record<Operator, string> = {
  equals: "equals",
  not_equals: "does not equal",
  exists: "has a value",
  not_exists: "has no value",
};

/** Whether a condition with this operator compares with a value: equals and does-not-equal. */
export const needsValue = (operator: Operator) =>
  operator === "equals" || operator === "not_equals";

type ValueKind = "string" | "number" | "boolean";

const VALUE_KINDS: readonly { value: ValueKind; label: string }[] = [
  { value: "string", label: "Text" },
  { value: "number", label: "Number" },
  { value: "boolean", label: "True or false" },
];

/** The value as the other kind: text and numbers carry over where they can. */
function valueAs(kind: ValueKind, value: ConditionValue | undefined): ConditionValue {
  switch (kind) {
    case "string":
      return value === undefined ? "" : String(value);
    case "number":
      return typeof value === "number" ? value : Number(value === "" ? Number.NaN : value);
    case "boolean":
      return value === true || value === "true";
  }
}

/** A value as the author wrote it: text in quotes, so `"3"` and `3` read differently. */
function formatValue(value: ConditionValue): string {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

/**
 * The two ways on from a condition, as the engine runs it (core/src/engine/run.ts): met, the
 * run goes on to the next step; not met, the run exits.
 */
const CONDITION_BRANCHES = {
  met: "Met: the run continues",
  notMet: "Not met: the run exits",
} as const;

/** Whether two conditions check the same: the same attribute, operator and value. */
function sameCheck(a: Condition, b: Condition): boolean {
  return (
    a.attribute === b.attribute && a.operator === b.operator && sameDefinition(a.value, b.value)
  );
}

function ConditionSummary({ step }: { step: Condition }) {
  return (
    <>
      If <ConditionCheck step={step} />
    </>
  );
}

/** What a condition checks, in the dashboard's words: `plan` equals `"pro"`. */
export function ConditionCheck({ step }: { step: Condition }) {
  return (
    <>
      <AuthorText mono>{step.attribute}</AuthorText> {OPERATOR_WORDS[step.operator]}
      {step.value !== undefined && needsValue(step.operator) ? (
        <>
          {" "}
          <AuthorText mono>{formatValue(step.value)}</AuthorText>
        </>
      ) : null}
    </>
  );
}

/**
 * The engine's check (core/src/engine/run.ts): equals and does-not-equal compare
 * exactly, so text "3" is not the number 3; "has a value" means present and not null.
 * Met, the run goes on to the next step; not met, the run exits.
 */
export function ConditionStep({ step, mode, onChange, issues, live }: StepProps<Condition>) {
  const emit = (next: Condition) => onChange?.(next);
  const setOperator = (operator: Operator) => {
    const { value, ...rest } = step;
    emit(needsValue(operator) ? { ...rest, operator, value: value ?? "" } : { ...rest, operator });
  };
  const value = step.value;
  const kind: ValueKind = value === undefined ? "string" : (typeof value as ValueKind);
  return (
    <div className="step-content">
      <p className="step-summary">
        <ConditionSummary step={step} />
      </p>
      {live === undefined || sameCheck(live.step, step) ? null : (
        <InLive version={live.version}>
          <ConditionSummary step={live.step} />
          {live.step.value !== undefined && !needsValue(live.step.operator) ? (
            <>
              , with the value <AuthorText mono>{formatValue(live.step.value)}</AuthorText>, which
              it does not take
            </>
          ) : null}
        </InLive>
      )}
      {value !== undefined && !needsValue(step.operator) ? (
        <p className="field-hint">
          It also has the value <AuthorText mono>{formatValue(value)}</AuthorText>, which this check
          does not take.
        </p>
      ) : null}
      <ul className="condition-branches">
        <li>{CONDITION_BRANCHES.met}.</li>
        <li className="condition-exit">{CONDITION_BRANCHES.notMet}.</li>
      </ul>
      {mode === "edit" ? (
        <div className="step-fields">
          <TextField
            label="Attribute"
            mono
            value={step.attribute}
            issues={issuesOf(issues, "attribute")}
            onChange={(attribute) => emit({ ...step, attribute })}
          />
          <SelectField
            label="Check"
            value={step.operator}
            issues={issuesOf(issues, "operator")}
            options={(Object.keys(OPERATOR_WORDS) as Operator[]).map((operator) => ({
              value: operator,
              label: OPERATOR_WORDS[operator],
            }))}
            onChange={setOperator}
          />
          {needsValue(step.operator) ? (
            <div className="step-fields-inline">
              <SelectField
                label="Value type"
                value={kind}
                issues={[]}
                options={VALUE_KINDS}
                onChange={(next) => emit({ ...step, value: valueAs(next, value) })}
              />
              <ConditionValueField
                kind={kind}
                value={value ?? ""}
                issues={issuesOf(issues, "value")}
                onChange={(next) => emit({ ...step, value: next })}
              />
            </div>
          ) : (
            <IssueList issues={issuesOf(issues, "value")} />
          )}
        </div>
      ) : (
        <IssueList
          issues={["attribute", "operator", "value"].flatMap((field) => issuesOf(issues, field))}
        />
      )}
    </div>
  );
}

function ConditionValueField({
  kind,
  value,
  issues,
  onChange,
}: {
  kind: ValueKind;
  value: ConditionValue;
  issues: readonly Issue[];
  onChange: (value: ConditionValue) => void;
}) {
  switch (kind) {
    case "number":
      return (
        <NumberField label="Value" value={value as number} issues={issues} onChange={onChange} />
      );
    case "boolean":
      return (
        <SelectField
          label="Value"
          value={String(value) as "true" | "false"}
          issues={issues}
          options={[
            { value: "true", label: "true" },
            { value: "false", label: "false" },
          ]}
          onChange={(next) => onChange(next === "true")}
        />
      );
    case "string":
      return (
        <TextField label="Value" mono value={value as string} issues={issues} onChange={onChange} />
      );
  }
}

export const conditionNode: StepNode<Condition> = {
  type: "condition",
  label: "Condition",
  about: "Goes on only if an attribute matches. Otherwise the run exits.",
  fields: ["id", "type", "attribute", "operator", "value"],
  split: {
    continues: { label: "Met", words: CONDITION_BRANCHES.met },
    ends: { label: "Not met", words: CONDITION_BRANCHES.notMet },
  },
  read: (step) =>
    typeof step.attribute === "string" &&
    typeof step.operator === "string" &&
    Object.hasOwn(OPERATOR_WORDS, step.operator) &&
    (step.value === undefined || isScalar(step.value))
      ? (step as Condition)
      : null,
  create: (id) => ({ id, type: "condition", attribute: "", operator: "exists" }),
  inWords: () => "a condition",
  unreadableInWords: "a Condition step this dashboard cannot read",
  Summary: ConditionSummary,
  Content: ConditionStep,
};
