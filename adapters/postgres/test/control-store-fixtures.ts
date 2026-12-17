// SPDX-License-Identifier: AGPL-3.0-only
import { SENDING_DOMAIN_STATUSES, type SendingDomainStatus } from "@customer-lite/core";
import { actorScopeForTest } from "@customer-lite/core/testing";
import type {
  ApiKeyStoreHarness,
  ControlPlaneRows,
  ControlStoreHarness,
  InvitationStoreHarness,
  ProvisioningStoreHarness,
  StoredJob,
  PurgeFixture,
  SenderSetupStoreHarness,
  TermsAcceptanceStoreHarness,
  WorkspaceChangesHarness,
  WorkspacePurgeStoreHarness,
  WorkspaceStoreHarness,
} from "@customer-lite/testing-contracts";
import { expect } from "vitest";
import {
  createPostgresApiKeyStore,
  createPostgresControlStore,
  createPostgresInvitationStore,
  createPostgresProvisioningStore,
  createPostgresSenderSetupStore,
  createPostgresTermsAcceptanceStore,
  createPostgresWorkspaceChangeStore,
  createPostgresWorkspacePurgeStore,
  createPostgresWorkspaceStore,
  type PostgresPool,
  type PostgresSession,
} from "../src/index";

// The harnesses of the control-plane suites on Postgres (ADR 0079, decision 14): every store under
// test is the real Postgres store, and `fixtures`, a session outside the stores, writes only the
// rows no store under test writes, as SQL or another store would.

async function addMember(db: PostgresSession, workspaceId: string, userId: string, role: string) {
  await db.query(
    "INSERT INTO control.memberships (workspace_id, user_id, role, created_at) VALUES ($1, $2, $3, 1)",
    [workspaceId, userId, role],
  );
}

let users = 0;

/** Inserts a user, as Better Auth's sign-in does on Postgres, and returns its ID. */
async function seedUser(db: PostgresSession, email?: string, verified = true): Promise<string> {
  const id = `usr_pg_${Date.now().toString(36)}_${++users}`;
  await db.query(
    "INSERT INTO control.users (id, name, email, email_verified) VALUES ($1, '', $2, $3)",
    [id, email ?? `${id}@example.test`, verified],
  );
  return id;
}

/** Runs `text`, which must change exactly one row, as the D1 harness's store calls check. */
async function changeOne(db: PostgresSession, text: string, params: unknown[]) {
  const { rowCount } = await db.query(text, params);
  if (rowCount !== 1) throw new Error(`the fixture changed ${rowCount} rows: ${text}`);
}

async function unverifyUser(db: PostgresSession, userId: string) {
  await changeOne(db, "UPDATE control.users SET email_verified = false WHERE id = $1", [userId]);
}

let runs = 0;
const unique = () => `${Date.now().toString(36)}${(++runs).toString(36)}`;

/** Every row of the `control` schema, by table. */
async function everyRow(db: PostgresSession): Promise<ControlPlaneRows> {
  const { rows: tables } = await db.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'control' AND table_type = 'BASE TABLE' ORDER BY table_name`,
  );
  const rows: ControlPlaneRows = {};
  for (const { table_name: name } of tables as Array<{ table_name: string }>) {
    rows[name] = (await db.query(`SELECT * FROM control."${name}"`)).rows as Record<
      string,
      unknown
    >[];
  }
  return rows;
}

/**
 * The purge contract's `PurgeFixture`, with a row in every table the Postgres purge covers: D1's
 * fixture without the tables only cloud mode uses, which the `control` schema leaves out.
 */
async function seedPurgeFixture(db: PostgresSession, closedAt: number): Promise<PurgeFixture> {
  const run = unique();
  const NOW = Date.UTC(2026, 10, 20);
  const DAY_MS = 24 * 60 * 60 * 1000;
  const purged = `wsp_purged_${run}`;
  const kept = `wsp_kept_${run}`;
  const users = {
    leaver: `usr_leaver_${run}`,
    shared: `usr_shared_${run}`,
    outsider: `usr_outsider_${run}`,
  };
  const projects = { purged: `prj_purged_${run}`, kept: `prj_kept_${run}` };
  const at = new Date(NOW);
  const add = (text: string, ...values: unknown[]) => db.query(text, values);
  for (const id of Object.values(users)) {
    await add(
      "INSERT INTO control.users (id, name, email, email_verified) VALUES ($1, '', $2, true)",
      id,
      `${id}@example.test`,
    );
    await add(
      `INSERT INTO control.sessions (id, expires_at, token, updated_at, user_id)
       VALUES ($1, $2, $3, $2, $4)`,
      `ses_${id}`,
      at,
      `tok_${id}`,
      id,
    );
    await add(
      `INSERT INTO control.accounts (id, account_id, provider_id, user_id, updated_at)
       VALUES ($1, $2, 'email-otp', $2, $3)`,
      `acc_${id}`,
      id,
      at,
    );
    await add(
      `INSERT INTO control.terms_acceptances (user_id, version, accepted_at, sign_in_method)
       VALUES ($1, '2026-11-01', $2, 'email_code')`,
      id,
      NOW,
    );
    await add(
      "INSERT INTO control.oauth_clients (id, client_id, redirect_uris, user_id) VALUES ($1, $2, '[]', $3)",
      `cli_${id}`,
      `https://client-${id}.test/oauth/metadata.json`,
      id,
    );
  }
  const providerTenant = `tenant_${run}`;
  const client = `https://client-${run}.test/oauth/metadata.json`;
  await add(
    "INSERT INTO control.oauth_clients (id, client_id, redirect_uris) VALUES ($1, $2, '[]')",
    `cli_${run}`,
    client,
  );
  const workspace = async (id: string, creator: string, project: string) => {
    await add(
      `INSERT INTO control.workspaces (id, created_at, name, created_by, provider_tenant, closed_at)
       VALUES ($1, $2, 'Acme', $3, $4, $5)`,
      id,
      NOW,
      creator,
      id === purged ? providerTenant : null,
      id === purged ? closedAt : null,
    );
    await add(
      "INSERT INTO control.projects (id, workspace_id, created_at) VALUES ($1, $2, $3)",
      project,
      id,
      NOW,
    );
    await add(
      `INSERT INTO control.sending_domains (id, workspace_id, domain, status, managed_by, created_at, updated_at)
       VALUES ($1, $2, $3, 'verified', 'operator', $4, $4)`,
      `sdm_${project}`,
      id,
      `${project}.test`,
      NOW,
    );
    // A job of the workspace and of its domain, and an alert occurrence (ADR 0039).
    await add(
      `INSERT INTO control.provisioning_jobs (id, workspace_id, domain_id, kind, next_at)
       VALUES ($1, $2, NULL, 'replicate', $3), ($4, $2, $5, 'check_integrity', $3)`,
      `pjb_r_${project}`,
      id,
      NOW,
      `pjb_d_${project}`,
      `sdm_${project}`,
    );
    await add(
      `INSERT INTO control.provisioning_alerts (workspace_id, domain_id, condition, occurred_at)
       VALUES ($1, $2, 'provisioning:check_integrity:failed', $3)`,
      id,
      `sdm_${project}`,
      NOW,
    );
    await add(
      `INSERT INTO control.workspace_changes (workspace_id, project_id, id, created_at, kind, detail, by_kind, by_id)
       VALUES ($1, $2, $3, $4, 'api_key_created', '{}', 'user', $5)`,
      id,
      project,
      `chg_${project}`,
      NOW,
      creator,
    );
    // Each workspace's own organization, as workspace creation makes it, with its creator as
    // admin. Its ID names neither the workspace nor the project.
    const organization = `org_${id === purged ? "first" : "second"}_${run}`;
    await add(
      "INSERT INTO control.organizations (id, created_at) VALUES ($1, $2)",
      organization,
      NOW,
    );
    await add(
      "INSERT INTO control.organization_workspaces (workspace_id, organization_id) VALUES ($1, $2)",
      id,
      organization,
    );
    await add(
      "INSERT INTO control.organization_admins (organization_id, user_id, created_at) VALUES ($1, $2, $3)",
      organization,
      creator === users.leaver ? users.shared : creator,
      NOW,
    );
  };
  await workspace(purged, users.leaver, projects.purged);
  await workspace(kept, users.outsider, projects.kept);
  // The purged workspace's other domains, as the runner writes them, one in each other status.
  const sendingDomains = { verified: `${projects.purged}.test` } as Record<
    SendingDomainStatus,
    string
  >;
  for (const status of SENDING_DOMAIN_STATUSES.filter((s) => s !== "verified")) {
    sendingDomains[status] = `${status.replaceAll("_", "-")}.${run}.test`;
    await add(
      `INSERT INTO control.sending_domains
         (workspace_id, domain, status, managed_by, ownership_token, mail_from_domain, removal_reason)
       VALUES ($1, $2, $3, 'runtime', 'token', 'bounce.' || $2, $4)`,
      purged,
      sendingDomains[status],
      status,
      status === "removing" ? "removed" : null,
    );
  }
  for (const [workspaceId, userId] of [
    [purged, users.leaver],
    [purged, users.shared],
    [kept, users.shared],
    [kept, users.outsider],
  ] as const) {
    await add(
      "INSERT INTO control.memberships (workspace_id, user_id, role, created_at) VALUES ($1, $2, 'admin', $3)",
      workspaceId,
      userId,
      NOW,
    );
  }
  for (const [id, project, createdBy] of [
    [`key_purged_${run}`, projects.purged, users.leaver],
    [`key_kept_by_leaver_${run}`, projects.kept, users.leaver],
    [`key_kept_${run}`, projects.kept, users.outsider],
  ] as const) {
    await add(
      `INSERT INTO control.api_keys (id, key_hash, project_id, prefix, last4, created_by, created_at)
       VALUES ($1, $2, $3, 'cl_sk_', 'abcd', $4, $5)`,
      id,
      `hash_${id}`,
      project,
      createdBy,
      NOW,
    );
  }
  const grants = {
    purgedShared: `grt_purged_shared_${run}`,
    keptLeaver: `grt_kept_leaver_${run}`,
    keptShared: `grt_kept_shared_${run}`,
  };
  for (const [id, userId, workspaceId, project, ended] of [
    [grants.purgedShared, users.shared, purged, projects.purged, false],
    [grants.keptLeaver, users.leaver, kept, projects.kept, true],
    [grants.keptShared, users.shared, kept, projects.kept, false],
  ] as const) {
    await add(
      `INSERT INTO control.mcp_grants (id, user_id, client_id, workspace_id, project_id, api_scopes,
         created_at, expires_at, revoked_at)
       VALUES ($1, $2, $3, $4, $5, 'read', $6, $7, $8)`,
      id,
      userId,
      client,
      workspaceId,
      project,
      NOW,
      NOW + DAY_MS,
      ended ? NOW : null,
    );
    await add(
      `INSERT INTO control.oauth_refresh_tokens (id, token, client_id, user_id, reference_id, expires_at, created_at, scopes)
       VALUES ($1, $2, $3, $4, $5, $6, $6, '["read"]')`,
      `rt_${id}`,
      `rt_hash_${id}`,
      client,
      userId,
      id,
      at,
    );
    await add(
      `INSERT INTO control.oauth_access_tokens (id, token, client_id, user_id, reference_id, refresh_id, expires_at, created_at, scopes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7, '["read"]')`,
      `at_${id}`,
      `at_hash_${id}`,
      client,
      userId,
      id,
      `rt_${id}`,
      at,
    );
    await add(
      `INSERT INTO control.oauth_consents (id, client_id, user_id, reference_id, scopes, created_at, updated_at)
       VALUES ($1, $2, $3, $4, '["read"]', $5, $5)`,
      `con_${id}`,
      client,
      userId,
      id,
      at,
    );
  }
  const invitations = {
    purged: `inv_purged_${run}`,
    keptByLeaver: `inv_kept_by_leaver_${run}`,
  };
  for (const [id, workspaceId, invitedBy] of [
    [invitations.purged, purged, users.leaver],
    [invitations.keptByLeaver, kept, users.leaver],
    [`inv_kept_${run}`, kept, users.outsider],
  ] as const) {
    await add(
      `INSERT INTO control.invitations (id, workspace_id, email, role, token_hash, invited_by, issued_at, expires_at)
       VALUES ($1, $2, $3, 'member', $4, $5, $6, $7)`,
      id,
      workspaceId,
      `invitee@${id}.test`,
      `hash_${id}`,
      invitedBy,
      NOW,
      NOW + DAY_MS,
    );
  }
  return {
    purged,
    kept,
    users,
    projects,
    organization: `org_first_${run}`,
    grants,
    invitations,
    providerTenant,
    sendingDomains,
    keptSendingDomain: `${projects.kept}.test`,
  };
}

/**
 * The suites' harnesses on `pool`, the stores' sessions, with `fixtures`, a session of the same
 * database outside the stores, for the rows the stores under test do not write.
 */
export function controlStoreHarnesses(pool: PostgresPool, fixtures: PostgresSession) {
  const workspaces = createPostgresWorkspaceStore(pool);
  const senderSetup = createPostgresSenderSetupStore(pool);
  const purge = createPostgresWorkspacePurgeStore(pool);
  return {
    control: (): ControlStoreHarness => ({
      controlStore: createPostgresControlStore(pool),
      apiKeyStore: createPostgresApiKeyStore(pool),
      seedUser: (email) => seedUser(fixtures, email),
      unverifyUser: (userId) => unverifyUser(fixtures, userId),
      async seedWorkspace(creatorId, workspace) {
        const created = await workspaces.create(actorScopeForTest(creatorId), workspace, 3, []);
        if (created.status !== "created") throw new Error(`the seed answered ${created.status}`);
      },
      addMember: (workspaceId, userId, role) => addMember(fixtures, workspaceId, userId, role),
      async requireSendApproval(workspaceId) {
        await changeOne(
          fixtures,
          "UPDATE control.workspaces SET send_approval_required = 1 WHERE id = $1",
          [workspaceId],
        );
      },
      async addOrganizationAdmin(organizationId, userId) {
        await fixtures.query(
          "INSERT INTO control.organization_admins (organization_id, user_id, created_at) VALUES ($1, $2, 1)",
          [organizationId, userId],
        );
      },
      async closeWorkspace(workspaceId, at) {
        expect(await senderSetup.closeWorkspace(workspaceId, at)).not.toBeNull();
      },
      async reopenWorkspace(workspaceId) {
        expect(await senderSetup.reopenWorkspace(workspaceId)).toBe("reopened");
      },
      async startPurge(workspaceId) {
        const at = Date.now();
        expect((await purge.startPurge(workspaceId, at, at)).outcome).toBe("started");
      },
    }),
    apiKeys: (): ApiKeyStoreHarness => ({
      apiKeyStore: createPostgresApiKeyStore(pool),
      workspaceStore: workspaces,
      controlStore: createPostgresControlStore(pool),
      seedUser: (email) => seedUser(fixtures, email),
    }),
    workspaces: (): WorkspaceStoreHarness => ({
      workspaceStore: workspaces,
      controlStore: createPostgresControlStore(pool),
      senderSetupStore: senderSetup,
      seedUser: (email) => seedUser(fixtures, email),
      unverifyUser: (userId) => unverifyUser(fixtures, userId),
      async seedWorkspaceWithoutProject(creatorId, { id, name, createdAt, idempotencyKey }) {
        await fixtures.query(
          `INSERT INTO control.workspaces (id, name, created_by, create_idempotency_key, created_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [id, name, creatorId, idempotencyKey, createdAt],
        );
        await addMember(fixtures, id, creatorId, "admin");
      },
    }),
    invitations: (): InvitationStoreHarness => ({
      invitationStore: createPostgresInvitationStore(pool),
      workspaceStore: workspaces,
      workspaceChanges: createPostgresWorkspaceChangeStore(pool),
      seedUser: (email, verified) => seedUser(fixtures, email, verified),
      async closeWorkspace(workspaceId) {
        expect(await senderSetup.closeWorkspace(workspaceId, 1)).not.toBeNull();
      },
      seedMembership: (workspaceId, userId, role) => addMember(fixtures, workspaceId, userId, role),
    }),
    changes: (): WorkspaceChangesHarness => ({
      apiKeyStore: createPostgresApiKeyStore(pool),
      workspaceStore: workspaces,
      workspaceChanges: createPostgresWorkspaceChangeStore(pool),
      seedUser: (email) => seedUser(fixtures, email),
      async seedProject(workspaceId) {
        const id = `prj_pg_${Date.now().toString(36)}_${++users}`;
        await fixtures.query(
          "INSERT INTO control.projects (id, workspace_id, created_at) VALUES ($1, $2, 0)",
          [id, workspaceId],
        );
        return id;
      },
    }),
    senderSetup: (): SenderSetupStoreHarness => ({
      store: senderSetup,
      async seedWorkspace(projectIds) {
        const workspaceId = `wsp_pg_${unique()}`;
        await fixtures.query("INSERT INTO control.workspaces (id, created_at) VALUES ($1, 0)", [
          workspaceId,
        ]);
        for (const projectId of projectIds) {
          await fixtures.query(
            "INSERT INTO control.projects (id, workspace_id, created_at) VALUES ($1, $2, 0)",
            [projectId, workspaceId],
          );
        }
        return workspaceId;
      },
      async startPurge(workspaceId, at) {
        await changeOne(
          fixtures,
          "UPDATE control.workspaces SET purge_started_at = $1 WHERE id = $2",
          [at, workspaceId],
        );
      },
      async seedRuntimeDomain(workspaceId, domain, status) {
        await fixtures.query(
          `INSERT INTO control.sending_domains
             (workspace_id, domain, status, managed_by, ownership_token, mail_from_domain,
              removal_reason, created_at, updated_at)
           VALUES ($1, $2, $3, 'runtime', $4, $5, $6, 0, 0)`,
          [
            workspaceId,
            domain,
            status,
            `token_${unique()}`,
            `bounce.${domain}`,
            status === "removing" ? "removed" : null,
          ],
        );
      },
    }),
    purge: (): WorkspacePurgeStoreHarness => ({
      purgeStore: purge,
      senderSetupStore: senderSetup,
      seed: (closedAt) => seedPurgeFixture(fixtures, closedAt),
      rows: () => everyRow(fixtures),
      addMembership: (workspaceId, userId) => addMember(fixtures, workspaceId, userId, "member"),
      async addOrganizationAdmin(organizationId, userId) {
        await fixtures.query(
          "INSERT INTO control.organization_admins (organization_id, user_id, created_at) VALUES ($1, $2, 1)",
          [organizationId, userId],
        );
      },
      async setWorkspaceCreator(workspaceId, userId) {
        await fixtures.query("UPDATE control.workspaces SET created_by = $1 WHERE id = $2", [
          userId,
          workspaceId,
        ]);
      },
    }),
    provisioning: (): ProvisioningStoreHarness => ({
      store: createPostgresProvisioningStore(pool),
      async seedWorkspace({ region, providerTenant, closed }) {
        const id = `wsp_pg_${unique()}`;
        await fixtures.query(
          `INSERT INTO control.workspaces (id, created_at, provider_region, provider_tenant, closed_at)
           VALUES ($1, 0, $2, $3, $4)`,
          [id, region, providerTenant ?? null, closed === true ? 1 : null],
        );
        return id;
      },
      async seedDomain(workspaceId, row) {
        const id = `sdm_pg_${unique()}`;
        const runtime = (row.managedBy ?? "runtime") === "runtime";
        await fixtures.query(
          `INSERT INTO control.sending_domains
             (id, workspace_id, domain, status, managed_by, ownership_token, mail_from_domain,
              removal_reason, identity_created_at, expires_at, last_checked_at, record_states)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            id,
            workspaceId,
            row.domain,
            row.status,
            runtime ? "runtime" : "operator",
            runtime ? `token_${unique()}` : null,
            runtime ? `bounce.${row.domain}` : null,
            row.removalReason ?? (row.status === "removing" ? "removed" : null),
            row.identityCreatedAt ?? null,
            row.expiresAt ?? null,
            row.lastCheckedAt ?? null,
            row.recordStates === undefined ? null : JSON.stringify(row.recordStates),
          ],
        );
        return id;
      },
      async seedJob(workspaceId, job) {
        const id = `pjb_pg_${unique()}`;
        await fixtures.query(
          `INSERT INTO control.provisioning_jobs
             (id, workspace_id, domain_id, kind, step, version, attempts, next_at, lease_owner,
              lease_expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            id,
            workspaceId,
            job.domainId ?? null,
            job.kind,
            job.step ?? null,
            job.version ?? null,
            job.attempts ?? 0,
            job.nextAt,
            job.leaseOwner ?? null,
            job.leaseExpiresAt ?? null,
          ],
        );
        return id;
      },
      async jobsOf(workspaceId) {
        const { rows } = await fixtures.query(
          `SELECT id, kind, domain_id AS "domainId", step, version, next_at AS "nextAt", attempts,
                  first_attempted_at AS "firstAttemptedAt", lease_owner AS "leaseOwner",
                  provider_reason AS "providerReason", wait_until AS "waitUntil"
           FROM control.provisioning_jobs WHERE workspace_id = $1 ORDER BY next_at, id`,
          [workspaceId],
        );
        return rows as StoredJob[];
      },
      async workspaceOf(workspaceId) {
        const { rows } = await fixtures.query(
          `SELECT sender_version AS "senderVersion",
                  replicated_sender_version AS "replicatedSenderVersion",
                  provider_tenant AS "providerTenant"
           FROM control.workspaces WHERE id = $1`,
          [workspaceId],
        );
        const [row] = rows as {
          senderVersion: number;
          replicatedSenderVersion: number;
          providerTenant: string | null;
        }[];
        if (row === undefined) throw new Error("no such workspace");
        return row;
      },
      async alertsOf(workspaceId) {
        const { rows } = await fixtures.query(
          `SELECT id, condition, raised_at AS "raisedAt" FROM control.provisioning_alerts
           WHERE workspace_id = $1 ORDER BY id`,
          [workspaceId],
        );
        return rows as { id: number; condition: string; raisedAt: number | null }[];
      },
      async seedAlert(workspaceId, condition, occurredAt) {
        const { rows } = await fixtures.query(
          `INSERT INTO control.provisioning_alerts (workspace_id, condition, occurred_at, provider)
           VALUES ($1, $2, $3, 'fake') RETURNING id`,
          [workspaceId, condition, occurredAt],
        );
        const [row] = rows as { id: number }[];
        if (row === undefined) throw new Error("no alert written");
        return row.id;
      },
    }),
    terms: (): TermsAcceptanceStoreHarness => ({
      acceptances: createPostgresTermsAcceptanceStore(pool),
      seedUser: () => seedUser(fixtures),
    }),
  };
}
