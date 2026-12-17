// SPDX-License-Identifier: AGPL-3.0-only
import {
  ineligibilityReason,
  isRunStopped,
  SEND_LEASE_MS,
  UNKNOWN_OUTCOME_WINDOW_MS,
} from "../engine/run";
import type { MessageState } from "../messages/states";
import type { SendEmailStep } from "../engine/definition";
import type { RunRecord } from "../records";
import { retryAfterRefusal } from "../messages/retries";
import { transitionMessage, updateMessage } from "../messages/transitions";
import type {
  OutgoingEmail,
  ProjectCommand,
  ProjectTx,
  SendContext,
  SendResult,
  SendStream,
  SendTags,
} from "../ports";
import { nextBudgetCheckAt } from "./send-budget";
import { allowedTracking, type TrackingSettings } from "../tracking/settings";
import { projectTracking } from "./project-settings";
import { hashUnsubscribeToken, mintUnsubscribeToken } from "../unsubscribe/one-click";
import { isVerifiedSender } from "./sender-replica";
import { isHeldByPause } from "./pause";
import { renderEmail } from "../templates/render";

export type ClaimSendResult =
  | {
      status: "claimed";
      email: OutgoingEmail;
      tags: SendTags;
      context: SendContext;
      /**
       * The attempt's one-click unsubscribe token on the marketing stream, from
       * which delivery builds the `List-Unsubscribe` headers (ADR 0036); null on
       * the transactional stream. Only its hash is stored.
       */
      unsubscribeToken: string | null;
      /**
       * Whether this attempt may carry the pixel and rewritten links, decided from the project's
       * settings, the send step, and the customer when the message was claimed (ADR 0046).
       * Delivery tracks at most this, and only while the installation has a tracking origin
       * (ADR 0055).
       */
      tracking: TrackingSettings;
    }
  | { status: "not_claimable"; state: MessageState | null }
  /**
   * No local lease has a unit (ADR 0013): nothing was claimed or changed. The caller requests a
   * lease with `leaseKey` outside the transaction, installs its grant, and claims again.
   */
  | { status: "budget_needed"; leaseKey: string }
  /**
   * The message waits at the plan limit (`waiting:plan_limit`). With `registerWaiting`, the caller
   * registers the project as waiting with the budget: after the budget's own `exhausted` answer,
   * and on a redelivery, so a lost registration is retried. A message held because the store's
   * pending request was already answered `exhausted` asks nothing; the store's wake also registers
   * again every `BUDGET_CHECK_MS` while messages wait.
   */
  | { status: "waiting_for_budget"; registerWaiting: boolean };

/** What the delivery consumer records for one attempt: the adapter's result, or that the adapter threw. */
export type AttemptResult = SendResult | { status: "adapter_error" };

/**
 * How long a message accepted by the provider's response may wait for its Send
 * event before the operator is alerted that events are not arriving (ADR 0038).
 */
export const SEND_EVENT_WINDOW_MS = 60 * 60 * 1000;
/**
 * Workflow messages go to the marketing stream until the transactional stream
 * is defined (docs/architecture.md, open decisions): the stricter of the two.
 */
const WORKFLOW_STREAM: SendStream = "marketing";

/**
 * The last step before the provider call (ADR 0011): rechecks eligibility and
 * that the sender is on a verified domain of the workspace (ADR 0034), from the
 * project store's replica, immediately before sending, then holds the message
 * as `waiting:paused` while its workflow or project is paused (ADR 0044), and otherwise
 * persists `attempt_id` and a lease. The checks run in ADR 0062's order: final
 * skips first, so a held message is one that would otherwise be sent.
 * Only a `queued` message past its retry backoff can
 * be claimed, so duplicate or early jobs are no-ops. Each attempt of a marketing
 * message gets a new unsubscribe token; an attempt is made again only after the
 * previous one was definitely not sent, so replacing the stored hash breaks no
 * link a recipient has. The attempt records `provider`, the name of the email
 * provider the caller sends through, for the alerts of its outcome. The claimed email has its
 * variables filled in for the rechecked customer and the run's trigger event (ADR 0072).
 * A closed workspace's store claims nothing (ADR 0064). ADR 0062's kill switches are not built.
 *
 * With `reserveBudget`, which the caller sets when its root has a send budget, ADR 0062's step
 * 7 comes last: one unit is reserved for the attempt from an unexpired local lease, or nothing is
 * claimed and the caller is asked for a lease (`budget_needed`). When the caller says the budget
 * answered `exhausted` to the store's pending request (`exhaustedLeaseKey`), and no lease was
 * installed since, the message waits as `waiting:plan_limit`; so does any later message while
 * that answer stands and no release is under way, without asking the budget again. Without
 * `reserveBudget` nothing is reserved, as on a root without a budget (ADR 0013).
 */
export const claimSend: ProjectCommand<ClaimSendInput, ClaimSendResult> = async (
  tx,
  input,
  env,
) => {
  const result = await claimMessage(tx, input, env);
  // A claim that reserved a unit lets the release of plan-limited messages go on with its next
  // batch; one that found the budget exhausted stopped it (ADR 0013).
  if (
    input.reserveBudget &&
    result.status === "claimed" &&
    (await tx.sendBudget.state()).planLimitedRelease === "released"
  ) {
    await tx.sendBudget.updateState({ planLimitedRelease: "pending" });
    await tx.wakeAt(env.clock.now());
  }
  return result;
};

export interface ClaimSendInput {
  messageId: string;
  provider: string;
  reserveBudget?: boolean;
  exhaustedLeaseKey?: string;
}

const claimMessage: ProjectCommand<ClaimSendInput, ClaimSendResult> = async (tx, input, env) => {
  const message = await tx.messages.get(input.messageId);
  if (input.reserveBudget && message?.state === "waiting" && message.reason === "plan_limit") {
    return { status: "waiting_for_budget", registerWaiting: true };
  }
  if (message === null || message.state !== "queued") {
    return { status: "not_claimable", state: message?.state ?? null };
  }
  if (message.notBefore !== null && message.notBefore > env.clock.now()) {
    return { status: "not_claimable", state: "queued" };
  }
  // A closed workspace claims nothing and changes nothing (ADR 0064): the message stays queued,
  // and its deadline enqueues it again once a reopen lets the wake run. The replica read here also
  // gives the verified domains below.
  const sender = await tx.senderReplica.get();
  if (sender.workspaceState === "closed") return { status: "not_claimable", state: "queued" };
  const run = await tx.runs.get(message.runId);
  const workflow = run ? await tx.workflows.get(run.workflowId) : null;
  // isRunStopped already treats a missing workflow as stopped; the null check narrows its type for the tracking below.
  if (run === null || workflow === null || isRunStopped(workflow, run)) {
    await transitionMessage(
      tx,
      env,
      message,
      { state: "skipped", reason: "workflow_stopped" },
      { deadlineAt: null },
    );
    return { status: "not_claimable", state: "skipped" };
  }
  const customer = await tx.customers.get(message.customerId);
  const blocked = await ineligibilityReason(tx, customer);
  if (blocked !== null || customer?.email == null) {
    // ineligibilityReason returns null only for a customer with an address.
    const reason = blocked ?? "no_address";
    await transitionMessage(tx, env, message, { state: "skipped", reason }, { deadlineAt: null });
    return { status: "not_claimable", state: "skipped" };
  }
  // A store that never received a replica has no verified domain, so it sends nothing (ADR 0034).
  if (!isVerifiedSender(sender, message.fromAddress)) {
    await transitionMessage(
      tx,
      env,
      message,
      { state: "skipped", reason: "sender_not_verified" },
      { deadlineAt: null },
    );
    return { status: "not_claimable", state: "skipped" };
  }
  // From, subject, and text were copied to the message row as written when it was made; the HTML
  // and the step's tracking are read from the run's pinned version instead (ADR 0054). Their
  // variables are filled in here, for the customer just rechecked and the run's trigger event
  // (ADR 0072): a part too long as filled in is a final skip, so it comes before any hold, and
  // before anything is reserved or attempted. Only this attempt's email holds the result: the row
  // keeps the content as written.
  const step = await pinnedSendStep(tx, run, message.stepId);
  const event = run.eventId === null ? null : await tx.events.get(run.eventId);
  const rendered = renderEmail(
    { subject: message.subject, body: message.body, html: step.html },
    {
      customer: { id: customer.id, email: customer.email, attributes: customer.attributes },
      event: event !== null && event.customerId === customer.id ? event.properties : null,
    },
  );
  if ("oversized" in rendered) {
    await transitionMessage(
      tx,
      env,
      message,
      { state: "skipped", reason: "content_too_large" },
      { deadlineAt: null },
    );
    return { status: "not_claimable", state: "skipped" };
  }
  // ADR 0062's steps 4 (kill switches) and 5 (sender-protection holds) are not built yet.
  // Step 6: the user's pause, of the workflow or of all the project's sending, holds a message
  // that would otherwise be sent (ADR 0044).
  // Waiting arms the end of its 72 hours, from when it first waited (`transitionMessage`).
  if (isHeldByPause(workflow, await tx.sendingPause.get())) {
    await transitionMessage(tx, env, message, { state: "waiting", reason: "paused" });
    return { status: "not_claimable", state: "waiting" };
  }
  const tracking = allowedTracking({
    project: await projectTracking(tx),
    // The workflow's own settings as they are now, not as they were when the run started.
    workflow: workflow.tracking,
    step,
    customerAttributes: customer.attributes,
    stream: WORKFLOW_STREAM,
  });
  const now = env.clock.now();
  const attemptId = env.ids.next("att");
  // Step 7, last: a unit of the workspace's budget for this attempt (ADR 0062, ADR 0013).
  if (
    input.reserveBudget &&
    !(await tx.sendBudget.reserve({ messageId: message.id, attemptId }, now))
  ) {
    const budget = await tx.sendBudget.state();
    const leaseKey = budget.pendingLeaseKey ?? env.ids.next("blk");
    if (budget.pendingLeaseKey === null) {
      await tx.sendBudget.updateState({ pendingLeaseKey: leaseKey });
      // A request that is never installed is asked again by the store's wake.
      await tx.wakeAt(nextBudgetCheckAt(now));
    }
    const answered = input.exhaustedLeaseKey === leaseKey;
    const known = budget.exhaustedLeaseKey === leaseKey && budget.planLimitedRelease === "idle";
    if (!answered && !known) return { status: "budget_needed", leaseKey };
    await transitionMessage(tx, env, message, { state: "waiting", reason: "plan_limit" });
    // The budget is exhausted again: a release under way stops here, and the registration that
    // follows, or the store's own check, brings the next wake (ADR 0013).
    await tx.sendBudget.updateState({ planLimitedRelease: "idle", exhaustedLeaseKey: leaseKey });
    await tx.wakeAt(nextBudgetCheckAt(now));
    return { status: "waiting_for_budget", registerWaiting: answered };
  }
  const unsubscribeToken = mintUnsubscribeToken(WORKFLOW_STREAM, env.ids);
  const claimed = await transitionMessage(
    tx,
    env,
    message,
    { state: "sending", reason: null },
    {
      toAddress: customer.email,
      attemptId,
      attemptCount: message.attemptCount + 1,
      firstAttemptedAt: message.firstAttemptedAt ?? now,
      attemptedAt: now,
      provider: input.provider,
      providerReason: null,
      unsubscribeTokenHash:
        unsubscribeToken === null ? null : hashUnsubscribeToken(unsubscribeToken),
      deadlineAt: now + SEND_LEASE_MS,
      notBefore: null,
    },
  );
  return {
    status: "claimed",
    email: {
      to: customer.email,
      from: claimed.fromAddress,
      subject: rendered.subject,
      text: rendered.text,
      ...(rendered.html === null ? {} : { html: rendered.html }),
    },
    tags: { projectId: env.scope.projectId, messageId: claimed.id, attemptId },
    context: {
      stream: WORKFLOW_STREAM,
      providerTenant: sender.providerTenant,
      providerRegion: sender.providerRegion,
    },
    unsubscribeToken,
    tracking,
  };
};

/**
 * The send step `stepId` of the run's pinned version, which is immutable, so a
 * message need not copy what it reads from it (ADR 0054). A message is made from
 * that step, and a version is never deleted, so a missing one is a broken store:
 * it throws rather than send something other than what was approved.
 */
export async function pinnedSendStep(
  tx: ProjectTx,
  run: Pick<RunRecord, "workflowId" | "version">,
  stepId: string,
): Promise<SendEmailStep> {
  const version = await tx.workflows.getVersion(run.workflowId, run.version);
  const step = version?.definition.steps.find((s) => s.id === stepId);
  if (step?.type !== "send_email") {
    throw new Error(`the send step of a message is missing from its run's pinned version`);
  }
  return step;
}

/**
 * Records the outcome of one attempt, fenced by `attempt_id`. The store owns
 * every retry, decided by `retryAfterRefusal`: a definite retryable rejection goes
 * back to `queued` with backoff, up to MAX_SEND_ATTEMPTS; an `unavailable` provider
 * requeues without using up an attempt until UNAVAILABLE_RETRY_WINDOW_MS after the
 * first attempt; a timeout, lost response, or adapter error becomes `unknown` and is
 * never resent (ADR 0012, ADR 0034). Acceptance writes no ledger row; the Send
 * event does, and an accepted message waits SEND_EVENT_WINDOW_MS for it (never
 * past ADR 0011's 72-hour deadline) before the operator is alerted.
 */
export const recordOutcome: ProjectCommand<
  {
    messageId: string;
    attemptId: string;
    /**
     * What this attempt was tracked for: `clicks` when a link was rewritten to the tracker
     * (ADR 0055), `opens` when the open pixel was added (ADR 0046).
     */
    tracked: { clicks: boolean; opens: boolean };
    result: AttemptResult;
  },
  { recorded: boolean }
> = async (tx, input, env) => {
  const message = await tx.messages.get(input.messageId);
  if (message === null || message.attemptId !== input.attemptId) return { recorded: false };
  const { result } = input;
  // Written with every outcome this records, so the row says what the latest recorded attempt
  // sent: a retry sent untracked is untracked. An outcome not recorded changes nothing.
  const tracked = { trackedClicks: input.tracked.clicks, trackedOpens: input.tracked.opens };
  const now = env.clock.now();

  // The end of the unknown window, and of an accepted message's wait for its Send event (ADR 0011).
  const unknownDeadline = (message.attemptedAt ?? now) + UNKNOWN_OUTCOME_WINDOW_MS;

  if (result.status === "accepted") {
    if (
      message.providerMessageId !== null &&
      message.providerMessageId !== result.providerMessageId
    ) {
      return { recorded: false };
    }
    const providerMessageId = result.providerMessageId;
    // A late response resolves `unknown`; a Send event may already have accepted the message.
    if (message.state === "sending" || message.state === "unknown") {
      await transitionMessage(
        tx,
        env,
        message,
        { state: "accepted", reason: null },
        {
          ...tracked,
          providerMessageId,
          deadlineAt: Math.min(now + SEND_EVENT_WINDOW_MS, unknownDeadline),
        },
      );
      return { recorded: true };
    }
    if (message.state === "accepted") {
      // Accepted by its Send event already, so nothing is left to wait for.
      await updateMessage(tx, env, message, { ...tracked, providerMessageId });
      return { recorded: true };
    }
    return { recorded: false };
  }

  if (message.state !== "sending") return { recorded: false };
  switch (result.status) {
    case "adapter_error":
      await transitionMessage(
        tx,
        env,
        message,
        { state: "unknown", reason: "adapter_error" },
        { ...tracked, deadlineAt: unknownDeadline },
      );
      break;
    case "unknown":
      await transitionMessage(
        tx,
        env,
        message,
        { state: "unknown", reason: "provider" },
        { ...tracked, providerReason: result.providerReason, deadlineAt: unknownDeadline },
      );
      break;
    case "unavailable": {
      const retry = retryAfterRefusal(message, "unavailable", now);
      if (retry === null) {
        await transitionMessage(
          tx,
          env,
          message,
          { state: "failed", reason: "provider_unavailable" },
          { ...tracked, providerReason: result.providerReason, deadlineAt: null },
        );
        break;
      }
      const { retryAt } = retry;
      await transitionMessage(
        tx,
        env,
        message,
        { state: "queued", reason: "provider_unavailable" },
        {
          ...tracked,
          providerReason: result.providerReason,
          unavailableAttemptCount: message.unavailableAttemptCount + 1,
          deadlineAt: retryAt,
          notBefore: retryAt,
        },
      );
      break;
    }
    case "rejected": {
      const retry = result.retryable ? retryAfterRefusal(message, "retryable", now) : null;
      if (!result.retryable) {
        await transitionMessage(
          tx,
          env,
          message,
          { state: "failed", reason: "provider_rejected" },
          { ...tracked, providerReason: result.providerReason, deadlineAt: null },
        );
      } else if (retry === null) {
        await transitionMessage(
          tx,
          env,
          message,
          { state: "failed", reason: "retries_exhausted" },
          { ...tracked, providerReason: result.providerReason, deadlineAt: null },
        );
      } else {
        const { retryAt } = retry;
        // No job now: when the backoff passes, the due-work pass re-enqueues it; until then claimSend refuses it.
        await transitionMessage(
          tx,
          env,
          message,
          { state: "queued", reason: "provider_retryable" },
          {
            ...tracked,
            providerReason: result.providerReason,
            deadlineAt: retryAt,
            notBefore: retryAt,
          },
        );
      }
      break;
    }
    default: {
      const unhandled: never = result;
      throw new Error(`Unhandled send result ${(unhandled as SendResult).status}`);
    }
  }
  return { recorded: true };
};
