// SPDX-License-Identifier: AGPL-3.0-only
import { Button } from "../../../ui/Button";
import { AuthorText } from "../../AuthorText";
import {
  isObject,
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

type IfElse = StepOf<"if_else">;
type Predicate = IfElse["conditions"][number];
type Value = NonNullable<Predicate["value"]>;
type Operator = Predicate["operator"];

const OPERATORS: Record<Operator, string> = {
  equals: "equals",
  not_equals: "does not equal",
  exists: "has a value",
  not_exists: "has no value",
};
const OPERATOR_OPTIONS = (Object.keys(OPERATORS) as Operator[]).map((value) => ({
  value,
  label: OPERATORS[value],
}));
const MATCH_OPTIONS = [
  { value: "all", label: "All conditions" },
  { value: "any", label: "Any condition" },
] as const;
const VALUE_OPTIONS = [
  { value: "string", label: "Text" },
  { value: "number", label: "Number" },
  { value: "boolean", label: "True or false" },
] as const;

function usesValue(operator: Operator) {
  return operator === "equals" || operator === "not_equals";
}

function defaultPredicate(): Predicate {
  return { source: "attribute", attribute: "", operator: "exists" };
}

function isPredicate(value: unknown): value is Predicate {
  return (
    isObject(value) &&
    value.source === "attribute" &&
    typeof value.attribute === "string" &&
    typeof value.operator === "string" &&
    Object.hasOwn(OPERATORS, value.operator) &&
    (value.value === undefined || isScalar(value.value))
  );
}

function Comparison({ condition }: { condition: Predicate }) {
  return (
    <>
      <AuthorText mono>{condition.attribute || "attribute"}</AuthorText>{" "}
      {OPERATORS[condition.operator]}
      {usesValue(condition.operator) && condition.value !== undefined ? (
        <>
          {" "}
          <AuthorText mono>{JSON.stringify(condition.value)}</AuthorText>
        </>
      ) : null}
    </>
  );
}

function Summary({ step }: { step: IfElse }) {
  return step.conditions.length === 1 ? (
    <>
      If <Comparison condition={step.conditions[0]!} />
    </>
  ) : (
    <>
      If {step.match} of {step.conditions.length} conditions match
    </>
  );
}

function Conditions({ step }: { step: IfElse }) {
  return (
    <ul className="condition-branches">
      {step.conditions.map((condition, index) => (
        <li key={index}>
          <Comparison condition={condition} />
        </li>
      ))}
    </ul>
  );
}

function ValueField({
  value,
  onChange,
  issues,
}: {
  value: Value;
  onChange: (value: Value) => void;
  issues: Issue[];
}) {
  const kind = typeof value as "string" | "number" | "boolean";
  return (
    <div className="step-fields-inline">
      <SelectField
        label="Value type"
        value={kind}
        options={VALUE_OPTIONS}
        issues={[]}
        onChange={(next) => onChange(next === "number" ? 0 : next === "boolean" ? false : "")}
      />
      {typeof value === "number" ? (
        <NumberField label="Value" value={value} onChange={onChange} issues={issues} />
      ) : typeof value === "boolean" ? (
        <SelectField
          label="Value"
          value={value ? "true" : "false"}
          options={[
            { value: "true", label: "True" },
            { value: "false", label: "False" },
          ]}
          onChange={(next) => onChange(next === "true")}
          issues={issues}
        />
      ) : (
        <TextField label="Value" value={value} onChange={onChange} issues={issues} mono />
      )}
    </div>
  );
}

function IfElseContent({ step, mode, onChange, issues, live }: StepProps<IfElse>) {
  return (
    <div className="step-content">
      <p className="step-summary">
        <Summary step={step} />
      </p>
      {mode === "view" && step.conditions.length > 1 && <Conditions step={step} />}
      {live && !sameDefinition(live.step, step) && (
        <InLive version={live.version}>
          <Summary step={live.step} />
          {live.step.conditions.length > 1 && <Conditions step={live.step} />}
        </InLive>
      )}
      {mode === "edit" ? (
        <div className="step-fields">
          <SelectField
            label="Match"
            value={step.match}
            options={MATCH_OPTIONS}
            issues={issuesOf(issues, "match")}
            onChange={(match) => onChange?.({ ...step, match })}
          />
          <IssueList
            issues={issuesOf(issues, "conditions").filter(({ path }) => path === "conditions")}
          />
          {step.conditions.map((condition, index) => {
            const path = `conditions.${index}`;
            const change = (next: Predicate) =>
              onChange?.({
                ...step,
                conditions: step.conditions.map((item, i) => (i === index ? next : item)),
              });
            return (
              <fieldset key={index} className="step-fields">
                <legend>Condition {index + 1}</legend>
                <TextField
                  label="Attribute"
                  value={condition.attribute}
                  onChange={(attribute) => change({ ...condition, attribute })}
                  issues={issuesOf(issues, `${path}.attribute`)}
                  mono
                />
                <SelectField
                  label="Check"
                  value={condition.operator}
                  options={OPERATOR_OPTIONS}
                  issues={issuesOf(issues, `${path}.operator`)}
                  onChange={(operator) => {
                    const { value, ...rest } = condition;
                    change(
                      usesValue(operator)
                        ? { ...rest, operator, value: value ?? "" }
                        : { ...rest, operator },
                    );
                  }}
                />
                {usesValue(condition.operator) && (
                  <ValueField
                    value={condition.value ?? ""}
                    onChange={(value) => change({ ...condition, value })}
                    issues={issuesOf(issues, `${path}.value`)}
                  />
                )}
                {step.conditions.length > 1 && (
                  <Button
                    aria-label={`Remove condition ${index + 1}`}
                    onClick={() =>
                      onChange?.({
                        ...step,
                        conditions: step.conditions.filter((_, i) => i !== index),
                      })
                    }
                  >
                    Remove condition
                  </Button>
                )}
              </fieldset>
            );
          })}
          <Button
            onClick={() =>
              onChange?.({
                ...step,
                conditions: [...step.conditions, defaultPredicate()],
              })
            }
          >
            Add condition
          </Button>
        </div>
      ) : (
        <IssueList issues={issues ?? []} />
      )}
    </div>
  );
}

export const ifElseNode: StepNode<IfElse> = {
  type: "if_else",
  label: "If/Else",
  about: "Sends the run down Yes or No according to customer attributes.",
  fields: ["id", "type", "match", "conditions"],
  read: (step) =>
    (step.match === "all" || step.match === "any") &&
    Array.isArray(step.conditions) &&
    step.conditions.length > 0 &&
    step.conditions.every(isPredicate)
      ? (step as IfElse)
      : null,
  create: (id) => ({ id, type: "if_else", match: "all", conditions: [defaultPredicate()] }),
  inWords: () => "an If/Else branch",
  unreadableInWords: "an If/Else branch this dashboard cannot read",
  Summary,
  Content: IfElseContent,
};
