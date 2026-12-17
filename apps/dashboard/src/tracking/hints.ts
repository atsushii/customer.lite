// SPDX-License-Identifier: AGPL-3.0-only
// Every sentence the dashboard says about what open and click tracking records (ADR 0046), so
// the slices of the plan in docs/architecture.md that change it change only this file. Opens
// (G8) and clicks (G7b) are recorded where the installation has a tracking host, and Messages
// filters by both. The Overview shows the project's human opens and clicks of the last 30 days,
// and a workflow's page its own: on Overview's last 30 days and as series of Metrics' chart.
// Messages, a message's page and a customer's activity show each message's strongest open or
// click, with ENGAGEMENT_ESTIMATE_NOTE under them.

/**
 * Under the Overview's figures, which show human opens and clicks: conversions are not recorded,
 * and so are not shown as 0.
 */
export const CONVERSIONS_NOT_RECORDED = "Conversions are not recorded yet.";

/**
 * Under an opens or clicks chart: metrics.get counts a message on the day it was first attempted,
 * so an open or a click recorded later joins that day, and recent days can still rise.
 */
export const ENGAGEMENT_COHORT =
  "Opens and clicks recorded later count on the day each message was first attempted, so recent days can still rise.";

/** Which engagement a sentence is about: the human opens or the human clicks. */
export type EngagementKind = "opens" | "clicks";

/** In place of an opens or clicks figure when no message could record one: never 0%. */
export function noneCouldRecord(kind: EngagementKind): string {
  return kind === "opens" ? "No message had open tracking" : "No message had a tracked link";
}

/** Beside the Metrics tab's opens or clicks choice when no message could record one. */
export function notMeasured(kind: EngagementKind): string {
  return kind === "opens"
    ? "Not measured: no message had open tracking"
    : "Not measured: no message had a tracked link";
}

/** In place of an opens or a clicks chart when the workflow's own tracking of it is off. */
export function notTrackedForWorkflow(kind: EngagementKind): string {
  return kind === "opens"
    ? "Opens are not tracked for this workflow."
    : "Clicks are not tracked for this workflow.";
}

/** In place of an opens or a clicks chart when no message of the period could record one. */
export function noneTrackedInPeriod(kind: EngagementKind): string {
  return kind === "opens"
    ? "No message sent in this period had open tracking."
    : "No message sent in this period had a tracked link.";
}

/**
 * Beside an open figure, always, as metrics.get's opens_unreliable caveat says (ADR 0046,
 * amendment of 2026-11-24).
 */
export const OPENS_ARE_ESTIMATES =
  "Opens are estimates: Apple Mail with its privacy protections on loads the image whether or not the email is read, so those opens count as a machine's, and human opens undercount Apple Mail readers. Mail apps that block images record no open. A quick open or click during the prefetch window (60 seconds by default after acceptance) can count as a machine's even when a person acted.";

/**
 * Beside a human click figure: as messages.list's human_clicked says, it is an estimate, since the
 * list of link scanners' user agents is still empty (ADR 0046), so some scanners count as people.
 */
export const HUMAN_CLICKS_ARE_ESTIMATES =
  "Human clicks are estimates too: some link scanners cannot be told from a person yet, so their clicks count as a person's.";

/**
 * Under a list of messages, or a message's summary, while one shows its engagement: why each is
 * an estimate, and which one a message shows.
 */
export const ENGAGEMENT_ESTIMATE_NOTE = `"est." marks an estimate. ${OPENS_ARE_ESTIMATES} ${HUMAN_CLICKS_ARE_ESTIMATES} Each message shows its strongest: a human click, a human open, a machine click, then a machine open.`;

/** At creation: opens and clicks need a tracking host (ADR 0055). */
export const TRACKING_NEEDS_A_HOST =
  "Opens and clicks are recorded where this installation has a tracking host.";

/**
 * How an open is recorded, and why the figures are estimates (ADR 0046, amendment of
 * 2026-11-24): with its privacy protections on, Apple Mail fetches the image whether or not the
 * email is read, and such an open cannot be told from a reader's, so it counts as a machine's.
 */
export const OPENS_HINT = `Where this installation has a tracking host, an invisible image at the end of the HTML part records when the email is opened. ${OPENS_ARE_ESTIMATES}`;

/**
 * How a click is recorded. Some links are never rewritten (ADR 0055), and an installation without
 * a tracking host rewrites none.
 */
export const CLICKS_HINT =
  "Where this installation has a tracking host, most links in the HTML part pass through it: it records the click, then sends the reader on to the link. Without one, no link is changed and no click is recorded. Unsubscribe links, links whose text is a web address, and links marked not to be tracked are left as they are.";
