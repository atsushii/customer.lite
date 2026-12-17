// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useState, type ReactNode } from "react";
import type { Issue } from "./definition";

// The form fields of the step editors: a visible label, the control, and the
// server's issues about it underneath, tied to the control by aria-describedby.

/** Issues shown under a control or at the top of a step. */
export function IssueList({ issues, id }: { issues: readonly Issue[]; id?: string }) {
  if (issues.length === 0) return null;
  return (
    <ul className="field-issues" id={id}>
      {issues.map((issue, index) => (
        <li key={`${index} ${issue.path}`}>{issue.message}</li>
      ))}
    </ul>
  );
}

interface FieldFrame {
  label: string;
  issues: readonly Issue[];
  hint?: string;
}

function Field({
  label,
  issues,
  hint,
  control,
}: FieldFrame & {
  control: (props: {
    id: string;
    "aria-invalid": true | undefined;
    "aria-describedby": string | undefined;
  }) => ReactNode;
}) {
  const id = useId();
  const hintId = hint === undefined ? undefined : `${id}-hint`;
  const issuesId = issues.length === 0 ? undefined : `${id}-issues`;
  const describedBy = [issuesId, hintId].filter(Boolean).join(" ") || undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {control({
        id,
        "aria-invalid": issues.length === 0 ? undefined : true,
        "aria-describedby": describedBy,
      })}
      <IssueList issues={issues} id={issuesId} />
      {hint === undefined ? null : (
        <p className="field-hint" id={hintId}>
          {hint}
        </p>
      )}
    </div>
  );
}

export function TextField({
  value,
  onChange,
  mono = false,
  multiline = false,
  type = "text",
  inputRef,
  rows = 8,
  ...frame
}: FieldFrame & {
  value: string;
  onChange: (value: string) => void;
  mono?: boolean;
  multiline?: boolean;
  type?: "text" | "datetime-local";
  inputRef?: (element: HTMLInputElement | HTMLTextAreaElement | null) => void;
  /** A multiline field's height in lines. */
  rows?: number;
}) {
  const className = ["input", mono ? "input-mono" : "", multiline ? "textarea" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <Field
      {...frame}
      control={(props) =>
        multiline ? (
          <textarea
            {...props}
            ref={inputRef}
            className={className}
            rows={rows}
            spellCheck={mono ? false : undefined}
            autoCapitalize={mono ? "off" : undefined}
            autoCorrect={mono ? "off" : undefined}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        ) : (
          <input
            {...props}
            ref={inputRef}
            className={className}
            type={type}
            autoComplete="off"
            spellCheck={mono ? false : undefined}
            autoCapitalize={mono ? "off" : undefined}
            autoCorrect={mono ? "off" : undefined}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        )
      }
    />
  );
}

function format(value: number): string {
  return Number.isNaN(value) ? "" : String(value);
}

/** Equal numbers, with NaN equal to itself; unlike Object.is, 0 and -0 are equal. */
export function sameNumber(a: number, b: number): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

function parseNumber(text: string): number {
  return text.trim() === "" ? Number.NaN : Number(text);
}

/**
 * A number input. An empty field is `NaN`, which JSON sends as null, so the server
 * reports the field instead of the dashboard keeping an old value the person cleared.
 */
export function NumberField({
  value,
  onChange,
  ...frame
}: FieldFrame & { value: number; onChange: (value: number) => void }) {
  // The text as typed, and the value it was last shown with. A new value replaces the text
  // unless the text already reads as it, so "1." stays as typed.
  const [state, setState] = useState(() => ({ draft: format(value), shown: value }));
  if (!sameNumber(value, state.shown)) {
    setState({
      draft: sameNumber(parseNumber(state.draft), value) ? state.draft : format(value),
      shown: value,
    });
  }
  return (
    <Field
      {...frame}
      control={(props) => (
        <input
          {...props}
          className="input input-number"
          type="number"
          inputMode="decimal"
          value={state.draft}
          onChange={(event) => {
            setState({ draft: event.target.value, shown: parseNumber(event.target.value) });
            onChange(parseNumber(event.target.value));
          }}
        />
      )}
    />
  );
}

export function SelectField<V extends string>({
  value,
  onChange,
  options,
  ...frame
}: FieldFrame & {
  value: V;
  onChange: (value: V) => void;
  options: readonly { value: V; label: string }[];
}) {
  return (
    <Field
      {...frame}
      control={(props) => (
        <select
          {...props}
          className="select"
          value={value}
          onChange={(event) => onChange(event.target.value as V)}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    />
  );
}
