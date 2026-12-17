// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  MESSAGE_STATES,
  MESSAGE_TRANSITIONS,
  messageOutcome,
  outranksDeliveryStatus,
  type MessageState,
} from "../src/messages/states";
import {
  insertMessage,
  transitionMessage,
  updateMessage,
  type MessageChange,
} from "../src/messages/transitions";
import type { CommandEnv, OutboxEntry, ProjectTx } from "../src/ports";
import type { MessageRecord, StepLogEntry } from "../src/records";

// The send state machine of ADR 0011, plus the late provider response that
// resolves `unknown` (ADR 0030). `queued → queued` is the re-enqueue.
const ADR_TRANSITIONS: [MessageState, MessageState][] = [
  ["queued", "queued"],
  ["queued", "sending"],
  ["queued", "skipped"],
  ["queued", "waiting"],
  ["waiting", "queued"],
  ["waiting", "skipped"],
  ["sending", "accepted"],
  ["sending", "queued"],
  ["sending", "failed"],
  ["sending", "unknown"],
  ["unknown", "accepted"],
  ["unknown", "failed"],
];

describe("message state machine", () => {
  it("the transition table lists exactly the transitions of ADR 0011", () => {
    const table = MESSAGE_STATES.flatMap((from) =>
      MESSAGE_TRANSITIONS[from].map((to): [MessageState, MessageState] => [from, to]),
    );
    expect(new Set(table.map((t) => t.join("->")))).toEqual(
      new Set(ADR_TRANSITIONS.map((t) => t.join("->"))),
    );
  });

  it("writes outcomes as state or state:reason", () => {
    expect(messageOutcome({ state: "sending", reason: null })).toBe("sending");
    expect(messageOutcome({ state: "skipped", reason: "unsubscribed" })).toBe(
      "skipped:unsubscribed",
    );
  });

  it("ranks delivery statuses so a later event never regresses an earlier one", () => {
    expect(outranksDeliveryStatus("delivered", null)).toBe(true);
    expect(outranksDeliveryStatus("bounced", "delivered")).toBe(true);
    expect(outranksDeliveryStatus("delayed", "delivered")).toBe(false);
    expect(outranksDeliveryStatus("delivered", "delivered")).toBe(false);
  });
});

interface Recorded {
  puts: MessageRecord[];
  logs: StepLogEntry[];
  wakes: number[];
  outbox: OutboxEntry[];
}

function recordingTx(): { tx: ProjectTx; recorded: Recorded } {
  const recorded: Recorded = { puts: [], logs: [], wakes: [], outbox: [] };
  const tx = {
    messages: {
      put: async (m: MessageRecord) => void recorded.puts.push(m),
      insertIfAbsent: async (m: MessageRecord) => (recorded.puts.push(m), true),
    },
    stepLogs: { append: async (e: StepLogEntry) => void recorded.logs.push(e) },
    wakeAt: async (at: number) => void recorded.wakes.push(at),
    outbox: async (entry: OutboxEntry) => void recorded.outbox.push(entry),
    // No webhook endpoints: a move into failed produces a message event for none.
    webhookEndpoints: { list: async () => [] },
    // No reservation: the store of a root without a budget.
    sendBudget: { reservation: async () => null },
  } as unknown as ProjectTx;
  return { tx, recorded };
}

const env = {
  clock: { now: () => 1_000 },
  scope: { workspaceId: "wsp_1", projectId: "prj_1" },
} as unknown as CommandEnv;

const message: MessageRecord = {
  id: "msg_1",
  runId: "run_1",
  stepId: "welcome",
  customerId: "ada",
  toAddress: "ada@example.test",
  fromAddress: "team@example.test",
  subject: "Hi",
  body: "Hello",
  state: "unknown",
  reason: "lease_expired",
  attemptId: "att_1",
  attemptCount: 1,
  unavailableAttemptCount: 0,
  trackedClicks: false,
  trackedOpens: false,
  firstAttemptedAt: 0,
  attemptedAt: 0,
  deadlineAt: 500,
  notBefore: null,
  firstWaitingAt: null,
  provider: "fake",
  providerMessageId: null,
  providerReason: null,
  unsubscribeTokenHash: null,
  deliveryStatus: null,
  workflowId: "welcome",
  workflowVersion: 1,
  acceptedAt: null,
  sentAt: null,
  deliveredAt: null,
  delayedAt: null,
  softBouncedAt: null,
  bouncedAt: null,
  complainedAt: null,
  rejectedAt: null,
  unsubscribedAt: null,
  firstClickAt: null,
  firstHumanOpenAt: null,
  firstOpenAt: null,
  firstHumanClickAt: null,
  wakeFailures: 0,
  quarantinedAt: null,
  createdAt: 0,
  updatedAt: 0,
};

const nothing: Recorded = { puts: [], logs: [], wakes: [], outbox: [] };

describe("message transitions", () => {
  it("writes a fact once: a later write can neither move it nor clear it", async () => {
    const { tx, recorded } = recordingTx();
    const delivered: MessageRecord = { ...message, deliveredAt: 400 };

    const updated = await updateMessage(tx, env, delivered, {
      deliveredAt: 900,
      complainedAt: 900,
    });
    expect(updated).toMatchObject({ deliveredAt: 400, complainedAt: 900 });
    const cleared = await updateMessage(tx, env, updated, { deliveredAt: null });
    expect(cleared.deliveredAt).toBe(400);
    const accepted = await transitionMessage(
      tx,
      env,
      cleared,
      { state: "accepted", reason: null },
      { complainedAt: 1 },
    );
    expect(accepted).toMatchObject({ deliveredAt: 400, complainedAt: 900, acceptedAt: 1_000 });
    // Already accepted with no acceptance on record: a later write is not when it was accepted.
    const again = await updateMessage(tx, env, { ...accepted, acceptedAt: null }, {});
    expect(again.acceptedAt).toBe(null);
    expect(recorded.puts.slice(0, 3).map((m) => [m.deliveredAt, m.complainedAt])).toEqual([
      [400, 900],
      [400, 900],
      [400, 900],
    ]);
  });

  it("keeps the first claim's time, the cohort time of reports, whatever a later write carries", async () => {
    const { tx } = recordingTx();
    const claimed: MessageRecord = { ...message, firstAttemptedAt: 400 };

    expect(
      (await updateMessage(tx, env, claimed, { firstAttemptedAt: 900 })).firstAttemptedAt,
    ).toBe(400);
    expect(
      (await updateMessage(tx, env, claimed, { firstAttemptedAt: null })).firstAttemptedAt,
    ).toBe(400);
    const unclaimed: MessageRecord = { ...message, firstAttemptedAt: null };
    expect(
      (await updateMessage(tx, env, unclaimed, { firstAttemptedAt: 900 })).firstAttemptedAt,
    ).toBe(900);
  });

  it("refuses a transition the table does not allow and writes nothing", async () => {
    const { tx, recorded } = recordingTx();
    await expect(
      transitionMessage(tx, env, message, { state: "queued", reason: null }),
    ).rejects.toThrow("unknown -> queued");
    expect(recorded).toEqual(nothing);
  });

  it("refuses to move a message to its current state: that is an update", async () => {
    const { tx, recorded } = recordingTx();
    const accepted: MessageRecord = { ...message, state: "accepted", reason: null };
    await expect(
      transitionMessage(tx, env, accepted, { state: "accepted", reason: null }),
    ).rejects.toThrow("accepted -> accepted");
    expect(recorded).toEqual(nothing);
  });

  it("refuses to create a message in a state other than queued or skipped", async () => {
    const { tx, recorded } = recordingTx();
    // @ts-expect-error -- the type admits only the initial states; the runtime check backs it up.
    await expect(insertMessage(tx, env, message)).rejects.toThrow("unknown");
    expect(recorded).toEqual(nothing);
  });

  it("stores the new status, logs its outcome, writes its alert, and registers a wake at the new deadline", async () => {
    const { tx, recorded } = recordingTx();
    const sending: MessageRecord = { ...message, state: "sending", reason: null, deadlineAt: 300 };
    await transitionMessage(
      tx,
      env,
      sending,
      { state: "unknown", reason: "lease_expired" },
      { deadlineAt: 9_000 },
    );
    expect(recorded.puts).toEqual([
      {
        ...sending,
        state: "unknown",
        reason: "lease_expired",
        deadlineAt: 9_000,
        updatedAt: 1_000,
      },
    ]);
    expect(recorded.logs).toEqual([
      {
        runId: "run_1",
        stepId: "welcome",
        outcome: "unknown:lease_expired",
        messageId: "msg_1",
        at: 1_000,
      },
    ]);
    expect(recorded.outbox).toEqual([
      {
        v: 1,
        kind: "alert",
        incident: {
          provider: "fake",
          condition: "unknown:lease_expired",
          providerReason: null,
          windowStart: 0,
        },
        workspaceId: "wsp_1",
        projectId: "prj_1",
        messageId: "msg_1",
        at: 1_000,
      },
    ]);
    expect(recorded.wakes).toEqual([9_000]);
  });

  it("clears providerReason on every move to accepted, whatever the change carries", async () => {
    const { tx, recorded } = recordingTx();
    const unknown: MessageRecord = { ...message, reason: "provider", providerReason: "timeout" };
    await transitionMessage(
      tx,
      env,
      unknown,
      { state: "accepted", reason: null },
      { providerReason: "timeout", deadlineAt: null },
    );
    expect(recorded.puts[0]).toMatchObject({ state: "accepted", providerReason: null });
  });

  it("keeps providerReason on a move to any other state", async () => {
    const { tx, recorded } = recordingTx();
    const unknown: MessageRecord = { ...message, reason: "provider", providerReason: "timeout" };
    await transitionMessage(
      tx,
      env,
      unknown,
      { state: "failed", reason: "outcome_unknown" },
      { deadlineAt: null },
    );
    expect(recorded.puts[0]).toMatchObject({ state: "failed", providerReason: "timeout" });
  });

  it("updates fields without a step log, and never the state", async () => {
    const { tx, recorded } = recordingTx();
    // A change object widened at runtime still cannot move the state.
    const change = { deadlineAt: 2_000, state: "queued", reason: null } as MessageChange;
    await updateMessage(tx, env, message, change);
    expect(recorded.puts).toEqual([{ ...message, deadlineAt: 2_000, updatedAt: 1_000 }]);
    expect(recorded.logs).toEqual([]);
    expect(recorded.outbox).toEqual([]);
    expect(recorded.wakes).toEqual([2_000]);
  });
});
