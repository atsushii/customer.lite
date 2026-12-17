// SPDX-License-Identifier: AGPL-3.0-only
import { PROJECT_STORE_PURGED, type DeliveryJob } from "@customer-lite/core";
import { scopeForTest } from "@customer-lite/core/testing";
import {
  createExecutionContext,
  createMessageBatch,
  env,
  getQueueResult,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { ProjectDurableObjectRpc } from "@customer-lite/adapter-cloudflare";
import { api, DAY_MS, operator, seedIsolationFixture, type TestProject } from "./fixture";
import { addMembership, asUser, signInUser, type SessionUser } from "./session";
import worker, { clock } from "./worker";

// Purging a closed workspace (ADR 0064), through what the Worker serves. p1 and p2 share
// workspace A, which the operator closes and purges; p3 is in workspace B, which stays. `leaver`
// belongs only to A, `stayer` to both.

let p1: TestProject;
let p2: TestProject;
let p3: TestProject;
let leaver: SessionUser;
let stayer: SessionUser;

const purgePath = () => `/operator/workspaces/${p1.workspaceId}`;
const stubOf = (project: TestProject) =>
  env.PROJECTS.get(env.PROJECTS.idFromName(project.projectId));

/** The store's own SQL tables and its alarm. */
const storeOf = (project: TestProject) =>
  runInDurableObject(stubOf(project), async (_, state) => ({
    tables: state.storage.sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 4) <> '_cf_' AND substr(name, 1, 7) <> 'sqlite_'",
      )
      .toArray()
      .map((t) => t.name),
    alarm: await state.storage.getAlarm(),
  }));

/** The control-plane tables that hold a row naming `id`. */
async function tablesNaming(id: string): Promise<string[]> {
  const { results: tables } = await env.CONTROL_DB.prepare(
    `SELECT name FROM sqlite_master WHERE type = 'table'
     AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'`,
  ).all<{ name: string }>();
  const naming: string[] = [];
  for (const { name } of tables) {
    const { results } = await env.CONTROL_DB.prepare(`SELECT * FROM "${name}"`).all();
    if (JSON.stringify(results).includes(id)) naming.push(name);
  }
  return naming;
}

beforeAll(async () => {
  ({ p1, p2, p3 } = await seedIsolationFixture());
  leaver = await signInUser("purge-leaver");
  stayer = await signInUser("purge-stayer");
  await addMembership(p1.workspaceId, leaver.userId, "admin");
  await addMembership(p1.workspaceId, stayer.userId, "member");
  await addMembership(p3.workspaceId, stayer.userId, "admin");
  for (const p of [p1, p2, p3]) {
    const put = await api(p, "PUT", "/api/customers/c1", { email: "c1@example.test" });
    expect(put.status).toBe(200);
  }
});

describe("purging a workspace", () => {
  // One scenario: each step depends on the state the previous one left.
  it("is refused until the grace period has passed, then runs its steps in order", async () => {
    expect(await operator("DELETE", purgePath())).toMatchObject({
      status: 409,
      body: { error: { code: "conflict" } },
    });
    expect((await operator("POST", `${purgePath()}/close`)).status).toBe(200);
    clock.advance(7 * DAY_MS - 1);
    expect(await operator("DELETE", purgePath())).toMatchObject({
      status: 409,
      body: { error: { code: "conflict" } },
    });
    expect((await storeOf(p1)).tables.length).toBeGreaterThan(1);

    // Step 1 empties the stores, then the purge waits for the operator to clear the domains.
    clock.advance(1);
    const stopped = await operator("DELETE", purgePath());
    expect(stopped).toEqual({
      status: 503,
      body: {
        workspaceId: p1.workspaceId,
        purgeStartedAt: clock.now(),
        purged: false,
        stoppedAt: "provider_setup",
        projectIds: [p1.projectId, p2.projectId].sort(),
        failedProjectIds: [],
        budgetRemains: false,
        remainingProviderTenant: null,
        remainingSendingDomains: ["example.test"],
      },
    });
    for (const p of [p1, p2]) {
      expect(await storeOf(p)).toEqual({ tables: ["project_tombstone"], alarm: null });
    }
    // Once started, the purge cannot be reversed by a reopen.
    expect(await operator("POST", `${purgePath()}/reopen`)).toMatchObject({ status: 409 });
    // The tombstoned stores take the clearing's replica as applied.
    expect(
      await operator(
        "DELETE",
        `/operator/workspaces/${p1.workspaceId}/sending-domains/example.test`,
      ),
    ).toMatchObject({ status: 200, body: { failedProjectIds: [] } });

    // Step 3 deletes the control plane's rows and the users left with no membership, and
    // nothing else.
    const otherBefore = await tablesNaming(p3.workspaceId);
    const purged = await operator("DELETE", purgePath());
    expect(purged).toMatchObject({ status: 200, body: { purged: true, stoppedAt: null } });

    for (const id of [p1.workspaceId, p1.projectId, p2.projectId, leaver.userId, leaver.email]) {
      expect(await tablesNaming(id), id).toEqual([]);
    }
    expect(await tablesNaming(stayer.userId)).toContain("users");
    expect(await tablesNaming(p3.workspaceId)).toEqual(otherBefore);
    // The other workspace works as before, for its key and its member.
    expect(await api(p3, "GET", "/api/customers/c1")).toMatchObject({ status: 200 });
    // Signed in again: the session from before the grace period has expired by the test clock.
    const again = await signInUser("purge-stayer", stayer.email);
    expect(again.userId).toBe(stayer.userId);
    const listed = await asUser(again, "GET", "/api/workspaces");
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).toContain(p3.workspaceId);
    expect(JSON.stringify(listed.body)).not.toContain(p1.workspaceId);

    // Once complete, the purge answers not_found, as do close and reopen.
    for (const [method, path] of [
      ["DELETE", purgePath()],
      ["POST", `${purgePath()}/close`],
      ["POST", `${purgePath()}/reopen`],
    ] as const) {
      expect(await operator(method, path), path).toMatchObject({
        status: 404,
        body: { error: { code: "not_found" } },
      });
    }

    // A late job or wake reaching a purged store does nothing.
    const stub = stubOf(p1) as unknown as ProjectDurableObjectRpc;
    const scope = scopeForTest(p1.workspaceId, p1.projectId);
    expect(await stub.execute(scope, "claimSend", { messageId: "msg_late" })).toEqual({
      ok: false,
      error: PROJECT_STORE_PURGED,
    });
    expect(await runDurableObjectAlarm(stubOf(p1))).toBe(false);
    // A delivery job already on the queue is done, not retried until the queue drops it.
    const deliver: DeliveryJob = {
      v: 1,
      kind: "deliver",
      workspaceId: p1.workspaceId,
      projectId: p1.projectId,
      messageId: "msg_late",
    };
    const batch = createMessageBatch("deliveries", [
      { id: "m0", timestamp: new Date(), attempts: 1, body: deliver },
    ]);
    const ctx = createExecutionContext();
    await worker.queue(batch as MessageBatch<DeliveryJob>, env, ctx);
    expect(await getQueueResult(batch, ctx)).toMatchObject({
      explicitAcks: ["m0"],
      retryMessages: [],
    });
    expect(await api(p1, "GET", "/api/customers/c1")).toMatchObject({ status: 401 });
    expect(await storeOf(p1)).toEqual({ tables: ["project_tombstone"], alarm: null });
  });
});
