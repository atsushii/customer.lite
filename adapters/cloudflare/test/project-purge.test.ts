// SPDX-License-Identifier: AGPL-3.0-only
import { PROJECT_STORE_PURGED, PROJECT_STORE_SCOPE_MISMATCH } from "@customer-lite/core";
import { scopeForTest } from "@customer-lite/core/testing";
import { expectNoMixedSends, type ContractCommands } from "@customer-lite/testing-contracts";
import {
  env,
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import {
  createDurableObjectProjectExecutor,
  createDurableObjectProjectStorePurger,
  type ProjectDurableObjectRpc,
} from "../src/index";
import { clock } from "./worker";

// A project's Durable Object purged by ADR 0064's step 1, as amended: every table and entry
// dropped and the tombstone written in one transaction; every later entry checks the tombstone
// before it migrates, runs, or writes anything.

const executor = createDurableObjectProjectExecutor<ContractCommands>(env.PROJECTS);
const purger = createDurableObjectProjectStorePurger(env.PROJECTS);
let projects = 0;

// An executor takes a contract send that mixes projects for a queue failure: fail the test here.
afterEach(expectNoMixedSends);
const newProject = () => scopeForTest("wsp_purge", `prj_purge_${++projects}_${Date.now()}`);
const stubOf = (projectId: string) => env.PROJECTS.get(env.PROJECTS.idFromName(projectId));

/** The store's own SQL tables, its key-value entries, its tombstone, and its alarm. */
const storage = (projectId: string) =>
  runInDurableObject(stubOf(projectId), async (_, state) => ({
    tables: state.storage.sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 4) <> '_cf_' AND substr(name, 1, 7) <> 'sqlite_'",
      )
      .toArray()
      .map((t) => t.name),
    entries: Object.fromEntries(await state.storage.list()),
    tombstone: state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE name = 'project_tombstone'")
      .toArray().length
      ? state.storage.sql.exec("SELECT project_id, purged_at FROM project_tombstone").toArray()
      : [],
    counters: state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE name = 'sqlite_sequence'")
      .toArray().length
      ? state.storage.sql.exec("SELECT * FROM sqlite_sequence").toArray()
      : [],
    alarm: await state.storage.getAlarm(),
  }));

describe("purging a project's Durable Object (ADR 0064)", () => {
  it("leaves only the tombstone: no other table, no entry, and no alarm", async () => {
    const scope = newProject();
    await executor.execute(scope, "upsertCustomer", { id: "c1", email: "c1@example.test" });
    const before = await storage(scope.projectId);
    expect(before.tables.length).toBeGreaterThan(1);
    expect(Object.keys(before.entries)).toEqual(["project-binding"]);

    await purger.purge(scope, 1_000);
    expect(await storage(scope.projectId)).toEqual({
      tables: ["project_tombstone"],
      entries: {},
      tombstone: [{ project_id: scope.projectId, purged_at: 1_000 }],
      counters: [],
      alarm: null,
    });
  });

  it("is a no-op when repeated, keeping the first purge time", async () => {
    const scope = newProject();
    await purger.purge(scope, 1_000);
    await purger.purge(scope, 2_000);
    expect((await storage(scope.projectId)).tombstone).toEqual([
      { project_id: scope.projectId, purged_at: 1_000 },
    ]);
  });

  it("answers a sender replica as applied and refuses every other command, storing nothing", async () => {
    const scope = newProject();
    await executor.execute(scope, "upsertCustomer", { id: "c1", email: "c1@example.test" });
    await purger.purge(scope, 1_000);
    for (const fresh of [false, true]) {
      // The same instance, and one started after the purge, which must not migrate the store.
      if (fresh) await evictDurableObject(stubOf(scope.projectId));
      expect(
        await executor.execute(scope, "replaceSenderReplica", {
          version: 9,
          providerTenant: null,
          providerRegion: null,
          verifiedDomains: [],
          workspaceState: "open",
        }),
      ).toEqual({ applied: true });
      await expect(executor.execute(scope, "getCustomer", { id: "c1" })).rejects.toThrow(
        PROJECT_STORE_PURGED,
      );
      await expect(
        executor.execute(scope, "upsertCustomer", { id: "c2", email: "c2@example.test" }),
      ).rejects.toThrow(PROJECT_STORE_PURGED);
      expect(await runDurableObjectAlarm(stubOf(scope.projectId))).toBe(false);
      expect(await storage(scope.projectId)).toMatchObject({
        tables: ["project_tombstone"],
        entries: {},
      });
    }
  });

  it("does nothing at a wake that fires after the purge", async () => {
    const scope = newProject();
    await executor.execute(scope, "upsertCustomer", { id: "c1", email: "c1@example.test" });
    await purger.purge(scope, 1_000);
    await runInDurableObject(stubOf(scope.projectId), async (instance) => {
      await (instance as unknown as { alarm(): Promise<void> }).alarm();
    });
    expect(await storage(scope.projectId)).toMatchObject({
      tables: ["project_tombstone"],
      alarm: null,
    });
  });

  it("stops a wake that was running when the purge came from writing or re-arming", async () => {
    const scope = newProject();
    await executor.execute(scope, "contractScheduleWake", { at: clock.now() });
    const stub = stubOf(scope.projectId);
    await runInDurableObject(stub, async (instance) => {
      const rpc = instance as unknown as ProjectDurableObjectRpc & { alarm(): Promise<void> };
      // The purge lands at the wake's first await, so the wake carries on over a purged store.
      await Promise.all([rpc.alarm(), rpc.purge(scope, 1_000)]);
    });
    expect(await storage(scope.projectId)).toMatchObject({
      tables: ["project_tombstone"],
      entries: {},
      alarm: null,
    });
  });

  it("refuses to purge a store bound to another project", async () => {
    const owner = newProject();
    await executor.execute(owner, "upsertCustomer", { id: "c1", email: "c1@example.test" });
    const stub = stubOf(owner.projectId) as unknown as ProjectDurableObjectRpc;
    expect(await stub.purge(scopeForTest("wsp_other", "prj_other"), 1_000)).toEqual({
      ok: false,
      error: PROJECT_STORE_SCOPE_MISMATCH,
    });
    await expect(executor.execute(owner, "getCustomer", { id: "c1" })).resolves.not.toBeNull();
  });

  it("gives back the dropped tables' pages, so no customer data stays in the store's file", async () => {
    const scope = newProject();
    const attributes = { note: "x".repeat(4_000) };
    for (let i = 0; i < 100; i++) {
      await executor.execute(scope, "upsertCustomer", {
        id: `c${i}`,
        email: `c${i}@example.test`,
        attributes,
      } as never);
    }
    const size = () =>
      runInDurableObject(stubOf(scope.projectId), (_, state) => state.storage.sql.databaseSize);
    const before = await size();
    expect(before).toBeGreaterThan(400_000);
    await purger.purge(scope, 1_000);
    expect(await size()).toBeLessThan(64 * 1024);
  });

  it("deletes an armed alarm", async () => {
    const scope = newProject();
    await executor.execute(scope, "contractScheduleWake", { at: clock.now() + 60_000 });
    expect((await storage(scope.projectId)).alarm).not.toBeNull();
    await purger.purge(scope, 1_000);
    expect((await storage(scope.projectId)).alarm).toBeNull();
  });
});
