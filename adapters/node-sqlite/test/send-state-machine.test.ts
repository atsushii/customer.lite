// SPDX-License-Identifier: AGPL-3.0-only
import { DatabaseSync } from "node:sqlite";
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import {
  deliverJob,
  linkTracking,
  MAX_SEND_ATTEMPTS,
  messageRetry,
  rewriteTrackedLinks,
  trackingKeyRing,
  verifyClickToken,
  verifyOpenToken,
  noOperatorAlerts,
  projectCommands,
  runWake,
  type DeliveryDeps,
  type DeliveryJob,
  type EmailProvider,
  type LinkTracking,
  type SendResult,
  type WakeItemFailure,
} from "@customer-lite/core";
import { ManualClock, scopeForTest } from "@customer-lite/core/testing";
import { approvalClient } from "@customer-lite/testing-contracts";
import { describe, expect, it, vi } from "vitest";
import { createNodeSqliteExecutor } from "../src/index";

// Core's send state machine, run deterministically on the node-sqlite executor
// (no queue consumer racing the test).

const HOUR = 60 * 60 * 1000;

function setup(commands = projectCommands) {
  const clock = new ManualClock(Date.UTC(2026, 0, 1));
  const jobs: DeliveryJob[] = [];
  const itemFailures: WakeItemFailure[] = [];
  const executor = createNodeSqliteExecutor({
    commands,
    clock,
    ids: randomIdGenerator,
    deliveryQueue: { send: async (batch) => void jobs.push(...batch) },
    operatorAlerts: noOperatorAlerts,
    webhookQueue: { send: async () => {} },
    onWake: (execute) => runWake(execute, (failure) => itemFailures.push(failure)),
  });
  const scope = scopeForTest("wsp_1", `prj_${Math.random().toString(36).slice(2)}`);
  return { clock, jobs, itemFailures, executor, scope };
}

/** Makes the workflow's sending latest version live; send approval is off (ADR 0060). */
async function activate(
  h: Pick<ReturnType<typeof setup>, "executor" | "scope">,
  workflowId: string,
): Promise<void> {
  const client = approvalClient({ executor: h.executor, ids: randomIdGenerator }, h.scope);
  await client.activate(workflowId);
}

/** The welcome workflow's definition; its send step has `html` when one is given. */
function welcome(html?: string) {
  return {
    trigger: { type: "event" as const, event: "signup" },
    steps: [
      {
        id: "welcome",
        type: "send_email" as const,
        from: "team@example.test",
        subject: "Hi",
        body: "Hello",
        ...(html === undefined ? {} : { html }),
      },
    ],
  };
}

async function queueOneMessage({ executor, scope }: ReturnType<typeof setup>, html?: string) {
  await executor.execute(scope, "replaceSenderReplica", {
    version: 1,
    providerTenant: null,
    providerRegion: null,
    verifiedDomains: ["example.test"],
    workspaceState: "open",
  });
  await executor.execute(scope, "upsertWorkflow", {
    by: { kind: "project_key", id: "key_test" },
    id: "welcome",
    name: "Welcome",
    definition: welcome(html),
  });
  await activate({ executor, scope }, "welcome");
  await executor.execute(scope, "upsertCustomer", { id: "ada", email: "ada@example.test" });
  await executor.execute(scope, "ingestEvent", { customerId: "ada", name: "signup" });
  const [message] = (
    await executor.execute(scope, "listMessages", { customerId: "ada", limit: 10 })
  ).items;
  expect(message?.state).toBe("queued");
  return message!.id;
}

describe("send state machine", () => {
  it("rechecks the unsubscribe immediately before sending a queued message", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    expect(h.jobs.map((j) => j.messageId)).toEqual([messageId]);

    await h.executor.execute(h.scope, "unsubscribeCustomer", { id: "ada" });
    const claim = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" });
    expect(claim).toEqual({ status: "not_claimable", state: "skipped" });
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "skipped",
      reason: "unsubscribed",
    });
  });

  // ADR 0054: the HTML part is read from the run's pinned version, never copied to the message.
  it("claims a message with the html of the run's pinned version beside its text", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h, "<p>Hello v1</p>");
    // A later version, made live before the claim, does not change the message.
    await h.executor.execute(h.scope, "upsertWorkflow", {
      by: { kind: "project_key", id: "key_test" },
      id: "welcome",
      name: "Welcome",
      definition: welcome("<p>Hello v2</p>"),
    });
    await activate(h, "welcome");
    expect(await h.executor.execute(h.scope, "getWorkflow", { id: "welcome" })).toMatchObject({
      liveVersion: 2,
    });
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      workflowVersion: 1,
    });
    const claim = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" });
    if (claim.status !== "claimed") throw new Error("expected a claim");
    expect(claim.email).toEqual({
      to: "ada@example.test",
      from: "team@example.test",
      subject: "Hi",
      text: "Hello",
      html: "<p>Hello v1</p>",
    });
  });

  it("claims a message of a text-only step with no html", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const claim = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" });
    if (claim.status !== "claimed") throw new Error("expected a claim");
    expect(claim.email).toStrictEqual({
      to: "ada@example.test",
      from: "team@example.test",
      subject: "Hi",
      text: "Hello",
    });
  });

  it("claims each message with the html of its own send step", async () => {
    const h = setup();
    await queueOneMessage(h);
    const step = (id: string, html: string) => ({ ...welcome(html).steps[0]!, id });
    await h.executor.execute(h.scope, "upsertWorkflow", {
      by: { kind: "project_key", id: "key_test" },
      id: "pair",
      name: "Pair",
      definition: {
        trigger: { type: "event", event: "upgrade" },
        steps: [step("first", "<p>First</p>"), step("second", "<p>Second</p>")],
      },
    });
    await activate(h, "pair");
    await h.executor.execute(h.scope, "ingestEvent", { customerId: "ada", name: "upgrade" });
    const messages = (
      await h.executor.execute(h.scope, "listMessages", {
        customerId: "ada",
        limit: 10,
      })
    ).items;
    const htmlOf = async (stepId: string) => {
      const messageId = messages.find((m) => m.stepId === stepId)!.id;
      const claim = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" });
      return claim.status === "claimed" ? claim.email.html : claim.status;
    };
    expect(await htmlOf("second")).toBe("<p>Second</p>");
    expect(await htmlOf("first")).toBe("<p>First</p>");
  });

  it("claims a message once: a duplicate job is a no-op", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const first = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" });
    const second = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" });
    expect(first.status).toBe("claimed");
    expect(second).toEqual({ status: "not_claimable", state: "sending" });
  });

  it("treats a lost response as unknown, never resends it, and resolves it from the Send event", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const claim = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" });
    if (claim.status !== "claimed") throw new Error("expected a claim");
    await h.executor.execute(h.scope, "recordOutcome", {
      messageId,
      attemptId: claim.tags.attemptId,
      tracked: { clicks: false, opens: false },
      result: { status: "unknown", providerReason: "network" },
    });
    h.clock.advance(HOUR);
    await h.executor.runDueWakes(h.scope);
    expect(h.jobs).toHaveLength(1);
    expect(
      (await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" })).status,
    ).toBe("not_claimable");

    const result = await h.executor.execute(h.scope, "applyProviderEvents", {
      events: [
        {
          providerEventId: "pe_1",
          type: "send",
          providerMessageId: "pm_1",
          occurredAt: h.clock.now(),
          tags: claim.tags,
        },
      ],
    });
    expect(result).toEqual({ applied: 1, duplicates: 0, unmatched: 0 });
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "accepted",
    });
    expect(
      await h.executor.execute(h.scope, "getMetrics", { timezone: "UTC", report: null }),
    ).toMatchObject({
      billableEmails: 1,
    });
  });

  it("turns an unresolved unknown into failed:outcome_unknown after 72 hours, unbilled", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const claim = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" });
    if (claim.status !== "claimed") throw new Error("expected a claim");
    // No outcome is recorded at all: the lease expires first.
    h.clock.advance(HOUR);
    await h.executor.runDueWakes(h.scope);
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "unknown",
      reason: "lease_expired",
    });
    h.clock.advance(72 * HOUR);
    await h.executor.runDueWakes(h.scope);
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "failed",
      reason: "outcome_unknown",
    });
    expect(h.jobs).toHaveLength(1);
    expect(
      await h.executor.execute(h.scope, "getMetrics", { timezone: "UTC", report: null }),
    ).toMatchObject({
      billableEmails: 0,
    });
  });

  it("retries a definite retryable rejection with a new attempt after backoff", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const first = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" });
    if (first.status !== "claimed") throw new Error("expected a claim");
    await h.executor.execute(h.scope, "recordOutcome", {
      messageId,
      attemptId: first.tags.attemptId,
      tracked: { clicks: false, opens: false },
      result: { status: "rejected", retryable: true, providerReason: "throttled" },
    });
    h.clock.advance(HOUR);
    await h.executor.runDueWakes(h.scope);
    expect(h.jobs).toHaveLength(2);
    const second = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" });
    if (second.status !== "claimed") throw new Error("expected a second claim");
    expect(second.tags.attemptId).not.toBe(first.tags.attemptId);
    // The first attempt's late answer is fenced out by attempt_id.
    expect(
      await h.executor.execute(h.scope, "recordOutcome", {
        messageId,
        attemptId: first.tags.attemptId,
        tracked: { clicks: false, opens: false },
        result: { status: "accepted", providerMessageId: "pm_old" },
      }),
    ).toEqual({ recorded: false });
  });

  it("refuses a duplicate or redelivered job during the retry backoff", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const first = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" });
    if (first.status !== "claimed") throw new Error("expected a claim");
    await h.executor.execute(h.scope, "recordOutcome", {
      messageId,
      attemptId: first.tags.attemptId,
      tracked: { clicks: false, opens: false },
      result: { status: "rejected", retryable: true, providerReason: "throttled" },
    });
    // The first backoff is 30 seconds: the original job redelivered now must not claim.
    h.clock.advance(10_000);
    expect(await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" })).toEqual(
      {
        status: "not_claimable",
        state: "queued",
      },
    );
    h.clock.advance(30_000);
    expect(
      (await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" })).status,
    ).toBe("claimed");
  });

  it("fails a message whose retryable rejections reach the attempt limit", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    for (let attempt = 1; attempt <= MAX_SEND_ATTEMPTS; attempt += 1) {
      const claim = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" });
      if (claim.status !== "claimed") throw new Error(`expected claim ${attempt}`);
      await h.executor.execute(h.scope, "recordOutcome", {
        messageId,
        attemptId: claim.tags.attemptId,
        tracked: { clicks: false, opens: false },
        result: { status: "rejected", retryable: true, providerReason: "throttled" },
      });
      h.clock.advance(2 * HOUR);
      await h.executor.runDueWakes(h.scope);
    }
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "failed",
      reason: "retries_exhausted",
      attemptCount: MAX_SEND_ATTEMPTS,
    });
    expect(h.jobs).toHaveLength(MAX_SEND_ATTEMPTS);
  });

  it("handles a deadline that is already past when it is written, in the same wake", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const claim = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" });
    if (claim.status !== "claimed") throw new Error("expected a claim");
    // The expired lease is noticed only after the 72-hour unknown window has also passed.
    h.clock.advance(80 * HOUR);
    await h.executor.runDueWakes(h.scope);
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "failed",
      reason: "outcome_unknown",
    });
  });
});

async function claimOnce(h: ReturnType<typeof setup>, messageId: string) {
  const claim = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" });
  if (claim.status !== "claimed") throw new Error("expected a claim");
  return claim;
}

async function messageLog(h: ReturnType<typeof setup>, messageId: string) {
  const message = await h.executor.execute(h.scope, "getMessage", { id: messageId });
  const logs = await h.executor.execute(h.scope, "listStepLogs", { runId: message!.runId });
  return logs.filter((l) => l.messageId === messageId).map((l) => l.outcome);
}

describe("the tracking a claim allows (ADR 0046)", () => {
  const html = "<p>Hello <a href='https://shop.example.test'>shop</a></p>";

  /**
   * Queues ada's message from a send step with `step`'s extra fields, then applies `before`
   * (the project's settings or ada's attributes as they are at the claim), and claims it.
   */
  async function trackingOfClaim(
    step: Record<string, unknown>,
    before: {
      project?: { opens: boolean; clicks: boolean };
      attributes?: Record<string, boolean | null>;
      /** A send step for a version 2 that goes live before the claim. */
      nextVersion?: ReturnType<typeof welcome>["steps"][number];
      /** The workflow's tracking settings, set after the message was queued. */
      workflow?: { opens: boolean; clicks: boolean };
    } = {},
  ) {
    const h = setup();
    await h.executor.execute(h.scope, "replaceSenderReplica", {
      version: 1,
      providerTenant: null,
      providerRegion: null,
      verifiedDomains: ["example.test"],
      workspaceState: "open",
    });
    await h.executor.execute(h.scope, "upsertWorkflow", {
      by: { kind: "project_key", id: "key_test" },
      id: "welcome",
      name: "Welcome",
      definition: { ...welcome(), steps: [{ ...welcome().steps[0]!, ...step }] },
    });
    await activate(h, "welcome");
    await h.executor.execute(h.scope, "upsertCustomer", { id: "ada", email: "ada@example.test" });
    await h.executor.execute(h.scope, "ingestEvent", { customerId: "ada", name: "signup" });
    const [message] = (
      await h.executor.execute(h.scope, "listMessages", { customerId: "ada", limit: 10 })
    ).items;
    if (before.nextVersion) {
      await h.executor.execute(h.scope, "upsertWorkflow", {
        by: { kind: "project_key", id: "key_test" },
        id: "welcome",
        name: "Welcome",
        definition: { ...welcome(), steps: [before.nextVersion] },
      });
      await activate(h, "welcome");
    }
    if (before.project)
      await h.executor.execute(h.scope, "setTrackingSettings", {
        ...before.project,
        by: { kind: "project_key", id: "key_test" },
      });
    if (before.workflow) {
      await h.executor.execute(h.scope, "setWorkflowTracking", {
        id: "welcome",
        ...before.workflow,
        by: { kind: "project_key", id: "key_test" },
      });
    }
    if (before.attributes) {
      await h.executor.execute(h.scope, "upsertCustomer", {
        id: "ada",
        attributes: before.attributes,
      });
    }
    const claim = await h.executor.execute(h.scope, "claimSend", {
      messageId: message!.id,
      provider: "fake",
    });
    if (claim.status !== "claimed") throw new Error("expected a claim");
    return claim.tracking;
  }

  it("allows opens and clicks on an HTML message of a project that never set its tracking", async () => {
    expect(await trackingOfClaim({ html })).toEqual({ opens: true, clicks: true });
  });

  it("follows the project's settings as they are when the message is claimed", async () => {
    expect(await trackingOfClaim({ html }, { project: { opens: false, clicks: true } })).toEqual({
      opens: false,
      clicks: true,
    });
    expect(await trackingOfClaim({ html }, { project: { opens: false, clicks: false } })).toEqual({
      opens: false,
      clicks: false,
    });
  });

  it("lets the run's pinned send step turn tracking off, even after a version without it goes live", async () => {
    expect(await trackingOfClaim({ html, tracking: { clicks: false } })).toEqual({
      opens: true,
      clicks: false,
    });
    expect(
      await trackingOfClaim(
        { html, tracking: { clicks: false } },
        { nextVersion: { ...welcome(html).steps[0]! } },
      ),
    ).toEqual({ opens: true, clicks: false });
  });

  it("follows the workflow's settings as they are when the message is claimed, not as they were when it was queued", async () => {
    expect(await trackingOfClaim({ html }, { workflow: { opens: false, clicks: true } })).toEqual({
      opens: false,
      clicks: true,
    });
    expect(
      await trackingOfClaim(
        { html, tracking: { opens: false } },
        { workflow: { opens: true, clicks: false } },
      ),
    ).toEqual({ opens: false, clicks: false });
  });

  it("never lets the workflow's settings turn on what the project turned off", async () => {
    expect(
      await trackingOfClaim(
        { html },
        { project: { opens: false, clicks: true }, workflow: { opens: true, clicks: true } },
      ),
    ).toEqual({ opens: false, clicks: true });
  });

  it("tracks nothing for a customer who opted out before the claim", async () => {
    expect(await trackingOfClaim({ html }, { attributes: { trackingOptOut: true } })).toEqual({
      opens: false,
      clicks: false,
    });
  });

  it("tracks nothing in a text-only message", async () => {
    expect(await trackingOfClaim({})).toEqual({ opens: false, clicks: false });
  });

  it("keeps each project's settings when projects share one database", async () => {
    // One database for every project, as the Postgres target will have, so the project filter
    // of the settings' queries, and the upsert's conflict key, are what keep projects apart.
    const shared = new DatabaseSync(":memory:");
    const executor = createNodeSqliteExecutor({
      commands: projectCommands,
      clock: new ManualClock(0),
      ids: randomIdGenerator,
      deliveryQueue: { send: async () => {} },
      operatorAlerts: noOperatorAlerts,
      webhookQueue: { send: async () => {} },
      onWake: (execute) => runWake(execute, () => {}),
      openDatabase: () => shared,
    });
    const [a, b] = [scopeForTest("wsp_1", "prj_shared_a"), scopeForTest("wsp_1", "prj_shared_b")];
    await executor.execute(a, "setTrackingSettings", {
      by: { kind: "project_key", id: "key_test" },
      opens: false,
      clicks: false,
    });
    expect(await executor.execute(b, "getTrackingSettings", {})).toEqual({
      opens: true,
      clicks: true,
    });
    await executor.execute(b, "setTrackingSettings", {
      by: { kind: "project_key", id: "key_test" },
      opens: true,
      clicks: false,
    });
    expect(await executor.execute(a, "getTrackingSettings", {})).toEqual({
      opens: false,
      clicks: false,
    });
    expect(await executor.execute(b, "getTrackingSettings", {})).toEqual({
      opens: true,
      clicks: false,
    });
  });
});

// ADR 0007: no unconditional resend after an unknown send outcome. Each case
// moves time past every retry backoff and claim deadline and checks that no
// new delivery job appears and that claimSend still refuses.
describe("no resend after an unknown outcome", () => {
  it("keeps a lost provider response unknown: no new job, and claimSend refuses", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const claim = await claimOnce(h, messageId);
    await h.executor.execute(h.scope, "recordOutcome", {
      messageId,
      attemptId: claim.tags.attemptId,
      tracked: { clicks: false, opens: false },
      result: { status: "unknown", providerReason: "network" },
    });
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "unknown",
      reason: "provider",
      providerReason: "network",
      attemptCount: 1,
      notBefore: null,
    });
    for (const step of [1_000, 31_000, 2 * HOUR, 24 * HOUR]) {
      h.clock.advance(step);
      await h.executor.runDueWakes(h.scope);
      expect(
        await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" }),
      ).toEqual({
        status: "not_claimable",
        state: "unknown",
      });
    }
    expect(h.jobs).toHaveLength(1);
  });

  it("turns an expired lease into unknown:lease_expired, never back into queued", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    await claimOnce(h, messageId);
    // The send lease is five minutes.
    h.clock.advance(5 * 60 * 1000);
    await h.executor.runDueWakes(h.scope);
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "unknown",
      reason: "lease_expired",
    });
    for (const step of [31_000, 2 * HOUR, 24 * HOUR]) {
      h.clock.advance(step);
      await h.executor.runDueWakes(h.scope);
      expect(
        await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" }),
      ).toEqual({
        status: "not_claimable",
        state: "unknown",
      });
    }
    expect(h.jobs).toHaveLength(1);
    expect(await messageLog(h, messageId)).toEqual(["queued", "sending", "unknown:lease_expired"]);
  });

  it("fails an unknown outcome exactly 72 hours after the attempt, without a resend", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const claim = await claimOnce(h, messageId);
    const attemptedAt = h.clock.now();
    h.clock.advance(1_000);
    await h.executor.execute(h.scope, "recordOutcome", {
      messageId,
      attemptId: claim.tags.attemptId,
      tracked: { clicks: false, opens: false },
      result: { status: "unknown", providerReason: "timeout" },
    });
    h.clock.set(attemptedAt + 72 * HOUR - 1);
    await h.executor.runDueWakes(h.scope);
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "unknown",
    });
    h.clock.set(attemptedAt + 72 * HOUR);
    await h.executor.runDueWakes(h.scope);
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "failed",
      reason: "outcome_unknown",
      deadlineAt: null,
    });
    expect(h.jobs).toHaveLength(1);
    expect(await messageLog(h, messageId)).toEqual([
      "queued",
      "sending",
      "unknown:provider",
      "failed:outcome_unknown",
    ]);
  });
});

describe("a late provider response after the Send event", () => {
  it("records the provider message ID on the accepted message without a new step log", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const claim = await claimOnce(h, messageId);
    await h.executor.execute(h.scope, "applyProviderEvents", {
      events: [
        {
          providerEventId: "pe_1",
          type: "send",
          providerMessageId: "pm_1",
          occurredAt: h.clock.now(),
          tags: claim.tags,
        },
      ],
    });
    expect(
      await h.executor.execute(h.scope, "recordOutcome", {
        messageId,
        attemptId: claim.tags.attemptId,
        tracked: { clicks: false, opens: false },
        result: { status: "accepted", providerMessageId: "pm_1" },
      }),
    ).toEqual({ recorded: true });
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "accepted",
      providerMessageId: "pm_1",
    });
    expect(await messageLog(h, messageId)).toEqual(["queued", "sending", "accepted"]);
  });
});

async function startDelayedSends(h: ReturnType<typeof setup>, customerIds: string[]) {
  await h.executor.execute(h.scope, "replaceSenderReplica", {
    version: 1,
    providerTenant: null,
    providerRegion: null,
    verifiedDomains: ["example.test"],
    workspaceState: "open",
  });
  await h.executor.execute(h.scope, "upsertWorkflow", {
    by: { kind: "project_key", id: "key_test" },
    id: "later",
    name: "Later",
    definition: {
      trigger: { type: "event", event: "signup" },
      steps: [
        { id: "wait", type: "delay", seconds: 60 },
        { id: "send", type: "send_email", from: "team@example.test", subject: "Hi", body: "Hi" },
      ],
    },
  });
  await activate(h, "later");
  for (const id of customerIds) {
    await h.executor.execute(h.scope, "upsertCustomer", { id, email: `${id}@example.test` });
    await h.executor.execute(h.scope, "ingestEvent", { customerId: id, name: "signup" });
  }
  h.clock.advance(61_000);
}

describe("wake batches", () => {
  // 420 customers through the executor are slow on a loaded machine, so not the default 5 s timeout.
  it("continues in a later wake when one wake cannot finish all due work", async () => {
    const h = setup();
    const customers = 420;
    await startDelayedSends(
      h,
      Array.from({ length: customers }, (_, i) => `c${i}`),
    );

    await h.executor.runDueWakes(h.scope);
    const afterFirst = h.jobs.length;
    expect(afterFirst).toBeGreaterThan(0);
    expect(afterFirst).toBeLessThan(customers);

    await h.executor.runDueWakes(h.scope);
    expect(h.jobs).toHaveLength(customers);
  }, 30_000);
});

describe("poison items", () => {
  it("backs off a due item that keeps throwing, quarantines it after five failures, and lets the rest progress", async () => {
    // processDueItem throws for the run of customer "poison" only.
    const h = setup({
      ...projectCommands,
      processDueItem: async (tx, input, env) => {
        const run = input.item.kind === "run" ? await tx.runs.get(input.item.id) : null;
        if (run?.customerId === "poison") throw new Error("poison item");
        return projectCommands.processDueItem(tx, input, env);
      },
    });
    await startDelayedSends(h, ["poison", "ada", "bob"]);

    await h.executor.runDueWakes(h.scope);
    expect(h.itemFailures.map((f) => f.quarantined)).toEqual([false]);
    // The other due runs reached their send step in the same wake.
    expect(h.jobs).toHaveLength(2);

    // Backed off: firing again before the backoff passes does not retry it.
    await h.executor.runDueWakes(h.scope);
    expect(h.itemFailures).toHaveLength(1);

    for (let wake = 2; wake <= 5; wake += 1) {
      h.clock.advance(HOUR);
      await h.executor.runDueWakes(h.scope);
    }
    expect(h.itemFailures.map((f) => f.quarantined)).toEqual([false, false, false, false, true]);

    // Quarantined: no later wake picks it up again.
    h.clock.advance(24 * HOUR);
    await h.executor.runDueWakes(h.scope);
    expect(h.itemFailures).toHaveLength(5);
    expect(
      (await h.executor.execute(h.scope, "listMessages", { customerId: "poison", limit: 10 }))
        .items,
    ).toEqual([]);
  });

  it("backs off a lone due run that keeps throwing by its own wake, and quarantines it after five failures", async () => {
    // The only due item, so nothing else's wake can retry it: each retry needs the backoff wake.
    const h = setup({
      ...projectCommands,
      processDueItem: async (tx, input, env) => {
        if (input.item.kind === "run") throw new Error("poison run");
        return projectCommands.processDueItem(tx, input, env);
      },
    });
    await startDelayedSends(h, ["poison"]);

    await h.executor.runDueWakes(h.scope);
    expect(h.itemFailures.map((f) => f.quarantined)).toEqual([false]);

    // Backoffs are 1, 2, 4 and 8 minutes: not retried a second early, retried by the wake on time.
    for (const [failures, backoff] of [
      [2, 60_000],
      [3, 120_000],
      [4, 240_000],
    ] as const) {
      h.clock.advance(backoff - 1_000);
      await h.executor.runDueWakes(h.scope);
      expect(h.itemFailures).toHaveLength(failures - 1);
      h.clock.advance(1_000);
      await h.executor.runDueWakes(h.scope);
      expect(h.itemFailures).toHaveLength(failures);
    }
    h.clock.advance(480_000);
    await h.executor.runDueWakes(h.scope);
    expect(h.itemFailures.map((f) => f.quarantined)).toEqual([false, false, false, false, true]);

    // Quarantined: no later wake picks it up again.
    h.clock.advance(24 * HOUR);
    await h.executor.runDueWakes(h.scope);
    expect(h.itemFailures).toHaveLength(5);
    expect(h.jobs).toEqual([]);
  });

  it("backs off a due message that keeps throwing and quarantines it without a further wake", async () => {
    // processDueItem throws for message items only; the message is never claimed.
    const h = setup({
      ...projectCommands,
      processDueItem: async (tx, input, env) => {
        if (input.item.kind === "message") throw new Error("poison message");
        return projectCommands.processDueItem(tx, input, env);
      },
    });
    const messageId = await queueOneMessage(h);
    const get = () => h.executor.execute(h.scope, "getMessage", { id: messageId });

    // The ten-minute claim deadline passes: the first failure backs it off by one minute.
    h.clock.advance(10 * 60 * 1000);
    await h.executor.runDueWakes(h.scope);
    let failedAt = h.clock.now();
    expect(h.itemFailures.map((f) => f.quarantined)).toEqual([false]);
    expect(await get()).toMatchObject({
      state: "queued",
      wakeFailures: 1,
      quarantinedAt: null,
      deadlineAt: failedAt + 60_000,
    });

    // Not retried before the backoff, retried by its wake once the backoff passes.
    h.clock.advance(59_000);
    await h.executor.runDueWakes(h.scope);
    expect(h.itemFailures).toHaveLength(1);
    h.clock.advance(1_000);
    await h.executor.runDueWakes(h.scope);
    failedAt = h.clock.now();
    expect(h.itemFailures).toHaveLength(2);
    expect(await get()).toMatchObject({ wakeFailures: 2, deadlineAt: failedAt + 120_000 });

    for (let failure = 3; failure <= 5; failure += 1) {
      h.clock.advance(HOUR);
      await h.executor.runDueWakes(h.scope);
    }
    const quarantined = await get();
    expect(h.itemFailures.map((f) => f.quarantined)).toEqual([false, false, false, false, true]);
    expect(quarantined).toMatchObject({ state: "queued", wakeFailures: 5 });
    expect(quarantined!.quarantinedAt).toBe(h.clock.now());

    // Quarantined: its deadline is left as it was and no later wake picks it up.
    h.clock.advance(24 * HOUR);
    await h.executor.runDueWakes(h.scope);
    expect(h.itemFailures).toHaveLength(5);
    expect(await get()).toEqual(quarantined);
    expect(h.jobs).toHaveLength(1);
  });
});

async function recordOnce(h: ReturnType<typeof setup>, messageId: string, result: SendResult) {
  const claim = await claimOnce(h, messageId);
  await h.executor.execute(h.scope, "recordOutcome", {
    messageId,
    attemptId: claim.tags.attemptId,
    tracked: { clicks: false, opens: false },
    result,
  });
  return h.executor.execute(h.scope, "getMessage", { id: messageId });
}

// ADR 0034: `unavailable` is a refusal that is not about this message (sending
// paused, credentials, configuration). It requeues without using up the
// message's attempts until its first attempt is 24 hours old.
describe("an unavailable provider", () => {
  const unavailable: SendResult = { status: "unavailable", providerReason: "sending_paused" };

  it("requeues as queued:provider_unavailable without counting toward the retry limit", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const unavailableAttempts = MAX_SEND_ATTEMPTS + 2;
    for (let attempt = 1; attempt <= unavailableAttempts; attempt += 1) {
      expect(await recordOnce(h, messageId, unavailable)).toMatchObject({
        state: "queued",
        reason: "provider_unavailable",
        providerReason: "sending_paused",
        attemptCount: attempt,
      });
      h.clock.advance(HOUR);
      await h.executor.runDueWakes(h.scope);
    }
    // Every counted attempt is still available to retryable rejections.
    const throttled: SendResult = {
      status: "rejected",
      retryable: true,
      providerReason: "throttled",
    };
    for (let attempt = 1; attempt < MAX_SEND_ATTEMPTS; attempt += 1) {
      expect(await recordOnce(h, messageId, throttled)).toMatchObject({
        state: "queued",
        reason: "provider_retryable",
      });
      h.clock.advance(HOUR);
      await h.executor.runDueWakes(h.scope);
    }
    expect(await recordOnce(h, messageId, throttled)).toMatchObject({
      state: "failed",
      reason: "retries_exhausted",
      attemptCount: unavailableAttempts + MAX_SEND_ATTEMPTS,
    });
  });

  it("backs off an unavailable attempt like a retryable rejection", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    await recordOnce(h, messageId, unavailable);
    h.clock.advance(29_999);
    expect(await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" })).toEqual(
      {
        status: "not_claimable",
        state: "queued",
      },
    );
    h.clock.advance(1);
    const second = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" });
    if (second.status !== "claimed") throw new Error("expected a second claim");
    await h.executor.execute(h.scope, "recordOutcome", {
      messageId,
      attemptId: second.tags.attemptId,
      tracked: { clicks: false, opens: false },
      result: unavailable,
    });
    // The backoff grows with every attempt: 60 seconds after the second.
    h.clock.advance(59_999);
    expect(await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" })).toEqual(
      {
        status: "not_claimable",
        state: "queued",
      },
    );
    h.clock.advance(1);
    expect(
      (await h.executor.execute(h.scope, "claimSend", { messageId, provider: "fake" })).status,
    ).toBe("claimed");
  });

  it("fails as failed:provider_unavailable once the first attempt is 24 hours old", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const firstAttemptedAt = h.clock.now();
    await recordOnce(h, messageId, unavailable);

    h.clock.set(firstAttemptedAt + 24 * HOUR - 1);
    await h.executor.runDueWakes(h.scope);
    expect(await recordOnce(h, messageId, unavailable)).toMatchObject({
      state: "queued",
      reason: "provider_unavailable",
      firstAttemptedAt,
      attemptedAt: firstAttemptedAt + 24 * HOUR - 1,
    });

    h.clock.set(firstAttemptedAt + 24 * HOUR + HOUR);
    await h.executor.runDueWakes(h.scope);
    expect(await recordOnce(h, messageId, unavailable)).toMatchObject({
      state: "failed",
      reason: "provider_unavailable",
      providerReason: "sending_paused",
      firstAttemptedAt,
      deadlineAt: null,
    });
    expect(await messageLog(h, messageId)).toEqual([
      "queued",
      "sending",
      "queued:provider_unavailable",
      "sending",
      "queued:provider_unavailable",
      "sending",
      "failed:provider_unavailable",
    ]);
  });
});

describe("the 24-hour boundary of an unavailable provider", () => {
  const unavailable: SendResult = { status: "unavailable", providerReason: "provider_auth" };

  for (const [elapsed, expected] of [
    [24 * HOUR - 1, { state: "queued", reason: "provider_unavailable" }],
    // Exactly 24 hours after the first attempt is no longer "less than 24 hours" (ADR 0034).
    [24 * HOUR, { state: "failed", reason: "provider_unavailable" }],
  ] as const) {
    it(`gives ${expected.state}:${expected.reason} for an answer ${elapsed} ms after the first attempt`, async () => {
      const h = setup();
      const messageId = await queueOneMessage(h);
      const claim = await claimOnce(h, messageId);
      h.clock.advance(elapsed);
      await h.executor.execute(h.scope, "recordOutcome", {
        messageId,
        attemptId: claim.tags.attemptId,
        tracked: { clicks: false, opens: false },
        result: unavailable,
      });
      expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject(
        expected,
      );
    });
  }
});

describe("provider reasons", () => {
  it("keeps the adapter's code in providerReason, apart from the closed state reason", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    expect(
      await recordOnce(h, messageId, {
        status: "rejected",
        retryable: false,
        providerReason: "message_rejected",
      }),
    ).toMatchObject({
      state: "failed",
      reason: "provider_rejected",
      providerReason: "message_rejected",
    });
  });

  it("gives every unknown returned by the adapter the reason provider", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    expect(
      await recordOnce(h, messageId, { status: "unknown", providerReason: "provider_5xx" }),
    ).toMatchObject({ state: "unknown", reason: "provider", providerReason: "provider_5xx" });
  });

  it("clears the previous attempt's providerReason when a new attempt is claimed", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    await recordOnce(h, messageId, {
      status: "rejected",
      retryable: true,
      providerReason: "throttled",
    });
    h.clock.advance(HOUR);
    await h.executor.runDueWakes(h.scope);
    await claimOnce(h, messageId);
    h.clock.advance(HOUR);
    await h.executor.runDueWakes(h.scope);
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "unknown",
      reason: "lease_expired",
      providerReason: null,
    });
  });

  it("clears providerReason when the provider accepts", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    await recordOnce(h, messageId, {
      status: "rejected",
      retryable: true,
      providerReason: "throttled",
    });
    h.clock.advance(HOUR);
    await h.executor.runDueWakes(h.scope);
    expect(
      await recordOnce(h, messageId, { status: "accepted", providerMessageId: "pm_1" }),
    ).toMatchObject({ state: "accepted", providerReason: null });
  });
});

describe("acceptance clears providerReason", () => {
  it("clears it when a Send event resolves unknown:provider", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const claim = await claimOnce(h, messageId);
    await h.executor.execute(h.scope, "recordOutcome", {
      messageId,
      attemptId: claim.tags.attemptId,
      tracked: { clicks: false, opens: false },
      result: { status: "unknown", providerReason: "provider_5xx" },
    });
    await h.executor.execute(h.scope, "applyProviderEvents", {
      events: [
        {
          providerEventId: "pe_1",
          type: "send",
          providerMessageId: "pm_1",
          occurredAt: h.clock.now(),
          tags: claim.tags,
        },
      ],
    });
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "accepted",
      providerReason: null,
    });
  });

  it("clears it when a late provider response resolves unknown:provider", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const claim = await claimOnce(h, messageId);
    await h.executor.execute(h.scope, "recordOutcome", {
      messageId,
      attemptId: claim.tags.attemptId,
      tracked: { clicks: false, opens: false },
      result: { status: "unknown", providerReason: "timeout" },
    });
    await h.executor.execute(h.scope, "recordOutcome", {
      messageId,
      attemptId: claim.tags.attemptId,
      tracked: { clicks: false, opens: false },
      result: { status: "accepted", providerMessageId: "pm_1" },
    });
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "accepted",
      providerReason: null,
    });
  });
});

describe("the delivery consumer", () => {
  function provider(send: EmailProvider["send"]): EmailProvider & { calls: unknown[][] } {
    const calls: unknown[][] = [];
    return {
      name: "stub",
      capabilities: { idempotencyKeys: false, statusLookup: false },
      calls,
      send: (...args) => {
        calls.push(args);
        return send(...args);
      },
      verifyWebhook: async () => false,
      normalizeEvents: () => [],
    };
  }

  function jobFor(h: ReturnType<typeof setup>, messageId: string): DeliveryJob {
    return {
      v: 1,
      kind: "deliver",
      workspaceId: h.scope.workspaceId,
      projectId: h.scope.projectId,
      messageId,
    };
  }

  it("passes a step's html to the provider beside the text and the unsubscribe headers", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h, "<p>Hello</p>");
    const emailProvider = provider(async () => ({ status: "accepted", providerMessageId: "pm_1" }));
    await deliverJob(
      {
        executor: h.executor,
        emailProvider,
        appOrigin: "https://app.example.test",
        providerTenantRequired: false,
        budget: null,
        linkTracking: null,
      },
      jobFor(h, messageId),
    );
    expect(emailProvider.calls).toHaveLength(1);
    expect(emailProvider.calls[0]![0]).toMatchObject({
      text: "Hello",
      html: "<p>Hello</p>",
      headers: { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    });
  });

  it("sends once with the tags and a provider-neutral send context", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const emailProvider = provider(async () => ({
      status: "accepted",
      providerMessageId: "pm_1",
    }));
    await deliverJob(
      {
        executor: h.executor,
        emailProvider,
        appOrigin: "https://app.example.test",
        providerTenantRequired: false,
        budget: null,
        linkTracking: null,
      },
      jobFor(h, messageId),
    );
    const message = await h.executor.execute(h.scope, "getMessage", { id: messageId });
    expect(emailProvider.calls).toEqual([
      [
        {
          to: "ada@example.test",
          from: "team@example.test",
          subject: "Hi",
          text: "Hello",
          headers: {
            "List-Unsubscribe": expect.stringMatching(
              new RegExp(
                `^<https://app\\.example\\.test/u/${h.scope.projectId}/${messageId}/cl_unsub_[A-Za-z0-9_-]{43}>$`,
              ),
            ),
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
        },
        { projectId: h.scope.projectId, messageId, attemptId: message!.attemptId },
        { stream: "marketing", providerTenant: null, providerRegion: null },
      ],
    ]);
    expect(message).toMatchObject({ state: "accepted", providerMessageId: "pm_1" });
  });

  it("records unknown:adapter_error when the adapter throws, and never resends", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const emailProvider = provider(async () => {
      throw new RangeError("adapter bug while sending to ada@example.test");
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await deliverJob(
      {
        executor: h.executor,
        emailProvider,
        appOrigin: "https://app.example.test",
        providerTenantRequired: false,
        budget: null,
        linkTracking: null,
      },
      jobFor(h, messageId),
    );
    // ADR 0032: the error's name and the message ID only, never its text or an address.
    expect(logged.mock.calls.map((args) => args.join(" "))).toEqual([
      `email provider threw RangeError (message ${messageId})`,
    ]);
    logged.mockRestore();
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "unknown",
      reason: "adapter_error",
      providerReason: null,
    });
    // A redelivered job finds the message no longer queued.
    await deliverJob(
      {
        executor: h.executor,
        emailProvider,
        appOrigin: "https://app.example.test",
        providerTenantRequired: false,
        budget: null,
        linkTracking: null,
      },
      jobFor(h, messageId),
    );
    expect(emailProvider.calls).toHaveLength(1);
  });

  it("records unknown:provider with the adapter's label when the adapter returns unknown", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const emailProvider = provider(async () => ({ status: "unknown", providerReason: "timeout" }));
    await deliverJob(
      {
        executor: h.executor,
        emailProvider,
        appOrigin: "https://app.example.test",
        providerTenantRequired: false,
        budget: null,
        linkTracking: null,
      },
      jobFor(h, messageId),
    );
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "unknown",
      reason: "provider",
      providerReason: "timeout",
    });
  });
});

describe("link and open tracking in delivery (ADR 0055, ADR 0046)", () => {
  // Obviously fake test key, never a real secret.
  const keys = trackingKeyRing([
    { kid: "k1", secret: "test-only-fake-signing-key-one-0000000000" },
  ]);
  const tracking = linkTracking({
    keys,
    trackingOrigin: "https://track.example.test",
    appOrigin: "https://app.example.test",
    otherServedOrigins: [],
  });
  const html =
    '<p>Hi <a href="https://shop.example.test/pricing?a=1&amp;b=2">our pricing</a> or <a href="mailto:help@example.test">write</a></p>';

  function provider(): EmailProvider & {
    sent: Array<{ text: string; html?: string; headers?: Record<string, string> }>;
  } {
    const sent: Array<{ text: string; html?: string; headers?: Record<string, string> }> = [];
    return {
      name: "stub",
      capabilities: { idempotencyKeys: false, statusLookup: false },
      sent,
      send: async (email) => {
        sent.push(email);
        return { status: "accepted", providerMessageId: `pm_${sent.length}` };
      },
      verifyWebhook: async () => false,
      normalizeEvents: () => [],
    };
  }

  /** The HTML without the open pixel at its end, and the pixel's URL; null when it has none. */
  function withoutPixel(sentHtml: string): { html: string; pixel: string | null } {
    const m = /<img src="([^"]+)" width="1" height="1" alt="" style="[^"]*">$/.exec(sentHtml);
    return m === null
      ? { html: sentHtml, pixel: null }
      : { html: sentHtml.slice(0, m.index), pixel: m[1]! };
  }

  async function deliver(
    h: ReturnType<typeof setup>,
    messageId: string,
    linkTracking: LinkTracking | null,
    emailProvider = provider(),
  ) {
    const deps: DeliveryDeps = {
      executor: h.executor,
      emailProvider,
      appOrigin: "https://app.example.test",
      providerTenantRequired: false,
      budget: null,
      linkTracking,
    };
    await deliverJob(deps, {
      v: 1,
      kind: "deliver",
      workspaceId: h.scope.workspaceId,
      projectId: h.scope.projectId,
      messageId,
    });
    const message = await h.executor.execute(h.scope, "getMessage", { id: messageId });
    return { sent: emailProvider.sent, message: message! };
  }

  it("rewrites the HTML's links to signed tracker links, and records the message as tracked for clicks", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h, html);
    const { sent, message } = await deliver(h, messageId, tracking);
    expect(sent).toHaveLength(1);
    const href = /href="([^"]+)"/.exec(sent[0]!.html!)![1]!;
    const token = href.replace("https://track.example.test/c/", "");
    expect(href).toBe(`https://track.example.test/c/${token}`);
    expect(verifyClickToken(keys, token)).toEqual({
      projectId: h.scope.projectId,
      messageId,
      linkIndex: 0,
      url: "https://shop.example.test/pricing?a=1&b=2",
    });
    // Only the rewritten href changed, and the pixel was added at the end: the mailto link, the
    // text part, and the headers are as written.
    const { html: sentHtml, pixel } = withoutPixel(sent[0]!.html!);
    expect(sentHtml).toBe(
      html.replace('"https://shop.example.test/pricing?a=1&amp;b=2"', `"${href}"`),
    );
    expect(pixel).not.toBeNull();
    expect(sent[0]!.text).toBe("Hello");
    expect(sent[0]!.headers!["List-Unsubscribe"]).toMatch(/^<https:\/\/app\.example\.test\/u\//);
    expect(message).toMatchObject({ state: "accepted", trackedClicks: true, trackedOpens: true });
  });

  it("adds the open pixel last, with a token for the message, and records the message as tracked for opens", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h, html);
    const { sent, message } = await deliver(h, messageId, tracking);
    const { pixel } = withoutPixel(sent[0]!.html!);
    const token = pixel!.replace("https://track.example.test/o/", "");
    expect(pixel).toBe(`https://track.example.test/o/${token}`);
    expect(verifyOpenToken(keys, token)).toEqual({ projectId: h.scope.projectId, messageId });
    expect(message.trackedOpens).toBe(true);
  });

  it("adds no pixel when the claim allows no opens: the project turned them off", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h, html);
    await h.executor.execute(h.scope, "setTrackingSettings", {
      by: { kind: "project_key", id: "key_test" },
      opens: false,
      clicks: true,
    });
    const { sent, message } = await deliver(h, messageId, tracking);
    expect(withoutPixel(sent[0]!.html!).pixel).toBeNull();
    expect(message).toMatchObject({ trackedClicks: true, trackedOpens: false });
  });

  it("adds no pixel when the claim allows no opens: the workflow turned them off after the message was queued", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h, html);
    await h.executor.execute(h.scope, "setWorkflowTracking", {
      by: { kind: "project_key", id: "key_test" },
      id: "welcome",
      opens: false,
      clicks: true,
    });
    const { sent, message } = await deliver(h, messageId, tracking);
    expect(withoutPixel(sent[0]!.html!).pixel).toBeNull();
    expect(sent[0]!.html!).toContain("https://track.example.test/c/");
    expect(message).toMatchObject({ trackedClicks: true, trackedOpens: false });
  });

  it("adds no pixel to a text-only message", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const { sent, message } = await deliver(h, messageId, tracking);
    expect(sent[0]!.html).toBeUndefined();
    expect(message.trackedOpens).toBe(false);
  });

  it("sends the HTML as written and records no tracking while the installation has no tracker", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h, html);
    const { sent, message } = await deliver(h, messageId, null);
    expect(sent[0]!.html).toBe(html);
    expect(message).toMatchObject({ state: "accepted", trackedClicks: false, trackedOpens: false });
  });

  it("rewrites nothing when the claim allows no clicks: the project turned them off", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h, html);
    await h.executor.execute(h.scope, "setTrackingSettings", {
      by: { kind: "project_key", id: "key_test" },
      opens: true,
      clicks: false,
    });
    const { sent, message } = await deliver(h, messageId, tracking);
    expect(withoutPixel(sent[0]!.html!).html).toBe(html);
    expect(message.trackedClicks).toBe(false);
  });

  it("rewrites nothing for a customer who opted out", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h, html);
    await h.executor.execute(h.scope, "upsertCustomer", {
      id: "ada",
      email: "ada@example.test",
      attributes: { trackingOptOut: true },
    });
    const { sent, message } = await deliver(h, messageId, tracking);
    expect(sent[0]!.html).toBe(html);
    expect(message).toMatchObject({ trackedClicks: false, trackedOpens: false });
  });

  it("records a message whose HTML has no link it may rewrite as not tracked", async () => {
    const h = setup();
    const untrackable =
      '<p><a href="mailto:help@example.test">write</a> <a href="https://shop.example.test" data-cl-no-track>shop</a></p>';
    const messageId = await queueOneMessage(h, untrackable);
    const { sent, message } = await deliver(h, messageId, tracking);
    expect(withoutPixel(sent[0]!.html!).html).toBe(untrackable);
    expect(message).toMatchObject({ trackedClicks: false, trackedOpens: true });
  });

  it("sends the message as written and untracked when rewriting or the pixel throws, logging IDs only (#147)", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h, html);
    const broken = {
      ...tracking,
      keys: {
        get signing(): never {
          throw new TypeError("signing failed for https://shop.example.test/pricing");
        },
        byKid: keys.byKid,
      },
    } as LinkTracking;
    // The premise: rewriting with this configuration throws.
    expect(() =>
      rewriteTrackedLinks({ text: "Hello", html }, broken, {
        projectId: "prj_1",
        messageId: "msg_1",
      }),
    ).toThrow(TypeError);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { sent, message } = await deliver(h, messageId, broken);
    const lines = logged.mock.calls.map((args) => args.join(" "));
    logged.mockRestore();
    expect(sent[0]!.html).toBe(html);
    expect(message).toMatchObject({ state: "accepted", trackedClicks: false, trackedOpens: false });
    expect(lines).toEqual([
      `link rewriting threw TypeError (message ${messageId})`,
      `adding the open pixel threw TypeError (message ${messageId})`,
    ]);
  });

  it("writes trackedClicks only for the attempt that holds the message", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h, html);
    const claim = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "stub" });
    expect(claim.status).toBe("claimed");
    const stale = await h.executor.execute(h.scope, "recordOutcome", {
      messageId,
      attemptId: "att_not_this_one",
      tracked: { clicks: true, opens: false },
      result: { status: "accepted", providerMessageId: "pm_1" },
    });
    expect(stale).toEqual({ recorded: false });
    expect(
      (await h.executor.execute(h.scope, "getMessage", { id: messageId }))!.trackedClicks,
    ).toBe(false);
  });

  it("changes nothing when an outcome of the holding attempt is not recorded", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h, html);
    const claim = await h.executor.execute(h.scope, "claimSend", { messageId, provider: "stub" });
    if (claim.status !== "claimed") throw new Error("not claimed");
    const record = (tracked: boolean, result: SendResult | { status: "adapter_error" }) =>
      h.executor.execute(h.scope, "recordOutcome", {
        messageId,
        attemptId: claim.tags.attemptId,
        tracked: { clicks: tracked, opens: false },
        result,
      });
    expect(await record(false, { status: "unknown", providerReason: "timeout" })).toEqual({
      recorded: true,
    });
    const before = await h.executor.execute(h.scope, "getMessage", { id: messageId });
    // An unknown message is no longer sending: a later rejection of that attempt is not recorded.
    expect(
      await record(true, { status: "rejected", retryable: true, providerReason: "throttled" }),
    ).toEqual({ recorded: false });
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toEqual(before);
  });

  it("records what the latest attempt did: a retry sent untracked is no longer tracked", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h, html);
    const retryable = provider();
    retryable.send = async (email) => {
      retryable.sent.push(email);
      return retryable.sent.length === 1
        ? { status: "rejected", retryable: true, providerReason: "throttled" }
        : { status: "accepted", providerMessageId: "pm_2" };
    };
    const first = await deliver(h, messageId, tracking, retryable);
    expect(first.message).toMatchObject({
      state: "queued",
      trackedClicks: true,
      trackedOpens: true,
    });
    h.clock.advance(HOUR);
    const second = await deliver(h, messageId, null, retryable);
    expect(second.message).toMatchObject({
      state: "accepted",
      trackedClicks: false,
      trackedOpens: false,
    });
  });
});

// The message view tells users when a refused message is tried next and until when (issue #423).
// It computes that from the same numbers the state machine retries with: here the state machine
// runs every attempt at the earliest time it can, and retrying ends when the view said it would.
describe("the retry a queued message's view announces", () => {
  it("ends with the last attempt of a retryable rejection, at the time it announced", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const throttled: SendResult = {
      status: "rejected",
      retryable: true,
      providerReason: "throttled",
    };
    const retry = messageRetry((await recordOnce(h, messageId, throttled))!);
    if (retry === null) throw new Error("expected a retry");
    for (let attempt = 2; attempt < MAX_SEND_ATTEMPTS; attempt += 1) {
      const queued = (await h.executor.execute(h.scope, "getMessage", { id: messageId }))!;
      h.clock.set(queued.notBefore!);
      expect(await recordOnce(h, messageId, throttled)).toMatchObject({ state: "queued" });
    }
    const last = (await h.executor.execute(h.scope, "getMessage", { id: messageId }))!;
    expect(last.notBefore).toBe(retry.until);
    h.clock.set(retry.until);
    expect(await recordOnce(h, messageId, throttled)).toMatchObject({
      state: "failed",
      reason: "retries_exhausted",
    });
  });

  it("ends the retries of an unavailable outcome with the attempt it announced", async () => {
    const h = setup();
    const messageId = await queueOneMessage(h);
    const unavailable: SendResult = { status: "unavailable", providerReason: "sending_paused" };
    const retry = messageRetry((await recordOnce(h, messageId, unavailable))!);
    if (retry === null) throw new Error("expected a retry");
    for (;;) {
      const queued = (await h.executor.execute(h.scope, "getMessage", { id: messageId }))!;
      h.clock.set(queued.notBefore!);
      const recorded = await recordOnce(h, messageId, unavailable);
      if (recorded!.state !== "queued") break;
      // Every later view announces the same end.
      expect(messageRetry(recorded!)?.until).toBe(retry.until);
    }
    expect(await h.executor.execute(h.scope, "getMessage", { id: messageId })).toMatchObject({
      state: "failed",
      reason: "provider_unavailable",
      attemptedAt: retry.until,
    });
  });
});
