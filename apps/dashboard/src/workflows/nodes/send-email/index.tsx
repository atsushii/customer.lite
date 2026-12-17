// SPDX-License-Identifier: AGPL-3.0-only
import { useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../../../ui/Button";
import { AuthorText } from "../../AuthorText";
import { isObject, issuesOf, type Issue, type StepOf } from "../../definition";
import { IssueList, TextField } from "../../fields";
import { InLive } from "../../InLive";
import {
  EmailPreviewContext,
  InitialEmailPreviewContext,
  type EmailPart,
  type EmailPreviewLocation,
  type ContentProps,
  type StepNode,
} from "../contract";
import { EmailPreviewPanel, FIRST_CHOICE, PressedChoice, type PreviewChoice } from "./preview";

import { VariablePicker } from "./VariablePicker";

type SendEmail = StepOf<"send_email">;

/** Native inputs strip line breaks and textareas display CRLF as LF. Map a DOM offset back into the saved source. */
function sourceOffset(raw: string, offset: number, multiline: boolean): number {
  let source = 0;
  let displayed = 0;
  while (source < raw.length && displayed < offset) {
    const char = raw[source++];
    if (char === "\r" || char === "\n") {
      if (char === "\r" && raw[source] === "\n") source++;
      if (!multiline) continue;
    }
    displayed++;
  }
  return source;
}

/** A selection set in code can be below the visible lines. A hidden copy measures the
 * position with the field's own font, padding and line wrapping, without changing its value. */
function revealTextPosition(field: HTMLTextAreaElement, position: number) {
  const measure = field.cloneNode(false) as HTMLTextAreaElement;
  measure.removeAttribute("id");
  measure.removeAttribute("name");
  measure.setAttribute("aria-hidden", "true");
  measure.tabIndex = -1;
  Object.assign(measure.style, {
    position: "fixed",
    visibility: "hidden",
    left: "0",
    top: "0",
    pointerEvents: "none",
    boxSizing: "border-box",
    border: "0",
    width: `${field.clientWidth}px`,
    height: "0",
    minHeight: "0",
    overflow: "hidden",
  });
  measure.value = field.value.slice(0, position) + "\u200b";
  field.after(measure);
  const lineBottom = measure.scrollHeight;
  measure.remove();
  if (lineBottom < field.scrollTop || lineBottom > field.scrollTop + field.clientHeight) {
    field.scrollTop = Math.max(0, lineBottom - field.clientHeight / 2);
  }
}

/** What a send step's `tracking` turns off; it can only turn tracking off (ADR 0046). */
type StepTracking = NonNullable<SendEmail["tracking"]>;

/**
 * Whether `value` is a send step's `tracking` as the API takes it: `opens`, `clicks`, or both,
 * each `false`. Anything else, such as `{ opens: true }`, makes the step one the dashboard
 * cannot read, so it is shown raw and kept.
 */
function isStepTracking(value: unknown): value is StepTracking {
  if (!isObject(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length > 0 &&
    entries.every(([field, off]) => (field === "opens" || field === "clicks") && off === false)
  );
}

/** Whether two send steps' tracking turns off the same, whatever the order of its fields. */
function sameTracking(a: StepTracking | undefined, b: StepTracking | undefined): boolean {
  return a?.opens === b?.opens && a?.clicks === b?.clicks;
}

function SendEmailSummary({ step }: { step: SendEmail }) {
  return step.subject === "" ? (
    <span className="muted">No subject</span>
  ) : (
    <AuthorText>{step.subject}</AuthorText>
  );
}

/** A body or html longer than this, or with more lines, is shown clamped with a toggle. */
const LONG_TEXT_LINES = 3;
const LONG_TEXT_CHARS = 240;

/**
 * The body is sent as the email's plain-text part, so it is shown as plain text, never as HTML.
 * The html, the optional HTML part sent beside it (ADR 0054), is shown as its source, also as
 * text: the dashboard never renders it. A long one of either is cut to a few lines with a
 * toggle; `fullBody` shows the whole body, but a long html stays cut, since a template
 * shown whole would fill the page.
 */
export function SendEmailStep({
  step,
  mode,
  onChange,
  issues,
  focusIssue,
  fullBody = false,
  live,
}: ContentProps<SendEmail>) {
  // The optional HTML part: a row also when only live has one.
  const liveHtmlChanged = live !== undefined && live.step.html !== step.html;
  const liveTrackingChanged =
    live !== undefined && !sameTracking(live.step.tracking, step.tracking);
  /** The live value of `field` under the one shown, where they differ. */
  const inLive = (field: "from" | "subject" | "body", value: ReactNode) =>
    live === undefined || live.step[field] === step[field] ? null : (
      <InLive version={live.version}>
        {live.step[field] === "" ? <span className="muted">Empty</span> : value}
      </InLive>
    );
  const emit = (fields: Partial<SendEmail>) => onChange?.({ ...step, ...fields });
  const previewSource = useContext(EmailPreviewContext);
  const startInPreview = useContext(InitialEmailPreviewContext);
  const [view, setView] = useState<"edit" | "preview">(startInPreview ? "preview" : "edit");
  const [choice, setChoice] = useState<PreviewChoice>(FIRST_CHOICE);
  const bodyIssues = issuesOf(issues, "body");
  const htmlIssues = issuesOf(issues, "html");
  const trackingIssues = issuesOf(issues, "tracking");
  type BodyPart = "body" | "html";
  const invalidPart: BodyPart | null = bodyIssues.length
    ? "body"
    : htmlIssues.length
      ? "html"
      : null;
  const [selection, setSelection] = useState({ part: invalidPart ?? "body", invalidPart });
  // Newly returned save issues reveal the failing part. A user can still switch away to fix the other part.
  const bodyPart =
    selection.invalidPart === invalidPart ? selection.part : (invalidPart ?? selection.part);
  const chooseBody = (part: BodyPart) => setSelection({ part, invalidPart });
  const hasTrackingIssue = trackingIssues.length > 0;
  const [trackingChoice, setTrackingChoice] = useState({
    open: hasTrackingIssue,
    hasTrackingIssue,
  });
  const showTracking =
    (trackingChoice.hasTrackingIssue !== hasTrackingIssue && hasTrackingIssue) ||
    trackingChoice.open;
  const trackingId = useId();
  type Field = HTMLInputElement | HTMLTextAreaElement;
  const fields = useRef<Partial<Record<EmailPart | "from", Field | null>>>({});
  const trackingGroup = useRef<HTMLFieldSetElement>(null);
  const [previousFocusIssue, setPreviousFocusIssue] = useState<Issue>();
  const issueField = focusIssue?.path.split(".")[0];
  // Reveal the requested control in the same commit that moves focus to it.
  if (previousFocusIssue !== focusIssue) {
    setPreviousFocusIssue(focusIssue);
    if (issueField === "body" || issueField === "html") chooseBody(issueField);
    if (issueField === "tracking") setTrackingChoice({ open: true, hasTrackingIssue });
    if (focusIssue) setView("edit");
  }
  useLayoutEffect(() => {
    if (
      issueField === "body" ||
      issueField === "html" ||
      issueField === "subject" ||
      issueField === "from"
    ) {
      fields.current[issueField]?.focus();
    } else if (issueField === "tracking") {
      const name = focusIssue?.path === "tracking.clicks" ? "clicks" : "opens";
      trackingGroup.current?.querySelector<HTMLInputElement>(`input[name="${name}"]`)?.focus();
    }
  }, [focusIssue, issueField]);
  const selections = useRef(new WeakMap<Field, { value: string; start: number; end: number }>());
  const insert = (part: EmailPart, tag: string) => {
    const field = fields.current[part];
    if (!field) return;
    if (part !== "subject") chooseBody(part);
    const value = field.value;
    const saved = selections.current.get(field);
    const useSelection = saved?.value === value;
    const start = useSelection ? saved.start : value.length;
    const end = useSelection ? saved.end : start;
    const raw = step[part] ?? "";
    const multiline = part !== "subject";
    const before = useSelection ? sourceOffset(raw, start, multiline) : raw.length;
    const after = useSelection ? sourceOffset(raw, end, multiline) : raw.length;
    emit({ [part]: raw.slice(0, before) + tag + raw.slice(after) });
    requestAnimationFrame(() => {
      if (field.isConnected) {
        field.focus();
        field.setSelectionRange(start + tag.length, start + tag.length);
      }
    });
  };
  const target = useRef<{ part: EmailPart; range?: EmailPreviewLocation } | null>(null);
  const focusPart =
    (part: EmailPart) => (element: HTMLInputElement | HTMLTextAreaElement | null) => {
      fields.current[part] = element;
      if (element === null || target.current?.part !== part) return;
      const range = target.current.range;
      target.current = null;
      element.focus();
      if (range !== undefined) {
        const raw = step[part] ?? "";
        // The renderer indexes the original UTF-16 string. A textarea normalizes CRLF
        // and CR to LF; a single-line input strips line breaks altogether.
        const offset = (position: number) => {
          const prefix = raw.slice(0, position);
          return element instanceof HTMLTextAreaElement
            ? prefix.replace(/\r\n?/g, "\n").length
            : prefix.replace(/[\r\n]/g, "").length;
        };
        const start = offset(range.start);
        element.setSelectionRange(start, offset(range.end));
        if (element instanceof HTMLTextAreaElement && element.scrollHeight > element.clientHeight) {
          revealTextPosition(element, start);
        }
      }
    };
  const switcher =
    previewSource === null ? null : (
      <PressedChoice
        label="Show"
        options={[
          { value: "edit", label: mode === "edit" ? "Edit" : "Saved content" },
          { value: "preview", label: "Preview" },
        ]}
        value={view}
        onChange={setView}
      />
    );
  if (previewSource !== null && view === "preview") {
    return (
      <div className="step-content" data-previewing="">
        {switcher}
        <EmailPreviewPanel
          step={step}
          source={previewSource}
          choice={choice}
          onChoice={setChoice}
          onEdit={
            mode === "edit"
              ? (part, range) => {
                  target.current = range === undefined ? { part } : { part, range };
                  if (part !== "subject") chooseBody(part);
                  setView("edit");
                }
              : undefined
          }
        />
      </div>
    );
  }
  if (mode === "edit") {
    return (
      <div
        className="step-content step-fields"
        onBlurCapture={({ target }) => {
          if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
            const { value, selectionStart, selectionEnd } = target;
            if (selectionStart !== null && selectionEnd !== null) {
              selections.current.set(target, { value, start: selectionStart, end: selectionEnd });
            }
          }
        }}
      >
        {switcher}
        <div className="email-envelope">
          <TextField
            label="From"
            mono
            inputRef={(field) => {
              fields.current.from = field;
            }}
            value={step.from}
            issues={issuesOf(issues, "from")}
            onChange={(from) => emit({ from })}
          />
          <TextField
            label="Subject"
            hint="You can personalize the subject with Insert variable."
            inputRef={focusPart("subject")}
            value={step.subject}
            issues={issuesOf(issues, "subject")}
            onChange={(subject) => emit({ subject })}
          />
        </div>
        <PressedChoice
          label="Message format to edit"
          options={[
            {
              value: "body",
              label: bodyIssues.length ? "Plain text (needs attention)" : "Plain text",
            },
            { value: "html", label: htmlIssues.length ? "HTML (needs attention)" : "HTML" },
          ]}
          value={bodyPart}
          onChange={chooseBody}
        />
        <div hidden={bodyPart !== "body"}>
          <TextField
            label="Body"
            inputRef={focusPart("body")}
            multiline
            hint={
              step.html === undefined
                ? "Required. Sent as plain text unless you add HTML."
                : "Required. Sent alongside the HTML version."
            }
            value={step.body}
            issues={bodyIssues}
            onChange={(body) => emit({ body })}
          />
        </div>
        <div hidden={bodyPart !== "html"}>
          <TextField
            label="HTML body"
            inputRef={focusPart("html")}
            multiline
            mono
            hint="Optional. Mail apps can display this HTML. The plain-text body is still required."
            value={step.html ?? ""}
            issues={htmlIssues}
            onChange={(html) => {
              // An empty html is not one: the step is text only again, as it was saved before.
              const { html: _html, ...textOnly } = step;
              onChange?.(html === "" ? textOnly : { ...step, html });
            }}
          />
        </div>
        {previewSource ? (
          <VariablePicker
            activePart={bodyPart}
            choice={choice}
            renderer={previewSource}
            insert={insert}
          />
        ) : null}
        <div className="email-tracking-settings">
          <button
            type="button"
            className="email-tracking-toggle"
            aria-expanded={showTracking}
            aria-controls={trackingId}
            onClick={() => setTrackingChoice({ open: !showTracking, hasTrackingIssue })}
          >
            <span aria-hidden="true">{showTracking ? "▾" : "▸"}</span> Tracking settings
            {hasTrackingIssue ? " (needs attention)" : ""}
          </button>
          {step.tracking && !showTracking ? (
            <span className="field-hint">{trackingWords(step.tracking)}</span>
          ) : null}
          <div id={trackingId} hidden={!showTracking}>
            <TrackingField
              groupRef={trackingGroup}
              tracking={step.tracking}
              issues={issuesOf(issues, "tracking")}
              onChange={(tracking) => {
                // With neither turned off the step follows its workflow and project, which no
                // tracking says: the API refuses an empty one. A tracking it had keeps its place
                // among the fields.
                const { tracking: _tracking, ...rest } = step;
                onChange?.(tracking === undefined ? rest : { ...step, tracking });
              }}
            />
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="step-content">
      {switcher}
      <dl className="email-fields">
        <div>
          <dt>From</dt>
          <dd>
            <AuthorText mono>{step.from}</AuthorText>
            {inLive("from", <AuthorText mono>{live?.step.from ?? ""}</AuthorText>)}
            <IssueList issues={issuesOf(issues, "from")} />
          </dd>
        </div>
        <div>
          <dt>Subject</dt>
          <dd>
            <AuthorText>{step.subject}</AuthorText>
            {inLive("subject", <AuthorText>{live?.step.subject ?? ""}</AuthorText>)}
            <IssueList issues={issuesOf(issues, "subject")} />
          </dd>
        </div>
        <div>
          <dt>Body</dt>
          <dd>
            <LongText text={step.body} full={fullBody} expandLabel="Show full body" />
            {inLive(
              "body",
              <LongText
                text={live?.step.body ?? ""}
                full={fullBody}
                expandLabel="Show full live body"
              />,
            )}
            <IssueList issues={issuesOf(issues, "body")} />
          </dd>
        </div>
        {step.html === undefined && !liveHtmlChanged ? null : (
          <div>
            <dt>HTML body</dt>
            <dd>
              {step.html === undefined ? (
                <span className="muted">No HTML part</span>
              ) : (
                <LongText text={step.html} full={false} mono expandLabel="Show full HTML" />
              )}
              {liveHtmlChanged ? (
                <InLive version={live.version}>
                  {live.step.html === undefined ? (
                    <span className="muted">No HTML part</span>
                  ) : (
                    <LongText
                      text={live.step.html}
                      full={false}
                      mono
                      expandLabel="Show full live HTML"
                    />
                  )}
                </InLive>
              ) : null}
              <IssueList issues={issuesOf(issues, "html")} />
            </dd>
          </div>
        )}
        <div>
          <dt>Tracking</dt>
          <dd>
            <span>{trackingWords(step.tracking)}</span>
            {step.html === undefined ? (
              <span className="muted">Text-only email is never tracked.</span>
            ) : null}
            {liveTrackingChanged ? (
              <InLive version={live.version}>{trackingWords(live.step.tracking)}</InLive>
            ) : null}
            <IssueList issues={issuesOf(issues, "tracking")} />
          </dd>
        </div>
      </dl>
    </div>
  );
}

/** What a send step's `tracking` turns off, in the dashboard's words. */
function trackingWords(tracking: StepTracking | undefined): string {
  const opensOff = tracking?.opens === false;
  const clicksOff = tracking?.clicks === false;
  if (opensOff && clicksOff) return "Opens and clicks off for this step.";
  if (opensOff)
    return "Opens off for this step. Clicks follow the workflow's and the project's settings.";
  if (clicksOff)
    return "Clicks off for this step. Opens follow the workflow's and the project's settings.";
  return "Follows the workflow's and the project's settings.";
}

/**
 * A send step's tracking as two check boxes, each turning one kind off. A step can only turn
 * tracking off (ADR 0046), so there is no box that turns it on. `onChange` gets undefined when
 * neither is off. Its fields keep the order the step had when the boxes were shown, so a step
 * changed back is the same as JSON and is not marked as edited.
 */
function TrackingField({
  groupRef,
  tracking,
  issues,
  onChange,
}: {
  groupRef: React.Ref<HTMLFieldSetElement>;
  tracking: StepTracking | undefined;
  issues: readonly Issue[];
  onChange: (tracking: StepTracking | undefined) => void;
}) {
  const id = useId();
  const [order] = useState(() => [
    ...new Set([...Object.keys(tracking ?? {}), "opens", "clicks"] as (keyof StepTracking)[]),
  ]);
  const opensOff = tracking?.opens === false;
  const clicksOff = tracking?.clicks === false;
  const emit = (off: Record<keyof StepTracking, boolean>) => {
    const next: StepTracking = Object.fromEntries(
      order.filter((key) => off[key]).map((key) => [key, false]),
    );
    onChange(Object.keys(next).length === 0 ? undefined : next);
  };
  const issuesId = issues.length === 0 ? undefined : `${id}-issues`;
  return (
    <fieldset
      ref={groupRef}
      className="field-set"
      aria-describedby={[issuesId, `${id}-hint`].filter(Boolean).join(" ")}
      aria-invalid={issues.length === 0 ? undefined : true}
    >
      <legend>Tracking</legend>
      <label className="check">
        <input
          type="checkbox"
          name="opens"
          checked={opensOff}
          onChange={(event) => emit({ opens: event.target.checked, clicks: clicksOff })}
        />
        Do not track opens
      </label>
      <label className="check">
        <input
          type="checkbox"
          name="clicks"
          checked={clicksOff}
          onChange={(event) => emit({ opens: opensOff, clicks: event.target.checked })}
        />
        Do not track clicks
      </label>
      <IssueList issues={issues} id={issuesId} />
      <p className="field-hint" id={`${id}-hint`}>
        A step can only turn tracking off. Otherwise it follows the project&apos;s settings, in
        Settings under Tracking. Text-only email is never tracked.
      </p>
    </fieldset>
  );
}

/** The author's long text as a block, cut to a few lines with a toggle unless `full`. */
function LongText({
  text,
  full,
  mono = false,
  expandLabel,
}: {
  text: string;
  full: boolean;
  mono?: boolean;
  expandLabel: string;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const long =
    !full && (text.split("\n").length > LONG_TEXT_LINES || text.length > LONG_TEXT_CHARS);
  return (
    <>
      <AuthorText block mono={mono} id={id} clamped={long ? !expanded : undefined}>
        {text}
      </AuthorText>
      {long ? (
        <Button
          size="small"
          className="body-toggle"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show less" : expandLabel}
        </Button>
      ) : null}
    </>
  );
}

export const sendEmailNode: StepNode<SendEmail> = {
  type: "send_email",
  sends: true,
  label: "Send email",
  about: "Sends one email to the customer.",
  fields: ["id", "type", "from", "subject", "body", "html", "tracking"],
  read: (step) =>
    typeof step.from === "string" &&
    typeof step.subject === "string" &&
    typeof step.body === "string" &&
    (step.html === undefined || typeof step.html === "string") &&
    (step.tracking === undefined || isStepTracking(step.tracking))
      ? (step as SendEmail)
      : null,
  create: (id) => ({ id, type: "send_email", from: "", subject: "", body: "" }),
  inWords: () => "an email",
  unreadableInWords: "a Send email step this dashboard cannot read",
  Summary: SendEmailSummary,
  detail: (step) => (
    <span>
      From <AuthorText mono>{step.from}</AuthorText>
    </span>
  ),
  Content: SendEmailStep,
};
