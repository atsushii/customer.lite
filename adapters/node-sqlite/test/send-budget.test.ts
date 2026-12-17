// SPDX-License-Identifier: AGPL-3.0-only
import { DatabaseSync } from "node:sqlite";
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import {
  deliverJob,
  BUDGET_CHECK_MS,
  LEASE_REPORT_RETRY_MS,
  LEASE_ROUNDS,
  noOperatorAlerts,
  runWakeWithBudget,
  type DeliveryDeps,
  type DeliveryJob,
  type EmailProvider,
  type ProjectScope,
  type SendResult,
  type WorkspaceBudget,
} from "@customer-lite/core";
import { ManualClock, scopeForTest } from "@customer-lite/core/testing";
import {
  approvalClient,
  contractCommands,
  createFakeWorkspaceBudget,
  type FakeWorkspaceBudget,
} from "@customer-lite/testing-contracts";
import { describe, expect, it } from "vitest";
import { createNodeSqliteExecutor } from "../src/index";

// The project side of the send budget (ADR 0013, ADR 0062 step 7, ADR 0063), run on the
// node-sqlite executor against a fake budget that several projects can share.

const HOUR = 60 * 60 * 1000;
const LEASE_TTL = HOUR;

interface Budgeted {
  fake: FakeWorkspaceBudget;
  /** The budget the store's wake reports to; the fake's unless a test swaps it. */
  wakeBudget: { current: WorkspaceBudget | null };
}

function setup(options: { allowance?: number; leaseUnits?: number; budget?: boolean } = {}) {
  const clock = new ManualClock(Date.UTC(2026, 10, 2));
  const jobs: DeliveryJob[] = [];
  const databases = new Map<string, DatabaseSync>();
  const fake = createFakeWorkspaceBudget({
    clock,
    allowance: options.allowance ?? 100,
    leaseUnits: options.leaseUnits ?? 2,
    leaseTtlMs: LEASE_TTL,
  });
  const wakeBudget: Budgeted["wakeBudget"] = {
    current: options.budget === false ? null : fake.budget,
  };
  const executor = createNodeSqliteExecutor({
    commands: contractCommands,
    clock,
    ids: randomIdGenerator,
    deliveryQueue: { send: async (batch) => void jobs.push(...batch) },
    operatorAlerts: noOperatorAlerts,
    webhookQueue: { send: async () => {} },
    onWake: (execute, { scope }) => runWakeWithBudget(execute, scope, wakeBudget.current),
    openDatabase: (projectId) => {
      const database = new DatabaseSync(":memory:");
      databases.set(projectId, database);
      return database;
    },
  });
  const sent: string[] = [];
  let answer: (messageId: string) => SendResult = (messageId) => ({
    status: "accepted",
    providerMessageId: `pm_${messageId}`,
  });
  const provider: EmailProvider = {
    name: "stub",
    capabilities: { idempotencyKeys: false, statusLookup: false },
    send: async (_email, tags) => {
      sent.push(tags.messageId);
      return answer(tags.messageId);
    },
    verifyWebhook: async () => false,
    normalizeEvents: () => [],
  };
  const deps = (budget: WorkspaceBudget | null = fake.budget): DeliveryDeps => ({
    executor,
    emailProvider: provider,
    budget,
    appOrigin: "https://app.example.test",
    providerTenantRequired: false,
    linkTracking: null,
  });
  const newProject = (workspaceId = "wsp_1") =>
    scopeForTest(workspaceId, `prj_${Math.random().toString(36).slice(2)}`);
  const scope = newProject();
  /** Rows of a table of the project's store. */
  const rows = (project: ProjectScope, table: string) =>
    databases.get(project.projectId)!.prepare(`SELECT * FROM ${table}`).all();
  /** Runs a statement on the project's store directly, to set up what a test cannot reach. */
  const write = (project: ProjectScope, statement: string, ...values: (string | number)[]) =>
    databases
      .get(project.projectId)!
      .prepare(statement)
      .run(...values);
  return {
    clock,
    jobs,
    executor,
    fake,
    wakeBudget,
    sent,
    deps,
    scope,
    newProject,
    rows,
    write,
    answerWith(next: (messageId: string) => SendResult) {
      answer = next;
    },
  };
}

type Harness = ReturnType<typeof setup>;

/** Prepares a project to send: a verified sender and a live welcome workflow. */
async function prepare(h: Harness, scope: ProjectScope = h.scope): Promise<void> {
  await h.executor.execute(scope, "replaceSenderReplica", {
    version: 1,
    providerTenant: null,
    providerRegion: null,
    verifiedDomains: ["example.test"],
    workspaceState: "open",
  });
  await h.executor.execute(scope, "upsertWorkflow", {
    by: { kind: "project_key", id: "key_test" },
    id: "welcome",
    name: "Welcome",
    definition: {
      trigger: { type: "event" as const, event: "signup" },
      steps: [
        {
          id: "welcome",
          type: "send_email" as const,
          from: "team@example.test",
          subject: "Hi",
          body: "Hello",
        },
      ],
    },
  });
  await approvalClient({ executor: h.executor, ids: randomIdGenerator }, scope).activate("welcome");
}

/** Queues one message for a new customer and answers its ID. */
async function queue(h: Harness, customerId: string, scope: ProjectScope = h.scope) {
  await h.executor.execute(scope, "upsertCustomer", {
    id: customerId,
    email: `${customerId}@example.test`,
  });
  await h.executor.execute(scope, "ingestEvent", { customerId, name: "signup" });
  const [message] = (await h.executor.execute(scope, "listMessages", { customerId, limit: 1 }))
    .items;
  expect(message?.state).toBe("queued");
  return message!.id;
}

function jobOf(scope: ProjectScope, messageId: string): DeliveryJob {
  return {
    v: 1,
    kind: "deliver",
    workspaceId: scope.workspaceId,
    projectId: scope.projectId,
    messageId,
  };
}

async function deliver(h: Harness, messageId: string, scope: ProjectScope = h.scope) {
  await deliverJob(h.deps(), jobOf(scope, messageId));
}

async function messageOf(h: Harness, id: string, scope: ProjectScope = h.scope) {
  return h.executor.execute(scope, "getMessage", { id });
}

/** Applies one provider event of the message's current attempt. */
async function providerEvent(
  h: Harness,
  messageId: string,
  type: "send" | "hard_bounce" | "reject",
  extra: { suppressionList?: "tenant" | "account" | "global" } = {},
) {
  const message = await messageOf(h, messageId);
  await h.executor.execute(h.scope, "applyProviderEvents", {
    events: [
      {
        providerEventId: `pe_${type}_${messageId}_${Math.random()}`,
        type,
        providerMessageId: `pm_${messageId}`,
        occurredAt: h.clock.now(),
        tags: { projectId: h.scope.projectId, messageId, attemptId: message!.attemptId! },
        ...extra,
      },
    ],
  });
}

/** Moves past the leases' expiry and runs the wake, which reports them. */
async function expireLeases(h: Harness, scope: ProjectScope = h.scope) {
  h.clock.advance(LEASE_TTL);
  await h.executor.runDueWakes(scope);
}

describe("a root without a send budget", () => {
  it("claims and sends without reserving anything or writing budget rows", async () => {
    const h = setup({ budget: false });
    await prepare(h);
    const id = await queue(h, "ada");
    await deliverJob(h.deps(null), jobOf(h.scope, id));
    expect(h.sent).toEqual([id]);
    expect(await messageOf(h, id)).toMatchObject({ state: "accepted" });
    expect(h.fake.calls).toEqual({ requestLease: 0, reportLease: 0, registerWaiting: 0 });
    for (const table of ["send_budget", "send_budget_leases", "send_budget_reservations"]) {
      expect(h.rows(h.scope, table)).toEqual([]);
    }
  });
});

describe("claimSend's budget reservation (ADR 0062 step 7)", () => {
  it("asks for a lease when the store has none, without claiming, and claims once it is installed", async () => {
    const h = setup();
    await prepare(h);
    const id = await queue(h, "ada");
    const first = await h.executor.execute(h.scope, "claimSend", {
      messageId: id,
      provider: "stub",
      reserveBudget: true,
    });
    expect(first).toEqual({ status: "budget_needed", leaseKey: expect.any(String) });
    expect(await messageOf(h, id)).toMatchObject({ state: "queued", attemptCount: 0 });

    await deliver(h, id);
    expect(h.fake.calls.requestLease).toBe(1);
    expect(h.sent).toEqual([id]);
    expect(await messageOf(h, id)).toMatchObject({ state: "accepted", attemptCount: 1 });
  });

  it("sends from the installed lease until it is used up, then asks again", async () => {
    const h = setup({ leaseUnits: 2 });
    await prepare(h);
    const ids = [await queue(h, "ada"), await queue(h, "bob"), await queue(h, "cyd")];
    for (const id of ids) await deliver(h, id);
    expect(h.sent).toEqual(ids);
    expect(h.fake.calls.requestLease).toBe(2);
  });

  it("gives concurrent claims one pending key, so one grant serves them", async () => {
    const h = setup({ leaseUnits: 2 });
    await prepare(h);
    const ids = [await queue(h, "ada"), await queue(h, "bob")];
    const claim = (messageId: string) =>
      h.executor.execute(h.scope, "claimSend", {
        messageId,
        provider: "stub",
        reserveBudget: true,
      });
    const claims = await Promise.all(ids.map(claim));
    const keys = claims.map((c) => (c.status === "budget_needed" ? c.leaseKey : null));
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    // Each claim's request with the one key returns one grant; it is installed once.
    const answers = await Promise.all(keys.map((key) => h.fake.budget.requestLease(h.scope, key!)));
    for (const answer of answers) {
      if (answer.outcome !== "granted") throw new Error(`got ${answer.outcome}`);
      const { grantId, amount, expiresAt, source } = answer.grant;
      await h.executor.execute(h.scope, "installSendBudgetLease", {
        leaseKey: keys[0]!,
        lease: { grantId, amount, expiresAt, source },
      });
    }
    expect((await Promise.all(ids.map(claim))).map((c) => c.status)).toEqual([
      "claimed",
      "claimed",
    ]);
    expect(h.fake.allowanceLeft()).toBe(98);
    expect(h.rows(h.scope, "send_budget_leases")).toHaveLength(1);
  });

  it("leaves the message queued after LEASE_ROUNDS lease requests that do not let it claim", async () => {
    const h = setup();
    await prepare(h);
    const id = await queue(h, "ada");
    let requests = 0;
    // Each grant has expired by the claim that follows its install, as if other claims used it.
    const budget: WorkspaceBudget = {
      ...h.fake.budget,
      async requestLease() {
        requests += 1;
        return {
          outcome: "granted",
          grant: {
            grantId: `lea_spent_${requests}`,
            period: "fake",
            amount: 1,
            expiresAt: h.clock.now(),
            source: { kind: "allowance" },
          },
        };
      },
    };
    await deliverJob(h.deps(budget), jobOf(h.scope, id));
    expect(requests).toBe(LEASE_ROUNDS);
    expect(h.sent).toEqual([]);
    expect(await messageOf(h, id)).toMatchObject({ state: "queued", attemptCount: 0 });
  });

  it("installs a grant once, only for the store's own pending key", async () => {
    const h = setup();
    await prepare(h);
    const other = h.newProject();
    await prepare(h, other);
    const id = await queue(h, "ada");
    const claim = await h.executor.execute(h.scope, "claimSend", {
      messageId: id,
      provider: "stub",
      reserveBudget: true,
    });
    if (claim.status !== "budget_needed") throw new Error("expected budget_needed");
    const lease = {
      grantId: "lea_1",
      amount: 1,
      expiresAt: h.clock.now() + HOUR,
      source: { kind: "allowance" as const },
    };
    const install = { leaseKey: claim.leaseKey, lease };
    // Isolation: another project's store has no such pending request, so nothing is installed.
    expect(await h.executor.execute(other, "installSendBudgetLease", install)).toEqual({
      installed: false,
    });
    expect(h.rows(other, "send_budget_leases")).toEqual([]);
    expect(await h.executor.execute(h.scope, "installSendBudgetLease", install)).toEqual({
      installed: true,
    });
    // Idempotency: a retried install of the same grant installs nothing more.
    expect(await h.executor.execute(h.scope, "installSendBudgetLease", install)).toEqual({
      installed: false,
    });
    expect(h.rows(h.scope, "send_budget_leases")).toHaveLength(1);
  });

  it("holds the message at the plan limit when the budget is exhausted, without calling the provider", async () => {
    const h = setup({ allowance: 0 });
    await prepare(h);
    const id = await queue(h, "ada");
    await deliver(h, id);
    expect(h.sent).toEqual([]);
    expect(await messageOf(h, id)).toMatchObject({
      state: "waiting",
      reason: "plan_limit",
      attemptCount: 0,
      firstWaitingAt: h.clock.now(),
    });
    expect(h.fake.calls.registerWaiting).toBe(1);
    expect(h.fake.takeWaiting().map((s) => s.projectId)).toEqual([h.scope.projectId]);

    // A redelivered job registers again, so a registration lost to a failure is retried.
    await deliver(h, id);
    expect(h.fake.calls.registerWaiting).toBe(2);
    expect(h.fake.calls.requestLease).toBe(1);
  });

  it("retries the job when the registration fails", async () => {
    const h = setup({ allowance: 0 });
    await prepare(h);
    const id = await queue(h, "ada");
    const budget = h.fake.budget;
    const failingRegistration: WorkspaceBudget = {
      ...budget,
      registerWaiting: async () => {
        throw new Error("unreachable");
      },
    };
    await expect(deliverJob(h.deps(failingRegistration), jobOf(h.scope, id))).rejects.toThrow();
    expect(await messageOf(h, id)).toMatchObject({ state: "waiting", reason: "plan_limit" });
    await deliver(h, id);
    expect(h.fake.takeWaiting()).toHaveLength(1);
  });

  it("sends nothing once the budget is purged", async () => {
    const h = setup();
    await prepare(h);
    const id = await queue(h, "ada");
    h.fake.purge();
    await deliver(h, id);
    expect(h.sent).toEqual([]);
    expect(await messageOf(h, id)).toMatchObject({ state: "queued", attemptCount: 0 });
  });

  describe("comes after the steps before it (ADR 0062)", () => {
    it("skips a stopped workflow's message without asking the budget", async () => {
      const h = setup({ allowance: 0 });
      await prepare(h);
      const id = await queue(h, "ada");
      await h.executor.execute(h.scope, "contractStopWorkflow", { workflowId: "welcome" });
      await deliver(h, id);
      expect(await messageOf(h, id)).toMatchObject({
        state: "skipped",
        reason: "workflow_stopped",
      });
      expect(h.fake.calls.requestLease).toBe(0);
    });

    it("skips an unsubscribed customer's message without asking the budget", async () => {
      const h = setup({ allowance: 0 });
      await prepare(h);
      const id = await queue(h, "ada");
      await h.executor.execute(h.scope, "unsubscribeCustomer", { id: "ada" });
      await deliver(h, id);
      expect(await messageOf(h, id)).toMatchObject({ state: "skipped", reason: "unsubscribed" });
      expect(h.fake.calls.requestLease).toBe(0);
    });

    it("skips a message from an unverified sender without asking the budget", async () => {
      const h = setup({ allowance: 0 });
      await prepare(h);
      const id = await queue(h, "ada");
      await h.executor.execute(h.scope, "replaceSenderReplica", {
        version: 2,
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: [],
        workspaceState: "open",
      });
      await deliver(h, id);
      expect(await messageOf(h, id)).toMatchObject({
        state: "skipped",
        reason: "sender_not_verified",
      });
      expect(h.fake.calls.requestLease).toBe(0);
    });

    it("holds a paused project's message as paused, not at the plan limit", async () => {
      const h = setup({ allowance: 0 });
      await prepare(h);
      const id = await queue(h, "ada");
      await h.executor.execute(h.scope, "pauseSending", { by: { kind: "user", id: "usr_ann" } });
      await deliver(h, id);
      expect(await messageOf(h, id)).toMatchObject({ state: "waiting", reason: "paused" });
      expect(h.fake.calls.requestLease).toBe(0);
    });
  });
});

describe("settling a reservation (ADR 0013)", () => {
  /** Sends one message from a lease of one unit and answers its ID. */
  async function sendOne(h: Harness, result?: SendResult) {
    await prepare(h);
    const id = await queue(h, "ada");
    if (result !== undefined) h.answerWith(() => result);
    await deliver(h, id);
    return id;
  }
  const onlyReport = (h: Harness) => Object.values(h.fake.reported());

  it("consumes the unit on the Send event, and reports the expired lease with it", async () => {
    const h = setup({ leaseUnits: 1 });
    const id = await sendOne(h);
    await providerEvent(h, id, "send");
    await expireLeases(h);
    expect(onlyReport(h)).toEqual([1]);
    // Repeat-safe: a later wake reports nothing more.
    const reports = h.fake.calls.reportLease;
    await expireLeases(h);
    expect(h.fake.calls.reportLease).toBe(reports);
  });

  it("releases the unit of a permanent rejection", async () => {
    const h = setup({ leaseUnits: 1 });
    await sendOne(h, { status: "rejected", retryable: false, providerReason: "bad" });
    await expireLeases(h);
    expect(onlyReport(h)).toEqual([0]);
  });

  it("releases the unit of a retryable rejection, and the retry reserves again", async () => {
    const h = setup({ leaseUnits: 2 });
    const id = await sendOne(h, { status: "rejected", retryable: true, providerReason: "busy" });
    expect(await messageOf(h, id)).toMatchObject({ state: "queued", reason: "provider_retryable" });
    h.answerWith((messageId) => ({ status: "accepted", providerMessageId: `pm_${messageId}` }));
    h.clock.advance(60 * 1000);
    await deliver(h, id);
    expect(await messageOf(h, id)).toMatchObject({ state: "accepted", attemptCount: 2 });
    await providerEvent(h, id, "send");
    expect(h.fake.calls.requestLease).toBe(1);
    await expireLeases(h);
    expect(onlyReport(h)).toEqual([1]);
  });

  it("releases the unit of an unavailable provider's requeue", async () => {
    const h = setup({ leaseUnits: 1 });
    await sendOne(h, { status: "unavailable", providerReason: "down" });
    await expireLeases(h);
    expect(onlyReport(h)).toEqual([0]);
  });

  it("reports an unknown outcome's held unit as used at expiry, and a Send event changes nothing", async () => {
    const h = setup({ leaseUnits: 2 });
    const id = await sendOne(h, { status: "unknown", providerReason: "timeout" });
    await expireLeases(h);
    // The lease's other unit goes back at once; the held one counts until it settles.
    expect(onlyReport(h)).toEqual([1]);
    expect(h.fake.allowanceLeft()).toBe(99);
    await providerEvent(h, id, "send");
    await h.executor.runDueWakes(h.scope);
    expect(h.fake.calls.reportLease).toBe(1);
    expect(onlyReport(h)).toEqual([1]);
  });

  it("releases an unknown outcome's unit when it becomes failed:outcome_unknown", async () => {
    const h = setup({ leaseUnits: 1 });
    const id = await sendOne(h, { status: "unknown", providerReason: "timeout" });
    h.clock.advance(72 * HOUR);
    await h.executor.runDueWakes(h.scope);
    expect(await messageOf(h, id)).toMatchObject({ state: "failed", reason: "outcome_unknown" });
    await h.executor.runDueWakes(h.scope);
    expect(onlyReport(h)).toEqual([0]);
  });

  it("releases an accepted message's unit, unbilled, when no Send event comes in 72 hours", async () => {
    const h = setup({ leaseUnits: 1 });
    const id = await sendOne(h);
    await expireLeases(h);
    expect(onlyReport(h)).toEqual([1]);
    h.clock.advance(72 * HOUR);
    await h.executor.runDueWakes(h.scope);
    await h.executor.runDueWakes(h.scope);
    expect(await messageOf(h, id)).toMatchObject({ state: "accepted" });
    expect(onlyReport(h)).toEqual([0]);
  });

  it("gives back a suppression drop's unit once, reporting the lower count", async () => {
    const h = setup({ leaseUnits: 1, allowance: 1 });
    const id = await sendOne(h);
    await providerEvent(h, id, "send");
    await expireLeases(h);
    expect(onlyReport(h)).toEqual([1]);
    expect(h.fake.allowanceLeft()).toBe(0);
    await providerEvent(h, id, "hard_bounce", { suppressionList: "tenant" });
    await providerEvent(h, id, "hard_bounce", { suppressionList: "tenant" });
    await h.executor.runDueWakes(h.scope);
    expect(onlyReport(h)).toEqual([0]);
    expect(h.fake.allowanceLeft()).toBe(1);
  });

  it("releases the unit of a reject that comes before the Send event, which then consumes nothing", async () => {
    const h = setup({ leaseUnits: 1 });
    const id = await sendOne(h);
    await providerEvent(h, id, "reject");
    await providerEvent(h, id, "send");
    await expireLeases(h);
    expect(onlyReport(h)).toEqual([0]);
  });
});

describe("reporting expired leases", () => {
  it("reports again later when the budget's clock says the lease has not expired", async () => {
    const h = setup({ leaseUnits: 1 });
    await prepare(h);
    const id = await queue(h, "ada");
    await deliver(h, id);
    await providerEvent(h, id, "send");
    // The budget's clock lags the store's for the first report.
    let refusals = 1;
    h.wakeBudget.current = {
      ...h.fake.budget,
      reportLease: async (scope, grantId, consumed) =>
        refusals-- > 0
          ? { outcome: "refused", reason: "not_expired" }
          : h.fake.budget.reportLease(scope, grantId, consumed),
    };
    await expireLeases(h);
    expect(Object.values(h.fake.reported())).toEqual([null]);
    h.clock.advance(LEASE_REPORT_RETRY_MS);
    await h.executor.runDueWakes(h.scope);
    expect(Object.values(h.fake.reported())).toEqual([1]);
  });

  it("keeps a retry wake when the budget cannot be reached", async () => {
    const h = setup({ leaseUnits: 1 });
    await prepare(h);
    const id = await queue(h, "ada");
    await deliver(h, id);
    await providerEvent(h, id, "send");
    h.fake.failNext(1);
    h.clock.advance(LEASE_TTL);
    // The due work goes on; only the reports wait for their retry.
    await h.executor.runDueWakes(h.scope);
    expect(Object.values(h.fake.reported())).toEqual([null]);
    h.clock.advance(LEASE_REPORT_RETRY_MS);
    await h.executor.runDueWakes(h.scope);
    expect(Object.values(h.fake.reported())).toEqual([1]);
  });

  it("stops reporting a lease the budget does not know", async () => {
    const h = setup({ leaseUnits: 1 });
    await prepare(h);
    const id = await queue(h, "ada");
    await deliver(h, id);
    await providerEvent(h, id, "send");
    const stranger = createFakeWorkspaceBudget({
      clock: h.clock,
      allowance: 0,
      leaseUnits: 1,
      leaseTtlMs: LEASE_TTL,
    });
    h.wakeBudget.current = stranger.budget;
    await expireLeases(h);
    expect(stranger.calls.reportLease).toBe(1);
    await expireLeases(h);
    expect(stranger.calls.reportLease).toBe(1);
  });

  it("reports only the project's own leases (isolation)", async () => {
    const h = setup({ leaseUnits: 1 });
    const other = h.newProject("wsp_2");
    await prepare(h);
    await prepare(h, other);
    // Rejected, so neither lease holds a reservation once it expires.
    h.answerWith(() => ({ status: "rejected", retryable: false, providerReason: "bad" }));
    await deliver(h, await queue(h, "ada"));
    await deliver(h, await queue(h, "bob", other), other);
    h.clock.advance(LEASE_TTL);
    await h.executor.runDueWakes(h.scope);
    // Only the first project's lease is reported; the other's waits for its own wake.
    expect(h.fake.lentTo(h.scope.projectId)).toBe(0);
    expect(h.fake.lentTo(other.projectId)).toBe(1);
  });
});

describe("the budget's wake (ADR 0013)", () => {
  it("holds a scheduled audience email at the existing allowance and releases it exactly once", async () => {
    const h = setup({ allowance: 1, leaseUnits: 1 });
    await prepare(h);
    const earlier = await queue(h, "existing");
    await deliver(h, earlier);
    await providerEvent(h, earlier, "send");
    const requestsBeforeScheduling = h.fake.calls.requestLease;

    const api = approvalClient(
      { executor: h.executor, ids: randomIdGenerator, clock: h.clock },
      h.scope,
    );
    await h.executor.execute(h.scope, "upsertCustomer", {
      id: "member",
      email: "member@example.test",
      attributes: { location: "japan" },
    });
    const audience = await h.executor.execute(h.scope, "createAudience", {
      name: "Japan",
      idempotencyKey: "japan",
      condition: { attribute: "location", operator: "equals", value: "japan" },
    });
    if ("error" in audience) throw new Error("expected a saved audience");
    const due = h.clock.now() + 60000;
    await api.save("scheduled", {
      trigger: {
        type: "once",
        at: new Date(due).toISOString().slice(0, 16),
        timezone: "UTC",
        recipients: { inAudience: audience.id },
      },
      steps: [
        {
          type: "send_email",
          id: "mail",
          from: "team@example.test",
          subject: "Hello",
          body: "Hello",
        },
      ],
    });
    await api.activate("scheduled");
    h.clock.set(due);
    await h.executor.runDueWakes(h.scope);
    await h.executor.runDueWakes(h.scope);
    const scheduled = await h.executor.execute(h.scope, "listMessages", {
      workflowId: "scheduled",
      limit: 5,
    });
    expect(scheduled.items).toHaveLength(1);
    const id = scheduled.items[0]!.id;
    expect(scheduled.items[0]).toMatchObject({ customerId: "member", state: "queued" });
    expect(h.fake.calls.requestLease).toBe(requestsBeforeScheduling);
    expect(h.rows(h.scope, "send_budget_reservations")).toHaveLength(1);
    const first = h.jobs.find((job) => job.messageId === id)!;
    await deliverJob(h.deps(), first);
    await deliverJob(h.deps(), first);
    expect(await messageOf(h, id)).toMatchObject({
      state: "waiting",
      reason: "plan_limit",
      attemptCount: 0,
    });
    expect(h.sent).toEqual([earlier]);

    h.fake.addUnits(1);
    const waiting = h.fake.takeWaiting();
    expect(waiting).toEqual([h.scope]);
    const queuedBeforeRelease = h.jobs.length;
    for (const scope of waiting) await h.executor.execute(scope, "wakeForBudget", {});
    await h.executor.runDueWakes(h.scope);
    const released = h.jobs.slice(queuedBeforeRelease).filter((job) => job.messageId === id);
    expect(released).toHaveLength(1);
    await deliverJob(h.deps(), released[0]!);
    await deliverJob(h.deps(), first);
    await providerEvent(h, id, "send");
    expect(h.sent).toEqual([earlier, id]);
    expect(await messageOf(h, id)).toMatchObject({ state: "accepted", attemptCount: 1 });
    expect(h.rows(h.scope, "send_budget_reservations")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ message_id: earlier, state: "consumed" }),
        expect.objectContaining({ message_id: id, state: "consumed" }),
      ]),
    );
    expect(h.rows(h.scope, "send_budget_reservations")).toHaveLength(2);
  });

  it("releases the project's plan-limited messages within their 72 hours, and they send", async () => {
    const h = setup({ allowance: 0 });
    await prepare(h);
    const old = await queue(h, "old");
    await deliver(h, old);
    h.clock.advance(72 * HOUR - 1);
    const ids = [await queue(h, "ada"), await queue(h, "bob")];
    for (const id of ids) await deliver(h, id);
    h.clock.advance(1);
    h.fake.addUnits(10);
    await h.executor.execute(h.scope, "wakeForBudget", {});
    await h.executor.runDueWakes(h.scope);
    expect(await messageOf(h, old)).toMatchObject({ state: "skipped", reason: "plan_limit" });
    for (const id of ids) expect(await messageOf(h, id)).toMatchObject({ state: "queued" });
    const released = h.jobs.filter((j) => ids.includes(j.messageId)).map((j) => j.messageId);
    for (const id of released) await deliver(h, id);
    expect(h.sent.sort()).toEqual([...ids].sort());
  });

  it("stops releasing once a claim finds the budget exhausted again", async () => {
    const h = setup({ allowance: 0 });
    await prepare(h);
    const id = await queue(h, "ada");
    await deliver(h, id);
    await h.executor.execute(h.scope, "wakeForBudget", {});
    // Before the store's wake runs, another claim meets the exhausted budget.
    await deliver(h, await queue(h, "bob"));
    await h.executor.runDueWakes(h.scope);
    expect(await messageOf(h, id)).toMatchObject({ state: "waiting", reason: "plan_limit" });
  });

  it("releases a message that waits again after its release only on the next wake", async () => {
    const h = setup({ allowance: 0 });
    await prepare(h);
    const id = await queue(h, "ada");
    await deliver(h, id);
    await h.executor.execute(h.scope, "wakeForBudget", {});
    await h.executor.runDueWakes(h.scope);
    await deliver(h, id);
    expect(await messageOf(h, id)).toMatchObject({ state: "waiting", reason: "plan_limit" });
    const jobs = h.jobs.length;
    await h.executor.runDueWakes(h.scope);
    expect(h.jobs.length).toBe(jobs);
  });

  it("leaves a release's retry waiting once a claim found the budget exhausted again", async () => {
    const h = setup({ allowance: 0 });
    await prepare(h);
    const id = await queue(h, "ada");
    await deliver(h, id);
    await h.executor.execute(h.scope, "wakeForBudget", {});
    await deliver(h, await queue(h, "bob"));
    // As a release that failed leaves it: a failed wake, and its retry due now.
    h.write(
      h.scope,
      "UPDATE messages SET wake_failures = 1, deadline_at = ? WHERE id = ?",
      h.clock.now(),
      id,
    );
    await h.executor.runDueWakes(h.scope);
    expect(await messageOf(h, id)).toMatchObject({ state: "waiting", reason: "plan_limit" });
  });

  it("releases a plan-limited message when a unit comes back to an unexpired lease", async () => {
    const h = setup({ allowance: 1, leaseUnits: 1 });
    await prepare(h);
    const first = await queue(h, "ada");
    // The only unit is held by a claim whose outcome is not recorded yet.
    const needed = await h.executor.execute(h.scope, "claimSend", {
      messageId: first,
      provider: "stub",
      reserveBudget: true,
    });
    if (needed.status !== "budget_needed") throw new Error(`got ${needed.status}`);
    const answer = await h.fake.budget.requestLease(h.scope, needed.leaseKey);
    if (answer.outcome !== "granted") throw new Error(`got ${answer.outcome}`);
    const { grantId, amount, expiresAt, source } = answer.grant;
    await h.executor.execute(h.scope, "installSendBudgetLease", {
      leaseKey: needed.leaseKey,
      lease: { grantId, amount, expiresAt, source },
    });
    const claimed = await h.executor.execute(h.scope, "claimSend", {
      messageId: first,
      provider: "stub",
      reserveBudget: true,
    });
    if (claimed.status !== "claimed") throw new Error(`got ${claimed.status}`);
    const second = await queue(h, "bob");
    await deliver(h, second);
    expect(await messageOf(h, second)).toMatchObject({ state: "waiting", reason: "plan_limit" });
    await h.executor.execute(h.scope, "recordOutcome", {
      messageId: first,
      attemptId: claimed.tags.attemptId,
      tracked: { clicks: false, opens: false },
      result: { status: "rejected", retryable: false, providerReason: "test" },
    });
    await h.executor.runDueWakes(h.scope);
    expect(await messageOf(h, second)).toMatchObject({ state: "queued" });
    await deliver(h, second);
    expect(h.sent).toEqual([second]);
  });

  it("releases a message held by a stale exhausted answer once the same key's grant is installed", async () => {
    const h = setup();
    await prepare(h);
    const first = await queue(h, "ada");
    const second = await queue(h, "bob");
    const claim = (messageId: string, exhaustedLeaseKey?: string) =>
      h.executor.execute(h.scope, "claimSend", {
        messageId,
        provider: "stub",
        reserveBudget: true,
        ...(exhaustedLeaseKey === undefined ? {} : { exhaustedLeaseKey }),
      });
    const needed = await claim(first);
    if (needed.status !== "budget_needed") throw new Error(`got ${needed.status}`);
    // One consumer was answered exhausted for the key; another, later, granted for it.
    expect(await claim(second, needed.leaseKey)).toEqual({
      status: "waiting_for_budget",
      registerWaiting: true,
    });
    const answer = await h.fake.budget.requestLease(h.scope, needed.leaseKey);
    if (answer.outcome !== "granted") throw new Error(`got ${answer.outcome}`);
    const { grantId, amount, expiresAt, source } = answer.grant;
    await h.executor.execute(h.scope, "installSendBudgetLease", {
      leaseKey: needed.leaseKey,
      lease: { grantId, amount, expiresAt, source },
    });
    await h.executor.runDueWakes(h.scope);
    expect(await messageOf(h, second)).toMatchObject({ state: "queued" });
  });

  it("releases a batch at a time, the next once a claim gets past the budget", async () => {
    const h = setup({ allowance: 0 });
    await prepare(h);
    const ids: string[] = [];
    for (let i = 0; i < 60; i += 1) {
      const id = await queue(h, `c${i}`);
      await deliver(h, id);
      ids.push(id);
    }
    const queued = async () =>
      (await Promise.all(ids.map((id) => messageOf(h, id)))).filter((m) => m?.state === "queued")
        .length;
    // Only the first claim asked the budget: the rest knew its answer.
    expect(h.fake.calls).toMatchObject({ requestLease: 1, registerWaiting: 1 });
    h.fake.addUnits(100);
    await h.executor.execute(h.scope, "wakeForBudget", {});
    // The store's own check of the budget, in the same wake, does not reach it this time.
    h.fake.failNext(1);
    await h.executor.runDueWakes(h.scope);
    expect(await queued()).toBe(50);
    const firstQueued = (await Promise.all(ids.map((id) => messageOf(h, id)))).find(
      (m) => m?.state === "queued",
    )!;
    await deliver(h, firstQueued.id);
    await h.executor.runDueWakes(h.scope);
    expect(await queued()).toBe(59);
  });

  it("does not release the next batch for a claim that never reached the budget", async () => {
    const h = setup({ allowance: 0 });
    await prepare(h);
    const ids: string[] = [];
    for (let i = 0; i < 51; i += 1) {
      const id = await queue(h, `c${i}`);
      await deliver(h, id);
      ids.push(id);
    }
    h.fake.addUnits(100);
    await h.executor.execute(h.scope, "wakeForBudget", {});
    h.fake.failNext(1);
    await h.executor.runDueWakes(h.scope);
    const states = async () =>
      (await Promise.all(ids.map((id) => messageOf(h, id)))).map((m) => m!);
    const released = (await states()).find((m) => m.state === "queued")!;
    // Its customer unsubscribed: its claim skips it before step 7.
    await h.executor.execute(h.scope, "unsubscribeCustomer", { id: released.customerId });
    await deliver(h, released.id);
    await h.executor.runDueWakes(h.scope);
    expect((await states()).filter((m) => m.state === "waiting")).toHaveLength(1);
  });

  it("releases no plan-limited message for the unit of a requeue, which its own retry claims", async () => {
    const h = setup({ allowance: 1, leaseUnits: 1 });
    await prepare(h);
    const first = await queue(h, "ada");
    const claim = () =>
      h.executor.execute(h.scope, "claimSend", {
        messageId: first,
        provider: "stub",
        reserveBudget: true,
      });
    const needed = await claim();
    if (needed.status !== "budget_needed") throw new Error(`got ${needed.status}`);
    const answer = await h.fake.budget.requestLease(h.scope, needed.leaseKey);
    if (answer.outcome !== "granted") throw new Error(`got ${answer.outcome}`);
    const { grantId, amount, expiresAt, source } = answer.grant;
    await h.executor.execute(h.scope, "installSendBudgetLease", {
      leaseKey: needed.leaseKey,
      lease: { grantId, amount, expiresAt, source },
    });
    const claimed = await claim();
    if (claimed.status !== "claimed") throw new Error(`got ${claimed.status}`);
    const second = await queue(h, "bob");
    await deliver(h, second);
    expect(await messageOf(h, second)).toMatchObject({ state: "waiting", reason: "plan_limit" });
    await h.executor.execute(h.scope, "recordOutcome", {
      messageId: first,
      attemptId: claimed.tags.attemptId,
      tracked: { clicks: false, opens: false },
      result: { status: "rejected", retryable: true, providerReason: "busy" },
    });
    await h.executor.runDueWakes(h.scope);
    expect(await messageOf(h, second)).toMatchObject({ state: "waiting", reason: "plan_limit" });
    h.answerWith((messageId) => ({ status: "accepted", providerMessageId: `pm_${messageId}` }));
    h.clock.advance(60 * 60 * 1000 - 1);
    const asked = h.fake.calls.requestLease;
    await deliver(h, first);
    expect(h.sent).toEqual([first]);
    expect(h.fake.calls.requestLease).toBe(asked);
  });

  it("asks the budget again after its wake, though no message waited any longer", async () => {
    const h = setup({ allowance: 0 });
    await prepare(h);
    const old = await queue(h, "ada");
    await deliver(h, old);
    h.clock.advance(73 * HOUR);
    await h.executor.runDueWakes(h.scope);
    expect(await messageOf(h, old)).toMatchObject({ state: "skipped", reason: "plan_limit" });
    h.fake.addUnits(10);
    await h.executor.execute(h.scope, "wakeForBudget", {});
    const fresh = await queue(h, "bob");
    await deliver(h, fresh);
    expect(h.sent).toEqual([fresh]);
  });

  it("releases no plan-limited message while the project's sending is paused", async () => {
    const h = setup({ allowance: 0 });
    await prepare(h);
    const id = await queue(h, "ada");
    await deliver(h, id);
    await h.executor.execute(h.scope, "pauseSending", { by: { kind: "user", id: "usr_ann" } });
    await h.executor.execute(h.scope, "wakeForBudget", {});
    await h.executor.runDueWakes(h.scope);
    expect(await messageOf(h, id)).toMatchObject({ state: "waiting", reason: "plan_limit" });
  });

  it("never touches a message in sending, unknown, or accepted, nor re-reserves for it (no resend)", async () => {
    const h = setup({ allowance: 3, leaseUnits: 3 });
    await prepare(h);
    const accepted = await queue(h, "acc");
    await deliver(h, accepted);
    const unknown = await queue(h, "una");
    h.answerWith(() => ({ status: "unknown", providerReason: "timeout" }));
    await deliver(h, unknown);
    // Claimed from the installed lease, with no outcome recorded yet.
    const sending = await queue(h, "sam");
    const claim = await h.executor.execute(h.scope, "claimSend", {
      messageId: sending,
      provider: "stub",
      reserveBudget: true,
    });
    expect(claim.status).toBe("claimed");
    const ids = [accepted, unknown, sending];
    const before = await Promise.all(ids.map((id) => messageOf(h, id)));
    expect(before.map((m) => m?.state)).toEqual(["accepted", "unknown", "sending"]);
    await h.executor.execute(h.scope, "wakeForBudget", {});
    await h.executor.runDueWakes(h.scope);
    expect(await Promise.all(ids.map((id) => messageOf(h, id)))).toEqual(before);
    // A redelivered job of any of them neither claims nor reserves.
    for (const id of ids) await deliver(h, id);
    expect(h.sent).toEqual([accepted, unknown]);
    expect(
      (h.rows(h.scope, "send_budget_leases") as { reserved: number }[]).map((l) => l.reserved),
    ).toEqual([3]);
  });

  it("releases only the woken project's messages (isolation)", async () => {
    const h = setup({ allowance: 0 });
    const other = h.newProject("wsp_2");
    await prepare(h);
    await prepare(h, other);
    const mine = await queue(h, "ada");
    const theirs = await queue(h, "bob", other);
    await deliver(h, mine);
    await deliver(h, theirs, other);
    await h.executor.execute(h.scope, "wakeForBudget", {});
    await h.executor.runDueWakes(h.scope);
    await h.executor.runDueWakes(other);
    expect(await messageOf(h, mine)).toMatchObject({ state: "queued" });
    expect(await messageOf(h, theirs, other)).toMatchObject({
      state: "waiting",
      reason: "plan_limit",
    });
  });
});

describe("one budget shared by two workspaces of an organization", () => {
  it.each([
    ["in the order they were queued", (jobs: DeliveryJob[]) => jobs],
    ["in reverse", (jobs: DeliveryJob[]) => [...jobs].reverse()],
    [
      "one project's first",
      (jobs: DeliveryJob[]) => [...jobs].sort((x, y) => x.projectId.localeCompare(y.projectId)),
    ],
  ])(
    "sends exactly what the budget lends, all at once %s, and holds the rest at the plan limit",
    async (_order, ordered) => {
      const h = setup({ allowance: 5, leaseUnits: 2 });
      const a = h.newProject("wsp_a");
      const b = h.newProject("wsp_b");
      await prepare(h, a);
      await prepare(h, b);
      const jobs: DeliveryJob[] = [];
      for (let i = 0; i < 6; i += 1) {
        jobs.push(jobOf(a, await queue(h, `a${i}`, a)));
        jobs.push(jobOf(b, await queue(h, `b${i}`, b)));
      }
      await Promise.all(ordered(jobs).map((job) => deliverJob(h.deps(), job)));
      expect(h.sent).toHaveLength(5);
      expect(h.fake.allowanceLeft()).toBe(0);
      const states = await Promise.all(
        jobs.map((job) =>
          h.executor.execute(job.projectId === a.projectId ? a : b, "getMessage", {
            id: job.messageId,
          }),
        ),
      );
      expect(
        states.filter((m) => m?.state === "waiting" && m.reason === "plan_limit"),
      ).toHaveLength(7);
    },
  );
});

describe("the store's own check of the budget", () => {
  it("installs a granted lease that was never installed, so it is reported and its units come back", async () => {
    const h = setup({ leaseUnits: 2 });
    await prepare(h);
    const id = await queue(h, "ada");
    const needed = await h.executor.execute(h.scope, "claimSend", {
      messageId: id,
      provider: "stub",
      reserveBudget: true,
    });
    if (needed.status !== "budget_needed") throw new Error(`got ${needed.status}`);
    // The consumer was granted the lease and stopped before installing it.
    await h.fake.budget.requestLease(h.scope, needed.leaseKey);
    await h.executor.execute(h.scope, "contractStopWorkflow", { workflowId: "welcome" });
    expect(h.fake.allowanceLeft()).toBe(98);
    h.clock.advance(BUDGET_CHECK_MS);
    await h.executor.runDueWakes(h.scope);
    expect(h.rows(h.scope, "send_budget_leases")).toHaveLength(1);
    await expireLeases(h);
    expect(h.fake.allowanceLeft()).toBe(100);
  });

  it("registers the project as waiting again when a registration was lost", async () => {
    const h = setup({ allowance: 0 });
    await prepare(h);
    const id = await queue(h, "ada");
    // The answer is exhausted; the registration fails, and the job is never retried.
    const claim = await h.executor.execute(h.scope, "claimSend", {
      messageId: id,
      provider: "stub",
      reserveBudget: true,
    });
    if (claim.status !== "budget_needed") throw new Error(`got ${claim.status}`);
    await h.executor.execute(h.scope, "claimSend", {
      messageId: id,
      provider: "stub",
      reserveBudget: true,
      exhaustedLeaseKey: claim.leaseKey,
    });
    expect(h.fake.takeWaiting()).toEqual([]);
    h.clock.advance(BUDGET_CHECK_MS);
    await h.executor.runDueWakes(h.scope);
    expect(h.fake.takeWaiting().map((w) => w.projectId)).toEqual([h.scope.projectId]);
    // Not again before the next check.
    await h.executor.execute(h.scope, "wakeForBudget", {});
    await h.executor.runDueWakes(h.scope);
    expect(h.fake.calls.registerWaiting).toBe(1);
  });

  it("stops asking once the budget answered exhausted and no message waits any longer", async () => {
    const h = setup({ allowance: 0 });
    await prepare(h);
    const id = await queue(h, "ada");
    await deliver(h, id);
    h.clock.advance(73 * HOUR);
    await h.executor.runDueWakes(h.scope);
    expect(await messageOf(h, id)).toMatchObject({ state: "skipped", reason: "plan_limit" });
    const asked = h.fake.calls.requestLease;
    h.clock.advance(2 * BUDGET_CHECK_MS);
    await h.executor.runDueWakes(h.scope);
    expect(h.fake.calls.requestLease).toBe(asked);
  });

  it("stops asking after a budget's wake that found no message waiting, once answered exhausted", async () => {
    const h = setup({ allowance: 0 });
    await prepare(h);
    const id = await queue(h, "ada");
    await deliver(h, id);
    h.clock.advance(73 * HOUR);
    await h.executor.runDueWakes(h.scope);
    await h.executor.execute(h.scope, "wakeForBudget", {});
    for (let hour = 0; hour < 4; hour++) {
      h.clock.advance(BUDGET_CHECK_MS);
      await h.executor.execute(h.scope, "retryLeaseReports", {});
      await h.executor.runDueWakes(h.scope);
    }
    expect(h.fake.calls.requestLease).toBe(2);
  });

  it("asks nothing while no request is pending and no message waits", async () => {
    const h = setup();
    await prepare(h);
    const id = await queue(h, "ada");
    await deliver(h, id);
    h.clock.advance(BUDGET_CHECK_MS);
    await h.executor.runDueWakes(h.scope);
    expect(h.fake.calls).toMatchObject({ requestLease: 1, registerWaiting: 0 });
  });
});

describe("reporting many or closed leases", () => {
  it("reports every expired lease, over more than one batch", async () => {
    const h = setup({ leaseUnits: 1 });
    await prepare(h);
    for (let i = 0; i < 21; i += 1) await deliver(h, await queue(h, `c${i}`));
    await expireLeases(h);
    expect(Object.values(h.fake.reported()).filter((count) => count === null)).toHaveLength(1);
    // The wake left more for its next round, due at once.
    await h.executor.runDueWakes(h.scope);
    const reported = Object.values(h.fake.reported());
    expect(reported).toHaveLength(21);
    expect(reported.filter((count) => count !== 1)).toEqual([]);
  });

  it("reports nothing of a closed workspace's store", async () => {
    const h = setup({ leaseUnits: 1 });
    await prepare(h);
    await deliver(h, await queue(h, "ada"));
    await h.executor.execute(h.scope, "replaceSenderReplica", {
      version: 2,
      providerTenant: null,
      providerRegion: null,
      verifiedDomains: ["example.test"],
      workspaceState: "closed",
    });
    await expireLeases(h);
    expect(h.fake.calls.reportLease).toBe(0);
  });
});
