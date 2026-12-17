// SPDX-License-Identifier: AGPL-3.0-only
import { scopeForTest } from "@customer-lite/core/testing";
import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import {
  createDurableObjectWorkspaceBudget,
  retireWorkspaceBudgetObjects,
  type WorkspaceBudgetDurableObjectRpc,
} from "../src/index";
import { budgetClock, ContractWorkspaceBudgetDO } from "./worker";

// What the contract cannot see from outside: a store bound to one organization refuses another
// even when called directly (ADR 0007), a workspace's tombstone outlives the object that wrote
// it (ADR 0064), the grants an object kept per workspace move to the organization's table at its
// next construction (ADR 0068, amendment of 2026-11-29), the routing caches only links it found,
// and the objects of the earlier per-workspace build are retired without touching an
// organization's (ADR 0068).

const NOV_1 = Date.UTC(2031, 10, 1);
const NOV_10 = Date.UTC(2031, 10, 10);
const DEC_1 = Date.UTC(2031, 11, 1);
const links = new Map<string, string>();
const lookups: string[] = [];
const budget = createDurableObjectWorkspaceBudget(env.WORKSPACE_BUDGETS, async (workspaceId) => {
  lookups.push(workspaceId);
  return links.get(workspaceId) ?? null;
});
const stub = (name: string) => env.WORKSPACE_BUDGETS.get(env.WORKSPACE_BUDGETS.idFromName(name));
const rpc = (name: string) => stub(name) as unknown as WorkspaceBudgetDurableObjectRpc;
const unique = () => Math.random().toString(36).slice(2, 10);
const ok = <T>(output: T) => ({ ok: true, output });
const push = (emails: number, version = 1) => ({
  source: "operator" as const,
  emails,
  start: NOV_1,
  end: DEC_1,
  version,
});
const tablesOf = (state: DurableObjectState) =>
  state.storage.sql
    .exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 4) <> '_cf_' ORDER BY name",
    )
    .toArray()
    .map((row) => row.name);

function organization() {
  const organizationId = `org_do_${unique()}`;
  const workspaceId = `wsp_do_${unique()}`;
  links.set(workspaceId, organizationId);
  return { organizationId, workspaceId, project: scopeForTest(workspaceId, `prj_${unique()}`) };
}

/** Writes the tables and rows an object of the earlier per-workspace build held. */
function seedLegacyObject(state: DurableObjectState, workspaceId: string) {
  for (const statement of [
    `CREATE TABLE budget_account (id INTEGER PRIMARY KEY CHECK (id = 1), workspace_id TEXT NOT NULL,
       allowance INTEGER, allowance_version INTEGER NOT NULL, period TEXT NOT NULL,
       allowance_lent INTEGER NOT NULL)`,
    "CREATE TABLE credit_grants (id TEXT PRIMARY KEY, amount INTEGER NOT NULL, expires_at INTEGER NOT NULL, lent INTEGER NOT NULL)",
    `CREATE TABLE lease_grants (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
       period TEXT NOT NULL, credit_grant_id TEXT, amount INTEGER NOT NULL, expires_at INTEGER NOT NULL,
       reported_consumed INTEGER, UNIQUE (project_id, idempotency_key))`,
    "CREATE TABLE waiting_projects (project_id TEXT PRIMARY KEY, seq INTEGER NOT NULL)",
  ]) {
    state.storage.sql.exec(statement);
  }
  state.storage.sql.exec(
    "INSERT INTO budget_account VALUES (1, ?, 100, 1, '2031-11', 15)",
    workspaceId,
  );
  state.storage.sql.exec("INSERT INTO credit_grants VALUES ('crg_1', 5, ?, 0)", DEC_1);
  state.storage.sql.exec("INSERT INTO waiting_projects VALUES ('prj_old', 1)");
}

describe("WorkspaceBudget Durable Object", () => {
  it("refuses an organization other than the one it is bound to, even when called directly", async () => {
    budgetClock.set(NOV_10);
    const { organizationId } = organization();
    await budget.pushAllowance(organizationId, push(10));
    const direct = rpc(organizationId);
    const intruder = scopeForTest("wsp_other", "prj_x");
    const refused = { ok: false, error: "organization does not match this budget store" };
    expect(await direct.pushAllowance("org_other", push(99, 2))).toEqual(refused);
    expect(
      await direct.pushCreditGrant("org_other", {
        creditGrantId: "crg_x",
        amount: 1,
        expiresAt: DEC_1,
      }),
    ).toEqual(refused);
    expect(await direct.requestLease("org_other", intruder, "k")).toEqual(refused);
    expect(await direct.reportLease("org_other", intruder, "lea_x", 0)).toEqual(refused);
    expect(await direct.registerWaiting("org_other", intruder)).toEqual(refused);
    expect(await direct.balance("org_other")).toEqual(refused);
    expect(await direct.purgeWorkspace("org_other", "wsp_other")).toEqual(refused);
    expect((await budget.balance(organizationId)).allowance).toMatchObject({
      emails: 10,
      left: 10,
    });
  });

  it("binds itself to no ID but an organization's, so a call by workspace ID cannot claim a legacy object", async () => {
    budgetClock.set(NOV_10);
    const workspaceId = `wsp_legacy_${unique()}`;
    const direct = rpc(workspaceId);
    const refused = { ok: false, error: "not an organization ID" };
    expect(await direct.balance(workspaceId)).toEqual(refused);
    expect(await direct.pushAllowance(workspaceId, push(5))).toEqual(refused);
    await expect(budget.balance(workspaceId)).rejects.toThrow("not an organization ID");
    // Nothing was bound, so the object can still be retired.
    expect(await retireWorkspaceBudgetObjects(env.WORKSPACE_BUDGETS, [workspaceId])).toEqual({
      retired: [workspaceId],
      failed: [],
    });
  });

  it("keeps a purged workspace's tombstone in a rebuilt object, and its organization's other rows", async () => {
    budgetClock.set(NOV_10);
    const { organizationId, workspaceId, project } = organization();
    await budget.pushAllowance(organizationId, push(30));
    await budget.requestLease(project, "k");
    await budget.purge(workspaceId);
    await runInDurableObject(stub(organizationId), async (_, state) => {
      const rebuilt = new ContractWorkspaceBudgetDO(state, env);
      expect(await rebuilt.requestLease(organizationId, project, "k2")).toEqual(
        ok({ outcome: "purged" }),
      );
      expect(
        state.storage.sql.exec("SELECT workspace_id FROM purged_workspaces").toArray(),
      ).toEqual([{ workspace_id: workspaceId }]);
      expect((await rebuilt.balance(organizationId)) as unknown).toMatchObject(
        ok({ allowance: { emails: 30 } }),
      );
    });
  });

  it("moves the grants it kept per workspace to the organization's, keeping their IDs, amounts, expiries, and lent units, once", async () => {
    budgetClock.set(NOV_10);
    const { organizationId, workspaceId, project } = organization();
    const other = `wsp_do_${unique()}`;
    await budget.pushAllowance(organizationId, push(0));
    await runInDurableObject(stub(organizationId), async (_, state) => {
      // The table and index of the build that kept each grant with its workspace.
      state.storage.sql.exec(
        `CREATE TABLE budget_credit_grants (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL,
           amount INTEGER NOT NULL, expires_at INTEGER NOT NULL, lent INTEGER NOT NULL)`,
      );
      state.storage.sql.exec(
        "CREATE INDEX budget_credit_grants_by_workspace ON budget_credit_grants (workspace_id, expires_at)",
      );
      state.storage.sql.exec(
        `INSERT INTO budget_credit_grants VALUES ('crg_a', ?, 10, ?, 4), ('crg_b', ?, 3, ?, 0),
           ('crg_old', ?, 9, ?, 0)`,
        workspaceId,
        DEC_1,
        other,
        DEC_1 + 1,
        workspaceId,
        NOV_1,
      );
      const rows = () =>
        state.storage.sql
          .exec("SELECT id, amount, expires_at, lent FROM organization_credit_grants ORDER BY id")
          .toArray();
      const rebuilt = new ContractWorkspaceBudgetDO(state, env);
      const moved = [
        { id: "crg_a", amount: 10, expires_at: DEC_1, lent: 4 },
        { id: "crg_b", amount: 3, expires_at: DEC_1 + 1, lent: 0 },
        { id: "crg_old", amount: 9, expires_at: NOV_1, lent: 0 },
      ];
      expect(rows()).toEqual(moved);
      expect(tablesOf(state)).not.toContain("budget_credit_grants");
      // Every construction runs it again, which changes nothing.
      new ContractWorkspaceBudgetDO(state, env);
      expect(rows()).toEqual(moved);
      // Both workspaces' grants now serve the organization, the one expiring first first.
      expect((await rebuilt.balance(organizationId)) as unknown).toMatchObject(
        ok({ credits: { left: 9 } }),
      );
      expect((await rebuilt.requestLease(organizationId, project, "k")) as unknown).toMatchObject(
        ok({ outcome: "granted", grant: { amount: 6, source: { creditGrantId: "crg_a" } } }),
      );
      // A push of a moved grant's stored ID, as a resync makes it, counts nothing again.
      expect(
        await rebuilt.pushCreditGrant(organizationId, {
          creditGrantId: "crg_b",
          amount: 3,
          expiresAt: DEC_1 + 1,
        }),
      ).toEqual(ok({ applied: false }));
    });
  });

  it("never counts a credit grant's lent units below 0 when a report gives back more than it counts", async () => {
    budgetClock.set(NOV_10);
    const { organizationId, project } = organization();
    await budget.pushAllowance(organizationId, push(0));
    await budget.pushCreditGrant(organizationId, {
      creditGrantId: "crg_1",
      amount: 10,
      expiresAt: DEC_1,
    });
    const lease = await budget.requestLease(project, "k");
    if (lease.outcome !== "granted") throw new Error(lease.outcome);
    // The grant counts none of the lease's units lent, as a row the move kept over one lent
    // after a rollback would (ADR 0068, amendment of 2026-11-29).
    await runInDurableObject(stub(organizationId), (_, state) => {
      state.storage.sql.exec("UPDATE organization_credit_grants SET lent = 0 WHERE id = 'crg_1'");
    });
    budgetClock.set(lease.grant.expiresAt);
    expect(await budget.reportLease(project, lease.grant.grantId, 0)).toEqual({
      outcome: "recorded",
    });
    expect(
      await runInDurableObject(stub(organizationId), (_, state) =>
        state.storage.sql
          .exec("SELECT lent FROM organization_credit_grants WHERE id = 'crg_1'")
          .toArray(),
      ),
    ).toEqual([{ lent: 0 }]);
    expect((await budget.balance(organizationId)).credits).toEqual({ left: 10 });
  });

  it("arms the wake again when a push or report is repeated, in case the first one's alarm was lost", async () => {
    budgetClock.set(NOV_10);
    const { organizationId, project } = organization();
    const loseAlarm = () =>
      runInDurableObject(stub(organizationId), (_, state) => state.storage.setAlarm(DEC_1));
    const alarm = () =>
      runInDurableObject(stub(organizationId), (_, state) => state.storage.getAlarm());
    await budget.pushAllowance(organizationId, push(5));
    const lease = await budget.requestLease(project, "k");
    if (lease.outcome !== "granted") throw new Error(lease.outcome);
    await budget.registerWaiting(project);
    expect(await alarm()).toBeNull();

    await budget.pushAllowance(organizationId, push(6, 2));
    await loseAlarm();
    expect(await budget.pushAllowance(organizationId, push(6, 2))).toEqual({ outcome: "applied" });
    expect(await alarm()).toBe(NOV_10);

    const credit = { creditGrantId: "crg_1", amount: 1, expiresAt: DEC_1 };
    await budget.pushCreditGrant(organizationId, credit);
    await loseAlarm();
    expect(await budget.pushCreditGrant(organizationId, credit)).toEqual({ applied: false });
    expect(await alarm()).toBe(NOV_10);

    budgetClock.set(lease.grant.expiresAt);
    await budget.reportLease(project, lease.grant.grantId, 0);
    await loseAlarm();
    expect(await budget.reportLease(project, lease.grant.grantId, 0)).toEqual({
      outcome: "recorded",
    });
    expect(await alarm()).toBe(lease.grant.expiresAt);
  });

  it("arms no wake while no project waits, whatever units it has", async () => {
    budgetClock.set(NOV_10);
    const { organizationId } = organization();
    await budget.pushAllowance(organizationId, push(5));
    await budget.pushCreditGrant(organizationId, {
      creditGrantId: "crg_1",
      amount: 1,
      expiresAt: DEC_1,
    });
    expect(
      await runInDurableObject(stub(organizationId), (_, state) => state.storage.getAlarm()),
    ).toBeNull();
  });

  it("looks a workspace's organization up once, and again each time until it is linked", async () => {
    budgetClock.set(NOV_10);
    const organizationId = `org_do_${unique()}`;
    const workspaceId = `wsp_do_${unique()}`;
    const project = scopeForTest(workspaceId, `prj_${unique()}`);
    await budget.pushAllowance(organizationId, push(5));
    const before = lookups.length;
    await expect(budget.requestLease(project, "k")).rejects.toThrow("no organization");
    await expect(budget.requestLease(project, "k")).rejects.toThrow("no organization");
    links.set(workspaceId, organizationId);
    expect((await budget.requestLease(project, "k")).outcome).toBe("granted");
    await budget.requestLease(project, "k2");
    expect(lookups.slice(before)).toEqual([workspaceId, workspaceId, workspaceId]);
  });

  describe("retiring the objects of the per-workspace build", () => {
    it("serves nothing from a legacy object's tables, and deletes them, its alarm, and its rows", async () => {
      budgetClock.set(NOV_10);
      const workspaceId = `wsp_legacy_${unique()}`;
      await runInDurableObject(stub(workspaceId), async (_, state) => {
        seedLegacyObject(state, workspaceId);
        await state.storage.setAlarm(DEC_1);
        // The current build constructs over the legacy tables without reading or altering them.
        const store = new ContractWorkspaceBudgetDO(state, env);
        await store.alarm!();
        expect(state.storage.sql.exec("SELECT * FROM waiting_projects").toArray()).toHaveLength(1);
        expect(state.storage.sql.exec("SELECT allowance_lent FROM budget_account").one()).toEqual({
          allowance_lent: 15,
        });
      });
      expect(await retireWorkspaceBudgetObjects(env.WORKSPACE_BUDGETS, [workspaceId])).toEqual({
        retired: [workspaceId],
        failed: [],
      });
      await runInDurableObject(stub(workspaceId), async (_, state) => {
        expect(await state.storage.getAlarm()).toBeNull();
        expect(tablesOf(state)).not.toContain("budget_account");
        expect(tablesOf(state)).not.toContain("credit_grants");
      });
      // Repeating it, or retiring an object that never existed, is done at once.
      expect(
        await retireWorkspaceBudgetObjects(env.WORKSPACE_BUDGETS, [workspaceId, `wsp_${unique()}`]),
      ).toMatchObject({ failed: [] });
    });

    it("refuses an organization's object and a legacy object of another workspace, and goes on with the rest", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      budgetClock.set(NOV_10);
      const { organizationId } = organization();
      await budget.pushAllowance(organizationId, push(10));
      const legacy = `wsp_legacy_${unique()}`;
      const named = `wsp_named_${unique()}`;
      await runInDurableObject(stub(named), (_, state) => seedLegacyObject(state, legacy));
      const fine = `wsp_legacy_${unique()}`;
      expect(
        await retireWorkspaceBudgetObjects(env.WORKSPACE_BUDGETS, [organizationId, named, fine]),
      ).toEqual({ retired: [fine], failed: [organizationId, named] });
      expect((await budget.balance(organizationId)).allowance).toMatchObject({ emails: 10 });
      await runInDurableObject(stub(named), (_, state) => {
        expect(tablesOf(state)).toContain("budget_account");
      });
    });
  });
});
