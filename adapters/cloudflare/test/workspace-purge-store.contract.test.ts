// SPDX-License-Identifier: AGPL-3.0-only
import { SENDING_DOMAIN_STATUSES, type SendingDomainStatus } from "@customer-lite/core";
import {
  describeWorkspacePurgeStore,
  type ControlPlaneRows,
  type PurgeFixture,
} from "@customer-lite/testing-contracts";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { CONTROL_PLANE_PURGE } from "@customer-lite/adapter-sql";
import { createD1SenderSetupStore, createD1WorkspacePurgeStore } from "../src/index";

// The D1 control plane's part of ADR 0064's purge: the shared contract, the rows only cloud mode
// has, and the schema walk that keeps CONTROL_PLANE_PURGE complete.

const db = env.CONTROL_DB;
const store = createD1WorkspacePurgeStore(db);
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 20);

const unique = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12);

/** Every row of the control plane, by table. */
async function everyRow(): Promise<ControlPlaneRows> {
  const { results: tables } = await db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table'
       AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'`,
    )
    .all<{ name: string }>();
  // One batch, so the read is quick and sees one state.
  const results = await db.batch<Record<string, unknown>>(
    tables.map(({ name }) => db.prepare(`SELECT * FROM "${name}"`)),
  );
  const rows: ControlPlaneRows = {};
  tables.forEach(({ name }, i) => {
    rows[name] = results[i]?.results ?? [];
  });
  return rows;
}

/**
 * The contract's `PurgeFixture`, with a row in every table the purge covers, cloud-only tables
 * included: each organization also has an allowance change, a billing action of its workspace's
 * creator, and credits with a checkout of them.
 */
async function seed(closedAt: number): Promise<PurgeFixture> {
  const run = unique();
  const purged = `wsp_purged_${run}`;
  const kept = `wsp_kept_${run}`;
  const users = {
    leaver: `usr_leaver_${run}`,
    shared: `usr_shared_${run}`,
    outsider: `usr_outsider_${run}`,
  };
  const projects = { purged: `prj_purged_${run}`, kept: `prj_kept_${run}` };
  const iso = new Date(NOW).toISOString();
  const s: D1PreparedStatement[] = [];
  const add = (sql: string, ...values: unknown[]) => s.push(db.prepare(sql).bind(...values));
  for (const id of Object.values(users)) {
    add(
      `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
       VALUES (?, '', ?, 1, ?, ?)`,
      id,
      `${id}@example.test`,
      iso,
      iso,
    );
    add(
      `INSERT INTO sessions (id, expires_at, token, created_at, updated_at, user_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
      `ses_${id}`,
      iso,
      `tok_${id}`,
      iso,
      iso,
      id,
    );
    add(
      `INSERT INTO accounts (id, account_id, provider_id, user_id, created_at, updated_at)
       VALUES (?, ?, 'email-otp', ?, ?, ?)`,
      `acc_${id}`,
      id,
      id,
      iso,
      iso,
    );
    add(
      `INSERT INTO terms_acceptances (user_id, version, accepted_at, sign_in_method)
       VALUES (?, '2026-11-01', ?, 'email_code')`,
      id,
      NOW,
    );
    add(
      "INSERT INTO oauth_clients (id, client_id, redirect_uris, user_id) VALUES (?, ?, '[]', ?)",
      `cli_${id}`,
      `https://client-${id}.test/oauth/metadata.json`,
      id,
    );
  }
  const providerTenant = `tenant_${run}`;
  const client = `https://client-${run}.test/oauth/metadata.json`;
  add(
    "INSERT INTO oauth_clients (id, client_id, redirect_uris) VALUES (?, ?, ?)",
    `cli_${run}`,
    client,
    "[]",
  );
  const workspace = (id: string, creator: string, project: string) => {
    add(
      `INSERT INTO workspaces (id, created_at, name, created_by, provider_tenant, closed_at)
       VALUES (?, ?, 'Acme', ?, ?, ?)`,
      id,
      NOW,
      creator,
      id === purged ? providerTenant : null,
      id === purged ? closedAt : null,
    );
    add("INSERT INTO projects (id, workspace_id, created_at) VALUES (?, ?, ?)", project, id, NOW);
    add(
      `INSERT INTO sending_domains (id, workspace_id, domain, status, managed_by, created_at, updated_at)
       VALUES (?, ?, ?, 'verified', 'operator', ?, ?)`,
      `sdm_${project}`,
      id,
      `${project}.test`,
      NOW,
      NOW,
    );
    // A job of the workspace and of its domain, and an alert occurrence (ADR 0039).
    add(
      `INSERT INTO provisioning_jobs (id, workspace_id, domain_id, kind, next_at)
       VALUES (?, ?, NULL, 'replicate', ?), (?, ?, ?, 'check_integrity', ?)`,
      `pjb_r_${project}`,
      id,
      NOW,
      `pjb_d_${project}`,
      id,
      `sdm_${project}`,
      NOW,
    );
    add(
      `INSERT INTO provisioning_alerts (workspace_id, domain_id, condition, occurred_at)
       VALUES (?, ?, 'provisioning:check_integrity:failed', ?)`,
      id,
      `sdm_${project}`,
      NOW,
    );
    add(
      `INSERT INTO workspace_changes (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)
       VALUES (?, ?, ?, ?, 'api_key_created', '{}', 'user', ?)`,
      id,
      project,
      `chg_${project}`,
      NOW,
      creator,
    );
    // Each workspace's own organization, as workspace creation makes it, with its creator as
    // admin and a billing action of theirs. Its ID names neither the workspace nor the project.
    const organization = `org_${id === purged ? "first" : "second"}_${run}`;
    add(
      "INSERT INTO organizations (id, created_at, email_allowance, email_allowance_version) VALUES (?, ?, 100, 1)",
      organization,
      NOW,
    );
    add(
      "INSERT INTO organization_workspaces (workspace_id, organization_id) VALUES (?, ?)",
      id,
      organization,
    );
    add(
      `INSERT INTO organization_allowance_changes (organization_id, version, allowance, changed_at)
       VALUES (?, 1, 100, ?)`,
      organization,
      NOW,
    );
    add(
      "INSERT INTO organization_admins (organization_id, user_id, created_at) VALUES (?, ?, ?)",
      organization,
      creator === users.leaver ? users.shared : creator,
      NOW,
    );
    add(
      `INSERT INTO organization_billing_history (id, organization_id, user_id, action, reference, at)
       VALUES (?, ?, ?, 'portal_opened', NULL, ?)`,
      `obh_${organization}`,
      organization,
      creator,
      NOW,
    );
    // The organization's credits and a checkout of them, which outlive its workspaces (ADR 0068).
    add(
      `INSERT INTO credit_grants (id, organization_id, amount, granted_at, expires_at, origin, idempotency_key)
       VALUES (?, ?, 10, ?, ?, 'operator', ?)`,
      `crg_${organization}`,
      organization,
      NOW,
      NOW + DAY_MS,
      `operator:${organization}`,
    );
    add(
      `INSERT INTO credit_checkouts (processor, checkout_id, organization_id, expires_at)
       VALUES ('stripe', ?, ?, ?)`,
      `cs_${organization}`,
      organization,
      NOW + DAY_MS,
    );
  };
  workspace(purged, users.leaver, projects.purged);
  workspace(kept, users.outsider, projects.kept);
  // The purged workspace's other domains, as the runner writes them, one in each other status.
  const sendingDomains = { verified: `${projects.purged}.test` } as Record<
    SendingDomainStatus,
    string
  >;
  for (const status of SENDING_DOMAIN_STATUSES.filter((s) => s !== "verified")) {
    sendingDomains[status] = `${status.replaceAll("_", "-")}.${run}.test`;
    add(
      `INSERT INTO sending_domains
         (workspace_id, domain, status, managed_by, ownership_token, mail_from_domain, removal_reason)
       VALUES (?, ?, ?, 'runtime', 'token', 'bounce.' || ?2, ?)`,
      purged,
      sendingDomains[status],
      status,
      status === "removing" ? "removed" : null,
    );
  }
  const member = (workspaceId: string, userId: string) =>
    add(
      "INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)",
      workspaceId,
      userId,
      NOW,
    );
  member(purged, users.leaver);
  member(purged, users.shared);
  member(kept, users.shared);
  member(kept, users.outsider);
  const key = (id: string, project: string, createdBy: string) =>
    add(
      `INSERT INTO api_keys (id, key_hash, project_id, prefix, last4, created_by, created_at)
       VALUES (?, ?, ?, 'cl_sk_', 'abcd', ?, ?)`,
      id,
      `hash_${id}`,
      project,
      createdBy,
      NOW,
    );
  key(`key_purged_${run}`, projects.purged, users.leaver);
  key(`key_kept_by_leaver_${run}`, projects.kept, users.leaver);
  key(`key_kept_${run}`, projects.kept, users.outsider);
  const grant = (
    id: string,
    userId: string,
    workspaceId: string,
    project: string,
    ended: boolean,
  ) => {
    add(
      `INSERT INTO mcp_grants (id, user_id, client_id, workspace_id, project_id, api_scopes,
         created_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, 'read', ?, ?, ?)`,
      id,
      userId,
      client,
      workspaceId,
      project,
      NOW,
      NOW + DAY_MS,
      ended ? NOW : null,
    );
    add(
      `INSERT INTO oauth_refresh_tokens (id, token, client_id, user_id, reference_id, expires_at, created_at, scopes)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'read')`,
      `rt_${id}`,
      `rt_hash_${id}`,
      client,
      userId,
      id,
      iso,
      iso,
    );
    add(
      `INSERT INTO oauth_access_tokens (id, token, client_id, user_id, reference_id, refresh_id, expires_at, created_at, scopes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'read')`,
      `at_${id}`,
      `at_hash_${id}`,
      client,
      userId,
      id,
      `rt_${id}`,
      iso,
      iso,
    );
    add(
      `INSERT INTO oauth_consents (id, client_id, user_id, reference_id, scopes, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'read', ?, ?)`,
      `con_${id}`,
      client,
      userId,
      id,
      iso,
      iso,
    );
  };
  grant(`grt_purged_shared_${run}`, users.shared, purged, projects.purged, false);
  grant(`grt_kept_leaver_${run}`, users.leaver, kept, projects.kept, true);
  grant(`grt_kept_shared_${run}`, users.shared, kept, projects.kept, false);
  const invitation = (id: string, workspaceId: string, invitedBy: string) =>
    add(
      `INSERT INTO invitations (id, workspace_id, email, role, token_hash, invited_by, issued_at, expires_at)
       VALUES (?, ?, ?, 'member', ?, ?, ?, ?)`,
      id,
      workspaceId,
      `invitee@${id}.test`,
      `hash_${id}`,
      invitedBy,
      NOW,
      NOW + DAY_MS,
    );
  invitation(`inv_purged_${run}`, purged, users.leaver);
  invitation(`inv_kept_by_leaver_${run}`, kept, users.leaver);
  invitation(`inv_kept_${run}`, kept, users.outsider);
  await db.batch(s);
  return {
    purged,
    kept,
    users,
    projects,
    organization: `org_first_${run}`,
    grants: {
      purgedShared: `grt_purged_shared_${run}`,
      keptLeaver: `grt_kept_leaver_${run}`,
      keptShared: `grt_kept_shared_${run}`,
    },
    invitations: {
      purged: `inv_purged_${run}`,
      keptByLeaver: `inv_kept_by_leaver_${run}`,
    },
    providerTenant,
    sendingDomains,
    keptSendingDomain: `${projects.kept}.test`,
  };
}

describeWorkspacePurgeStore("D1", () => ({
  purgeStore: store,
  senderSetupStore: createD1SenderSetupStore(db),
  seed,
  rows: everyRow,
  async addMembership(workspaceId, userId) {
    await db
      .prepare(
        "INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, 'member', ?)",
      )
      .bind(workspaceId, userId, NOW)
      .run();
  },
  async addOrganizationAdmin(organizationId, userId) {
    await db
      .prepare(
        "INSERT INTO organization_admins (organization_id, user_id, created_at) VALUES (?, ?, ?)",
      )
      .bind(organizationId, userId, NOW)
      .run();
  },
  async setWorkspaceCreator(workspaceId, userId) {
    await db
      .prepare("UPDATE workspaces SET created_by = ? WHERE id = ?")
      .bind(userId, workspaceId)
      .run();
  },
}));

describe("D1 workspace purge store", () => {
  it("refuses with an error that says the purge has not started", async () => {
    const { kept } = await seed(NOW - 30 * DAY_MS);
    await expect(store.deleteWorkspace(kept)).rejects.toThrow("purge has not started");
  });

  // The contract checks the organization, its admins, and its link; these tables are cloud mode's.
  it("keeps the organization's allowance changes, billing records, and credits, and nulls the leaver's billing action", async () => {
    const { purged, users, organization } = await seed(NOW - 30 * DAY_MS);
    const organizationRows = async () => {
      const read = async (sql: string) => (await db.prepare(sql).bind(organization).all()).results;
      return {
        changes: await read(
          "SELECT * FROM organization_allowance_changes WHERE organization_id = ?",
        ),
        history: await read(
          "SELECT * FROM organization_billing_history WHERE organization_id = ? ORDER BY id",
        ),
        credits: await read("SELECT * FROM credit_grants WHERE organization_id = ?"),
        checkouts: await read("SELECT * FROM credit_checkouts WHERE organization_id = ?"),
      };
    };
    const before = await organizationRows();
    expect((await store.startPurge(purged, NOW, NOW)).outcome).toBe("started");
    await store.deleteWorkspace(purged);
    const after = await organizationRows();

    expect(before.changes).toHaveLength(1);
    expect(after.changes).toEqual(before.changes);
    // Its credits stay with it until they expire (ADR 0068, amendment of 2026-11-29).
    expect(before.credits).toHaveLength(1);
    expect(after.credits).toEqual(before.credits);
    expect(after.checkouts).toEqual(before.checkouts);
    // The leaver who took the billing action is deleted; the action stays, by no one.
    expect(before.history.some((h) => h.user_id === users.leaver)).toBe(true);
    expect(after.history).toEqual(
      before.history.map((h) => (h.user_id === users.leaver ? { ...h, user_id: null } : h)),
    );
  });
});

/** Columns that name a workspace, a project, or a user. */
const KEY_COLUMNS = new Set([
  "workspace_id",
  "project_id",
  "user_id",
  "created_by",
  "reference_id",
]);
const KEY_TABLES = new Set(["workspaces", "projects", "users"]);

describe("the control-plane schema walk (ADR 0064)", () => {
  it("finds no table naming a workspace, a project, or a user that the purge does not cover", async () => {
    const { results: tables } = await db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table'
         AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'`,
      )
      .all<{ name: string }>();
    const covered = new Set<string>([
      ...CONTROL_PLANE_PURGE.byGrant,
      ...CONTROL_PLANE_PURGE.byProject,
      ...CONTROL_PLANE_PURGE.byWorkspace,
      ...Object.keys(CONTROL_PLANE_PURGE.workspace),
      ...CONTROL_PLANE_PURGE.keptWithOrganization,
      ...CONTROL_PLANE_PURGE.withUser,
    ]);
    const keyed: string[] = [];
    for (const { name } of tables) {
      const { results: columns } = await db
        .prepare(`SELECT name FROM pragma_table_info(?)`)
        .bind(name)
        .all<{ name: string }>();
      const { results: references } = await db
        .prepare(`SELECT "table" FROM pragma_foreign_key_list(?)`)
        .bind(name)
        .all<{ table: string }>();
      if (
        KEY_TABLES.has(name) ||
        columns.some((c) => KEY_COLUMNS.has(c.name)) ||
        references.some((r) => KEY_TABLES.has(r.table))
      ) {
        keyed.push(name);
      }
    }
    expect(keyed.length).toBeGreaterThan(10);
    expect(keyed.filter((table) => !covered.has(table))).toEqual([]);
  });

  it("finds every user reference handled: by a cascade, or by userReferences", async () => {
    const { results: tables } = await db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table'
         AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'`,
      )
      .all<{ name: string }>();
    const withUser = new Set<string>(CONTROL_PLANE_PURGE.withUser);
    const { deleted, nulled, keepsUser } = CONTROL_PLANE_PURGE.userReferences;
    const handled = new Set(
      [deleted, nulled, keepsUser].flatMap((m) => Object.entries(m).map(([t, c]) => `${t}.${c}`)),
    );
    const unhandled: string[] = [];
    const withoutCascade: string[] = [];
    for (const { name } of tables) {
      const { results: references } = await db
        .prepare(`SELECT "table", "from", on_delete FROM pragma_foreign_key_list(?)`)
        .bind(name)
        .all<{ table: string; from: string; on_delete: string }>();
      if (withUser.has(name)) {
        // Each table that goes with the user reaches it through a cascade.
        const cascades = references.some(
          (r) => withUser.has(r.table) && r.on_delete.toUpperCase() === "CASCADE",
        );
        if (name !== "users" && !cascades) withoutCascade.push(name);
        continue;
      }
      const { results: columns } = await db
        .prepare(`SELECT name FROM pragma_table_info(?)`)
        .bind(name)
        .all<{ name: string }>();
      const userColumns = new Set([
        ...references.filter((r) => r.table === "users").map((r) => r.from),
        ...columns.map((c) => c.name).filter((c) => c === "user_id" || c === "created_by"),
      ]);
      for (const column of userColumns) {
        if (!handled.has(`${name}.${column}`)) unhandled.push(`${name}.${column}`);
      }
    }
    expect(handled.size).toBeGreaterThan(3);
    expect({ unhandled, withoutCascade }).toEqual({ unhandled: [], withoutCascade: [] });
  });
});
