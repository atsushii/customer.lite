// SPDX-License-Identifier: AGPL-3.0-only
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { createD1WorkspacePurgeStore } from "../src/index";
import {
  WORKSPACE_PURGE_STORE_OUTCOMES,
  WORKSPACE_PURGE_STORE_STATEMENTS,
} from "./workspace-purge-store.statements";
import { normalizeCalls, recordStatements, type SentCall } from "./statement-recorder";

// The SQL the D1 WorkspacePurgeStore sends, against the baseline recorded from the store before
// it moved to statements shared with Postgres (ADR 0079, decision 14): unchanged apart from
// formatting. D1 runs a statement sent alone, by `all`, `first`, `run`, or as a batch of one, as
// one implicit transaction, so calls compare as batches of several statements or single statements.

const sent = (calls: readonly SentCall[]) =>
  normalizeCalls(calls).map(({ call, statements }) => ({
    call: call === "batch" && statements.length > 1 ? "batch" : "single",
    statements,
  }));
const sql = (query: string) => env.CONTROL_DB.prepare(query);

it("sends the SQL of its baseline, apart from formatting", async () => {
  const user = (id: string) =>
    sql(
      `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
       VALUES (?, '', ?, 1, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
    ).bind(id, `${id}@example.test`);
  const member = (workspace: string, id: string) =>
    sql(
      "INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, 'admin', 1)",
    ).bind(workspace, id);
  const domain = (workspace: string, name: string, status: string) =>
    sql(
      `INSERT INTO sending_domains
         (id, workspace_id, domain, status, managed_by, ownership_token, mail_from_domain,
          removal_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'runtime', 'token', ?, ?, 0, 0)`,
    ).bind(
      `sdm_${name}`,
      workspace,
      name,
      status,
      `bounce.${name}`,
      status === "removing" ? "removed" : null,
    );
  await env.CONTROL_DB.batch([
    user("usr_prec_leaver"),
    user("usr_prec_shared"),
    sql(
      `INSERT INTO workspaces (id, name, created_by, created_at, provider_tenant, closed_at)
       VALUES ('wsp_prec_closed', 'Shut', 'usr_prec_leaver', 0, 'tenant_prec', 1000)`,
    ),
    sql(
      "INSERT INTO workspaces (id, name, created_by, created_at) VALUES ('wsp_prec_open', 'Open', 'usr_prec_shared', 0)",
    ),
    sql(
      `INSERT INTO workspaces (id, name, created_at, closed_at)
       VALUES ('wsp_prec_empty', 'Empty', 0, 1000)`,
    ),
    sql(
      "INSERT INTO projects (id, workspace_id, created_at) VALUES ('prj_prec_closed', 'wsp_prec_closed', 0)",
    ),
    member("wsp_prec_closed", "usr_prec_leaver"),
    member("wsp_prec_closed", "usr_prec_shared"),
    member("wsp_prec_open", "usr_prec_shared"),
    domain("wsp_prec_closed", "verified.prec.test", "verified"),
    domain("wsp_prec_closed", "pending.prec.test", "pending_dns"),
    domain("wsp_prec_closed", "failed.prec.test", "failed"),
    domain("wsp_prec_closed", "removing.prec.test", "removing"),
  ]);
  const { db, calls } = recordStatements(env.CONTROL_DB);
  const store = createD1WorkspacePurgeStore(db);
  const refused = (work: Promise<unknown>) =>
    work.then(
      () => "resolved",
      (error: unknown) => `refused: ${(error as Error).message}`,
    );

  const outcomes = [
    await store.providerSetupOf("wsp_prec_closed"),
    await store.providerSetupOf("wsp_prec_open"),
    await store.providerSetupOf("wsp_prec_none"),
    await store.startPurge("wsp_prec_open", 2000, 2000),
    await store.startPurge("wsp_prec_closed", 2000, 999),
    await store.startPurge("wsp_prec_none", 2000, 2000),
    await refused(store.deleteWorkspace("wsp_prec_closed")),
    await store.startPurge("wsp_prec_closed", 3000, 1000),
    // A rerun keeps the first start.
    await store.startPurge("wsp_prec_closed", 4000, 0),
    await refused(store.deleteWorkspace("wsp_prec_none")),
    await refused(store.deleteWorkspace("wsp_prec_closed")),
    await refused(store.deleteWorkspace("wsp_prec_closed")),
    // A workspace with no member.
    await store.startPurge("wsp_prec_empty", 3000, 3000),
    await refused(store.deleteWorkspace("wsp_prec_empty")),
    await store.providerSetupOf("wsp_prec_closed"),
  ];
  // As JSON, so a write that answers nothing reads as null.
  expect(JSON.parse(JSON.stringify(outcomes))).toEqual(WORKSPACE_PURGE_STORE_OUTCOMES);
  expect(sent(calls)).toEqual(sent(WORKSPACE_PURGE_STORE_STATEMENTS));
});
