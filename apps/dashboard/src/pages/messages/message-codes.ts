// SPDX-License-Identifier: AGPL-3.0-only
import type {
  Message,
  MessagesQuery,
  MessageWithRunLog,
  RunLogEntry,
} from "../../project/project-client";
import type { StatusTone } from "../../ui/Status";

// The server's codes for a message and the run it belongs to, and the dashboard's words for
// them. The dashboard may not import core (ADR 0018), so these are copies of what core writes:
// a message's states and the late confirmation (core/src/messages/states.ts), its reasons as the
// API shows them (core/src/messages/view-reasons.ts, ADR 0077), and the outcomes a
// run logs: `started` (core/src/commands/events.ts), a delay, condition or exit
// (core/src/engine/run.ts), and a stopped workflow or a missing version
// (core/src/commands/due-work.ts). The tables are keyed by the API's own types where it has
// them, so a new state or delivery result fails the type check. A run that never started, as
// the customer was already in the workflow, logs `skipped:already_active`
// (core/src/commands/events.ts). A code this build does not know is shown as the API gives
// it, and never read as a send that did not happen.

const STATE_WORDS: Record<Message["state"], string> = {
  queued: "Queued",
  waiting: "Waiting",
  sending: "Sending",
  accepted: "Accepted",
  unknown: "Outcome unknown",
  failed: "Failed",
  skipped: "Skipped",
};

/** The states a message can be in, in the order a send goes through them. */
export const STATE_CODES = Object.keys(STATE_WORDS) as Message["state"][];

/** A message's state in words, or null for one this build does not know. */
export function stateWords(state: string): string | null {
  return Object.hasOwn(STATE_WORDS, state) ? STATE_WORDS[state as Message["state"]] : null;
}

/** The dot of a message's state: the danger one for a failure, neutral otherwise. */
export function stateTone(state: string): StatusTone {
  return state === "failed" ? "danger" : "hollow";
}

/** Each reason a message's state carries, in words. */
export const REASON_WORDS: Readonly<Record<string, string>> = {
  customer_missing: "customer missing",
  no_address: "no email address",
  unsubscribed: "unsubscribed",
  suppressed: "address suppressed",
  workflow_stopped: "workflow stopped",
  sender_not_verified: "sender not verified",
  content_too_large: "content too large",
  plan_limit: "plan limit reached",
  unavailable: "sending was unavailable",
  rejected: "it was rejected",
  retries_exhausted: "no retries left",
  outcome_unknown: "the outcome stayed unknown",
  unconfirmed: "the send got no clear answer",
};

/** Each engagement messages.list filters by, in words: the messages with that fact. */
export const ENGAGEMENT_WORDS: Readonly<Record<NonNullable<MessagesQuery["engagement"]>, string>> =
  {
    sent: "Sent",
    sent_delivered: "Sent and reported delivered",
    sent_bounced: "Sent and bounced",
    sent_complained: "Sent and complained about",
    sent_human_opened: "Sent with open tracking and opened by a person (estimate)",
    sent_human_clicked: "Sent with a tracked link and clicked by a person (estimate)",
    bounced: "Bounced",
    complained: "Complained",
    unsubscribed: "Unsubscribed by its own link",
    clicked: "Clicked, a machine's click included",
    // The scanner list holds no user agents yet (ADR 0046), so the API calls it an estimate too.
    human_clicked: "Clicked, not by a machine (an estimate)",
    opened: "Opened, a machine's open included (an estimate)",
    // With Apple Mail's privacy protections on, a reader's open looks like a machine's: an undercount.
    human_opened: "Opened, not by a machine (an estimate)",
  };

/** The reasons of a failure after which the message was not taken to be sent. */
export const NOT_SENT_FAILURES: readonly string[] = [
  "rejected",
  "unavailable",
  "retries_exhausted",
];

/**
 * Whether a message in `state` with `reason` may have been taken by the provider although it did
 * not end accepted: its outcome is, or stayed, unknown (ADR 0012). Such a message is never called
 * not sent, so no one sends it again by hand.
 */
export function mayHaveBeenSent(state: string, reason: string | null): boolean {
  return state === "unknown" || (state === "failed" && reason === "outcome_unknown");
}

type DeliveryStatus = NonNullable<Message["deliveryStatus"]>;

const DELIVERY_WORDS: Record<DeliveryStatus, [words: string, tone: StatusTone]> = {
  delayed: ["Delayed", "hollow"],
  soft_bounced: ["Soft bounce", "hollow"],
  delivered: ["Delivered", "success"],
  content_rejected: ["Content rejected", "danger"],
  bounced: ["Bounced", "danger"],
  complained: ["Complaint", "danger"],
};

/** Whether `status` is a delivery result this build knows. */
export function isKnownDelivery(status: string): status is DeliveryStatus {
  return Object.hasOwn(DELIVERY_WORDS, status);
}

/** A delivery result in words, with its dot: green for Delivered only. */
export function deliveryWords(status: DeliveryStatus): [words: string, tone: StatusTone] {
  return DELIVERY_WORDS[status];
}

/** A step-log outcome, `state` or `state:reason`, as its two parts. */
export function parseOutcome(outcome: string): { state: string; reason: string | null } {
  const colon = outcome.indexOf(":");
  return colon < 0
    ? { state: outcome, reason: null }
    : { state: outcome.slice(0, colon), reason: outcome.slice(colon + 1) };
}

/** The outcome logged for a send the provider confirmed after the window in which it bills. */
const LATE_SEND_OUTCOME = "accepted:late";

/** What a late confirmation means, in the log and in the verdict. */
export const LATE_CONFIRMATION = "the provider confirmed the send late";

/**
 * Whether the provider confirmed the message's send late. The message's state does not change
 * then; only its step's log says so. The log names steps, not messages, and a run has one
 * message per step.
 */
export function wasConfirmedLate(message: MessageWithRunLog): boolean {
  return message.runLog.some(
    (entry) => entry.stepId === message.stepId && entry.outcome === LATE_SEND_OUTCOME,
  );
}

/** The states a run or a step logs that a message does not have. */
const RUN_STATE_WORDS: Readonly<Record<string, string>> = {
  started: "Run started",
  // Logged for a delay that ended and for the run's own end, which the log does not tell apart.
  completed: "Completed",
  exited: "Run exited",
};

/** The reasons only a run fails with: `failed` with one of them is the run's, not a send's. */
const RUN_FAILURE_REASONS: readonly string[] = ["step_missing", "version_missing"];

/** A step-log state in words, or null for one this build does not know. */
export function logStateWords(state: string, reason: string | null): string | null {
  if (state === "failed" && reason !== null && RUN_FAILURE_REASONS.includes(reason)) {
    return "Run failed";
  }
  return (
    stateWords(state) ?? (Object.hasOwn(RUN_STATE_WORDS, state) ? RUN_STATE_WORDS[state]! : null)
  );
}

/** Each reason a step-log outcome carries, in words: a message's, and a run's. */
export const LOG_REASON_WORDS: Readonly<Record<string, string>> = {
  ...REASON_WORDS,
  delay: "delay",
  condition_met: "condition met",
  condition_not_met: "condition not met",
  exit_step: "exit step",
  step_missing: "step missing",
  version_missing: "version missing",
  late: LATE_CONFIRMATION,
  already_active: "already in the workflow",
};

/**
 * A message's strongest engagement, from its first-time facts: a person's click, a person's
 * open, a machine's click, then a machine's open (a click or open recorded, none of them taken
 * for a person's). Null when none is recorded, which is no evidence that no one read it: open
 * tracking may be off, or the mail app blocks images. Every one is an estimate (ADR 0046): an
 * open in Apple Mail with its privacy protection on looks like Apple's mail proxy, and some
 * link scanners cannot be told from a person yet.
 */
export function strongestEngagement(facts: Message["facts"]): Engagement | null {
  if (facts.firstHumanClickAt !== null) return "human_click";
  if (facts.firstHumanOpenAt !== null) return "human_open";
  if (facts.firstClickAt !== null) return "machine_click";
  if (facts.firstOpenAt !== null) return "machine_open";
  return null;
}

/** A message's strongest engagement, strongest first. */
export type Engagement = "human_click" | "human_open" | "machine_click" | "machine_open";

/** Each engagement as a list row says it, and as a screen reader hears it. */
export const ENGAGEMENT_ROW_WORDS: Readonly<Record<Engagement, [seen: string, heard: string]>> = {
  human_click: ["clicked (human, est.)", "clicked (human, estimate)"],
  human_open: ["opened (human, est.)", "opened (human, estimate)"],
  machine_click: ["clicked (machine, est.)", "clicked (machine, estimate)"],
  machine_open: ["opened (machine, est.)", "opened (machine, estimate)"],
};

/**
 * Each outcome the server logs, `state` or `state:reason`, explained in a line: what happened
 * and what follows from it. Keyed by the whole outcome, since one reason means different things
 * under different states (`queued:unavailable` is tried again, `failed:…` is not). An
 * outcome that may have been sent is never said to be unsent (ADR 0012). An outcome this build
 * does not know has no line.
 */
const OUTCOME_EXPLANATIONS: Readonly<Record<string, string>> = {
  started: "An event started this run.",
  // Core logs it under the run it did not start, so no message's log holds it yet; kept so the
  // words cover every outcome core writes.
  "skipped:already_active": "The customer was already in this workflow, so no new run started.",
  "waiting:delay": "The run waits here until the delay is over.",
  // The run's own end; a delay that ended logs the same, and the step log tells them apart.
  completed: "The run ended here.",
  "completed:branch_yes": "The run took the Yes path.",
  "completed:branch_no": "The run took the No path.",
  "completed:condition_met": "The customer met the condition, so the run went on.",
  "exited:condition_not_met":
    "The customer did not meet the condition, or no longer exists, so the run ended here.",
  "exited:exit_step": "The run reached an exit step and ended.",
  "exited:workflow_stopped": "The workflow was stopped, so the run ended.",
  "failed:step_missing": "The run's next step is not in its version, so the run ended.",
  "failed:version_missing": "The version the run started on is gone, so the run ended.",
  queued: "Waiting its turn to be sent.",
  "queued:unavailable": "Sending could not take it for now, so it will be tried again.",
  "waiting:plan_limit":
    "The workspace reached its plan's limit, so it waits and is not sent while the limit stands.",
  sending: "The send to the provider started, waiting for its answer.",
  accepted: "The provider took the message to deliver. Whether it was delivered comes later.",
  // 72 hours is core's UNKNOWN_OUTCOME_WINDOW_MS (core/src/engine/run.ts).
  "accepted:late": "The provider confirmed the send late, after the 72-hour window.",
  "unknown:unconfirmed":
    "The send got no clear answer, so it may have been sent. It is not sent again by itself.",
  "failed:rejected": "The message was refused, so it was not sent.",
  // A day is core's UNAVAILABLE_RETRY_WINDOW_MS (core/src/messages/retries.ts).
  "failed:unavailable":
    "Sending could not take it for a day after the first try, so it was not sent.",
  "failed:retries_exhausted": "It was tried again until no tries were left, so it was not sent.",
  "failed:outcome_unknown":
    "The outcome stayed unknown, so it may have been sent. It is not sent again.",
  "skipped:customer_missing": "The customer no longer exists, so nothing was sent.",
  "skipped:no_address": "The customer has no email address, so nothing was sent.",
  "skipped:unsubscribed": "The customer had unsubscribed, so nothing was sent.",
  "skipped:suppressed": "The address is on the suppression list, so nothing was sent.",
  "skipped:workflow_stopped": "The workflow was stopped before the send, so nothing was sent.",
  "skipped:sender_not_verified": "The sender's domain is not verified, so nothing was sent.",
  "skipped:content_too_large":
    "The text or HTML body would be longer than 500,000 characters with this customer's variables filled in, so nothing was sent. To send later emails to this customer, shorten the values or use fewer variables.",
  "skipped:plan_limit": "The workspace reached its plan's limit, so nothing was sent.",
};

/** A `completed` that ends a delay the step was waiting on, rather than the run. */
const DELAY_OVER = "The delay is over, so the run went on.";

/**
 * The line that explains each entry of a step log, in its order, or null for an outcome this
 * build does not know. A delay that ended and the run's own end are both logged `completed`:
 * a `completed` on a step that is waiting on its delay ends the delay, any other ends the run.
 */
export function outcomeExplanations(entries: readonly RunLogEntry[]): (string | null)[] {
  const waiting = new Set<string>();
  return entries.map(({ stepId, outcome }) => {
    if (outcome === "waiting:delay") waiting.add(stepId);
    if (outcome === "completed" && waiting.delete(stepId)) return DELAY_OVER;
    return Object.hasOwn(OUTCOME_EXPLANATIONS, outcome) ? OUTCOME_EXPLANATIONS[outcome]! : null;
  });
}
