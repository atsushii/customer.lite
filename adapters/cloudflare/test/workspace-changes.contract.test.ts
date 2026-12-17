// SPDX-License-Identifier: AGPL-3.0-only
import {
  describeWorkspaceChanges,
  type WorkspaceChangesHarness,
} from "@customer-lite/testing-contracts";
import { scopeForTest } from "@customer-lite/core/testing";
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import {
  createD1ApiKeyStore,
  createD1WorkspaceChangeStore,
  createD1WorkspaceStore,
} from "../src/index";

const randomId = (prefix: string) =>
  `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

const harness = (): WorkspaceChangesHarness => ({
  apiKeyStore: createD1ApiKeyStore(env.CONTROL_DB),
  workspaceStore: createD1WorkspaceStore(env.CONTROL_DB),
  workspaceChanges: createD1WorkspaceChangeStore(env.CONTROL_DB),
  async seedUser(email) {
    const id = randomId("usr");
    const now = new Date().toISOString();
    await env.CONTROL_DB.prepare(
      `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
       VALUES (?, '', ?, 1, ?, ?)`,
    )
      .bind(id, email ?? `${id}@example.test`, now, now)
      .run();
    return id;
  },
  async seedProject(workspaceId) {
    const id = randomId("prj");
    await env.CONTROL_DB.prepare(
      "INSERT INTO projects (id, workspace_id, created_at) VALUES (?, ?, 0)",
    )
      .bind(id, workspaceId)
      .run();
    return id;
  },
});

describeWorkspaceChanges("D1", harness);

/** The control-plane database, counting the rows each statement it runs reads. */
function countingRowsRead(db: D1Database) {
  const reads: number[] = [];
  const counted = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get(target, property) {
        if (property === "bind") {
          return (...values: unknown[]) => counted(target.bind(...values));
        }
        if (property === "all") {
          return async () => {
            const result = await target.all();
            reads.push(result.meta.rows_read);
            return result;
          };
        }
        const value = Reflect.get(target, property) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  const wrapped = new Proxy(db, {
    get(target, property) {
      if (property === "prepare") return (query: string) => counted(target.prepare(query));
      const value = Reflect.get(target, property) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { db: wrapped, reads };
}

it("reads no more than its bound in a workspace with two projects and many changes", async () => {
  const workspaceId = randomId("wsp");
  const [ours, theirs] = [randomId("prj"), randomId("prj")];
  const sql = (query: string) => env.CONTROL_DB.prepare(query);
  const change = (project: string | null, n: number) =>
    sql(
      `INSERT INTO workspace_changes (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)
       VALUES (?, ?, ?, ?, 'member_removed', '{"userId":"usr_x"}', 'user', 'usr_admin')`,
    ).bind(workspaceId, project, randomId(`chg_${n}`), 1_000 + n);
  await env.CONTROL_DB.batch([
    sql("INSERT INTO workspaces (id, created_at) VALUES (?, 0)").bind(workspaceId),
    ...[ours, theirs].map((p) =>
      sql("INSERT INTO projects (id, workspace_id, created_at) VALUES (?, ?, 0)").bind(
        p,
        workspaceId,
      ),
    ),
    // Many changes of the other project, newer than all of ours, and many of each of ours.
    ...Array.from({ length: 60 }, (_, n) => change(theirs, 1_000 + n)),
    ...Array.from({ length: 30 }, (_, n) => change(ours, n)),
    ...Array.from({ length: 30 }, (_, n) => change(null, n)),
  ]);
  const { db, reads } = countingRowsRead(env.CONTROL_DB);
  const store = createD1WorkspaceChangeStore(db);
  const scope = scopeForTest(workspaceId, ours);
  const limit = 5;
  const first = (await store.list(scope, { limit, after: null })).rows;
  expect(first).toHaveLength(limit);
  const last = first[limit - 1]!;
  expect(
    (await store.list(scope, { limit, after: { at: last.createdAt, id: last.id } })).rows,
  ).toHaveLength(limit);
  // ADR 0057's bound, 3 × (limit + 1) rows a page: each range reads `limit` rows, which the merge
  // reads once more. Reading the other project's 60 rows, or a whole range of 30, would pass it.
  expect(reads).toHaveLength(2);
  for (const read of reads) expect(read).toBeLessThanOrEqual(3 * (limit + 1));
});

// A row of a kind or principal this build does not read (a newer build's, such as the send
// approval setting's by `operator`) is left out, and the read says where it stopped, so a page
// around it goes on past it instead of failing every admin's changes.list (ADR 0057).
it("leaves out a change this build cannot read, and goes on past it", async () => {
  const workspaceId = randomId("wsp");
  const project = randomId("prj");
  const sql = (query: string) => env.CONTROL_DB.prepare(query);
  const row = (id: string, at: number, kind: string, byKind: string, byId: string | null) =>
    sql(
      `INSERT INTO workspace_changes (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)
       VALUES (?, NULL, ?, ?, ?, '{"userId":"usr_x"}', ?, ?)`,
    ).bind(workspaceId, id, at, kind, byKind, byId);
  await env.CONTROL_DB.batch([
    sql("INSERT INTO workspaces (id, created_at) VALUES (?, 0)").bind(workspaceId),
    sql("INSERT INTO projects (id, workspace_id, created_at) VALUES (?, ?, 0)").bind(
      project,
      workspaceId,
    ),
    row("chg_4", 4, "member_removed", "user", "usr_admin"),
    row("chg_3", 3, "a_later_kind", "user", "usr_admin"),
    row("chg_2", 2, "member_removed", "operator", null),
    row("chg_1", 1, "member_removed", "user", "usr_admin"),
  ]);
  const store = createD1WorkspaceChangeStore(env.CONTROL_DB);
  const scope = scopeForTest(workspaceId, project);
  const first = await store.list(scope, { limit: 3, after: null });
  expect(first.rows.map((c) => c.id)).toEqual(["chg_4"]);
  expect(first.stoppedAt).toEqual({ at: 2, id: "chg_2" });
  const rest = await store.list(scope, { limit: 3, after: first.stoppedAt });
  expect(rest).toEqual({ rows: [expect.objectContaining({ id: "chg_1" })], stoppedAt: null });
});

// A row whose detail is not a JSON object is left out, and the columns win over its keys. One
// whose fields drifted from its kind is read, and left out where it is shown (`toChangeView`), so
// one bad row never fails an admin's changes.list (ADR 0057, as the project store's rows).
it("leaves out a change whose detail is not JSON, and keeps the columns over its keys", async () => {
  const workspaceId = randomId("wsp");
  const project = randomId("prj");
  const id = (n: number) => `${workspaceId}_chg_${n}`;
  const sql = (query: string) => env.CONTROL_DB.prepare(query);
  const row = (id: string, at: number, detail: string) =>
    sql(
      `INSERT INTO workspace_changes (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)
       VALUES (?, NULL, ?, ?, 'member_removed', ?, 'user', 'usr_admin')`,
    ).bind(workspaceId, id, at, detail);
  await env.CONTROL_DB.batch([
    sql("INSERT INTO workspaces (id, created_at) VALUES (?, 0)").bind(workspaceId),
    sql("INSERT INTO projects (id, workspace_id, created_at) VALUES (?, ?, 0)").bind(
      project,
      workspaceId,
    ),
    row(id(4), 4, "not json"),
    row(id(3), 3, "[1]"),
    row(id(2), 2, '{"kind":"api_key_created","id":"chg_other","userId":"usr_x"}'),
    row(id(1), 1, "{}"),
  ]);
  const store = createD1WorkspaceChangeStore(env.CONTROL_DB);
  const { rows } = await store.list(scopeForTest(workspaceId, project), { limit: 10, after: null });
  expect(rows.map((c) => [c.id, c.kind])).toEqual([
    [id(2), "member_removed"],
    [id(1), "member_removed"],
  ]);
  // The drifted row is read without the field its kind names; changes.list leaves its view out
  // (core/test/changes-action.test.ts).
  expect(rows[1]).toEqual({
    id: id(1),
    createdAt: 1,
    kind: "member_removed",
    by: { kind: "user", id: "usr_admin" },
  });
});
