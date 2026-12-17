// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ActionError,
  assertAllowancePush,
  assertCreditGrantCap,
  assertCreditGrantPush,
  CREDIT_GRANT_VALIDITY_MS,
  creditGrantIdOf,
  emailAllowanceOf,
  grantOperatorCredits,
  MAX_BUDGET_UNITS,
  MAX_DUE_PUSHES_PER_RUN,
  pushDueAllowances,
  pushedCreditGrants,
  resyncAllBudgetSources,
  resyncBudgetSources,
  workspaceHasBudgetSource,
  setEmailAllowance,
  noControlPlaneAlerts,
  type AllowanceJobDeps,
  type ControlPlaneAlert,
  type NewCreditGrant,
  type SubscriptionAllowanceFacts,
  type SystemMail,
  type WorkspaceBudgetControl,
} from "../src/index";
import { createMemoryBudgetSourceStore } from "../src/testing";

// An organization's send budget sources (ADR 0063, ADR 0068): written to the control plane first,
// then pushed to its WorkspaceBudget by push version and credit grant ID, with the allowance's
// period, and pushed again on a resync, a repeated request, or when the minute job finds it due.

const NOW = Date.UTC(2023, 10, 14, 22, 13);
const NOV_1 = Date.UTC(2023, 10, 1);
const DEC_1 = Date.UTC(2023, 11, 1);
/** The operator's allowance of November 2023, as pushed at `version`. */
const november = (organizationId: string, emails: number, version: number) => ({
  kind: "allowance",
  organizationId,
  source: "operator",
  emails,
  start: NOV_1,
  end: DEC_1,
  version,
});
/** The ID of the operator's grant under key `k`. */
const K = creditGrantIdOf("org_wsp_a", "operator:k");

/** The in-memory control plane, with workspaces `wsp_a` and `wsp_b`. */
function controlPlane() {
  const memory = createMemoryBudgetSourceStore(["wsp_a", "wsp_b"]);
  const store = memory.store;
  const grantsOf = async (organizationId: string) =>
    (await store.creditGrantsOf(organizationId, 0)) ?? [];
  const changesOf = async (workspaceId: string) =>
    (await store.emailAllowanceOf(`org_${workspaceId}`))?.changes ?? [];
  return { store, memory, grantsOf, changesOf };
}

/** A budget that records each push, and fails the next `failures` of them. */
function budget() {
  const pushes: unknown[] = [];
  const faults = { failures: 0 };
  /** The amount counted per grant ID: the first push wins, as in the real budget. */
  const counted = new Map<string, number>();
  const fail = () => {
    if (faults.failures > 0) {
      faults.failures -= 1;
      throw new Error("budget unavailable");
    }
  };
  // Validates each push as the real budget does (rules.ts), so a push it would refuse fails here.
  const control: WorkspaceBudgetControl = {
    async pushAllowance(organizationId, push) {
      assertAllowancePush(push);
      fail();
      pushes.push({ kind: "allowance", organizationId, ...push });
      return { outcome: "applied" };
    },
    async pushCreditGrant(organizationId, push) {
      assertCreditGrantPush(push);
      fail();
      pushes.push({ kind: "credit", organizationId, ...push });
      if (counted.has(push.creditGrantId)) return { applied: false };
      counted.set(push.creditGrantId, push.amount);
      return { applied: true };
    },
    async capCreditGrant(organizationId, cap) {
      assertCreditGrantCap(cap);
      fail();
      pushes.push({ kind: "cap", organizationId, ...cap });
      const held = counted.get(cap.creditGrantId);
      if (held === undefined) return { applied: false, withdrawn: 0 };
      counted.set(cap.creditGrantId, Math.min(held, cap.amount));
      return { applied: true, withdrawn: Math.max(0, held - cap.amount) };
    },
    balance: async () => ({ allowance: null, credits: { left: 0 } }),
    purge: async () => {},
  };
  const credited = () => [...counted.values()].reduce((sum, amount) => sum + amount, 0);
  return { control, pushes, faults, credited };
}

function setUp(withBudget = true) {
  const plane = controlPlane();
  const b = budget();
  const clock = { at: NOW, now: () => clock.at };
  const deps: AllowanceJobDeps = {
    budgetSources: plane.store,
    budget: withBudget ? b.control : null,
    clock,
    alerts: noControlPlaneAlerts,
    renewalNotices: null,
  };
  return { deps, clock, ...plane, ...b };
}

afterEach(() => vi.restoreAllMocks());
const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

describe("setting an organization's allowance", () => {
  it("records it at a new version, with the change, then pushes the organization's allowance with its period", async () => {
    const { deps, pushes, changesOf } = setUp();
    expect(
      await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 10_000 }),
    ).toEqual({
      organizationId: "org_wsp_a",
      workspaceIds: ["wsp_a"],
      version: 1,
      allowance: 10_000,
      push: "pushed",
    });
    expect(await changesOf("wsp_a")).toEqual([{ version: 1, allowance: 10_000, changedAt: NOW }]);
    expect(pushes).toEqual([november("org_wsp_a", 10_000, NOW)]);
  });

  it("pushes again at a newer version when it is set to its current value", async () => {
    const { deps, pushes } = setUp();
    await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 7 });
    await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 7 });
    expect(pushes).toEqual([november("org_wsp_a", 7, NOW), november("org_wsp_a", 7, NOW + 1)]);
  });

  it("pushes no emails for the month when no allowance is set, so a cleared one stops lending", async () => {
    const { deps, pushes } = setUp();
    await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 500 });
    expect(await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: null })).toEqual(
      {
        organizationId: "org_wsp_a",
        workspaceIds: ["wsp_a"],
        version: 2,
        allowance: null,
        push: "pushed",
      },
    );
    expect(pushes.at(-1)).toEqual(november("org_wsp_a", 0, NOW + 1));
  });

  it("takes the version before it reads, so of two concurrent pushes the later read has the newer version", async () => {
    const { deps, store, pushes } = setUp();
    // The first write's read returns its state late, after the second write has pushed: its push
    // must carry the older version, so the budget keeps the second's newer read.
    const read = store.allowanceSourcesOf.bind(store);
    let gate: (() => void) | null = null;
    const blocked = new Promise<void>((resolve) => (gate = resolve));
    let first = true;
    deps.budgetSources = {
      ...store,
      allowanceSourcesOf: async (organizationId) => {
        const sources = await read(organizationId);
        if (first) {
          first = false;
          await blocked;
        }
        return sources;
      },
    };
    const slow = setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 1 });
    await new Promise((r) => setTimeout(r, 0));
    await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 2 });
    gate!();
    await slow;
    const versions = pushes.map((p) => p as { version: number; emails: number });
    expect(versions).toHaveLength(2);
    const latest = versions.reduce((a, b) => (b.version > a.version ? b : a));
    expect(latest.emails).toBe(2);
  });

  it("answers push failed, keeping the write, when the budget does not take it", async () => {
    quiet();
    const { deps, faults, changesOf } = setUp();
    faults.failures = 1;
    expect(
      (await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 500 })).push,
    ).toBe("failed");
    expect(await changesOf("wsp_a")).toHaveLength(1);
  });

  it("answers push refused, keeping the write, when the budget refuses the allowance", async () => {
    quiet();
    const { deps, control } = setUp();
    control.pushAllowance = async () => ({ outcome: "refused", reason: "earlier_start" });
    expect(
      (await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 5 })).push,
    ).toBe("refused");
    expect((await resyncBudgetSources(deps, "org_wsp_a")).push).toBe("refused");
  });

  it("records it with no push where no budget is wired", async () => {
    const { deps, changesOf } = setUp(false);
    expect(
      (await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 500 })).push,
    ).toBe("no_budget");
    expect(await changesOf("wsp_a")).toHaveLength(1);
  });

  it("refuses, recording nothing, an allowance the budget would refuse", async () => {
    const { deps, changesOf } = setUp();
    for (const allowance of [-1, 1.5, Number.NaN, MAX_BUDGET_UNITS + 1]) {
      await expect(
        setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance }),
      ).rejects.toThrow("allowance must be");
    }
    expect(await changesOf("wsp_a")).toEqual([]);
  });

  it("changes it for every workspace of the organization, and answers each of them", async () => {
    const { deps, memory, pushes } = setUp();
    memory.addOrganization("org_shared");
    memory.addWorkspace("wsp_y", "org_shared");
    memory.addWorkspace("wsp_x", "org_shared");
    expect(await setEmailAllowance(deps, { organizationId: "org_shared", allowance: 30 })).toEqual({
      organizationId: "org_shared",
      workspaceIds: ["wsp_x", "wsp_y"],
      version: 1,
      allowance: 30,
      push: "pushed",
    });
    expect(pushes).toEqual([november("org_shared", 30, NOW)]);
    expect(await emailAllowanceOf(deps, "org_shared")).toEqual({
      organizationId: "org_shared",
      workspaceIds: ["wsp_x", "wsp_y"],
      version: 1,
      allowance: 30,
      changes: [{ version: 1, allowance: 30, changedAt: NOW }],
    });
    // Another organization's allowance is untouched.
    expect(await emailAllowanceOf(deps, "org_wsp_a")).toMatchObject({
      version: 0,
      allowance: null,
    });
  });

  it("names a workspace added to the organization while the change is written, which it reaches", async () => {
    const { deps, memory, store } = setUp();
    deps.budgetSources = {
      ...store,
      setEmailAllowance: async (...args) => {
        const written = await store.setEmailAllowance(...args);
        memory.addWorkspace("wsp_added", "org_wsp_a");
        return written;
      },
    };
    expect(
      (await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 5 })).workspaceIds,
    ).toEqual(["wsp_a", "wsp_added"]);
  });

  it("sets and pushes it whatever the state of the organization's workspaces, or with none (ADR 0068)", async () => {
    const { deps, memory, pushes } = setUp();
    memory.closeWorkspace("wsp_a");
    expect(
      await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 0 }),
    ).toMatchObject({
      version: 1,
      allowance: 0,
      push: "pushed",
    });
    memory.startPurge("wsp_a");
    expect(
      await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 1 }),
    ).toMatchObject({
      version: 2,
      push: "pushed",
    });
    memory.purgeWorkspace("wsp_a");
    expect(await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 2 })).toEqual({
      organizationId: "org_wsp_a",
      workspaceIds: [],
      version: 3,
      allowance: 2,
      push: "pushed",
    });
    expect(pushes).toHaveLength(3);
  });

  it("answers not_found, changing and pushing nothing, for an organization that does not exist or a workspace's ID", async () => {
    const { deps, pushes, changesOf } = setUp();
    for (const organizationId of ["org_missing", "wsp_a"]) {
      await expect(setEmailAllowance(deps, { organizationId, allowance: 1 })).rejects.toMatchObject(
        new ActionError("not_found", "organization not found"),
      );
      await expect(emailAllowanceOf(deps, organizationId)).rejects.toMatchObject(
        new ActionError("not_found", "organization not found"),
      );
    }
    expect(await changesOf("wsp_a")).toEqual([]);
    expect(pushes).toEqual([]);
  });
});

describe("granting credits by hand", () => {
  it("records an operator grant for 180 days from now under the operator's key, then pushes it", async () => {
    const { deps, grantsOf, pushes } = setUp();
    const result = await grantOperatorCredits(deps, {
      organizationId: "org_wsp_a",
      idempotencyKey: "early-access-1",
      amount: 5000,
    });
    const grant = {
      id: creditGrantIdOf("org_wsp_a", "operator:early-access-1"),
      organizationId: "org_wsp_a",
      amount: 5000,
      grantedAt: NOW,
      expiresAt: NOW + CREDIT_GRANT_VALIDITY_MS,
      source: "operator",
      paymentReference: null,
      idempotencyKey: "operator:early-access-1",
      voided: 0,
    };
    expect(result).toEqual({ outcome: "granted", grant, push: "pushed" });
    expect(await grantsOf("org_wsp_a")).toEqual([grant]);
    expect(pushes).toEqual([
      {
        kind: "credit",
        organizationId: "org_wsp_a",
        creditGrantId: grant.id,
        amount: 5000,
        expiresAt: grant.expiresAt,
      },
    ]);
  });

  it("answers a repeated request with the first grant, and pushes it again, logging nothing", async () => {
    const error = quiet();
    const { deps, grantsOf, pushes } = setUp();
    const input = { organizationId: "org_wsp_a", idempotencyKey: "k", amount: 5000 };
    await grantOperatorCredits(deps, input);
    const again = await grantOperatorCredits(deps, input);
    expect(again).toMatchObject({ outcome: "duplicate", grant: { id: K } });
    expect(await grantsOf("org_wsp_a")).toHaveLength(1);
    expect(pushes).toHaveLength(2);
    expect(pushes[1]).toMatchObject({ creditGrantId: K });
    expect(error).not.toHaveBeenCalled();
  });

  it("pushes a request lost to a restore again under the ID the budget counted, and logs it", async () => {
    const error = quiet();
    const first = setUp();
    const input = { organizationId: "org_wsp_a", idempotencyKey: "k", amount: 5000 };
    await grantOperatorCredits(first.deps, input);
    // A control plane restored to a point before the grant: a store that never recorded it, over
    // the same budget.
    const restored = setUp();
    restored.deps.budget = first.control;
    const again = await grantOperatorCredits(restored.deps, input);
    expect(again).toMatchObject({ outcome: "granted", grant: { id: K }, push: "pushed" });
    expect(first.pushes.map((p) => (p as { creditGrantId: string }).creditGrantId)).toEqual([K, K]);
    expect(first.credited()).toBe(5000);
    expect(String(error.mock.calls[0]?.[0])).toContain(
      `credit grant ${K} of organization org_wsp_a was recorded anew`,
    );
  });

  it("refuses the same key for another organization or amount with conflict", async () => {
    const { deps } = setUp();
    await grantOperatorCredits(deps, {
      organizationId: "org_wsp_a",
      idempotencyKey: "k",
      amount: 1,
    });
    for (const input of [
      { organizationId: "org_wsp_b", idempotencyKey: "k", amount: 1 },
      { organizationId: "org_wsp_a", idempotencyKey: "k", amount: 2 },
    ]) {
      await expect(grantOperatorCredits(deps, input)).rejects.toMatchObject({ code: "conflict" });
    }
  });

  it("never takes a purchase's key: the operator's is namespaced", async () => {
    const { deps, grantsOf } = setUp();
    await grantOperatorCredits(deps, {
      organizationId: "org_wsp_a",
      idempotencyKey: "purchase:stripe:cs_1",
      amount: 1,
    });
    expect((await grantsOf("org_wsp_a"))[0]?.idempotencyKey).toBe("operator:purchase:stripe:cs_1");
  });

  it.each([
    ["closed", ["closeWorkspace"]],
    ["purge-started", ["closeWorkspace", "startPurge"]],
    ["purged", ["purgeWorkspace"]],
  ] as const)(
    "refuses a new grant to an organization whose only workspace is %s with conflict, granting and pushing nothing (ADR 0064)",
    async (_, changes) => {
      const { deps, memory, pushes, grantsOf } = setUp();
      for (const change of changes) memory[change]("wsp_a");
      await expect(
        grantOperatorCredits(deps, { organizationId: "org_wsp_a", idempotencyKey: "k", amount: 1 }),
      ).rejects.toMatchObject({
        code: "conflict",
        message:
          "the organization has no open workspace: each is closed or being purged, or none is left",
      });
      expect(await grantsOf("org_wsp_a")).toEqual([]);
      expect(pushes).toEqual([]);
    },
  );

  it("grants to an organization while one of its workspaces is open beside a closed one", async () => {
    const { deps, memory } = setUp();
    memory.addWorkspace("wsp_c", "org_wsp_a");
    memory.closeWorkspace("wsp_a");
    expect(
      await grantOperatorCredits(deps, {
        organizationId: "org_wsp_a",
        idempotencyKey: "k",
        amount: 1,
      }),
    ).toMatchObject({ outcome: "granted", push: "pushed" });
  });

  it("answers a request repeated after the close with the first grant, and pushes it again", async () => {
    const { deps, memory, pushes } = setUp();
    const input = { organizationId: "org_wsp_a", idempotencyKey: "k", amount: 5000 };
    await grantOperatorCredits(deps, input);
    memory.closeWorkspace("wsp_a");
    expect(await grantOperatorCredits(deps, input)).toMatchObject({
      outcome: "duplicate",
      grant: { id: K },
      push: "pushed",
    });
    expect(pushes).toHaveLength(2);
  });

  it("answers not_found for an organization that does not exist, or a workspace's ID", async () => {
    const { deps } = setUp();
    for (const organizationId of ["org_gone", "wsp_a"]) {
      await expect(
        grantOperatorCredits(deps, { organizationId, idempotencyKey: "k", amount: 1 }),
      ).rejects.toMatchObject({ code: "not_found", message: "organization not found" });
    }
  });

  it("answers push failed when the budget does not take the grant, which stays recorded", async () => {
    quiet();
    const { deps, faults, grantsOf } = setUp();
    faults.failures = 1;
    const result = await grantOperatorCredits(deps, {
      organizationId: "org_wsp_a",
      idempotencyKey: "k",
      amount: 1,
    });
    expect(result.push).toBe("failed");
    expect(await grantsOf("org_wsp_a")).toHaveLength(1);
  });
});

describe("resyncing the budget sources", () => {
  it("pushes the organization's allowance and every unexpired grant of it, each by its stored ID", async () => {
    const { deps, pushes, store, grantsOf, memory } = setUp();
    memory.addWorkspace("wsp_c", "org_wsp_a");
    await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 100 });
    await grantOperatorCredits(deps, {
      organizationId: "org_wsp_a",
      idempotencyKey: "k",
      amount: 7,
    });
    const [kept] = await grantsOf("org_wsp_a");
    await store.recordCreditGrant({
      ...kept!,
      id: creditGrantIdOf("org_wsp_a", "operator:old"),
      idempotencyKey: "operator:old",
      expiresAt: NOW,
    });
    // A grant moved from its workspace by migration 0027 keeps the ID derived from the workspace.
    const C = creditGrantIdOf("wsp_c", "operator:c");
    await store.recordCreditGrant({ ...kept!, id: C, idempotencyKey: "operator:c", amount: 3 });
    pushes.length = 0;
    expect(await resyncBudgetSources(deps, "org_wsp_a")).toEqual({
      organizationId: "org_wsp_a",
      allowanceVersion: NOW + 1,
      creditGrantIds: [K, C].sort(),
      push: "pushed",
    });
    expect(pushes).toEqual([
      november("org_wsp_a", 100, NOW + 1),
      ...[
        { organizationId: "org_wsp_a", creditGrantId: K, amount: 7 },
        { organizationId: "org_wsp_a", creditGrantId: C, amount: 3 },
      ]
        .sort((x, y) => (x.creditGrantId < y.creditGrantId ? -1 : 1))
        .map((g) => ({ kind: "credit", ...g, expiresAt: kept!.expiresAt })),
    ]);
  });

  it("resyncs every organization, also one with no workspace, a failed push reported without stopping", async () => {
    quiet();
    const { deps, faults, memory } = setUp();
    memory.addOrganization("org_empty");
    await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 1 });
    await setEmailAllowance(deps, { organizationId: "org_wsp_b", allowance: 2 });
    faults.failures = 1;
    const resync = await resyncAllBudgetSources(deps);
    expect(resync.results.map((r) => [r.organizationId, r.push])).toEqual([
      ["org_empty", "failed"],
      ["org_wsp_a", "pushed"],
      ["org_wsp_b", "pushed"],
    ]);
    expect(resync.failedOrganizationIds).toEqual([]);
  });

  it("answers not_found for an organization that does not exist", async () => {
    const { deps } = setUp();
    await expect(resyncBudgetSources(deps, "org_missing")).rejects.toMatchObject(
      new ActionError("not_found", "organization not found"),
    );
  });

  it("still pushes the grants when the allowance's push fails, and answers failed", async () => {
    quiet();
    const { deps, pushes, faults } = setUp();
    await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 100 });
    await grantOperatorCredits(deps, {
      organizationId: "org_wsp_a",
      idempotencyKey: "k",
      amount: 7,
    });
    pushes.length = 0;
    faults.failures = 1;
    expect((await resyncBudgetSources(deps, "org_wsp_a")).push).toBe("failed");
    expect(pushes).toEqual([expect.objectContaining({ kind: "credit", creditGrantId: K })]);
  });

  it("reports an organization it cannot read among the failed, and resyncs the others", async () => {
    quiet();
    const { deps, store } = setUp();
    const read = store.creditGrantsOf.bind(store);
    deps.budgetSources = {
      ...store,
      creditGrantsOf: async (organizationId, now) => {
        if (organizationId === "org_wsp_a") throw new Error("control plane unavailable");
        return read(organizationId, now);
      },
    };
    const resync = await resyncAllBudgetSources(deps);
    expect(resync.failedOrganizationIds).toEqual(["org_wsp_a"]);
    expect(resync.results.map((r) => r.organizationId)).toEqual(["org_wsp_b"]);
  });
});

describe("the minute job", () => {
  it("pushes the next month of an operator allowance when the pushed one ends, and nothing before", async () => {
    const { deps, clock, pushes } = setUp();
    await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 100 });
    pushes.length = 0;
    clock.at = DEC_1 - 1;
    expect(await pushDueAllowances(deps)).toEqual({ pushed: [], failed: [] });
    clock.at = DEC_1;
    expect(await pushDueAllowances(deps)).toEqual({ pushed: ["org_wsp_a"], failed: [] });
    expect(pushes).toEqual([
      { ...november("org_wsp_a", 100, DEC_1), start: DEC_1, end: Date.UTC(2024, 0, 1) },
    ]);
    expect(await pushDueAllowances(deps)).toEqual({ pushed: [], failed: [] });
  });

  it("pushes an organization whose earlier push failed, and catches up one a late run missed", async () => {
    quiet();
    const { deps, clock, faults, pushes } = setUp();
    faults.failures = 1;
    expect(
      (await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 100 })).push,
    ).toBe("failed");
    await setEmailAllowance(deps, { organizationId: "org_wsp_b", allowance: 5 });
    pushes.length = 0;
    expect((await pushDueAllowances(deps)).pushed).toEqual(["org_wsp_a"]);
    // No run at the boundary; a run days later pushes the month that applies then.
    clock.at = DEC_1 + 3 * 86_400_000;
    expect((await pushDueAllowances(deps)).pushed.sort()).toEqual(["org_wsp_a", "org_wsp_b"]);
    expect(pushes.slice(1).map((p) => (p as { start: number }).start)).toEqual([DEC_1, DEC_1]);
  });

  it("reports a push that fails and leaves it due for the next run, trying it once a run", async () => {
    quiet();
    const { deps, faults } = setUp();
    await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 1 });
    await setEmailAllowance(deps, { organizationId: "org_wsp_b", allowance: 1 });
    deps.clock = { now: () => DEC_1 };
    faults.failures = 1;
    expect(await pushDueAllowances(deps)).toEqual({ pushed: ["org_wsp_b"], failed: ["org_wsp_a"] });
    expect(await pushDueAllowances(deps)).toEqual({ pushed: ["org_wsp_a"], failed: [] });
  });

  it("pushes at most its bound in one run, logging the rest, and the rest in the next", async () => {
    const log = quiet();
    const { deps, memory, store } = setUp();
    for (let i = 0; i < MAX_DUE_PUSHES_PER_RUN + 5; i++) {
      memory.addOrganization(`org_${String(i).padStart(3, "0")}`);
      await store.advanceAllowanceVersion(`org_${String(i).padStart(3, "0")}`, 0);
    }
    expect((await pushDueAllowances(deps)).pushed).toHaveLength(MAX_DUE_PUSHES_PER_RUN);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("reached its bound"));
    log.mockClear();
    expect((await pushDueAllowances(deps)).pushed).toHaveLength(5);
    expect(log).not.toHaveBeenCalled();
  });

  it("records a refused push as answered, so it is not pushed again until its next one is due", async () => {
    quiet();
    const { deps, control, pushes } = setUp();
    await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 100 });
    control.pushAllowance = async (organizationId, push) => {
      pushes.push({ kind: "allowance", organizationId, ...push });
      return { outcome: "refused", reason: "earlier_start" };
    };
    await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 50 });
    pushes.length = 0;
    expect(await pushDueAllowances(deps)).toEqual({ pushed: [], failed: [] });
    expect(pushes).toEqual([]);
  });

  it("reports a push whose sources cannot be read once its version is taken as failed, leaving it due", async () => {
    const log = quiet();
    const { deps, store, pushes } = setUp();
    await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 5 });
    pushes.length = 0;
    deps.clock = { now: () => DEC_1 };
    let vanish = true;
    deps.budgetSources = {
      ...store,
      async allowanceSourcesOf(organizationId) {
        if (vanish) {
          vanish = false;
          return null;
        }
        return store.allowanceSourcesOf(organizationId);
      },
    };
    expect(await pushDueAllowances(deps)).toEqual({ pushed: [], failed: ["org_wsp_a"] });
    expect(log).toHaveBeenCalledWith(
      "the allowance of organization org_wsp_a was not pushed",
      expect.stringContaining("allowance sources were not found"),
    );
    expect(pushes).toEqual([]);
    expect(await pushDueAllowances(deps)).toEqual({ pushed: ["org_wsp_a"], failed: [] });
    expect(pushes).toHaveLength(1);
  });

  it("does nothing where no budget is wired", async () => {
    const { deps, store } = setUp(false);
    await store.advanceAllowanceVersion("org_wsp_a", 0);
    expect(await pushDueAllowances(deps)).toEqual({ pushed: [], failed: [] });
  });
  /** Sets up the job with the alerts it raises recorded. */
  function withAlerts() {
    const set = setUp();
    const alerts: ControlPlaneAlert[] = [];
    set.deps.alerts = { raise: async (alert) => void alerts.push(alert) };
    return { ...set, alerts };
  }

  it("alerts the operator to a run whose pushes failed, naming them, and not to a next run that pushed", async () => {
    quiet();
    const { deps, faults, alerts } = withAlerts();
    await setEmailAllowance(deps, { organizationId: "org_wsp_a", allowance: 1 });
    await setEmailAllowance(deps, { organizationId: "org_wsp_b", allowance: 1 });
    deps.clock = { now: () => DEC_1 };
    faults.failures = 1;
    await pushDueAllowances(deps);
    expect(alerts).toEqual([
      {
        incident: { condition: "allowance_push_failed", organizationId: null, windowStart: DEC_1 },
        organizationIds: ["org_wsp_a"],
        at: DEC_1,
      },
    ]);
    alerts.length = 0;
    await pushDueAllowances(deps);
    expect(alerts).toEqual([]);
  });

  it("alerts and resolves when the run cannot read what is due, so the next run tries again", async () => {
    const log = quiet();
    const { deps, store, alerts } = withAlerts();
    deps.budgetSources = {
      ...store,
      dueAllowancePushes: async () => Promise.reject(new Error("control plane unavailable")),
    };
    await expect(pushDueAllowances(deps)).resolves.toEqual({ pushed: [], failed: [] });
    expect(alerts.map((a) => a.incident.condition)).toEqual(["allowance_push_failed"]);
    expect(log).toHaveBeenCalledWith("the allowance push job failed", expect.anything());
  });

  it("alerts to a backlog past its bound and to each push the budget refused, after every push", async () => {
    quiet();
    const { deps, memory, store, control, alerts } = withAlerts();
    for (let i = 0; i < MAX_DUE_PUSHES_PER_RUN + 1; i++) {
      memory.addOrganization(`org_${String(i).padStart(3, "0")}`);
      await store.advanceAllowanceVersion(`org_${String(i).padStart(3, "0")}`, 0);
    }
    const pushedBeforeAlert: number[] = [];
    let pushes = 0;
    deps.alerts = {
      raise: async (alert) => {
        pushedBeforeAlert.push(pushes);
        alerts.push(alert);
      },
    };
    control.pushAllowance = async (organizationId) => {
      pushes += 1;
      return organizationId === "org_000" || organizationId === "org_007"
        ? { outcome: "refused", reason: "earlier_start" }
        : { outcome: "applied" };
    };
    await pushDueAllowances(deps);
    // A refused push is not retried, so each organization's refusal is its own incident, raised
    // once; all are raised after the pushes, so a slow alert delays no organization's allowance.
    expect(alerts.map((a) => [a.incident.condition, a.incident.organizationId])).toEqual([
      ["allowance_push_backlog", null],
      ["allowance_push_refused", "org_000"],
      ["allowance_push_refused", "org_007"],
    ]);
    expect(pushedBeforeAlert).toEqual(Array(3).fill(MAX_DUE_PUSHES_PER_RUN));
  });

  it("mails the organization's admins that lending ended at the window's end, without the payment processor", async () => {
    const { deps, store, pushes } = setUp();
    const JAN = Date.UTC(2024, 0, 20, 9);
    const FEB = Date.UTC(2024, 1, 20, 9);
    const MAR = Date.UTC(2024, 2, 20, 9);
    const windowEnd = FEB + 17 * 86_400_000;
    const plan = { emailsPerMonth: 20_000, interval: "month" as const };
    const recorded = {
      failedAt: null,
      reversedAt: null,
      haltedAt: null,
      plan,
      upgrade: null,
    };
    const facts: SubscriptionAllowanceFacts = {
      billingCycleAnchor: JAN,
      endedAt: null,
      invoices: [
        {
          ...recorded,
          invoiceId: "in_jan",
          paidAt: JAN,
          lendingWindowEnd: null,
          subscriptionLine: { start: JAN, end: FEB },
        },
        {
          ...recorded,
          invoiceId: "in_feb",
          paidAt: null,
          lendingWindowEnd: windowEnd,
          subscriptionLine: { start: FEB, end: MAR },
        },
      ],
    };
    // What the control plane recorded at the last verified event: no processor is wired here.
    const read = store.allowanceSourcesOf.bind(store);
    deps.budgetSources = {
      ...store,
      allowanceSourcesOf: async (id) => {
        const sources = await read(id);
        return sources === null || id !== "org_wsp_a"
          ? sources
          : { ...sources, subscription: facts };
      },
    };
    const mails: SystemMail[] = [];
    const marked = new Set<string>();
    deps.renewalNotices = {
      notices: {
        controlStore: {
          organizationAdminAddressesOf: async (id) =>
            id === "org_wsp_a" ? ["ada@admins.test", "bob@admins.test"] : ["eve@other.test"],
        },
        mailer: {
          send: async (mail) => {
            mails.push(mail);
            return { status: "accepted", providerMessageId: "m" };
          },
        },
        appOrigin: "https://app.example.test",
        alerts: noControlPlaneAlerts,
      },
      marks: {
        markInvoiceMail: async (organizationId, invoiceId, mail) =>
          !marked.has(`${organizationId}:${invoiceId}:${mail}`) &&
          Boolean(marked.add(`${organizationId}:${invoiceId}:${mail}`)),
        releaseInvoiceMail: async () => {},
      },
    };
    // While it lends, the push is due at the window's end, and nothing is mailed.
    deps.clock = { now: () => FEB + 86_400_000 };
    await store.advanceAllowanceVersion("org_wsp_a", FEB);
    await store.advanceAllowanceVersion("org_wsp_b", FEB);
    await pushDueAllowances(deps);
    expect(pushes.at(-2)).toMatchObject({
      organizationId: "org_wsp_a",
      source: "paid",
      end: windowEnd,
    });
    expect(mails).toEqual([]);
    deps.clock = { now: () => windowEnd - 1 };
    expect((await pushDueAllowances(deps)).pushed).toEqual([]);
    deps.clock = { now: () => windowEnd };
    expect((await pushDueAllowances(deps)).pushed).toEqual(["org_wsp_a"]);
    expect(mails.map((m) => m.to)).toEqual(["ada@admins.test", "bob@admins.test"]);
    expect(mails[0]?.subject).toBe("Sending from your plan's allowance has stopped");
    // A later push of the same organization mails nothing again.
    await store.advanceAllowanceVersion("org_wsp_a", windowEnd);
    await pushDueAllowances(deps);
    expect(mails).toHaveLength(2);
  });
});

describe("the payment webhook's credit grants", () => {
  const P1 = creditGrantIdOf("org_wsp_a", "purchase:stripe:cs_1");
  const purchase = (change: Partial<NewCreditGrant> = {}): NewCreditGrant => ({
    organizationId: "org_wsp_a",
    amount: 10_000,
    grantedAt: NOW,
    expiresAt: NOW + CREDIT_GRANT_VALIDITY_MS,
    source: "purchase",
    paymentReference: "pi_test_1",
    idempotencyKey: "purchase:stripe:cs_1",
    ...change,
  });

  it("records the purchase, pushes it, and answers granted", async () => {
    const { store, control, pushes } = setUp();
    expect(await pushedCreditGrants(store, control, { now: () => NOW }).grant(purchase())).toBe(
      "granted",
    );
    expect(pushes).toEqual([
      {
        kind: "credit",
        organizationId: "org_wsp_a",
        creditGrantId: P1,
        amount: 10_000,
        expiresAt: purchase().expiresAt,
      },
    ]);
  });

  it("pushes the grant recorded first again for a resent event, and answers duplicate", async () => {
    const { store, control, pushes } = setUp();
    const grants = pushedCreditGrants(store, control, { now: () => NOW });
    await grants.grant(purchase());
    expect(await grants.grant(purchase({ grantedAt: NOW + 1 }))).toBe("duplicate");
    expect(pushes[1]).toMatchObject({ creditGrantId: P1 });
  });

  it("records a grant under its derived ID even when it is handed one", async () => {
    const { store, control, grantsOf } = setUp();
    const handed = { ...purchase(), id: "crg_handed" };
    await pushedCreditGrants(store, control, { now: () => NOW }).grant(handed);
    expect((await grantsOf("org_wsp_a")).map((g) => g.id)).toEqual([P1]);
  });

  it("throws before recording a grant the budget would refuse", async () => {
    const { store, control, grantsOf, pushes } = setUp();
    await expect(
      pushedCreditGrants(store, control, { now: () => NOW }).grant(purchase({ amount: 1.5 })),
    ).rejects.toThrow("amount must be a whole number");
    expect(await grantsOf("org_wsp_a")).toEqual([]);
    expect(pushes).toEqual([]);
  });

  it("throws when the push fails, so the processor sends the event again", async () => {
    const { store, control, faults } = setUp();
    faults.failures = 1;
    await expect(
      pushedCreditGrants(store, control, { now: () => NOW }).grant(purchase()),
    ).rejects.toThrow("budget unavailable");
  });

  it("refuses a purchase for an organization with no open workspace, pushing nothing", async () => {
    const { store, control, memory, pushes } = setUp();
    memory.closeWorkspace("wsp_a");
    expect(await pushedCreditGrants(store, control, { now: () => NOW }).grant(purchase())).toBe(
      "organization_unavailable",
    );
    expect(pushes).toEqual([]);
  });

  it("grants a purchase recorded before the close when its event comes again after it", async () => {
    const { store, control, memory, faults, pushes } = setUp();
    const grants = pushedCreditGrants(store, control, { now: () => NOW });
    faults.failures = 1;
    await expect(grants.grant(purchase())).rejects.toThrow("budget unavailable");
    memory.closeWorkspace("wsp_a");
    expect(await grants.grant(purchase())).toBe("duplicate");
    expect(pushes).toEqual([expect.objectContaining({ creditGrantId: P1 })]);
  });

  it("pushes nothing for a conflict or an organization that does not exist", async () => {
    const { store, control, pushes } = setUp();
    const grants = pushedCreditGrants(store, control, { now: () => NOW });
    await grants.grant(purchase());
    expect(await grants.grant(purchase({ amount: 1 }))).toBe("conflict");
    expect(await grants.grant(purchase({ organizationId: "org_gone", idempotencyKey: "z" }))).toBe(
      "organization_unavailable",
    );
    expect(pushes).toHaveLength(1);
  });

  describe("voiding a purchase's units (ADR 0063, amendment of 2026-12-09)", () => {
    const voiding = () => {
      const f = setUp();
      return { ...f, grants: pushedCreditGrants(f.store, f.control, f.clock) };
    };

    it("records the void at the clock's time, then caps the grant in its organization's budget", async () => {
      const { grants, grantsOf, pushes, credited } = voiding();
      await grants.grant(purchase());
      const [held] = await grantsOf("org_wsp_a");
      expect(await grants.raiseVoidedUnits(held!, 4_000)).toEqual({
        voided: 4_000,
        grew: true,
        capped: true,
        withdrawn: 4_000,
      });
      expect(pushes.at(-1)).toEqual({
        kind: "cap",
        organizationId: "org_wsp_a",
        creditGrantId: P1,
        amount: 6_000,
      });
      expect(credited()).toBe(6_000);
    });

    it("caps by the units recorded, not by a lower void asked again", async () => {
      const { grants, grantsOf, pushes } = voiding();
      await grants.grant(purchase());
      const [held] = await grantsOf("org_wsp_a");
      await grants.raiseVoidedUnits(held!, 4_000);
      expect(await grants.raiseVoidedUnits(held!, 0)).toEqual({
        voided: 4_000,
        grew: false,
        capped: true,
        withdrawn: 0,
      });
      expect(pushes.at(-1)).toMatchObject({ kind: "cap", amount: 6_000 });
    });

    it.each([
      ["more than the grant", 10_001],
      ["a negative count", -1],
      ["part of a unit", 0.5],
    ])("throws before recording a void of %s", async (_label, voided) => {
      const { grants, grantsOf } = voiding();
      await grants.grant(purchase());
      const [held] = await grantsOf("org_wsp_a");
      await expect(grants.raiseVoidedUnits(held!, voided)).rejects.toThrow();
      expect((await grantsOf("org_wsp_a"))[0]?.voided).toBe(0);
    });

    it("throws for a grant the control plane does not hold, capping nothing", async () => {
      const { grants, pushes } = voiding();
      const unknown = { ...purchase(), id: "crg_unknown", voided: 0 };
      await expect(grants.raiseVoidedUnits(unknown, 1)).rejects.toThrow("is not recorded");
      expect(pushes).toEqual([]);
    });

    it("finds a purchase's grant by its processor and payment", async () => {
      const { grants } = voiding();
      await grants.grant(purchase());
      expect(await grants.purchaseGrantOf("stripe", "pi_test_1")).toMatchObject({ id: P1 });
      expect(await grants.purchaseGrantOf("other", "pi_test_1")).toBeNull();
    });

    it("resyncs a voided grant as what is left of it, and caps it, so nothing voided comes back", async () => {
      const f = voiding();
      await f.grants.grant(purchase());
      await f.grants.grant(
        purchase({ idempotencyKey: "purchase:stripe:cs_2", paymentReference: "pi_test_2" }),
      );
      const [first, second] = await f.grantsOf("org_wsp_a");
      await f.grants.raiseVoidedUnits(first!, 4_000);
      await f.grants.raiseVoidedUnits(second!, 10_000);
      f.pushes.length = 0;
      await resyncBudgetSources(f.deps, "org_wsp_a");
      const credits = f.pushes.filter((p) => (p as { kind: string }).kind !== "allowance");
      expect(credits).toEqual([
        {
          kind: "credit",
          organizationId: "org_wsp_a",
          creditGrantId: first!.id,
          amount: 6_000,
          expiresAt: first!.expiresAt,
        },
        { kind: "cap", organizationId: "org_wsp_a", creditGrantId: first!.id, amount: 6_000 },
        // Voided whole: not pushed, as the budget takes no empty grant, and capped where held.
        { kind: "cap", organizationId: "org_wsp_a", creditGrantId: second!.id, amount: 0 },
      ]);
    });

    it("counts no grant voided whole as a budget source", async () => {
      const f = voiding();
      await f.grants.grant(purchase());
      expect(await workspaceHasBudgetSource(f.store, "wsp_a", NOW)).toBe(true);
      const [held] = await f.grantsOf("org_wsp_a");
      await f.grants.raiseVoidedUnits(held!, 9_999);
      expect(await workspaceHasBudgetSource(f.store, "wsp_a", NOW)).toBe(true);
      await f.grants.raiseVoidedUnits(held!, 10_000);
      expect(await workspaceHasBudgetSource(f.store, "wsp_a", NOW)).toBe(false);
    });
  });
});
