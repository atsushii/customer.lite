// SPDX-License-Identifier: AGPL-3.0-only
import { applyD1Migrations, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

// The control plane's migration to organizations (ADR 0068): one organization per existing
// workspace, named by it, with the workspace's admin members as its admins and the operator's allowance
// with its version and changes. Seeded at the schema before it, then migrated.

const db = env.MIGRATION_DB;

describe("control migration 0017: one organization per workspace", () => {
  it("backfills each workspace's organization, admins, and allowance, and nothing else", async () => {
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((m) => m.name < "0017"),
    );
    const user = (id: string) =>
      db
        .prepare(
          `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
           VALUES (?, '', ?, 1, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`,
        )
        .bind(id, `${id}@example.test`);
    const member = (workspaceId: string, userId: string, role: string, at: number) =>
      db
        .prepare(
          "INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)",
        )
        .bind(workspaceId, userId, role, at);
    await db.batch([
      ...["usr_ann", "usr_bob", "usr_cy", "usr_dan", "usr_eve", "usr_fay"].map(user),
      db.prepare(
        `INSERT INTO workspaces
           (id, created_at, created_by, email_allowance, email_allowance_version, purge_started_at)
         VALUES ('wsp_a', 10, 'usr_ann', 500, 2, NULL), ('wsp_b', 20, NULL, NULL, 0, NULL),
                ('wsp_c', 30, 'usr_cy', NULL, 1, NULL), ('wsp_d', 40, 'usr_dan', NULL, 0, NULL),
                ('wsp_e', 50, 'usr_fay', NULL, 0, 51)`,
      ),
      db.prepare(
        `INSERT INTO workspace_allowance_changes (workspace_id, version, allowance, changed_at)
         VALUES ('wsp_a', 1, 100, 11), ('wsp_a', 2, 500, 12), ('wsp_c', 1, NULL, 31)`,
      ),
      member("wsp_a", "usr_ann", "admin", 13),
      member("wsp_a", "usr_bob", "member", 14),
      // A co-admin beside the creator.
      member("wsp_c", "usr_ann", "admin", 32),
      member("wsp_c", "usr_cy", "admin", 33),
      // The creator of wsp_d left it; its remaining admin stands in.
      member("wsp_d", "usr_eve", "admin", 41),
      member("wsp_e", "usr_fay", "admin", 52),
    ]);

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    const all = async (sql: string) => (await db.prepare(sql).all()).results;
    expect(
      await all(
        "SELECT id, created_at, email_allowance, email_allowance_version FROM organizations ORDER BY id",
      ),
    ).toEqual([
      { id: "org_wsp_a", created_at: 10, email_allowance: 500, email_allowance_version: 2 },
      { id: "org_wsp_b", created_at: 20, email_allowance: null, email_allowance_version: 0 },
      { id: "org_wsp_c", created_at: 30, email_allowance: null, email_allowance_version: 1 },
      { id: "org_wsp_d", created_at: 40, email_allowance: null, email_allowance_version: 0 },
      { id: "org_wsp_e", created_at: 50, email_allowance: null, email_allowance_version: 0 },
    ]);
    // Migration 0021: every organization's allowance push is due at once, so the first minute
    // job pushes each one's allowance to its new budget.
    expect(
      await all("SELECT id, allowance_push_due_at AS due FROM organizations ORDER BY id"),
    ).toEqual(["a", "b", "c", "d", "e"].map((w) => ({ id: `org_wsp_${w}`, due: 0 })));
    // Every workspace is linked to exactly one organization, its own.
    expect(await all("SELECT * FROM organization_workspaces ORDER BY workspace_id")).toEqual(
      ["a", "b", "c", "d", "e"].map((w) => ({
        workspace_id: `wsp_${w}`,
        organization_id: `org_wsp_${w}`,
      })),
    );
    // Every admin member, creator or not, and no member; nobody for a workspace whose purge has
    // started, whose users the purge deletes; an operator-made workspace with no members has none.
    expect(
      await all("SELECT * FROM organization_admins ORDER BY organization_id, user_id"),
    ).toEqual([
      { organization_id: "org_wsp_a", user_id: "usr_ann", created_at: 13 },
      { organization_id: "org_wsp_c", user_id: "usr_ann", created_at: 32 },
      { organization_id: "org_wsp_c", user_id: "usr_cy", created_at: 33 },
      { organization_id: "org_wsp_d", user_id: "usr_eve", created_at: 41 },
    ]);
    expect(
      await all("SELECT * FROM organization_allowance_changes ORDER BY organization_id, version"),
    ).toEqual([
      { organization_id: "org_wsp_a", version: 1, allowance: 100, changed_at: 11 },
      { organization_id: "org_wsp_a", version: 2, allowance: 500, changed_at: 12 },
      { organization_id: "org_wsp_c", version: 1, allowance: null, changed_at: 31 },
    ]);
    // The workspace's old allowance columns and changes stay until a later migration, so the
    // Worker deployed before this one keeps working until it is replaced.
    const columns = (await all("SELECT name FROM pragma_table_info('workspaces')")).map(
      (c) => (c as { name: string }).name,
    );
    expect(columns).toEqual(expect.arrayContaining(["email_allowance", "email_allowance_version"]));
    expect(
      await all("SELECT name FROM sqlite_master WHERE name = 'workspace_allowance_changes'"),
    ).toHaveLength(1);
    // A workspace deleted by the Worker deployed before this migration takes its link with it.
    await db.prepare("DELETE FROM workspaces WHERE id = 'wsp_b'").run();
    expect(await all("SELECT * FROM organization_workspaces WHERE workspace_id = 'wsp_b'")).toEqual(
      [],
    );
  });
});

// The control plane's migration to ADR 0039's sending-domain lifecycle: every existing row is an
// operator row with its own ID, `pending` becomes `pending_dns`, and nothing else changes.
describe("control migration 0024: sending domains get an ID, a lifecycle, and an owner", () => {
  const db = env.SENDING_DOMAINS_MIGRATION_DB;

  it("keeps every row as an operator row with a new ID, pending as pending_dns", async () => {
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((m) => m.name < "0024"),
    );
    await db.batch([
      db.prepare(
        `INSERT INTO workspaces (id, created_at, sender_version)
         VALUES ('wsp_a', 10, 3), ('wsp_b', 20, 1)`,
      ),
      db.prepare(
        `INSERT INTO sending_domains (workspace_id, domain, status)
         VALUES ('wsp_a', 'a.example.test', 'verified'), ('wsp_a', 'pending.example.test', 'pending'),
                ('wsp_b', 'a.example.test', 'verified')`,
      ),
    ]);

    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((m) => m.name < "0025"),
    );

    const all = async (sql: string) => (await db.prepare(sql).all()).results;
    const rows = (await all(
      "SELECT * FROM sending_domains ORDER BY workspace_id, domain",
    )) as Record<string, unknown>[];
    const withoutIdAndTimes = (row: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(row).filter(([k]) => !["id", "created_at", "updated_at"].includes(k)),
      );
    expect(rows.map(withoutIdAndTimes)).toEqual(
      [
        ["wsp_a", "a.example.test", "verified"],
        ["wsp_a", "pending.example.test", "pending_dns"],
        // An operator row of a domain another workspace has too: the claim index is not on them.
        ["wsp_b", "a.example.test", "verified"],
      ].map(([workspace_id, domain, status]) => ({
        workspace_id,
        domain,
        status,
        managed_by: "operator",
        ownership_token: null,
        removal_reason: null,
        failure_reason: null,
        waiting_reason: null,
        mail_from_domain: null,
        claimed_at: null,
        expires_at: null,
        verified_at: null,
        last_checked_at: null,
        identity_created_at: null,
        last_unknown_create_at: null,
        dkim_missing_checks: 0,
      })),
    );
    for (const row of rows) {
      expect(row.id).toMatch(/^sdm_[0-9a-f]{32}$/);
      expect(row.created_at).toEqual(expect.any(Number));
      expect(row.updated_at).toBe(row.created_at);
    }
    expect(new Set(rows.map((r) => r.id)).size).toBe(3);
    // The versions are unchanged, and no store is known to have taken one yet.
    expect(
      await all("SELECT id, sender_version, replicated_sender_version FROM workspaces ORDER BY id"),
    ).toEqual([
      { id: "wsp_a", sender_version: 3, replicated_sender_version: 0 },
      { id: "wsp_b", sender_version: 1, replicated_sender_version: 0 },
    ]);
    // The Worker deployed before this migration still records a verified domain, and its
    // upsert still finds the workspace's row; its `pending` is refused until it is replaced.
    await db
      .prepare(
        `INSERT INTO sending_domains (workspace_id, domain, status)
         VALUES ('wsp_b', 'new.example.test', 'verified'), ('wsp_a', 'a.example.test', 'verified')
         ON CONFLICT (workspace_id, domain) DO UPDATE SET status = excluded.status`,
      )
      .run();
    expect(
      await all("SELECT managed_by FROM sending_domains WHERE domain = 'new.example.test'"),
    ).toEqual([{ managed_by: "operator" }]);
    await expect(
      db
        .prepare(
          "INSERT INTO sending_domains (workspace_id, domain, status) VALUES ('wsp_b', 'p.example.test', 'pending')",
        )
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/);
    // A workspace's delete, as that Worker and the purge make it, needs nothing else first.
    await db.prepare("DELETE FROM sending_domains WHERE workspace_id = 'wsp_b'").run();
    expect(
      await all("SELECT workspace_id FROM sending_domains WHERE workspace_id = 'wsp_b'"),
    ).toEqual([]);

    // Migration 0028 (the provisioning runner) only adds columns, empty on the rows there were,
    // and an older Worker's writes, which name none of them, still go through.
    await applyD1Migrations(db, env.TEST_MIGRATIONS);
    expect(
      await all(
        `SELECT domain, dkim_tokens, dkim_signing_zone, record_states, dns_warning_since,
                dns_warning_mailed_at
         FROM sending_domains ORDER BY domain`,
      ),
    ).toEqual(
      ["a.example.test", "pending.example.test"].map((domain) => ({
        domain,
        dkim_tokens: null,
        dkim_signing_zone: null,
        record_states: null,
        dns_warning_since: null,
        dns_warning_mailed_at: null,
      })),
    );
    await db
      .prepare(
        `INSERT INTO sending_domains (workspace_id, domain, status)
         VALUES ('wsp_a', 'later.example.test', 'verified')`,
      )
      .run();
    // The claim check reads a domain's and a MAIL FROM name's rows by index, not by a scan.
    const plan = await all(
      `EXPLAIN QUERY PLAN SELECT 1 FROM sending_domains
       WHERE workspace_id <> 'wsp_x' AND (domain IN ('a.example.test', 'b.example.test')
         OR mail_from_domain = 'a.example.test')`,
    );
    expect(plan.map((row) => String(row.detail)).join("\n")).not.toMatch(/^SCAN sending_domains/m);
  });
});

// The control plane's migration of credits to the organization (ADR 0068, amendment of
// 2026-11-29): each grant and checkout moves to its workspace's organization with everything else
// it holds unchanged, its ID included, and the purge's deletes no longer reach them.
describe("control migration 0027: credit grants and checkouts belong to the organization", () => {
  const db = env.CREDITS_MIGRATION_DB;

  it("moves each grant and checkout to its workspace's organization, keeping every other column", async () => {
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((m) => m.name < "0027"),
    );
    await db.batch([
      db.prepare(
        `INSERT INTO workspaces (id, created_at, closed_at)
         VALUES ('wsp_a', 10, NULL), ('wsp_b', 20, NULL), ('wsp_c', 30, 31)`,
      ),
      db.prepare(
        "INSERT INTO organizations (id, created_at) VALUES ('org_one', 1), ('org_two', 2)",
      ),
      // Two workspaces of one organization, and a closed one of another.
      db.prepare(
        `INSERT INTO organization_workspaces (workspace_id, organization_id)
         VALUES ('wsp_a', 'org_one'), ('wsp_b', 'org_one'), ('wsp_c', 'org_two')`,
      ),
      db.prepare(
        `INSERT INTO credit_grants
           (id, workspace_id, amount, granted_at, expires_at, origin, payment_reference,
            idempotency_key)
         VALUES ('crg_a1', 'wsp_a', 10000, 100, 200, 'purchase', 'pi_test_a', 'purchase:stripe:cs_a'),
                ('crg_b1', 'wsp_b', 7, 110, 210, 'operator', NULL, 'operator:k'),
                ('crg_c1', 'wsp_c', 3, 120, 220, 'purchase', 'pi_test_c', 'purchase:stripe:cs_c')`,
      ),
      db.prepare(
        `INSERT INTO credit_checkouts (processor, checkout_id, workspace_id, expires_at)
         VALUES ('stripe', 'cs_open_a', 'wsp_a', 300), ('stripe', 'cs_open_c', 'wsp_c', 310)`,
      ),
    ]);

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    const all = async (sql: string) => (await db.prepare(sql).all()).results;
    expect(await all("SELECT * FROM credit_grants ORDER BY id")).toEqual([
      {
        id: "crg_a1",
        organization_id: "org_one",
        amount: 10000,
        granted_at: 100,
        expires_at: 200,
        origin: "purchase",
        payment_reference: "pi_test_a",
        idempotency_key: "purchase:stripe:cs_a",
        // Control migration 0035: nothing of a grant recorded before it is voided.
        voided: 0,
        voided_at: null,
      },
      {
        id: "crg_b1",
        organization_id: "org_one",
        amount: 7,
        granted_at: 110,
        expires_at: 210,
        origin: "operator",
        payment_reference: null,
        idempotency_key: "operator:k",
        // Control migration 0035: nothing of a grant recorded before it is voided.
        voided: 0,
        voided_at: null,
      },
      {
        id: "crg_c1",
        organization_id: "org_two",
        amount: 3,
        granted_at: 120,
        expires_at: 220,
        origin: "purchase",
        payment_reference: "pi_test_c",
        idempotency_key: "purchase:stripe:cs_c",
        // Control migration 0035: nothing of a grant recorded before it is voided.
        voided: 0,
        voided_at: null,
      },
    ]);
    expect(await all("SELECT * FROM credit_checkouts ORDER BY checkout_id")).toEqual([
      {
        processor: "stripe",
        checkout_id: "cs_open_a",
        organization_id: "org_one",
        expires_at: 300,
        // Control migration 0034: a checkout recorded before it has no packs or credits.
        packs: 0,
        credits: 0,
      },
      {
        processor: "stripe",
        checkout_id: "cs_open_c",
        organization_id: "org_two",
        expires_at: 310,
        packs: 0,
        credits: 0,
      },
    ]);
    const columns = async (table: string) =>
      (await all(`SELECT name FROM pragma_table_info('${table}')`)).map(
        (c) => (c as { name: string }).name,
      );
    expect(await columns("credit_grants")).not.toContain("workspace_id");
    expect(await columns("credit_checkouts")).not.toContain("workspace_id");
    expect(
      await all(
        `SELECT name FROM sqlite_master WHERE type = 'index'
         AND tbl_name IN ('credit_grants', 'credit_checkouts') AND name NOT LIKE 'sqlite_%'
         ORDER BY name`,
      ),
    ).toEqual([
      { name: "credit_checkouts_by_expiry" },
      { name: "credit_checkouts_by_organization" },
      { name: "credit_grants_by_organization" },
      { name: "credit_grants_by_payment" },
    ]);
    // Control migration 0035: a grant's voided units stay within its amount.
    await expect(
      db.prepare("UPDATE credit_grants SET voided = 10001 WHERE id = 'crg_a1'").run(),
    ).rejects.toThrow(/CHECK constraint failed/);
    await expect(
      db.prepare("UPDATE credit_grants SET voided = -1 WHERE id = 'crg_a1'").run(),
    ).rejects.toThrow(/CHECK constraint failed/);
    // The key stays unique in the installation, and a grant names an organization that exists.
    await expect(
      db
        .prepare(
          `INSERT INTO credit_grants (id, organization_id, amount, granted_at, expires_at, origin,
             idempotency_key) VALUES ('crg_x', 'org_two', 1, 1, 2, 'operator', 'operator:k')`,
        )
        .run(),
    ).rejects.toThrow(/UNIQUE constraint failed/);
    await expect(
      db
        .prepare(
          `INSERT INTO credit_grants (id, organization_id, amount, granted_at, expires_at, origin,
             idempotency_key) VALUES ('crg_y', 'org_missing', 1, 1, 2, 'operator', 'operator:y')`,
        )
        .run(),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/);
    // No foreign key or cascade ties the moved rows to `workspaces`: deleting a workspace and its
    // link leaves its organization's credits.
    await db.batch([
      db.prepare("DELETE FROM organization_workspaces WHERE workspace_id = 'wsp_c'"),
      db.prepare("DELETE FROM workspaces WHERE id = 'wsp_c'"),
    ]);
    expect(await all("SELECT id FROM credit_grants WHERE organization_id = 'org_two'")).toEqual([
      { id: "crg_c1" },
    ]);
  });

  // Seeds the schema before 0027 with one linked workspace, `wsp_a` of `org_one`, and one with
  // no organization link, `wsp_x`.
  const seedBefore0027 = async (db: D1Database) => {
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((m) => m.name < "0027"),
    );
    await db.batch([
      db.prepare("INSERT INTO workspaces (id, created_at) VALUES ('wsp_a', 10), ('wsp_x', 20)"),
      db.prepare("INSERT INTO organizations (id, created_at) VALUES ('org_one', 1)"),
      db.prepare(
        "INSERT INTO organization_workspaces (workspace_id, organization_id) VALUES ('wsp_a', 'org_one')",
      ),
    ]);
  };

  it("fails on a grant whose workspace has no organization link, leaving the old table and the row", async () => {
    const db = env.CREDITS_UNLINKED_GRANT_MIGRATION_DB;
    await seedBefore0027(db);
    await db
      .prepare(
        `INSERT INTO credit_grants
           (id, workspace_id, amount, granted_at, expires_at, origin, payment_reference,
            idempotency_key)
         VALUES ('crg_x1', 'wsp_x', 10000, 100, 200, 'purchase', 'pi_test_x', 'purchase:stripe:cs_x')`,
      )
      .run();

    await expect(applyD1Migrations(db, env.TEST_MIGRATIONS)).rejects.toThrow(
      /NOT NULL constraint failed/,
    );

    const all = async (sql: string) => (await db.prepare(sql).all()).results;
    expect(await all("SELECT id, workspace_id, amount FROM credit_grants")).toEqual([
      { id: "crg_x1", workspace_id: "wsp_x", amount: 10000 },
    ]);
    expect(
      await all(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'credit_%' ORDER BY name",
      ),
    ).toEqual([{ name: "credit_checkouts" }, { name: "credit_grants" }]);
    expect(await all("SELECT name FROM d1_migrations WHERE name LIKE '0027%'")).toEqual([]);
  });

  it("drops a checkout whose workspace has no organization link, which carries no payment", async () => {
    const db = env.CREDITS_UNLINKED_CHECKOUT_MIGRATION_DB;
    await seedBefore0027(db);
    await db
      .prepare(
        `INSERT INTO credit_checkouts (processor, checkout_id, workspace_id, expires_at)
         VALUES ('stripe', 'cs_open_a', 'wsp_a', 300), ('stripe', 'cs_open_x', 'wsp_x', 310)`,
      )
      .run();

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    expect((await db.prepare("SELECT * FROM credit_checkouts").all()).results).toEqual([
      {
        processor: "stripe",
        checkout_id: "cs_open_a",
        organization_id: "org_one",
        expires_at: 300,
        // Control migration 0034: a checkout recorded before it has no packs or credits.
        packs: 0,
        credits: 0,
      },
    ]);
  });
});

// The control plane's migration that lets a proven domain wait for the workspace's claim limits
// (ADR 0039, amendment of 2026-11-29 "Claims within the limits"): sending_domains is rebuilt for
// its new waiting reason, with every row, its jobs, and its indexes kept.
describe("control migration 0032: a domain may wait for the claim limits", () => {
  const db = env.WAITING_REASON_MIGRATION_DB;

  it("keeps every domain row and its job, and the claim index, and takes the new waiting reason", async () => {
    await applyD1Migrations(
      db,
      env.TEST_MIGRATIONS.filter((m) => m.name < "0032"),
    );
    await db.batch([
      db.prepare("INSERT INTO workspaces (id, created_at) VALUES ('wsp_a', 10), ('wsp_b', 20)"),
      db.prepare(
        `INSERT INTO sending_domains
           (id, workspace_id, domain, status, managed_by, ownership_token, mail_from_domain,
            claimed_at, verified_at, dkim_tokens, record_states, waiting_reason, created_at, updated_at)
         VALUES
           ('sdm_v', 'wsp_a', 'v.example.test', 'verified', 'runtime', 'dv_v', 'bounce.v.example.test',
            11, 12, '["a"]', '[]', NULL, 1, 2),
           ('sdm_p', 'wsp_a', 'p.example.test', 'pending_ownership', 'runtime', 'dv_p',
            'bounce.p.example.test', NULL, NULL, NULL, NULL, 'no_plan', 3, 4),
           ('sdm_o', 'wsp_b', 'o.example.test', 'verified', 'operator', NULL, NULL,
            NULL, NULL, NULL, NULL, NULL, 5, 6)`,
      ),
      db.prepare(
        `INSERT INTO provisioning_jobs (id, workspace_id, domain_id, kind, next_at, attempts)
         VALUES ('pjb_v', 'wsp_a', 'sdm_v', 'check_integrity', 100, 2),
                ('pjb_p', 'wsp_a', 'sdm_p', 'check_ownership', 200, 0),
                ('pjb_r', 'wsp_a', NULL, 'replicate', 300, 0)`,
      ),
    ]);
    const all = async (sql: string) => (await db.prepare(sql).all()).results;
    const domainsBefore = await all("SELECT * FROM sending_domains ORDER BY id");
    const jobsBefore = await all("SELECT * FROM provisioning_jobs ORDER BY id");

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    expect(await all("SELECT * FROM sending_domains ORDER BY id")).toEqual(domainsBefore);
    expect(await all("SELECT * FROM provisioning_jobs ORDER BY id")).toEqual(jobsBefore);
    expect(
      await all(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'sending_domains' AND sql IS NOT NULL ORDER BY name",
      ),
    ).toEqual([
      { name: "sending_domains_claim" },
      { name: "sending_domains_domain" },
      { name: "sending_domains_mail_from_domain" },
    ]);
    expect(
      await all(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'provisioning_alerts_workspace_condition'",
      ),
    ).toHaveLength(1);
    await db
      .prepare("UPDATE sending_domains SET waiting_reason = 'domain_limit' WHERE id = 'sdm_p'")
      .run();
    // A job still references a domain of its own workspace.
    await expect(
      db
        .prepare(
          `INSERT INTO provisioning_jobs (id, workspace_id, domain_id, kind, next_at)
           VALUES ('pjb_x', 'wsp_a', 'sdm_o', 'check_ownership', 0)`,
        )
        .run(),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/);
    // The claim is still one per domain.
    await expect(
      db
        .prepare(
          `INSERT INTO sending_domains
             (workspace_id, domain, status, managed_by, ownership_token, mail_from_domain)
           VALUES ('wsp_b', 'v.example.test', 'provisioning', 'runtime', 'dv_b', 'bounce.v.example.test')`,
        )
        .run(),
    ).rejects.toThrow(/UNIQUE constraint failed/);
  });
});
