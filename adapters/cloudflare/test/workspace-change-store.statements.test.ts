// SPDX-License-Identifier: AGPL-3.0-only
import { scopeForTest } from "@customer-lite/core/testing";
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { createD1WorkspaceChangeStore } from "../src/index";
import {
  WORKSPACE_CHANGE_STORE_OUTCOMES,
  WORKSPACE_CHANGE_STORE_STATEMENTS,
} from "./workspace-change-store.statements";
import { normalizeCalls, recordStatements, type SentCall } from "./statement-recorder";

// The SQL the D1 WorkspaceChangeStore sends, against the baseline recorded from the store before
// it moved to statements shared with Postgres (ADR 0079, decision 14): unchanged apart from
// formatting.

const sent = (calls: readonly SentCall[]) =>
  normalizeCalls(calls).map(({ call, statements }) => ({
    call: call === "batch" && statements.length > 1 ? "batch" : "single",
    statements,
  }));
const sql = (query: string) => env.CONTROL_DB.prepare(query);

it("sends the SQL of its baseline, apart from formatting", async () => {
  const row = (project: string | null, id: string, at: number, kind = "member_removed") =>
    sql(
      `INSERT INTO workspace_changes (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)
       VALUES ('wsp_crec', ?, ?, ?, ?, '{"userId":"usr_x"}', 'user', 'usr_admin')`,
    ).bind(project, id, at, kind);
  await env.CONTROL_DB.batch([
    sql("INSERT INTO workspaces (id, created_at) VALUES ('wsp_crec', 0)"),
    sql("INSERT INTO projects (id, workspace_id, created_at) VALUES ('prj_crec', 'wsp_crec', 0)"),
    sql("INSERT INTO projects (id, workspace_id, created_at) VALUES ('prj_crec_b', 'wsp_crec', 0)"),
    row("prj_crec", "chg_crec_5", 5),
    row(null, "chg_crec_4", 4),
    row("prj_crec_b", "chg_crec_b", 4),
    row(null, "chg_crec_3", 3, "a_later_kind"),
    row("prj_crec", "chg_crec_2", 2),
    row(null, "chg_crec_1", 1),
  ]);
  const { db, calls } = recordStatements(env.CONTROL_DB);
  const store = createD1WorkspaceChangeStore(db);
  const scope = scopeForTest("wsp_crec", "prj_crec");
  const first = await store.list(scope, { limit: 3, after: null });
  const outcomes = [
    first,
    await store.list(scope, { limit: 3, after: first.stoppedAt }),
    await store.list(scopeForTest("wsp_crec_none", "prj_crec"), { limit: 3, after: null }),
  ];
  expect(JSON.parse(JSON.stringify(outcomes))).toEqual(WORKSPACE_CHANGE_STORE_OUTCOMES);
  expect(sent(calls)).toEqual(sent(WORKSPACE_CHANGE_STORE_STATEMENTS));
});
