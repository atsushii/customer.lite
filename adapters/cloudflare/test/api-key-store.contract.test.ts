// SPDX-License-Identifier: AGPL-3.0-only
import { describeApiKeyStore, type ApiKeyStoreHarness } from "@customer-lite/testing-contracts";
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { createD1ApiKeyStore, createD1ControlStore, createD1WorkspaceStore } from "../src/index";

const harness = (): ApiKeyStoreHarness => ({
  apiKeyStore: createD1ApiKeyStore(env.CONTROL_DB),
  workspaceStore: createD1WorkspaceStore(env.CONTROL_DB),
  controlStore: createD1ControlStore(env.CONTROL_DB),
  async seedUser(email) {
    const id = `usr_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const now = new Date().toISOString();
    await env.CONTROL_DB.prepare(
      `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
       VALUES (?, '', ?, 1, ?, ?)`,
    )
      .bind(id, email ?? `${id}@example.test`, now, now)
      .run();
    return id;
  },
});

describeApiKeyStore("D1", harness);

it("gives each key made before the migration its own random ID, and keeps every row as it was", async () => {
  const migration = env.TEST_MIGRATIONS.find((m) => m.name.startsWith("0008_"));
  expect(migration).toBeDefined();
  const run = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const workspace = `wsp_m_${run}`;
  const [first, second] = [`prj_m1_${run}`, `prj_m2_${run}`];
  await env.CONTROL_DB.batch([
    env.CONTROL_DB.prepare("INSERT INTO workspaces (id, created_at) VALUES (?, 0)").bind(workspace),
    ...[first, second].map((project) =>
      env.CONTROL_DB.prepare(
        "INSERT INTO projects (id, workspace_id, created_at) VALUES (?, ?, 0)",
      ).bind(project, workspace),
    ),
  ]);
  /** The keys as they were before the migration: two projects, one key revoked. */
  const legacy = [
    { key_hash: "legacy-a", project_id: first, last4: "aaaa", created_at: 7, revoked_at: null },
    { key_hash: "legacy-b", project_id: first, last4: "bbbb", created_at: 8, revoked_at: 9 },
    { key_hash: "legacy-c", project_id: second, last4: "cccc", created_at: 10, revoked_at: null },
  ];
  const sql = (query: string) => env.CONTROL_DB.prepare(query);
  // One batch is one transaction: the table as it was before the migration, a
  // key in it, the migration, a read, and the current table back in place.
  const results = await env.CONTROL_DB.batch([
    sql("DROP INDEX api_keys_project"),
    sql("DROP INDEX api_keys_project_idempotency_key"),
    sql("ALTER TABLE api_keys RENAME TO api_keys_current"),
    sql(`CREATE TABLE api_keys (
      key_hash TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects (id),
      prefix TEXT NOT NULL,
      last4 TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      revoked_at INTEGER
    )`),
    sql("CREATE INDEX api_keys_project ON api_keys (project_id)"),
    ...legacy.map((k) =>
      sql(
        "INSERT INTO api_keys (key_hash, project_id, prefix, last4, created_at, revoked_at) VALUES (?, ?, 'cl_sk_', ?, ?, ?)",
      ).bind(k.key_hash, k.project_id, k.last4, k.created_at, k.revoked_at),
    ),
    ...migration!.queries.map(sql),
    sql("SELECT * FROM api_keys ORDER BY key_hash"),
    sql("DROP TABLE api_keys"),
    sql("ALTER TABLE api_keys_current RENAME TO api_keys"),
    sql("CREATE INDEX api_keys_project ON api_keys (project_id, created_at)"),
    sql(
      "CREATE UNIQUE INDEX api_keys_project_idempotency_key ON api_keys (project_id, create_idempotency_key)",
    ),
  ]);
  const migrated = results[5 + legacy.length + migration!.queries.length]!.results as Array<{
    id: string;
  }>;
  expect(migrated).toEqual(
    legacy.map((k) => ({
      ...k,
      id: expect.stringMatching(/^key_[0-9a-f]{32}$/),
      prefix: "cl_sk_",
      created_by: null,
      create_idempotency_key: null,
    })),
  );
  expect(new Set(migrated.map((k) => k.id)).size).toBe(legacy.length);
});
