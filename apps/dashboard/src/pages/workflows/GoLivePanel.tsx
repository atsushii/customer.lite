// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useState, type ReactNode } from "react";
import {
  refusalOf,
  type Activation,
  type SendApproval,
  type SendConfirmation,
  type SendPreview,
  type Workflow,
} from "../../project/project-client";
import { useProjectClient } from "../../project/project-read";
import { Button } from "../../ui/Button";
import { formatDateTime } from "../../ui/format";
import { useFocusAfterRender } from "../../ui/use-focus-after-render";
import { AuthorText, SendEmailStep } from "../../workflows";
import { useCurrentWorkspace } from "../../workspaces/current-workspace";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import { PENDING_APPROVAL_ID } from "./paths";
import { activationRefusal } from "./refusals";

// The go-live panel of a workflow's page (DESIGN.md, "Workflows and Workflow"): the pending
// approval and Make a version live, as one panel with three forms.
//
// Making the latest version live is `workflows.activate`, an action that can start sends, so a
// version that sends email is previewed and goes live only on a confirmed call with the
// preview's token (ADR 0050). Nothing is called before the person asks, and the token is
// sent only from the preview on screen. With approval on, the confirmed call requests an
// approval; the dashboard never approves (ADR 0033, 0041).

type Phase =
  | { kind: "idle" }
  /** A version with no send step: the call runs at once, so the page asks first. */
  | { kind: "asking" }
  | { kind: "working" }
  /** The latest version changed since the page read it; nothing was called. */
  | { kind: "moved"; latest: number }
  | {
      kind: "preview";
      preview: SendPreview;
      confirmation: SendConfirmation;
      /** Why a fresh preview replaced the one confirmed. */
      replaced: boolean;
      confirming: boolean;
    }
  | {
      kind: "done";
      version: number;
      /** The version the person asked to make live, which a later save can differ from. */
      asked: number;
      liveBefore: number | null;
      approval: SendApproval | null;
    }
  | {
      kind: "refused";
      message: string;
      retry: boolean;
      /** The preview whose confirmation got no answer: trying again confirms it again. */
      unanswered: PreviewPhase | null;
    };

type PreviewPhase = Extract<Phase, { kind: "preview" }>;

/** The key under which each phase registers what takes the focus when it is shown. */
const SHOWN = "shown";

/**
 * Which form the panel takes, checked in this order: an approval is pending; none is, and
 * the latest version is not the live one; the latest version is live.
 */
type Form = "pending" | "not-live" | "live";

export function GoLivePanel({
  projectId,
  workflow,
  latestSendsEmail,
  onChanged,
  onShowLatest,
  reviewVersion,
}: {
  projectId: string;
  workflow: Workflow;
  /** Whether the latest version has a send step; unknown counts as none, which asks first. */
  latestSendsEmail: boolean;
  /** Reads the workflow again after it changed. */
  onChanged: () => void;
  /** Reads the workflow again and shows its latest version's flow, on Steps, to review it. */
  onShowLatest: () => void;
  reviewVersion: (version: number, containsSends: boolean) => ReactNode;
}) {
  const client = useProjectClient();
  const reread = useRereadAfterRefusal();
  // The workspace's setting, as last read, shapes the hints before a preview. A preview's
  // `approvalRequired` is what the server reads when it is asked, so once a preview is shown it
  // wins where the two disagree: the confirm button and the preview's text follow it.
  const { role, sendApprovalRequired } = useCurrentWorkspace();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const { control, focusAfterRender } = useFocusAfterRender();
  const adminOnlyId = useId();
  const { latestVersion: latest, liveVersion: live, pendingApproval: pending } = workflow;
  // A result that says the latest version is live stands before the page has read it so.
  const wentLive = phase.kind === "done" && phase.approval === null && phase.version === latest;
  const form: Form =
    pending !== null ? "pending" : live !== latest && !wentLive ? "not-live" : "live";

  /** Shows a phase and moves the focus to it, so it is read out where it is. */
  function show(next: Phase) {
    setPhase(next);
    if (next.kind !== "idle" && next.kind !== "working") focusAfterRender(SHOWN);
  }

  /** Shows what the API answered; `confirmed` is the preview confirmed, if it was a confirmation. */
  function answered(
    answer: Activation,
    liveBefore: number | null,
    confirmed: PreviewPhase | null = null,
  ) {
    if (answer.status === "confirmation_required") {
      if (answer.preview === undefined || answer.confirmation === undefined) {
        // Not an answer the API gives; the page cannot tell what happened.
        refused(null);
        return;
      }
      show({
        kind: "preview",
        preview: answer.preview,
        confirmation: answer.confirmation,
        replaced: false,
        confirming: false,
      });
      return;
    }
    const result = answer.result;
    if (result === undefined) {
      // Not an answer the API gives; the page cannot tell what happened.
      refused(null, confirmed);
      return;
    }
    show({
      kind: "done",
      version: result.sendApproval?.version ?? result.liveVersion ?? latest,
      asked: latest,
      liveBefore,
      approval: result.sendApproval ?? null,
    });
    onChanged();
  }

  /** Shows why the call failed. `confirmed` is the preview whose confirmation failed. */
  function refused(error: unknown, confirmed: PreviewPhase | null = null) {
    const code = refusalOf(error)?.code;
    // With no answer, or the server's failure, the confirmation may have been committed.
    const unknown = code === undefined || code === "internal_error";
    show({ kind: "refused", ...activationRefusal(error), unanswered: unknown ? confirmed : null });
    // An approval may have been requested, or a version made live: the page reads it again.
    if (unknown || code === "approval_delivery_failed") onChanged();
    reread(error, (update) =>
      setPhase((shown) => {
        if (shown.kind !== "refused") return shown;
        const message = update(shown.message);
        return message === null ? shown : { ...shown, message };
      }),
    );
  }

  /**
   * Reads the workflow again, then previews (or, with no sends, makes live) its latest
   * version. After an unknown outcome it finds a version already live, and calls nothing.
   */
  async function begin() {
    setPhase({ kind: "working" });
    try {
      const fresh = await client.getWorkflow(projectId, workflow.id);
      if (fresh.latestVersion !== latest) {
        show({ kind: "moved", latest: fresh.latestVersion });
        return;
      }
      if (fresh.liveVersion === latest) {
        show({ kind: "done", version: latest, asked: latest, liveBefore: live, approval: null });
        onChanged();
        return;
      }
      answered(await client.activateWorkflow(projectId, workflow.id), fresh.liveVersion);
    } catch (error) {
      refused(error);
    }
  }

  /** Confirms the preview on screen, with its own token and nothing else. */
  async function confirm(shown: PreviewPhase) {
    setPhase({ ...shown, confirming: true });
    try {
      answered(
        await client.activateWorkflow(projectId, workflow.id, shown.confirmation.token),
        shown.preview.workflow?.liveVersion ?? live,
        shown,
      );
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal?.code === "confirmation_invalid" && refusal.preview && refusal.confirmation) {
        show({
          kind: "preview",
          preview: refusal.preview,
          confirmation: refusal.confirmation,
          replaced: true,
          confirming: false,
        });
        return;
      }
      refused(error, shown);
    }
  }

  const close = () => setPhase({ kind: "idle" });
  const admin = role === "admin";
  const startLabel = latestSendsEmail ? `Preview what v${latest} sends…` : `Make v${latest} live…`;
  const pendingHere = pending?.version === latest;
  // A stopped workflow keeps its live version, but starts no runs on it.
  const stopped = workflow.status === "stopped";

  /** The entry to making the latest version live: the preview, or the question before it. */
  const start = (
    <div className="stack-tight">
      {pendingHere ? (
        <p>
          {sendApprovalRequired
            ? "Asking again mails new approval links, and the earlier ones stop working."
            : "Send approval is off now, so making it live cancels this approval."}
        </p>
      ) : null}
      <div className="activation-actions">
        <Button
          // While an approval is pending the page's main action is the approver's, by the link.
          variant={form === "pending" ? "default" : "primary"}
          disabled={!admin || phase.kind === "working"}
          aria-describedby={admin ? undefined : adminOnlyId}
          onClick={() => (latestSendsEmail ? void begin() : show({ kind: "asking" }))}
        >
          {phase.kind === "working" ? "Checking…" : startLabel}
        </Button>
      </div>
      {admin ? null : (
        <p className="field-hint" id={adminOnlyId}>
          Only admins can make a version live. You are a member of this workspace.
        </p>
      )}
    </div>
  );

  let body: ReactNode;
  switch (phase.kind) {
    case "idle":
      // With the latest version live there is nothing to make live.
      body = live === latest ? null : start;
      break;
    case "working":
      body = start;
      break;
    case "asking":
      body = (
        <div className="stack-tight" ref={control(SHOWN)} tabIndex={-1}>
          <p>
            {`v${latest} sends no email, so there is nothing to preview. Making it live starts new runs on v${latest} at once; runs already started keep their version.`}
          </p>
          {reviewVersion(latest, false)}
          <div className="activation-actions">
            <Button variant="primary" onClick={() => void begin()}>
              {`Make v${latest} live now`}
            </Button>
            <Button onClick={close}>Cancel</Button>
          </div>
        </div>
      );
      break;
    case "moved":
      body = (
        <div className="version-note" ref={control(SHOWN)} tabIndex={-1}>
          <p>{`v${phase.latest} was saved since this page loaded. Nothing was made live: review v${phase.latest} first.`}</p>
          <Button
            size="small"
            onClick={() => {
              close();
              onShowLatest();
            }}
          >
            {`Show v${phase.latest}`}
          </Button>
        </div>
      );
      break;
    case "preview":
      body = (
        <PreviewView
          phase={phase}
          reviewVersion={reviewVersion}
          expected={latest}
          pendingHere={pendingHere}
          headingRef={control(SHOWN)}
          onConfirm={() => void confirm(phase)}
          onCancel={close}
        />
      );
      break;
    case "done":
      body = (
        <>
          <ActivationResult phase={phase} stopped={stopped} statusRef={control(SHOWN)} />
          {/* The result stays; a version saved since it is offered under it. */}
          {phase.version === latest || live === latest ? null : start}
        </>
      );
      break;
    case "refused":
      body = (
        <div className="form-error stack-tight" role="alert" tabIndex={-1} ref={control(SHOWN)}>
          <p>{phase.message}</p>
          <div className="activation-actions">
            {phase.retry ? (
              <Button
                onClick={() => {
                  // The same token commits at most once, so confirming it again cannot send
                  // twice; a new preview could mail approvers new links.
                  if (phase.unanswered === null) void begin();
                  else void confirm(phase.unanswered);
                }}
              >
                {phase.unanswered === null
                  ? "Try again"
                  : `Try again: ${confirmLabel(phase.unanswered.preview, latest)}`}
              </Button>
            ) : null}
            <Button onClick={close}>Close</Button>
          </div>
        </div>
      );
      break;
  }

  const noneWaiting =
    form === "live" && sendApprovalRequired ? (
      <p className="muted">No version is waiting for approval.</p>
    ) : null;
  if (form === "live" && body === null && noneWaiting === null) return null;

  return (
    // The list links to a pending approval by this ID.
    <section
      className="go-live"
      aria-label="Go live"
      id={pending === null ? undefined : PENDING_APPROVAL_ID}
    >
      {/* One element in every form, boxed or not, so what is shown in it, and the focus on
          it, stays when reading the workflow again changes the form. */}
      <div
        className={form === "live" ? "stack-tight" : "go-live-box"}
        data-form={form === "live" ? undefined : form}
      >
        {pending !== null ? (
          <>
            {/* A link to the pending approval moves the focus here. */}
            <h2 tabIndex={-1}>{`v${pending.version} is awaiting approval`}</h2>
            <p>
              {`Requested ${formatDateTime(pending.requestedAt)}. Expires ${formatDateTime(pending.expiresAt)}.`}
              {/* The result of a request says the rest itself. */}
              {phase.kind === "done"
                ? null
                : ` Approvers decide from the link in the approval email. The dashboard cannot approve. ${untilApproved(live, stopped, sendApprovalRequired)}`}
            </p>
          </>
        ) : form === "not-live" ? (
          <>
            <h2>{`v${latest} is not live`}</h2>
            <p>
              {live === null
                ? "Nothing runs yet."
                : stopped
                  ? `v${live} is the live version, but the workflow is stopped.`
                  : `New runs start on v${live}.`}
            </p>
          </>
        ) : null}
        {body}
        {noneWaiting}
      </div>
    </section>
  );
}

/**
 * What starts new runs while a version awaits approval; a stopped workflow starts none. With send
 * approval off, making the version live is the other way it ends.
 */
function untilApproved(live: number | null, stopped: boolean, approvalRequired: boolean): string {
  const until = approvalRequired ? "Until then" : "Until it is approved or made live";
  if (stopped) return "The workflow is stopped, so no new runs start.";
  if (live === null) return `${until}, nothing runs.`;
  return `${until}, new runs keep starting on v${live}.`;
}

/**
 * What each warning on a send step means (ADR 0054, amendments of 2026-11-24). None stops the
 * preview from being confirmed.
 */
const SEND_WARNING_TEXT: Record<SendPreview["sends"][number]["warnings"][number], string> = {
  body_looks_like_html:
    "Its body has HTML tags and it has no HTML body, so recipients will see the tags as written. Move the HTML to the HTML body.",
  tracking_needs_html:
    "Tracking is on, but without an HTML body none of its opens or clicks can be tracked.",
  template_syntax_sent_as_written:
    "Its subject, body, or HTML body has a tag such as {% if %}, which sending does not fill in, so recipients will see it as written. Write the text every recipient should read.",
};

/** What confirming a preview does, as its button says it. */
function confirmLabel(preview: SendPreview, expected: number): string {
  const version = preview.workflow?.version ?? expected;
  return preview.approvalRequired
    ? `Request approval for v${version}`
    : `Make v${version} live and start sending`;
}

function PreviewView({
  phase,
  reviewVersion,
  expected,
  pendingHere,
  headingRef,
  onConfirm,
  onCancel,
}: {
  phase: PreviewPhase;
  reviewVersion: (version: number, containsSends: boolean) => ReactNode;
  expected: number;
  pendingHere: boolean;
  headingRef: (element: HTMLElement | null) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const headingId = useId();
  const { preview, confirmation, replaced, confirming } = phase;
  const version = preview.workflow?.version ?? expected;
  const live = preview.workflow?.liveVersion ?? null;
  const { recipients } = preview;
  const hasBranchSends = preview.sends.some((send) => send.branchPath?.length);
  const hasVariables = preview.sends.some((send) =>
    [send.subject, send.body, send.html ?? ""].some((part) => part.includes("{{")),
  );
  return (
    <section className="activation-preview stack-tight" aria-labelledby={headingId}>
      <h3 id={headingId} tabIndex={-1} ref={headingRef}>
        {`What making v${version} live sends`}
      </h3>
      {replaced ? (
        <p className="version-note">
          The preview expired or changed, so nothing was made live. This is the current preview:
          confirm again if it is still what you want.
        </p>
      ) : null}
      {version === expected ? null : (
        <p className="version-note">{`This preview is of v${version}, saved after this page loaded.`}</p>
      )}
      <ul className="summary-list" aria-label="Preview summary">
        <li>
          <span className="summary-label">Version</span>
          <span className="summary-value">
            {`v${version} would go live. `}
            {live === null ? "No version is live now." : `v${live} is live now.`}
          </span>
        </li>
        {recipients.localTime && (
          <li>
            <span className="summary-label">Schedule</span>
            <span className="summary-value">
              <AuthorText mono>{`${recipients.localTime} (${recipients.timezone})`}</AuthorText>
              {recipients.scheduledAt === undefined ? null : (
                <> · {formatDateTime(recipients.scheduledAt)}</>
              )}
            </span>
          </li>
        )}
        {recipients.audience && (
          <li>
            <span className="summary-label">Audience</span>
            <span className="summary-value">
              <AuthorText>{recipients.audience}</AuthorText>. Eligibility is checked at the
              scheduled time.
            </span>
          </li>
        )}
        {recipients.customersWithTriggerEventLast30Days === undefined ? null : (
          <li>
            <span className="summary-label">{recipients.exact ? "Recipients" : "Estimate"}</span>
            <span className="summary-value">
              {`${recipients.customersWithTriggerEventLast30Days} customers had `}
              {recipients.triggerEvent === undefined ? (
                "its trigger event"
              ) : (
                <AuthorText mono>{recipients.triggerEvent}</AuthorText>
              )}
              {" in the last 30 days"}
              {recipients.exact ? "." : ". It is an estimate, and can change before mail is sent."}
            </span>
          </li>
        )}
      </ul>
      {reviewVersion(version, true)}
      <p>
        Just before sending, the email is skipped if the customer has been deleted, has no address,
        has unsubscribed, or the address is suppressed. The sending domain must still be verified.
      </p>
      {hasBranchSends && <p>These are possible emails. Each run sends the emails on its path.</p>}
      {hasVariables && (
        <p className="muted">
          Each email is shown as written: its {"{{ }}"} variables are filled in for each customer
          when it is sent.
        </p>
      )}
      <ol
        className="activation-sends"
        aria-label={hasBranchSends ? "Possible emails" : "Emails it sends"}
      >
        {preview.sends.map((send) => (
          <li key={send.stepId} aria-labelledby={`${headingId}-${send.stepId}`}>
            <h4 id={`${headingId}-${send.stepId}`}>
              Send step <code>{send.stepId}</code>
            </h4>
            {send.branchPath?.length ? (
              <p className="muted">
                {send.branchPath
                  .map(({ stepId, branch }) => `${stepId}: ${branch === "yes" ? "Yes" : "No"}`)
                  .join(" → ")}
              </p>
            ) : null}
            {send.warnings.length === 0 ? null : (
              <ul className="send-warnings" aria-label={`Warnings on send step ${send.stepId}`}>
                {send.warnings.map((code) => (
                  <li key={code}>{SEND_WARNING_TEXT[code]}</li>
                ))}
              </ul>
            )}
            <SendEmailStep
              mode="view"
              step={{
                id: send.stepId,
                type: "send_email",
                from: send.from,
                subject: send.subject,
                body: send.body,
                ...(send.html === undefined ? {} : { html: send.html }),
              }}
            />
          </li>
        ))}
      </ol>
      {preview.warnings.includes("sender_not_verified") ? (
        <p className="form-error">
          A send step&rsquo;s sender domain is not a verified sending domain of this workspace, so
          confirming will be refused until it is.
        </p>
      ) : null}
      <p>
        {preview.approvalRequired
          ? `Confirming requests an approval. Approvers are sent a link to approve it, and v${version} goes live only when one of them approves it. The dashboard cannot approve.`
          : `Confirming makes v${version} live at once: new runs start on it and send these emails.`}
        {pendingHere
          ? preview.approvalRequired
            ? " The links already mailed for it stop working."
            : " The approval requested for it is cancelled, and its links stop working."
          : ""}
      </p>
      <p className="field-hint">{`You can confirm this preview until ${formatDateTime(confirmation.expiresAt)}.`}</p>
      <div className="activation-actions">
        <Button variant="primary" disabled={confirming} onClick={onConfirm}>
          {confirming ? "Confirming…" : confirmLabel(preview, expected)}
        </Button>
        <Button disabled={confirming} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </section>
  );
}

/**
 * What making the version live did. It stays in the panel's place until the person leaves the
 * page. Green is for a version that is live; a request for approval is not.
 */
function ActivationResult({
  phase,
  stopped,
  statusRef,
}: {
  phase: Extract<Phase, { kind: "done" }>;
  stopped: boolean;
  statusRef: (element: HTMLElement | null) => void;
}) {
  const titleId = useId();
  const { version, asked, liveBefore, approval } = phase;
  return (
    <div
      className={approval === null ? "notice stack-tight" : "stack-tight"}
      role="status"
      aria-labelledby={titleId}
      tabIndex={-1}
      ref={statusRef}
    >
      <p id={titleId}>
        <strong>
          {approval === null ? `v${version} is live` : `Approval requested for v${version}`}
        </strong>
      </p>
      <p>
        {approval === null
          ? `New runs start on v${version}. Runs already started keep their version.${
              version === asked
                ? ""
                : // Only a version with no send step goes live without a preview, so one
                  // saved between the page's check and the call can (workflows.activate
                  // names no version).
                  ` v${version} was saved after this page loaded, and it is the version that went live, not v${asked}. It sends no email.`
            }`
          : `Approvers are sent a link to approve it, and v${version} goes live when one of them approves it. The dashboard cannot approve. ${untilApproved(liveBefore, stopped, true)}`}
      </p>
    </div>
  );
}
