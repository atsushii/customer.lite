// SPDX-License-Identifier: AGPL-3.0-only
import { scopeForTest } from "@customer-lite/core/testing";
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { createD1ApiKeyStore } from "../src/index";
import { API_KEY_STORE_STATEMENTS } from "./api-key-store.statements";
import { normalizeCalls, recordStatements } from "./statement-recorder";

// The SQL the D1 ApiKeyStore sends, against the baseline recorded from the store before it moved
// to statements shared with Postgres (ADR 0079, decision 14): unchanged apart from formatting.

const sql = (query: string) => env.CONTROL_DB.prepare(query);

it("sends the SQL of its baseline, apart from formatting", async () => {
  await env.CONTROL_DB.batch([
    ...["usr_rec_admin", "usr_rec_member"].map((id) =>
      sql(
        `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
         VALUES (?, '', ?, 1, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
      ).bind(id, `${id}@example.test`),
    ),
    sql("INSERT INTO workspaces (id, created_at) VALUES ('wsp_rec', 1)"),
    sql("INSERT INTO projects (id, workspace_id, created_at) VALUES ('prj_rec', 'wsp_rec', 1)"),
    sql(`INSERT INTO memberships (workspace_id, user_id, role, created_at)
         VALUES ('wsp_rec', 'usr_rec_admin', 'admin', 1), ('wsp_rec', 'usr_rec_member', 'member', 1)`),
  ]);
  const { db, calls } = recordStatements(env.CONTROL_DB);
  const store = createD1ApiKeyStore(db);
  const scope = scopeForTest("wsp_rec", "prj_rec");
  const key = (id: string, idempotencyKey: string | null, name: string | null = "Web server") => ({
    id,
    name,
    keyHash: `hash_${id}`,
    prefix: "cl_sk_",
    last4: id.slice(-4),
    createdAt: 1_000,
    idempotencyKey,
  });
  const change = (n: number) => ({ id: `chg_rec_${n}`, createdAt: 2_000 + n });

  const outcomes = [
    await store.create(scope, "usr_rec_admin", key("key_rec_aaaa", "once"), change(1)),
    await store.create(scope, "usr_rec_admin", key("key_rec_bbbb", "once"), change(2)),
    await store.create(scope, "usr_rec_member", key("key_rec_cccc", null), change(3)),
    await store.create(scope, "usr_rec_admin", key("key_rec_dddd", null, null), change(4)),
    await store.list(scope),
    await store.revoke(scope, "usr_rec_admin", "key_rec_aaaa", 3_000, change(5)),
    await store.revoke(scope, "usr_rec_member", "key_rec_dddd", 3_000, change(6)),
    await store.revoke(scope, "usr_rec_admin", "key_rec_none", 3_000, change(7)),
  ];
  expect(outcomes.map((o) => ("status" in o ? o.status : o.map((k) => k.id)))).toEqual([
    "created",
    "duplicate",
    "actor_not_admin",
    "created",
    ["key_rec_aaaa", "key_rec_dddd"],
    "revoked",
    "actor_not_admin",
    "not_found",
  ]);
  expect(normalizeCalls(calls)).toEqual(normalizeCalls(API_KEY_STORE_STATEMENTS));
});
