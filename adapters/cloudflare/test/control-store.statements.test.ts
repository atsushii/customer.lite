// SPDX-License-Identifier: AGPL-3.0-only
import { actorScopeForTest } from "@customer-lite/core/testing";
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { createD1ControlStore, createD1NoWorkspaceMailStore } from "../src/index";
import { CONTROL_STORE_STATEMENTS } from "./control-store.statements";
import { normalizeCalls, recordStatements, type SentCall } from "./statement-recorder";

// The SQL the D1 ControlStore sends, against the baseline recorded from the store before it moved
// to statements shared with Postgres (ADR 0079, decision 14): unchanged apart from formatting. The
// no-workspace mail's calls, recorded as the ControlStore's, are now NoWorkspaceMailStore's. D1
// runs a statement sent alone, by `all`, `first`, `run`, or as a batch of one, as one implicit
// transaction, so calls compare as batches of several statements or single statements.

const sent = (calls: readonly SentCall[]) =>
  normalizeCalls(calls).map(({ call, statements }) => ({
    call: call === "batch" && statements.length > 1 ? "batch" : "single",
    statements,
  }));
const sql = (query: string) => env.CONTROL_DB.prepare(query);

/** What the store answered when the baseline was recorded, in the order of the calls below. */
const OUTCOMES = [
  {
    keyId: "key_crec",
    project: { projectId: "prj_crec", workspaceId: "wsp_crec" },
    lastUsedAt: null,
  },
  null,
  null,
  { projectId: "prj_crec", workspaceId: "wsp_crec" },
  { projectId: "prj_crec_closed", workspaceId: "wsp_crec_closed" },
  { projectId: "prj_crec", workspaceId: "wsp_crec" },
  null,
  ["usr_crec_admin@example.test"],
  ["usr_crec_admin@example.test"],
  [{ id: "usr_crec_admin", email: "usr_crec_admin@example.test" }],
  true,
  { id: "usr_crec_member", email: "usr_crec_member@example.test", emailVerified: true },
  null,
  "member",
  true,
  false,
  [
    {
      id: "org_crec",
      name: "Org",
      createdAt: 1,
      workspaces: [
        { id: "wsp_crec", name: "Open", closed: false },
        { id: "wsp_crec_closed", name: "Closed", closed: true },
      ],
    },
  ],
  { project: { projectId: "prj_crec", workspaceId: "wsp_crec" }, role: "member" },
  null,
  {
    id: "grt_crec_0",
    userId: "usr_crec_admin",
    clientId: "https://client.test/oauth/metadata.json",
    workspaceId: "wsp_crec",
    projectId: "prj_crec",
    apiScopes: ["read", "write"],
    createdAt: 1000,
    expiresAt: 9000,
    revokedAt: null,
    lastUsedAt: null,
  },
  [
    {
      id: "grt_crec_0",
      userId: "usr_crec_admin",
      clientId: "https://client.test/oauth/metadata.json",
      workspaceId: "wsp_crec",
      projectId: "prj_crec",
      apiScopes: ["read", "write"],
      createdAt: 1000,
      expiresAt: 9000,
      revokedAt: null,
      lastUsedAt: null,
    },
  ],
  [],
  [
    {
      id: "grt_crec_0",
      userId: "usr_crec_admin",
      clientId: "https://client.test/oauth/metadata.json",
      workspaceId: "wsp_crec",
      projectId: "prj_crec",
      apiScopes: ["read", "write"],
      createdAt: 1000,
      expiresAt: 9000,
      revokedAt: null,
      lastUsedAt: null,
      workspaceName: "Open",
    },
  ],
  null,
  null,
  null,
  null,
  "closed",
  "org_crec",
  6,
  null,
];

it("sends the SQL of its baseline, apart from formatting", async () => {
  await env.CONTROL_DB.batch([
    ...[
      ["usr_crec_admin", 1],
      ["usr_crec_member", 1],
      ["usr_crec_unverified", 0],
    ].map(([id, verified]) =>
      sql(
        `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
         VALUES (?, '', ?, ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
      ).bind(id, `${id}@example.test`, verified),
    ),
    sql("INSERT INTO organizations (id, created_at, name) VALUES ('org_crec', 1, 'Org')"),
    sql(`INSERT INTO workspaces (id, created_at, name, send_approval_required)
         VALUES ('wsp_crec', 1, 'Open', 1), ('wsp_crec_closed', 2, 'Closed', 0)`),
    sql("UPDATE workspaces SET closed_at = 5 WHERE id = 'wsp_crec_closed'"),
    sql(`INSERT INTO organization_workspaces (organization_id, workspace_id)
         VALUES ('org_crec', 'wsp_crec'), ('org_crec', 'wsp_crec_closed')`),
    sql(`INSERT INTO organization_admins (organization_id, user_id, created_at)
         VALUES ('org_crec', 'usr_crec_admin', 1), ('org_crec', 'usr_crec_unverified', 2)`),
    sql(`INSERT INTO projects (id, workspace_id, created_at)
         VALUES ('prj_crec', 'wsp_crec', 1), ('prj_crec_closed', 'wsp_crec_closed', 2)`),
    sql(`INSERT INTO memberships (workspace_id, user_id, role, created_at)
         VALUES ('wsp_crec', 'usr_crec_admin', 'admin', 1), ('wsp_crec', 'usr_crec_member', 'member', 2),
                ('wsp_crec', 'usr_crec_unverified', 'admin', 3)`),
    sql(`INSERT INTO api_keys (id, key_hash, project_id, prefix, last4, created_by, created_at)
         VALUES ('key_crec', 'hash_crec', 'prj_crec', 'cl_sk_', 'crec', 'usr_crec_admin', 1)`),
  ]);
  const { db, calls } = recordStatements(env.CONTROL_DB);
  const store = createD1ControlStore(db);
  const noWorkspaceMail = createD1NoWorkspaceMailStore(db);
  const grant = (id: string) => ({
    id,
    userId: "usr_crec_admin",
    clientId: "https://client.test/oauth/metadata.json",
    workspaceId: "wsp_crec",
    projectId: "prj_crec",
    apiScopes: ["read" as const, "write" as const],
    createdAt: 1_000,
    expiresAt: 9_000,
    revokedAt: null,
    lastUsedAt: null,
  });
  const manyIds = Array.from({ length: 101 }, (_, i) => `grt_crec_${i}`);

  const outcomes = [
    await store.findApiKey("hash_crec"),
    await store.findApiKey("hash_none"),
    await store.recordApiKeyUse({
      projectId: "prj_crec",
      keyId: "key_crec",
      at: 2_000,
      unlessUsedAfter: 1_000,
    }),
    await store.findProject("prj_crec"),
    await store.findProject("prj_crec_closed"),
    await store.findOpenProject("prj_crec"),
    await store.findOpenProject("prj_crec_closed"),
    await store.adminAddressesOf("wsp_crec"),
    await store.organizationAdminAddressesOf("org_crec"),
    await store.approversOf("wsp_crec"),
    await store.sendApprovalRequired("wsp_crec"),
    await store.findUser("usr_crec_member"),
    await store.findUser("usr_none"),
    await store.findMembershipRole("wsp_crec", "usr_crec_member"),
    await store.isOrganizationAdmin("org_crec", "usr_crec_admin"),
    await store.isOrganizationAdmin("org_crec", "usr_crec_member"),
    await store.adminOrganizationsOf("usr_crec_admin"),
    await store.findProjectRole("prj_crec", "usr_crec_member"),
    await store.insertGrant(grant("grt_crec_0")),
    await store.findGrant("grt_crec_0"),
    await store.findGrants(manyIds),
    await store.findGrants([]),
    await store.listMemberGrants(actorScopeForTest("usr_crec_admin"), 2_000),
    await store.recordGrantUse("grt_crec_0", 3_000, 2_500),
    await store.endGrant("grt_crec_0", 4_000),
    await noWorkspaceMail.organizationWithNoOpenWorkspace("wsp_crec"),
    await noWorkspaceMail.claimNoWorkspaceMail("org_crec"),
    await sql("UPDATE workspaces SET closed_at = 6 WHERE id = 'wsp_crec'")
      .run()
      .then(() => "closed"),
    await noWorkspaceMail.organizationWithNoOpenWorkspace("wsp_crec"),
    await noWorkspaceMail.claimNoWorkspaceMail("org_crec"),
    await noWorkspaceMail.releaseNoWorkspaceMail("org_crec", 6),
  ];
  // As JSON, so a write that answers nothing reads as null.
  expect(JSON.parse(JSON.stringify(outcomes))).toEqual(OUTCOMES);
  expect(sent(calls)).toEqual(sent(CONTROL_STORE_STATEMENTS));
});
