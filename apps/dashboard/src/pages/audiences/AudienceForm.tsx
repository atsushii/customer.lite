// SPDX-License-Identifier: AGPL-3.0-only
import { useRef, useState, type FormEvent } from "react";
import type { Audience, NewAudience } from "../../project/project-client";
import { useProjectClient } from "../../project/project-read";
import { useFocusAfterRender } from "../../ui/use-focus-after-render";
import { Button } from "../../ui/Button";
import { busyChangeRefusal, workspacesErrorCode } from "../../workspaces/workspaces-client";
import { useRereadAfterRefusal } from "../../workspaces/reread";

export const operations = {
  equals: "equals",
  not_equals: "does not equal",
  gt: "is greater than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  within_last: "is within the last",
  not_within_last: "is older than",
  at_least_days_ago: "is at least this many days old",
  exists: "is set",
  not_exists: "is missing",
};
type Operator = keyof typeof operations;
type Kind = "string" | "number" | "datetime" | "boolean";
type Draft = { id: number; attribute: string; type: Kind; operator: Operator; value: string };
const blank = (id: number): Draft => ({
  id,
  attribute: "",
  type: "string",
  operator: "equals",
  value: "",
});
function isRelative(operator: Operator) {
  return (
    operator === "within_last" || operator === "not_within_last" || operator === "at_least_days_ago"
  );
}
const allowed = (type: Kind): Operator[] => [
  "equals",
  "not_equals",
  ...(type === "number" || type === "datetime" ? (["gt", "gte", "lt", "lte"] as const) : []),
  ...(type === "datetime"
    ? (["within_last", "not_within_last", "at_least_days_ago"] as const)
    : []),
  "exists",
  "not_exists",
];
type Rule = Extract<NewAudience["condition"], { attribute: string }>;
function asRule(rule: Draft): Rule {
  const { attribute, operator, value, type } = rule;
  if (operator === "exists" || operator === "not_exists") return { attribute, operator };
  if (
    operator === "within_last" ||
    operator === "not_within_last" ||
    operator === "at_least_days_ago"
  )
    return { attribute, operator, value: "P" + value + "D" };
  const typed =
    type === "boolean"
      ? value === "true"
      : type === "number"
        ? Number(value)
        : type === "datetime"
          ? new Date(value).toISOString()
          : value;
  if (operator === "equals" || operator === "not_equals")
    return { attribute, operator, value: typed };
  if (typeof typed === "boolean") throw new Error("Invalid comparison");
  return { attribute, operator, value: typed };
}
export function AudienceForm({
  projectId,
  onSaved,
}: {
  projectId: string;
  onSaved: (a: Audience) => void;
}) {
  const client = useProjectClient(),
    reread = useRereadAfterRefusal();
  const [name, setName] = useState(""),
    [rules, setRules] = useState<Draft[]>([blank(0)]);
  const { control, focusAfterRender } = useFocusAfterRender();
  const next = useRef(1),
    attempt = useRef<{ fingerprint: string; key: string } | null>(null),
    busy = useRef(false);
  const [error, setError] = useState(""),
    [saving, setSaving] = useState(false);
  function change(id: number, fields: Partial<Draft>) {
    setRules((previous) =>
      previous.map((rule) => (rule.id === id ? { ...rule, ...fields } : rule)),
    );
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy.current) return;
    const values = rules.map(asRule),
      condition = values.length === 1 ? values[0]! : { all: values };
    const fingerprint = JSON.stringify([name, condition]);
    if (attempt.current?.fingerprint !== fingerprint)
      attempt.current = { key: crypto.randomUUID(), fingerprint };
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const audience = await client.createAudience(projectId, {
        name,
        condition,
        idempotencyKey: attempt.current.key,
      });
      onSaved(audience);
      setName("");
      setRules([blank(next.current++)]);
      attempt.current = null;
    } catch (e) {
      reread(e);
      setError(
        workspacesErrorCode(e) === "conflict"
          ? "An audience with this name already exists."
          : (busyChangeRefusal(e) ??
              "Could not save this audience. Check the conditions and try again."),
      );
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  return (
    <section className="section">
      <h2>New audience</h2>
      <form onSubmit={save}>
        <fieldset className="field-set stack" disabled={saving}>
          <legend className="visually-hidden">New audience</legend>
          <label className="field">
            Audience name
            <input
              className="input"
              required
              maxLength={128}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          {rules.map((r, i) => {
            const relative = isRelative(r.operator);
            return (
              <fieldset className="field-set stack-tight" key={r.id}>
                <legend>{i === 0 ? "Match customers where" : "And"}</legend>
                <label className="field">
                  Attribute
                  <input
                    ref={control("attribute:" + r.id)}
                    className="input"
                    required
                    maxLength={128}
                    value={r.attribute}
                    onChange={(e) => change(r.id, { attribute: e.target.value })}
                  />
                </label>
                <label className="field">
                  Value type
                  <select
                    className="select"
                    value={r.type}
                    onChange={(e) => {
                      const type = e.target.value as Kind;
                      change(r.id, {
                        type,
                        operator: "equals",
                        value: type === "boolean" ? "true" : "",
                      });
                    }}
                  >
                    <option value="string">Text</option>
                    <option value="number">Number</option>
                    <option value="datetime">Date and time</option>
                    <option value="boolean">True or false</option>
                  </select>
                </label>
                <label className="field">
                  Comparison
                  <select
                    className="select"
                    value={r.operator}
                    onChange={(e) => {
                      const operator = e.target.value as Operator;
                      change(
                        r.id,
                        isRelative(operator) === relative ? { operator } : { operator, value: "" },
                      );
                    }}
                  >
                    {allowed(r.type).map((o) => (
                      <option value={o} key={o}>
                        {operations[o]}
                      </option>
                    ))}
                  </select>
                </label>
                {r.operator !== "exists" &&
                  r.operator !== "not_exists" &&
                  (r.type === "boolean" ? (
                    <label className="field">
                      Value
                      <select
                        className="select"
                        value={r.value}
                        onChange={(e) => change(r.id, { value: e.target.value })}
                      >
                        <option>true</option>
                        <option>false</option>
                      </select>
                    </label>
                  ) : (
                    <label className="field">
                      {relative
                        ? "Days"
                        : r.type === "datetime"
                          ? "Value (your local time)"
                          : "Value"}
                      <input
                        className="input"
                        required={r.type !== "string"}
                        type={
                          relative || r.type === "number"
                            ? "number"
                            : r.type === "datetime"
                              ? "datetime-local"
                              : "text"
                        }
                        min={relative ? 1 : undefined}
                        max={relative ? 999 : undefined}
                        maxLength={r.type === "string" ? 10000 : undefined}
                        step={relative ? 1 : "any"}
                        value={r.value}
                        onChange={(e) => change(r.id, { value: e.target.value })}
                      />
                    </label>
                  ))}
                {rules.length > 1 && (
                  <Button
                    type="button"
                    onClick={() => {
                      const remaining = rules.filter((v) => v.id !== r.id);
                      setRules(remaining);
                      focusAfterRender(
                        "attribute:" + remaining[Math.min(i, remaining.length - 1)]!.id,
                      );
                    }}
                  >
                    Remove condition
                  </Button>
                )}
              </fieldset>
            );
          })}
          <div className="form-actions">
            {rules.length < 20 && (
              <Button
                type="button"
                onClick={() => {
                  const added = blank(next.current++);
                  setRules([...rules, added]);
                  focusAfterRender("attribute:" + added.id);
                }}
              >
                Add condition
              </Button>
            )}
            <Button type="submit" variant="primary">
              {saving ? "Saving…" : "Save audience"}
            </Button>
          </div>
        </fieldset>
        {error && <p role="alert">{error}</p>}
      </form>
    </section>
  );
}
