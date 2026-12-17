// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  apiActions,
  invokeApiAction,
  MESSAGE_LIST_ORDERS,
  messageListOrder,
  type ActionDeps,
  type MessageListFilter,
  type EngagementRecord,
  type MessageRecord,
  type Page,
  type StepLogEntry,
  unrestrictedApiAccess,
} from "../src/index";
import { NO_MESSAGE_FACTS } from "../src/messages/facts";
import { encodeCursor, scopeForTest } from "../src/testing";

// messages.list and messages.get (ADR 0047, ADR 0056): recipient-level rows with
// their dimensions and first-time facts, filtered and paged newest first by a
// cursor. Every refusal is a validation_error naming the field.

const scope = scopeForTest("wsp_1", "prj_1");
const action = (name: string) => apiActions.find((a) => a.name === name)!;

const message: MessageRecord = {
  id: "msg_1",
  runId: "run_1",
  workflowId: "welcome",
  workflowVersion: 2,
  stepId: "mail",
  customerId: "ada",
  toAddress: "ada@example.test",
  fromAddress: "team@example.test",
  subject: "Hi",
  body: "Hello",
  state: "accepted",
  reason: null,
  attemptId: "att_1",
  attemptCount: 1,
  unavailableAttemptCount: 0,
  firstAttemptedAt: 1_000,
  attemptedAt: 1_000,
  deadlineAt: null,
  notBefore: null,
  firstWaitingAt: null,
  provider: "fake",
  providerMessageId: "pm_1",
  providerReason: null,
  unsubscribeTokenHash: "hash",
  deliveryStatus: "bounced",
  wakeFailures: 0,
  quarantinedAt: null,
  trackedClicks: false,
  trackedOpens: false,
  createdAt: 900,
  updatedAt: 2_000,
  ...NO_MESSAGE_FACTS,
  acceptedAt: 1_000,
  sentAt: 1_100,
  bouncedAt: 1_200,
  firstClickAt: 3_000,
};

async function call(
  name: string,
  input: Record<string, unknown>,
  page?: Page<MessageRecord>,
  stored: { message?: MessageRecord; log?: StepLogEntry[] } = {},
) {
  const commands: { name: string; input: unknown }[] = [];
  const deps = {
    apiAccess: unrestrictedApiAccess,
    clock: { now: () => 0 },
    executor: {
      execute: async (_scope: unknown, command: string, commandInput: unknown) => {
        commands.push({ name: command, input: commandInput });
        if (command === "listMessages") return page ?? { items: [message], next: null };
        if (command === "getMessage") return stored.message ?? message;
        if (command === "listStepLogs") return stored.log ?? [];
        if (command === "listEngagements") return engagements;
        throw new Error(`unexpected command ${command}`);
      },
    },
  } as unknown as ActionDeps;
  const output = await invokeApiAction(
    action(name),
    { principal: "project_key", credential: "api_key", keyId: "key_1", scope, apiScopes: ["read"] },
    deps,
    input,
  );
  return { output: output as Record<string, unknown>, command: commands[0] };
}

const refused = (path: string) => ({ code: "validation_error", issues: [{ path }] });

const FACTS_VIEW = {
  acceptedAt: 1_000,
  sentAt: 1_100,
  deliveredAt: null,
  delayedAt: null,
  softBouncedAt: null,
  bouncedAt: 1_200,
  complainedAt: null,
  rejectedAt: null,
  unsubscribedAt: null,
  firstClickAt: 3_000,
  firstHumanClickAt: null,
  firstOpenAt: null,
  firstHumanOpenAt: null,
};

const engagements: EngagementRecord[] = [
  {
    eventId: "evt_1",
    messageId: "msg_1",
    kind: "click",
    linkIndex: 1,
    at: 3_000,
    class: "machine",
    reason: "scanner",
    classifierVersion: "2026-11-22.1",
    recordedAt: 3_100,
  },
];

describe("messages.list", () => {
  it("lists the project's messages without a filter, a default page from the newest", async () => {
    const { command } = await call("messages.list", {});
    expect(command).toEqual({
      name: "listMessages",
      input: { limit: 50, after: null },
    });
  });

  it("passes every filter, from query-string text, and the cursor's position", async () => {
    const cursor = encodeCursor("messages", { at: 900, id: "msg_1" });
    const { command } = await call("messages.list", {
      customerId: "ada",
      workflowId: "welcome",
      version: "2",
      stepId: "mail",
      state: "failed",
      reason: "outcome_unknown",
      engagement: "bounced",
      from: "1000",
      to: "2000",
      limit: "10",
      cursor,
    });
    expect(command?.input).toEqual({
      customerId: "ada",
      workflowId: "welcome",
      version: 2,
      stepId: "mail",
      state: "failed",
      reasons: ["outcome_unknown"],
      fact: "bouncedAt",
      period: { from: 1_000, to: 2_000 },
      limit: 10,
      after: { at: 900, id: "msg_1" },
    });
  });

  it("filters engagement by the first-time fact of a bounce, a complaint, an unsubscribe, a click, or an open", async () => {
    for (const [engagement, fact] of [
      ["sent", "sentAt"],
      ["sent_bounced", ["sentAt", "bouncedAt"]],
      ["sent_complained", ["sentAt", "complainedAt"]],
      ["sent_human_opened", ["sentAt", "trackedOpens", "firstHumanOpenAt"]],
      ["sent_human_clicked", ["sentAt", "trackedClicks", "firstHumanClickAt"]],
      ["sent_delivered", ["sentAt", "deliveredAt"]],
      ["bounced", "bouncedAt"],
      ["complained", "complainedAt"],
      ["unsubscribed", "unsubscribedAt"],
      ["clicked", "firstClickAt"],
      ["human_clicked", "firstHumanClickAt"],
      ["opened", "firstOpenAt"],
      ["human_opened", "firstHumanOpenAt"],
    ]) {
      const { command } = await call("messages.list", { engagement });
      expect(command?.input).toMatchObject({ fact });
    }
  });

  it("answers each row's customer, dimensions, state, reason, and facts, and the next cursor", async () => {
    const { output } = await call(
      "messages.list",
      {},
      { items: [message], next: { at: 900, id: "msg_1" } },
    );
    expect(output).toEqual({
      messages: [
        {
          id: "msg_1",
          runId: "run_1",
          customerId: "ada",
          workflowId: "welcome",
          version: 2,
          stepId: "mail",
          state: "accepted",
          reason: null,
          attemptId: "att_1",
          attemptCount: 1,
          nextAttemptAt: null,
          retryUntil: null,
          deliveryStatus: "bounced",
          facts: FACTS_VIEW,
          createdAt: 900,
          updatedAt: 2_000,
        },
      ],
      nextCursor: encodeCursor("messages", { at: 900, id: "msg_1" }),
    });
  });

  it("answers no workflow or version for a message whose run was gone when workflows were recorded", async () => {
    const { output } = await call(
      "messages.list",
      {},
      { items: [{ ...message, workflowId: "", workflowVersion: 0 }], next: null },
    );
    expect((output.messages as unknown[])[0]).toMatchObject({ workflowId: null, version: null });
    expect(output.nextCursor).toBeNull();
  });

  it("refuses a version or a step without its workflow", async () => {
    await expect(call("messages.list", { version: 2 })).rejects.toMatchObject(refused("version"));
    await expect(call("messages.list", { stepId: "mail" })).rejects.toMatchObject(
      refused("stepId"),
    );
  });

  it("refuses half a period, or one that does not end after it starts, as metrics.get does", async () => {
    await expect(call("messages.list", { from: 1_000 })).rejects.toMatchObject(refused("to"));
    await expect(call("messages.list", { to: 1_000 })).rejects.toMatchObject(refused("from"));
    await expect(call("messages.list", { from: 1_000, to: 1_000 })).rejects.toMatchObject(
      refused("to"),
    );
    await expect(call("messages.list", { from: -1, to: 1_000 })).rejects.toMatchObject(
      refused("from"),
    );
  });

  it("refuses an unknown state or reason, and engagement that is not recorded yet", async () => {
    await expect(call("messages.list", { state: "sent" })).rejects.toMatchObject(refused("state"));
    await expect(call("messages.list", { reason: "no-address" })).rejects.toMatchObject(
      refused("reason"),
    );
    await expect(call("messages.list", { engagement: "converted" })).rejects.toMatchObject(
      refused("engagement"),
    );
  });

  it("refuses another list's cursor and a limit out of range", async () => {
    for (const list of ["events", "runs"] as const) {
      await expect(
        call("messages.list", { cursor: encodeCursor(list, { at: 1, id: "a" }) }),
      ).rejects.toMatchObject(refused("cursor"));
    }
    for (const limit of [0, 101]) {
      await expect(call("messages.list", { limit })).rejects.toMatchObject(refused("limit"));
    }
  });
});

describe("messages.get", () => {
  it("answers the message's dimensions and facts with its run log and recorded clicks", async () => {
    const { output } = await call("messages.get", { id: "msg_1" });
    expect(output).toMatchObject({
      id: "msg_1",
      workflowId: "welcome",
      version: 2,
      facts: FACTS_VIEW,
      runLog: [],
      // The record's event ID and classifier version stay in the store.
      engagements: [
        { at: 3_000, kind: "click", linkIndex: 1, class: "machine", reason: "scanner" },
      ],
    });
    expect(Object.keys((output as { engagements: object[] }).engagements[0]!).sort()).toEqual([
      "at",
      "class",
      "kind",
      "linkIndex",
      "reason",
    ]);
  });
});

describe("the orders of messages.list", () => {
  const none: MessageListFilter = {
    customerId: null,
    workflowId: null,
    version: null,
    stepId: null,
    state: null,
    reasons: null,
    fact: null,
    period: null,
  };

  it("reads one customer's messages, else one workflow step's or workflow's, else the project's", () => {
    for (const [filter, order] of [
      [{}, []],
      [{ state: "queued", version: 2, period: { from: 0, to: 1 } }, []],
      [{ customerId: "ada" }, ["customerId"]],
      [{ customerId: "ada", workflowId: "welcome", stepId: "mail" }, ["customerId"]],
      [{ workflowId: "welcome", stepId: "mail", version: 1 }, ["workflowId", "stepId"]],
      [{ workflowId: "welcome", version: 1 }, ["workflowId"]],
      [{ stepId: "mail" }, []],
    ] as const) {
      expect(messageListOrder({ ...none, ...filter }), JSON.stringify(filter)).toEqual(order);
    }
  });

  it("has an order for every filter set, the project's last", () => {
    expect(MESSAGE_LIST_ORDERS.at(-1)).toEqual([]);
  });
});

// ADR 0077: users see a provider-neutral message. The provider's message ID, its code, and a
// stored reason that names which part of the installation's sending failed stay with the
// operator.
describe("the provider-neutral message view", () => {
  const refusedByProvider: MessageRecord = {
    ...message,
    state: "failed",
    reason: "provider_unavailable",
    providerMessageId: "0100018f-ses-message-id",
    providerReason: "provider_auth",
  };
  const log: StepLogEntry[] = [
    {
      runId: "run_1",
      stepId: "mail",
      outcome: "queued:provider_retryable",
      messageId: "msg_1",
      at: 1,
    },
    {
      runId: "run_1",
      stepId: "mail",
      outcome: "queued:provider_unavailable",
      messageId: "msg_1",
      at: 2,
    },
    { runId: "run_1", stepId: "mail", outcome: "unknown:adapter_error", messageId: "msg_1", at: 3 },
    {
      runId: "run_1",
      stepId: "mail",
      outcome: "failed:provider_rejected",
      messageId: "msg_1",
      at: 4,
    },
    { runId: "run_1", stepId: "wait", outcome: "exited:condition_not_met", messageId: null, at: 5 },
    { runId: "run_1", stepId: "mail", outcome: "accepted:late", messageId: "msg_1", at: 6 },
  ];

  it("answers no provider message ID or provider code, on messages.list and messages.get", async () => {
    const listed = await call("messages.list", {}, { items: [refusedByProvider], next: null });
    const got = await call("messages.get", { id: "msg_1" }, undefined, {
      message: refusedByProvider,
      log,
    });
    for (const view of [(listed.output.messages as object[])[0]!, got.output]) {
      expect(view).not.toHaveProperty("providerMessageId");
      expect(view).not.toHaveProperty("providerReason");
      const text = JSON.stringify(view);
      expect(text).not.toContain("0100018f-ses-message-id");
      expect(text).not.toContain("provider");
      expect(text).not.toContain("adapter_error");
    }
  });

  it("answers each stored reason as its provider-neutral reason, in the state and the run log", async () => {
    const { output } = await call("messages.get", { id: "msg_1" }, undefined, {
      message: refusedByProvider,
      log,
    });
    expect(output).toMatchObject({ state: "failed", reason: "unavailable" });
    expect((output.runLog as { outcome: string }[]).map((e) => e.outcome)).toEqual([
      "queued:unavailable",
      "queued:unavailable",
      "unknown:unconfirmed",
      "failed:rejected",
      "exited:condition_not_met",
      "accepted:late",
    ]);
  });

  it("filters by a provider-neutral reason, selecting every stored reason shown as it", async () => {
    const reasons = async (reason: string) =>
      ((await call("messages.list", { reason })).command?.input as { reasons: string[] }).reasons;
    expect(await reasons("unavailable")).toEqual(["provider_retryable", "provider_unavailable"]);
    expect(await reasons("unconfirmed")).toEqual(["lease_expired", "adapter_error", "provider"]);
    expect(await reasons("rejected")).toEqual(["provider_rejected"]);
    expect(await reasons("no_address")).toEqual(["no_address"]);
  });

  it("refuses a stored reason as a filter", async () => {
    for (const reason of ["provider_unavailable", "provider_rejected", "adapter_error"]) {
      await expect(call("messages.list", { reason })).rejects.toMatchObject(refused("reason"));
    }
  });
});

// Issue #423: a message waiting on a retry says when it is tried next and until when, without
// saying which part of the installation's sending refused it (ADR 0077).
describe("a queued message's retry in the view", () => {
  const MINUTE = 60 * 1000;
  const HOUR = 60 * MINUTE;
  const queued = (fields: Partial<MessageRecord>): MessageRecord =>
    ({
      ...message,
      state: "queued",
      reason: null,
      attemptId: null,
      deliveryStatus: null,
      ...fields,
    }) as MessageRecord;
  const view = async (stored: MessageRecord) =>
    (await call("messages.get", { id: "msg_1" }, undefined, { message: stored })).output;

  it("answers the next attempt and the first one to start a day after the first, after an unavailable outcome", async () => {
    const stored = queued({
      reason: "provider_unavailable",
      attemptCount: 3,
      unavailableAttemptCount: 3,
      firstAttemptedAt: 1_000,
      notBefore: 1_000 + 5 * MINUTE,
    });
    expect(await view(stored)).toMatchObject({
      state: "queued",
      reason: "unavailable",
      nextAttemptAt: 1_000 + 5 * MINUTE,
      // The 4th attempt starts at 5 minutes, then each after a wait of 4, 8, 16, 32, then 60 minutes
      // (capped): 65 minutes, then every hour. The first to start at or after 24 hours is the last.
      retryUntil: 1_000 + 24 * HOUR + 5 * MINUTE,
    });
  });

  it("answers the earliest start of the last attempt left, after a retryable rejection", async () => {
    // Two counted attempts and one unavailable: six attempts are left, the 4th to the 9th. Each
    // starts at the end of the backoff of the one before: 4, 8, 16, 32, then 60 minutes (capped).
    const stored = queued({
      reason: "provider_retryable",
      attemptCount: 3,
      unavailableAttemptCount: 1,
      notBefore: 10_000,
    });
    expect(await view(stored)).toMatchObject({
      reason: "unavailable",
      nextAttemptAt: 10_000,
      retryUntil: 10_000 + (4 + 8 + 16 + 32 + 60) * MINUTE,
    });
    // With one attempt left, the next is the last.
    expect(
      await view({ ...stored, attemptCount: 7, unavailableAttemptCount: 0 } as MessageRecord),
    ).toMatchObject({ nextAttemptAt: 10_000, retryUntil: 10_000 });
  });

  it("runs the longest schedules forward to their end, inside the forecast's limit", async () => {
    // From the first refusal: 30 seconds doubling to an hour, then hourly until a day has passed.
    const unavailable = queued({
      reason: "provider_unavailable",
      attemptCount: 1,
      unavailableAttemptCount: 1,
      firstAttemptedAt: 0,
      notBefore: 30_000,
    });
    const fresh = await view(unavailable);
    expect(fresh.retryUntil).toBeGreaterThanOrEqual(24 * HOUR);
    expect(fresh.retryUntil).toBeLessThan(25 * HOUR);
    // A retryable rejection after a day of unavailable refusals still has its 7 counted attempts.
    const late = queued({
      reason: "provider_retryable",
      attemptCount: 31,
      unavailableAttemptCount: 30,
      firstAttemptedAt: 0,
      notBefore: 23 * HOUR,
    });
    expect((await view(late)).retryUntil).toBe(23 * HOUR + 6 * HOUR);
  });

  it("answers no retry rather than loop when a stored time is not a number", async () => {
    const stored = queued({
      reason: "provider_unavailable",
      attemptCount: 1,
      unavailableAttemptCount: 1,
      firstAttemptedAt: Number.NaN,
      notBefore: 10_000,
    });
    expect(await view(stored)).toMatchObject({ nextAttemptAt: null, retryUntil: null });
  });

  it("answers no retry for a message that is not waiting on one", async () => {
    for (const stored of [
      queued({ notBefore: null }),
      { ...message, state: "failed", reason: "provider_unavailable" } as MessageRecord,
      message,
    ]) {
      expect(await view(stored)).toMatchObject({ nextAttemptAt: null, retryUntil: null });
    }
    const listed = await call("messages.list", {});
    expect((listed.output.messages as object[])[0]).toMatchObject({
      nextAttemptAt: null,
      retryUntil: null,
    });
  });
});
