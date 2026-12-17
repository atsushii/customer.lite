// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "../../../ui/Button";
import { EmailFrame, type EmailWidth } from "../../../ui/EmailFrame";
import { formatDateTime } from "../../../ui/format";
import { AuthorText } from "../../AuthorText";
import type { Issue, StepOf } from "../../definition";
import { SelectField, TextField } from "../../fields";
import type {
  Customer,
  EmailPart,
  EmailPreviewLocation,
  EmailPreview,
  EmailPreviewInput,
  EmailPreviewSource,
  TrackedEvent,
} from "../contract";

// A send step's preview (ADR 0072; DESIGN.md, "Workflow editor"): the email as one customer
// would get it, rendered by `emails.preview` from the content as it is in the editor. The sample
// data is a made-up customer, edited as JSON, or a real customer of the project found by ID or
// email, with one of their events of the trigger.

type SendEmail = StepOf<"send_email">;

/** A customer found to preview for, with their events of the trigger and the one chosen. */
interface FoundCustomer {
  customer: Customer;
  events: TrackedEvent[];
  eventId: string | null;
}

/** The sample data chosen. The step's panel keeps it while it is open, across Edit and Preview. */
export interface PreviewChoice {
  source: "sample" | "customer";
  sample: { email: string; attributes: string; event: string };
  customer: { query: string; found: FoundCustomer | null };
}

export const FIRST_CHOICE: PreviewChoice = {
  source: "sample",
  sample: { email: "sample@example.test", attributes: "{}", event: "{}" },
  customer: { query: "", found: null },
};

/** A re-render waits this long after the last change, so typing does not render each key. */
const RENDER_DELAY_MS = 400;

type FlatObject = Record<string, string | number | boolean | null>;

/** The JSON object of flat values the text holds, `{}` for none, or null when it holds none. */
export function flatObject(text: string): FlatObject | null {
  if (text.trim() === "") return {};
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    const flat = Object.values(value).every(
      (item) => item === null || ["string", "number", "boolean"].includes(typeof item),
    );
    return flat ? (value as FlatObject) : null;
  } catch {
    return null;
  }
}

const notFlat = (what: string, path: string): Issue[] => [
  { path, message: `${what} must be a JSON object of strings, numbers, true, false or null.` },
];

export function sampleEmail(choice: PreviewChoice): string | null {
  return choice.sample.email.trim() || null;
}

/** What `emails.preview` is asked for this content and choice, or null while it cannot be asked. */
function previewInput(step: SendEmail, choice: PreviewChoice): EmailPreviewInput | null {
  const content = {
    subject: step.subject,
    body: step.body,
    ...(step.html === undefined ? {} : { html: step.html }),
  };
  if (choice.source === "customer") {
    const found = choice.customer.found;
    if (found === null) return null;
    return {
      content,
      customerId: found.customer.id,
      ...(found.eventId === null ? {} : { eventId: found.eventId }),
    };
  }
  const attributes = flatObject(choice.sample.attributes);
  const event = flatObject(choice.sample.event);
  if (attributes === null || event === null) return null;
  const email = sampleEmail(choice);
  return { content, sample: { ...(email === null ? {} : { email }), attributes, event } };
}

interface Rendered {
  /** Whose data it was rendered with, so a sample's email is not shown as a customer's. */
  identity: string;
  preview: EmailPreview;
}

/**
 * The preview of `input`, rendered at once the first time and `RENDER_DELAY_MS` after each
 * change. The last one rendered stays while the next one renders, and when it fails.
 */
function useRenderedPreview(
  source: EmailPreviewSource,
  input: EmailPreviewInput | null,
  identity: string,
) {
  const key = input === null ? null : JSON.stringify(input);
  const [rendered, setRendered] = useState<Rendered | null>(null);
  const [status, setStatus] = useState<
    { kind: "rendering" } | { kind: "done" } | { kind: "failed"; words: string }
  >({ kind: "rendering" });
  const [attempt, setAttempt] = useState(0);
  const first = useRef(true);
  useEffect(() => {
    if (key === null) return;
    let current = true;
    setStatus({ kind: "rendering" });
    const delay = first.current ? 0 : RENDER_DELAY_MS;
    first.current = false;
    const timer = setTimeout(() => {
      source.preview(JSON.parse(key) as EmailPreviewInput).then(
        (preview) => {
          if (!current) return;
          setRendered({ identity, preview });
          setStatus({ kind: "done" });
        },
        (error: unknown) => {
          if (current) setStatus({ kind: "failed", words: source.failureWords(error) });
        },
      );
    }, delay);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [source, key, identity, attempt]);
  return {
    rendered: key !== null && rendered?.identity === identity ? rendered.preview : null,
    status: key === null ? ({ kind: "done" } as const) : status,
    retry: () => setAttempt((n) => n + 1),
  };
}

/** Enter in a one-line field of the preview does not submit the editor's form, which saves. */
export function keepEnter(event: KeyboardEvent<HTMLElement>) {
  const target = event.target as HTMLElement;
  if (event.key === "Enter" && target instanceof HTMLInputElement && target.type === "text") {
    event.preventDefault();
  }
}

const PART_WORDS = { subject: "Subject", body: "Body", html: "HTML" } as const;
const STATE_WORDS = { empty: "Empty", default: "Default used", filled: "Filled" } as const;
const STATE_ORDER = { empty: 0, default: 1, filled: 2 } as const;

/** The line that sums the preview up: "No template errors. 4 variables: 1 empty, 1 default used." */
function summary(preview: EmailPreview): string {
  const problems = preview.problems.length;
  const problemWords =
    problems === 0
      ? "No template errors."
      : `${problems} template ${problems === 1 ? "error" : "errors"}.`;
  const count = preview.variables.length;
  if (count === 0) return `${problemWords} No variables.`;
  const empty = preview.variables.filter((variable) => variable.state === "empty").length;
  const defaults = preview.variables.filter((variable) => variable.state === "default").length;
  const counts = `${count} ${count === 1 ? "variable" : "variables"}`;
  const unfilled = [
    empty === 0 ? null : `${empty} empty`,
    defaults === 0 ? null : `${defaults} default used`,
  ].filter((words) => words !== null);
  return unfilled.length === 0
    ? `${problemWords} ${counts}, all filled.`
    : `${problemWords} ${counts}: ${unfilled.join(", ")}.`;
}

/** A pair of pressed buttons, as the choice of Diagram or List is drawn. */
export function PressedChoice<V extends string>({
  label,
  options,
  value,
  onChange,
  disabled = [],
}: {
  label: string;
  options: readonly { value: V; label: string }[];
  value: V;
  onChange: (value: V) => void;
  disabled?: readonly V[];
}) {
  return (
    <div className="flow-view-switch" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="flow-view-option"
          aria-pressed={value === option.value}
          disabled={disabled.includes(option.value)}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** The send step's email as the chosen customer would get it, with the sample data to choose. */
export function EmailPreviewPanel({
  step,
  source,
  choice,
  onChoice,
  onEdit,
}: {
  step: SendEmail;
  onEdit?: ((part: EmailPart, range?: EmailPreviewLocation) => void) | undefined;
  source: EmailPreviewSource;
  choice: PreviewChoice;
  onChoice: (choice: PreviewChoice) => void;
}) {
  const variablesHeading = useRef<HTMLHeadingElement>(null);
  const problemsHeading = useRef<HTMLHeadingElement>(null);
  const input = previewInput(step, choice);
  const found = choice.source === "customer" ? choice.customer.found : null;
  const event = found?.events.find((item) => item.id === found.eventId);
  const identity = JSON.stringify(
    choice.source === "sample"
      ? ["sample", sampleEmail(choice)]
      : ["customer", found?.customer.id, found?.eventId],
  );
  const { rendered, status, retry } = useRenderedPreview(source, input, identity);
  const editLocations = (part: EmailPart, label: string, locations?: EmailPreviewLocation[]) => {
    if (onEdit === undefined) return PART_WORDS[part];
    const value = step[part] ?? "";
    const ranges =
      locations?.filter(
        (r) =>
          r.part === part &&
          Number.isInteger(r.start) &&
          Number.isInteger(r.end) &&
          r.start >= 0 &&
          r.start < r.end &&
          r.end <= value.length,
      ) ?? [];
    if (ranges.length === 0)
      return (
        <Button
          size="small"
          type="button"
          onClick={() => onEdit(part)}
          aria-label={`Edit ${PART_WORDS[part]} for ${label}`}
        >
          {PART_WORDS[part]}
        </Button>
      );
    return ranges.map((range, i) => (
      <Button
        size="small"
        type="button"
        key={range.start}
        onClick={() => onEdit(part, range)}
        aria-label={`Edit ${PART_WORDS[part]} occurrence ${i + 1} of ${label}`}
      >
        {PART_WORDS[part]}
        {ranges.length > 1 ? ` ${i + 1}` : ""}
      </Button>
    ));
  };
  const [part, setPart] = useState<"html" | "text">("html");
  const [width, setWidth] = useState<EmailWidth>("desktop");
  const to =
    choice.source === "sample"
      ? sampleEmail(choice)
      : (choice.customer.found?.customer.email ?? null);
  const shownPart = rendered?.html === null ? "text" : part;
  const variables = [...(rendered?.variables ?? [])].sort(
    (a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state],
  );
  return (
    <div
      className="email-preview"
      onKeyDown={keepEnter}
      aria-busy={status.kind === "rendering" || undefined}
    >
      <h4>
        {source.savedVersion === null
          ? "Draft email preview"
          : `Reconstructed preview of v${source.savedVersion}`}
      </h4>
      {source.savedVersion === null ? null : (
        <p className="field-hint">
          {choice.source === "sample"
            ? "Preview generated with the current sample data."
            : "Preview generated with current customer and event data."}
        </p>
      )}
      <SampleData source={source} choice={choice} onChoice={onChoice} />
      {choice.source === "customer" && choice.customer.found === null ? (
        <p className="muted">Find a customer to preview the email as they would get it.</p>
      ) : null}
      <div className="email-preview-status">
        <p role="status">{rendered === null ? "" : summary(rendered)}</p>
        {rendered && rendered.problems.length > 0 ? (
          <Button type="button" size="small" onClick={() => problemsHeading.current?.focus()}>
            Review problems
          </Button>
        ) : null}
        {variables.length > 0 ? (
          <Button type="button" size="small" onClick={() => variablesHeading.current?.focus()}>
            Review variables
          </Button>
        ) : null}
        {status.kind === "rendering" && rendered !== null ? (
          <span className="muted">Updating…</span>
        ) : null}
      </div>
      {status.kind === "failed" ? (
        <div className="email-preview-failure" role="alert">
          <p>Could not render the preview. {status.words}</p>
          <Button size="small" onClick={retry}>
            Try again
          </Button>
        </div>
      ) : null}
      {rendered === null ? (
        status.kind === "rendering" && input !== null ? (
          <p className="muted">Rendering the preview…</p>
        ) : null
      ) : (
        <>
          <dl className="email-fields">
            <div>
              <dt>From</dt>
              <dd>
                {step.from === "" ? (
                  <span className="muted">No sender</span>
                ) : (
                  <AuthorText mono>{step.from}</AuthorText>
                )}
              </dd>
            </div>
            <div>
              <dt>To</dt>
              <dd>
                {to === null ? (
                  <span className="muted">No email</span>
                ) : (
                  <AuthorText mono>{to}</AuthorText>
                )}
              </dd>
            </div>
            <div>
              <dt>Preview for</dt>
              <dd>
                {choice.source === "sample" ? (
                  "Sample customer"
                ) : (
                  <AuthorText mono>{found?.customer.id ?? ""}</AuthorText>
                )}
              </dd>
            </div>
            <div>
              <dt>Event source</dt>
              <dd>
                {choice.source === "sample" ? (
                  "Sample event properties"
                ) : event === undefined ? (
                  "No matching event selected"
                ) : (
                  <>
                    <AuthorText mono>{event.name}</AuthorText> · {formatDateTime(event.receivedAt)}{" "}
                    · <AuthorText mono>{event.id}</AuthorText>
                  </>
                )}
              </dd>
            </div>
            <div>
              <dt>Rendered subject</dt>
              <dd>
                {rendered.subject === "" ? (
                  <span className="muted">No subject</span>
                ) : (
                  <AuthorText>{rendered.subject}</AuthorText>
                )}
              </dd>
            </div>
          </dl>
          <div className="email-preview-tools">
            <PressedChoice
              label="Part"
              options={[
                { value: "html", label: "HTML" },
                { value: "text", label: "Text" },
              ]}
              value={shownPart}
              onChange={setPart}
              disabled={rendered.html === null ? ["html"] : []}
            />
            {shownPart === "html" ? (
              <PressedChoice
                label="Width"
                options={[
                  { value: "desktop", label: "Desktop" },
                  { value: "mobile", label: "Mobile" },
                ]}
                value={width}
                onChange={setWidth}
              />
            ) : null}
          </div>
          {rendered.html === null ? (
            <p className="muted">No HTML part: this step sends plain text only.</p>
          ) : null}
          {shownPart === "html" && rendered.html !== null ? (
            <EmailFrame html={rendered.html} width={width} />
          ) : (
            <div className="email-text" data-testid="email-text">
              {rendered.text === "" ? (
                <span className="muted">Empty</span>
              ) : (
                <AuthorText block>{rendered.text}</AuthorText>
              )}
            </div>
          )}
          {rendered.problems.length === 0 ? null : (
            <section className="email-preview-list">
              <h4 ref={problemsHeading} tabIndex={-1}>
                Problems
              </h4>
              <p className="field-hint">
                {source.savedVersion === null
                  ? "A save refuses these tags. They are shown as written."
                  : "These tags appear as written in this preview."}
              </p>
              <ul aria-label="Problems">
                {rendered.problems.map((problem, index) => (
                  <li key={index}>
                    <span className="email-preview-part">
                      {editLocations(
                        problem.part,
                        problem.tag ?? problem.reason,
                        problem.locations,
                      )}
                    </span>
                    <span>
                      {problem.tag === null ? null : (
                        <>
                          <AuthorText mono>{problem.tag}</AuthorText>{" "}
                        </>
                      )}
                      {problem.reason}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {variables.length === 0 ? null : (
            <section className="email-preview-list">
              <h4 ref={variablesHeading} tabIndex={-1}>
                Variables
              </h4>
              <ul aria-label="Variables">
                {variables.map((variable) => (
                  <li key={variable.expression} data-state={variable.state}>
                    <AuthorText mono>{variable.expression}</AuthorText>
                    <span className="email-preview-state">{STATE_WORDS[variable.state]}</span>
                    <span className="muted">
                      {onEdit === undefined
                        ? variable.parts.map((part) => PART_WORDS[part]).join(", ")
                        : variable.parts.map((part) => (
                            <span key={part}>
                              {editLocations(part, variable.expression, variable.locations)}
                            </span>
                          ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** The choice of whose data fills the email in: a sample customer, or one of the project's. */
function SampleData({
  source,
  choice,
  onChoice,
}: {
  source: EmailPreviewSource;
  choice: PreviewChoice;
  onChoice: (choice: PreviewChoice) => void;
}) {
  const name = useId();
  const sample = (fields: Partial<PreviewChoice["sample"]>) =>
    onChoice({ ...choice, sample: { ...choice.sample, ...fields } });
  return (
    <>
      <fieldset className="field-set email-preview-source">
        <legend>Preview for</legend>
        {(
          [
            ["sample", "A sample customer"],
            ["customer", "A customer"],
          ] as const
        ).map(([value, label]) => (
          <label className="check" key={value}>
            <input
              type="radio"
              name={name}
              checked={choice.source === value}
              onChange={() => onChoice({ ...choice, source: value })}
            />
            {label}
          </label>
        ))}
      </fieldset>
      {choice.source === "sample" ? (
        <>
          <TextField
            label="Email"
            mono
            issues={[]}
            value={choice.sample.email}
            onChange={(email) => sample({ email })}
          />
          <TextField
            label="Attributes"
            multiline
            mono
            rows={3}
            hint={'Made up, and never saved. A JSON object, such as { "first_name": "Ada" }.'}
            value={choice.sample.attributes}
            issues={
              flatObject(choice.sample.attributes) === null
                ? notFlat("Attributes", "attributes")
                : []
            }
            onChange={(attributes) => sample({ attributes })}
          />
          <TextField
            label="Event properties"
            multiline
            mono
            rows={3}
            value={choice.sample.event}
            issues={
              flatObject(choice.sample.event) === null ? notFlat("Event properties", "event") : []
            }
            onChange={(event) => sample({ event })}
          />
        </>
      ) : (
        <CustomerFinder source={source} choice={choice} onChoice={onChoice} />
      )}
    </>
  );
}

/** Finds a customer of the project by ID or email, and offers their events of the trigger. */
function CustomerFinder({
  source,
  choice,
  onChoice,
}: {
  source: EmailPreviewSource;
  choice: PreviewChoice;
  onChoice: (choice: PreviewChoice) => void;
}) {
  const id = useId();
  const [state, setState] = useState<
    { kind: "idle" } | { kind: "finding" } | { kind: "none" } | { kind: "failed"; words: string }
  >({ kind: "idle" });
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const { query, found } = choice.customer;
  const setCustomer = (customer: Partial<PreviewChoice["customer"]>) =>
    onChoice({ ...choice, customer: { ...choice.customer, ...customer } });

  async function find() {
    const wanted = query.trim();
    if (wanted === "" || state.kind === "finding") return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setCustomer({ found: null });
    setState({ kind: "finding" });
    try {
      const customer = await source.findCustomer(wanted);
      if (controller.signal.aborted) return;
      if (customer === null) {
        setState({ kind: "none" });
        return;
      }
      const events = await source.triggerEvents(customer.id, controller.signal);
      if (controller.signal.aborted) return;
      setState({ kind: "idle" });
      onChoice({
        ...choice,
        customer: { query, found: { customer, events, eventId: events[0]?.id ?? null } },
      });
    } catch (error) {
      if (!controller.signal.aborted)
        setState({ kind: "failed", words: source.failureWords(error) });
    }
  }

  const hintId = `${id}-hint`;
  return (
    <>
      <div className="field">
        <label htmlFor={id}>Customer ID or email</label>
        <div className="email-preview-find">
          <input
            id={id}
            className="input input-mono"
            type="text"
            autoComplete="off"
            spellCheck={false}
            value={query}
            aria-describedby={
              state.kind === "idle" || state.kind === "finding" ? undefined : hintId
            }
            onChange={(event) => {
              request.current?.abort();
              setState({ kind: "idle" });
              setCustomer({ query: event.target.value, found: null });
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              void find();
            }}
          />
          <Button
            size="small"
            disabled={query.trim() === "" || state.kind === "finding"}
            onClick={() => void find()}
          >
            {state.kind === "finding" ? "Finding…" : "Find"}
          </Button>
        </div>
        {state.kind === "none" ? (
          <p className="field-hint" id={hintId}>
            No customer with that ID or email in this project.
          </p>
        ) : null}
        {state.kind === "failed" ? (
          <p className="field-hint" id={hintId}>
            Could not find the customer. {state.words}
          </p>
        ) : null}
      </div>
      {found === null ? null : (
        <>
          <p className="email-preview-customer">
            <AuthorText mono>{found.customer.id}</AuthorText>
            {found.customer.email === null ? null : (
              <>
                {", "}
                <AuthorText mono>{found.customer.email}</AuthorText>
              </>
            )}
          </p>
          {found.events.length === 0 ? (
            <p className="muted">
              {source.triggerEvent === null ? (
                "The workflow has no trigger event yet, so event values are empty."
              ) : (
                <>
                  No <AuthorText mono>{source.triggerEvent}</AuthorText> events for this customer,
                  so event values are empty.
                </>
              )}
            </p>
          ) : (
            <SelectField
              label="Event"
              issues={[]}
              value={found.eventId ?? ""}
              options={[
                ...found.events.map((event) => ({
                  value: event.id,
                  label: `${event.name}, ${formatDateTime(event.receivedAt)}`,
                })),
                { value: "", label: "No event" },
              ]}
              onChange={(eventId) =>
                setCustomer({ found: { ...found, eventId: eventId === "" ? null : eventId } })
              }
            />
          )}
        </>
      )}
    </>
  );
}
