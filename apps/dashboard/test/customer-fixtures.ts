// SPDX-License-Identifier: AGPL-3.0-only
import { screen, within } from "@testing-library/react";
import { expect, type Mock } from "vitest";
import { createFakeProjectClient, type FakeProjectData } from "../src/project/fake-project-client";
import type {
  Customer,
  Message,
  Page,
  ProjectClient,
  Run,
  RunLogEntry,
  TrackedEvent,
} from "../src/project/project-client";
import { DAY, PROJECT, T0 } from "./workflow-fixtures";

/** Subscribed, with attributes. */
export const ADA: Customer = {
  id: "user_ada",
  email: "ada@example.test",
  attributes: { plan: "pro", seats: 3, trial: false, referrer: null },
  unsubscribed: false,
  unsubscribedAt: null,
  createdAt: T0,
  updatedAt: T0 + DAY,
};

/** Unsubscribed on day 2, with no email address or attributes. */
export const BEN: Customer = {
  id: "user_ben",
  email: null,
  attributes: {},
  unsubscribed: true,
  unsubscribedAt: T0 + 2 * DAY,
  createdAt: T0 + DAY,
  updatedAt: T0 + 2 * DAY,
};

export function customer(n: number): Customer {
  return { ...ADA, id: `user_${String(n).padStart(3, "0")}`, createdAt: T0 + n, updatedAt: T0 + n };
}

export const SIGNUP: TrackedEvent = {
  id: "evt_1",
  customerId: ADA.id,
  name: "signup.completed",
  properties: { source: "ads", step: 2 },
  propertiesOmitted: false,
  receivedAt: T0 + DAY,
};

/** Its properties were too long to list. */
export const UPLOAD: TrackedEvent = {
  id: "evt_2",
  customerId: BEN.id,
  name: "file.uploaded",
  properties: null,
  propertiesOmitted: true,
  receivedAt: T0 + 2 * DAY,
};

export function event(n: number, customerId = ADA.id): TrackedEvent {
  return { ...SIGNUP, id: `evt_${String(n).padStart(3, "0")}`, customerId, receivedAt: T0 + n };
}

const MESSAGE: Message = {
  id: "msg_1",
  runId: "run_1",
  customerId: ADA.id,
  workflowId: "welcome",
  version: 1,
  stepId: "send-welcome",
  state: "accepted",
  reason: null,
  attemptId: "att_1",
  attemptCount: 1,
  nextAttemptAt: null,
  retryUntil: null,
  deliveryStatus: "delivered",
  facts: {
    acceptedAt: T0 + DAY + 2000,
    sentAt: T0 + DAY + 3000,
    deliveredAt: T0 + DAY + 4000,
    delayedAt: null,
    softBouncedAt: null,
    bouncedAt: null,
    complainedAt: null,
    rejectedAt: null,
    unsubscribedAt: null,
    firstClickAt: null,
    firstHumanClickAt: null,
    firstOpenAt: null,
    firstHumanOpenAt: null,
  },
  createdAt: T0 + DAY,
  updatedAt: T0 + DAY,
};

export const DELIVERED = MESSAGE;
/** Skipped later, because the customer unsubscribed. */
export const SKIPPED: Message = {
  ...MESSAGE,
  id: "msg_2",
  stepId: "send-reminder",
  state: "skipped",
  reason: "unsubscribed",
  attemptId: null,
  attemptCount: 0,
  deliveryStatus: null,
  facts: { ...MESSAGE.facts, acceptedAt: null, sentAt: null, deliveredAt: null },
  createdAt: T0 + 3 * DAY,
  updatedAt: T0 + 3 * DAY,
};

/**
 * The step log of `run_1` as the engine writes it (core/src/engine/run.ts): a send step logs
 * `queued` and the run goes on at once, so the next delay is logged before the send's own
 * `sending` and `accepted`; the run's end is logged as `completed` on its last step.
 */
export const RUN_LOG: RunLogEntry[] = [
  { stepId: "trigger", outcome: "started", at: T0 },
  { stepId: "wait-a-day", outcome: "waiting:delay", at: T0 },
  { stepId: "wait-a-day", outcome: "completed", at: T0 + DAY },
  { stepId: "send-welcome", outcome: "queued", at: T0 + DAY },
  { stepId: "wait-two-days", outcome: "waiting:delay", at: T0 + DAY },
  { stepId: "send-welcome", outcome: "sending", at: T0 + DAY + 1000 },
  { stepId: "send-welcome", outcome: "accepted", at: T0 + DAY + 2000 },
  { stepId: "wait-two-days", outcome: "completed", at: T0 + 3 * DAY },
  { stepId: "send-reminder", outcome: "skipped:unsubscribed", at: T0 + 3 * DAY },
  { stepId: "send-reminder", outcome: "completed", at: T0 + 3 * DAY },
];

/** Ada's pass through welcome v1, completed at its last step on day 3. */
export const COMPLETED_RUN: Run = {
  eventId: SIGNUP.id,
  id: "run_1",
  workflowId: "welcome",
  version: 1,
  customerId: ADA.id,
  status: "completed",
  reason: null,
  currentStepId: "send-reminder",
  waitingUntil: null,
  quarantinedAt: null,
  startedAt: T0,
  updatedAt: T0 + 3 * DAY,
};

/** In trial v2 now, at its delay until day 5. */
export const WAITING_RUN: Run = {
  ...COMPLETED_RUN,
  id: "run_2",
  workflowId: "trial",
  version: 2,
  status: "waiting",
  currentStepId: "wait-a-day",
  waitingUntil: T0 + 5 * DAY,
  startedAt: T0 + 4 * DAY,
  updatedAt: T0 + 4 * DAY,
};

/** Waiting in trial v2, but quarantined on day 6 after its wake failed too often (ADR 0011). */
export const QUARANTINED_RUN: Run = {
  ...WAITING_RUN,
  id: "run_3",
  waitingUntil: null,
  quarantinedAt: T0 + 6 * DAY,
  startedAt: T0 + 5 * DAY,
  updatedAt: T0 + 6 * DAY,
};

/** Exited welcome v1 at its condition on day 2. */
export const EXITED_RUN: Run = {
  ...COMPLETED_RUN,
  id: "run_4",
  status: "exited",
  reason: "condition_not_met",
  currentStepId: "check-plan",
  startedAt: T0 + 2 * DAY,
  updatedAt: T0 + 2 * DAY,
};

/** Failed in welcome v1: its step was missing from its version. */
export const FAILED_RUN: Run = {
  ...COMPLETED_RUN,
  id: "run_5",
  status: "failed",
  reason: "step_missing",
  currentStepId: "send-gone",
  startedAt: T0 + 3 * DAY,
  updatedAt: T0 + 3 * DAY,
};

/** The `n`th run of welcome v1, completed: a higher `n` started later. */
export function run(n: number, customerId = ADA.id): Run {
  return {
    ...COMPLETED_RUN,
    id: `run_${String(n).padStart(3, "0")}`,
    customerId,
    startedAt: T0 + n,
    updatedAt: T0 + n,
  };
}

/** The fake with PROJECT holding `data`'s rows. */
export function customerProject({
  customers = [ADA, BEN],
  events = [SIGNUP, UPLOAD],
  messages = [DELIVERED, SKIPPED],
  runs = [],
  runLogs = { [MESSAGE.runId]: RUN_LOG },
  pageSize,
}: {
  customers?: Customer[];
  events?: TrackedEvent[];
  messages?: Message[];
  runs?: Run[];
  /** Each run's step log, by run ID. */
  runLogs?: Record<string, RunLogEntry[]>;
  pageSize?: number;
} = {}): ProjectClient {
  const data: FakeProjectData = {
    customers: { [PROJECT.id]: customers },
    events: { [PROJECT.id]: events },
    messages: { [PROJECT.id]: messages },
    runs: { [PROJECT.id]: runs },
    runLogs: { [PROJECT.id]: runLogs },
    ...(pageSize === undefined ? {} : { pageSize }),
  };
  return createFakeProjectClient(data);
}

/**
 * Checks that a paged read sent no cursor first, then each time the `nextCursor` of the
 * page it read before, whatever the cursors look like.
 */
export async function expectCursorsFromEachPageBefore<A extends unknown[]>(
  read: Mock<(...args: A) => Promise<Page<unknown>>>,
  cursorOf: (args: A) => string | undefined,
): Promise<void> {
  const pages = await Promise.all(
    read.mock.results.map((result) => result.value as Promise<Page<unknown>>),
  );
  expect(read.mock.calls.map(cursorOf)).toEqual([
    undefined,
    ...pages.slice(0, -1).map((page) => page.nextCursor),
  ]);
}

/** The sentence of each row of a customer's activity, without the words only a screen reader hears. */
export async function activityLines(): Promise<string[]> {
  const list = await screen.findByRole("list", { name: "Activity" });
  return within(list).getAllByRole("listitem").map(activitySentence);
}

/** A row's sentence as it is seen: its words for screen readers and its folded JSON left out. */
export function activitySentence(row: HTMLElement): string {
  const sentence = row.querySelector("p");
  if (sentence === null) throw new Error("The row has no sentence");
  const seen = sentence.cloneNode(true) as HTMLElement;
  for (const hidden of seen.querySelectorAll(".visually-hidden")) hidden.remove();
  // As a browser lays it out: a run of spaces is one.
  return (seen.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** How the activity says `DELIVERED` and `SKIPPED`. */
export const DELIVERED_LINE = "Message from send-welcome in welcome v1 · Delivered";
export const SKIPPED_LINE = "Message from send-reminder in welcome v1 · Not sent: unsubscribed";
