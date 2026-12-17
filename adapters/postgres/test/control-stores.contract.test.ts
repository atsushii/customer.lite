// SPDX-License-Identifier: AGPL-3.0-only
import {
  describeApiKeyStore,
  describeControlStore,
  describeInstallationAdmins,
  describeInvitationStore,
  describeProvisioningStore,
  describeSenderSetupStore,
  describeTermsAcceptanceStore,
  describeWorkspaceChanges,
  describeWorkspaceMembers,
  describeWorkspaceProjects,
  describeWorkspacePurgeStore,
  describeWorkspaceStore,
} from "@customer-lite/testing-contracts";
import { CLOUD_MODE_PURGE_TABLES, CONTROL_PLANE_PURGE } from "@customer-lite/adapter-sql";
import {
  actorScopeForTest,
  scopeForTest,
  workspaceScopeForTest,
} from "@customer-lite/core/testing";
import { afterAll, expect, it } from "vitest";
import { migratePostgres, postgresControlMigrations, type PostgresSession } from "../src/index";
import { CLOUD_MODE_ONLY } from "./control-schema-parity";
import { controlStoreHarnesses } from "./control-store-fixtures";
import { APP_ROLE, openPgliteDatabase, singleSessionPool } from "./pglite";

// The control-plane store contracts on the PGlite tier (ADR 0079, decisions 14 and 26): the
// statements shared with D1, run in one SERIALIZABLE transaction per read and per write, as the
// app role.

const database = await openPgliteDatabase();
await database.asOwner(() =>
  migratePostgres(
    database.db,
    [{ schema: "control", migrations: postgresControlMigrations }],
    1,
    APP_ROLE,
  ),
);
const pool = singleSessionPool(database);
afterAll(() => database.close());

/** The fixtures' writes, on PGlite's one session, taking turns with the stores'. */
const fixtures: PostgresSession = {
  async query(text, params) {
    const session = await pool.connect();
    try {
      return await session.query(text, params);
    } finally {
      session.release();
    }
  },
};
const harnesses = controlStoreHarnesses(pool, fixtures);

describeControlStore("postgres (PGlite)", harnesses.control);
describeApiKeyStore("postgres (PGlite)", harnesses.apiKeys);
describeTermsAcceptanceStore("postgres (PGlite)", harnesses.terms);
describeWorkspaceStore("postgres (PGlite)", harnesses.workspaces);
describeWorkspaceMembers("postgres (PGlite)", harnesses.workspaces);
describeInstallationAdmins("postgres (PGlite)", harnesses.workspaces);
describeWorkspaceProjects("postgres (PGlite)", harnesses.workspaces);
describeInvitationStore("postgres (PGlite)", harnesses.invitations);
describeWorkspaceChanges("postgres (PGlite)", harnesses.changes);
describeSenderSetupStore("postgres (PGlite)", harnesses.senderSetup);
describeWorkspacePurgeStore("postgres (PGlite)", harnesses.purge);
describeProvisioningStore("postgres (PGlite)", harnesses.provisioning);

it("skips in the purge exactly the tables it writes that the control schema leaves out", async () => {
  const { userReferences } = CONTROL_PLANE_PURGE;
  const written = new Set<string>([
    ...CONTROL_PLANE_PURGE.byGrant,
    ...CONTROL_PLANE_PURGE.byProject,
    ...CONTROL_PLANE_PURGE.byWorkspace,
    ...Object.keys(CONTROL_PLANE_PURGE.workspace),
    ...Object.keys(userReferences.deleted),
    ...Object.keys(userReferences.nulled),
    ...Object.keys(userReferences.keepsUser),
    "users",
  ]);
  const { rows } = await fixtures.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'control'",
  );
  const present = new Set((rows as Array<{ table_name: string }>).map((r) => r.table_name));
  const absent = [...written].filter((table) => !present.has(table)).sort();
  expect([...CLOUD_MODE_PURGE_TABLES].sort()).toEqual(absent);
  expect(absent.every((table) => CLOUD_MODE_ONLY.tables.includes(table))).toBe(true);
});

it("records each key's workspace change with its detail as a JSON object, as D1 does", async () => {
  const h = harnesses.apiKeys();
  const admin = await h.seedUser();
  await h.workspaceStore.create(
    actorScopeForTest(admin),
    {
      id: "wsp_pg_detail",
      name: "Team",
      createdAt: 1,
      idempotencyKey: null,
      projectId: "prj_pg_detail",
      organization: { kind: "new", id: "org_pg_detail" },
    },
    3,
    [],
  );
  const scope = scopeForTest("wsp_pg_detail", "prj_pg_detail");
  const key = {
    id: "key_pg_detail",
    name: null,
    keyHash: "hash_pg_detail",
    prefix: "cl_sk_",
    last4: "wxyz",
    createdAt: 1,
    idempotencyKey: null,
  };
  await h.apiKeyStore.create(scope, admin, key, { id: "chg_pg_created", createdAt: 2 });
  await h.apiKeyStore.revoke(scope, admin, key.id, 3, { id: "chg_pg_revoked", createdAt: 3 });
  const { rows } = await fixtures.query(
    "SELECT id, kind, detail, by_id FROM control.workspace_changes WHERE workspace_id = $1 ORDER BY id",
    ["wsp_pg_detail"],
  );
  const detail = { apiKeyId: "key_pg_detail", prefix: "cl_sk_", last4: "wxyz" };
  expect(
    (rows as Array<{ id: string; kind: string; detail: string; by_id: string }>).map((row) => ({
      ...row,
      detail: JSON.parse(row.detail) as unknown,
    })),
  ).toEqual([
    { id: "chg_pg_created", kind: "api_key_created", detail, by_id: admin },
    { id: "chg_pg_revoked", kind: "api_key_revoked", detail, by_id: admin },
  ]);
});

it("reads a stored grant scope that is not an API scope as no scope, as D1 does", async () => {
  const h = harnesses.control();
  const userId = await h.seedUser();
  await h.seedWorkspace(userId, {
    id: "wsp_pg_scopes",
    name: "Team",
    createdAt: 1,
    idempotencyKey: null,
    projectId: "prj_pg_scopes",
    organization: { kind: "new", id: "org_pg_scopes" },
  });
  await fixtures.query(
    `INSERT INTO control.mcp_grants (id, user_id, client_id, workspace_id, project_id, api_scopes,
       created_at, expires_at) VALUES ('grt_pg_scopes', $1, 'https://client.test/c', 'wsp_pg_scopes',
       'prj_pg_scopes', 'read superuser  admin', 0, 1)`,
    [userId],
  );
  expect((await h.controlStore.findGrant("grt_pg_scopes"))?.apiScopes).toEqual(["read", "admin"]);
});

it("records each member and send-approval change with its detail as a JSON object, as D1 does", async () => {
  const h = harnesses.workspaces();
  const admin = await h.seedUser();
  const bob = await h.seedUser();
  await h.workspaceStore.create(
    actorScopeForTest(admin),
    {
      id: "wsp_pg_changes",
      name: "Team",
      createdAt: 1,
      idempotencyKey: null,
      projectId: "prj_pg_changes",
      organization: { kind: "new", id: "org_pg_changes" },
    },
    3,
    [],
  );
  const scope = workspaceScopeForTest("wsp_pg_changes", admin);
  const stamp = (n: number) => ({ id: `chg_pg_changes_${n}`, createdAt: n });
  await h.workspaceStore.setSendApprovalRequired(scope, true, stamp(1));
  await h.workspaceStore.setSendApprovalRequired(scope, false, stamp(2));
  await h.workspaceStore.addMember(
    scope,
    { email: `${bob}@example.test`, role: "member", createdAt: 3 },
    stamp(3),
  );
  await h.workspaceStore.setMemberRole(scope, bob, "admin", [], stamp(4));
  await h.workspaceStore.removeMember(scope, bob, [], stamp(5));
  const { rows } = await fixtures.query(
    "SELECT kind, detail, by_id FROM control.workspace_changes WHERE workspace_id = $1 ORDER BY created_at",
    ["wsp_pg_changes"],
  );
  expect(
    (rows as Array<{ kind: string; detail: string; by_id: string }>).map((row) => ({
      ...row,
      detail: JSON.parse(row.detail) as unknown,
    })),
  ).toEqual([
    { kind: "send_approval_setting_changed", detail: { required: true }, by_id: admin },
    { kind: "send_approval_setting_changed", detail: { required: false }, by_id: admin },
    { kind: "member_added", detail: { userId: bob, role: "member" }, by_id: admin },
    { kind: "member_role_changed", detail: { userId: bob, role: "admin" }, by_id: admin },
    { kind: "member_removed", detail: { userId: bob }, by_id: admin },
  ]);
});
