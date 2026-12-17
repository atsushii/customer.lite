// SPDX-License-Identifier: AGPL-3.0-only
import {
  actorScopeForTest,
  organizationScopeForTest,
  workspaceScopeForTest,
} from "@customer-lite/core/testing";
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { createD1WorkspaceStore } from "../src/index";
import { WORKSPACE_STORE_STATEMENTS } from "./workspace-store.statements";
import { normalizeCalls, recordStatements, type SentCall } from "./statement-recorder";

// The SQL the D1 WorkspaceStore sends, against the baseline recorded from the store before it
// moved to statements shared with Postgres (ADR 0079, decision 14): unchanged apart from
// formatting. D1 runs a statement sent alone, by `all`, `first`, `run`, or as a batch of one, as
// one implicit transaction, so calls compare as batches of several statements or single statements.

const sent = (calls: readonly SentCall[]) =>
  normalizeCalls(calls).map(({ call, statements }) => ({
    call: call === "batch" && statements.length > 1 ? "batch" : "single",
    statements,
  }));
const sql = (query: string) => env.CONTROL_DB.prepare(query);

/** What the store answered when the baseline was recorded, in the order of the calls below. */
const OUTCOMES = [
  {
    status: "created",
    workspace: {
      id: "wsp_wrec_ann",
      name: "ann",
      role: "admin",
      createdAt: 10,
      sendApprovalRequired: false,
    },
    project: { id: "prj_wrec_ann", createdAt: 10 },
    organizationId: "org_wrec_ann",
  },
  {
    status: "duplicate",
    workspace: { id: "wsp_wrec_ann", name: "ann", createdAt: 10, sendApprovalRequired: false },
    callerRole: "admin",
    project: { id: "prj_wrec_ann", createdAt: 10 },
    organizationId: "org_wrec_ann",
  },
  {
    status: "created",
    workspace: {
      id: "wsp_wrec_ann_two",
      name: "ann_two",
      role: "admin",
      createdAt: 10,
      sendApprovalRequired: false,
    },
    project: { id: "prj_wrec_ann_two", createdAt: 10 },
    organizationId: "org_wrec_ann",
  },
  { status: "organization_not_found" },
  { status: "limit_reached" },
  "invited",
  [
    { id: "wsp_wrec_ann", name: "ann", createdAt: 10, sendApprovalRequired: false, role: "admin" },
    {
      id: "wsp_wrec_ann_two",
      name: "ann_two",
      createdAt: 10,
      sendApprovalRequired: false,
      role: "admin",
    },
  ],
  { id: "wsp_wrec_ann", name: "ann", createdAt: 10, sendApprovalRequired: false },
  null,
  {
    status: "updated",
    workspace: { id: "wsp_wrec_ann", name: "ann", createdAt: 10, sendApprovalRequired: true },
  },
  {
    status: "updated",
    workspace: { id: "wsp_wrec_ann", name: "ann", createdAt: 10, sendApprovalRequired: true },
  },
  { status: "actor_not_admin" },
  {
    status: "member",
    member: {
      userId: "usr_wrec_bob",
      email: "usr_wrec_bob@example.test",
      role: "member",
      createdAt: 20,
    },
  },
  {
    status: "member",
    member: {
      userId: "usr_wrec_bob",
      email: "usr_wrec_bob@example.test",
      role: "member",
      createdAt: 20,
    },
  },
  { status: "user_not_found" },
  { status: "actor_not_admin" },
  {
    status: "member",
    member: {
      userId: "usr_wrec_carl",
      email: "usr_wrec_carl@example.test",
      role: "member",
      createdAt: 24,
    },
  },
  [
    { userId: "usr_wrec_ann", email: "usr_wrec_ann@example.test", role: "admin", createdAt: 10 },
    { userId: "usr_wrec_root", email: "usr_wrec_root@example.test", role: "admin", createdAt: 10 },
    { userId: "usr_wrec_bob", email: "usr_wrec_bob@example.test", role: "member", createdAt: 20 },
    { userId: "usr_wrec_carl", email: "usr_wrec_carl@example.test", role: "member", createdAt: 24 },
  ],
  { status: "installation_admin" },
  { status: "not_found" },
  { status: "actor_not_admin" },
  {
    status: "updated",
    member: {
      userId: "usr_wrec_bob",
      email: "usr_wrec_bob@example.test",
      role: "admin",
      createdAt: 20,
    },
  },
  {
    status: "updated",
    member: {
      userId: "usr_wrec_bob",
      email: "usr_wrec_bob@example.test",
      role: "admin",
      createdAt: 20,
    },
  },
  {
    status: "updated",
    member: {
      userId: "usr_wrec_bob",
      email: "usr_wrec_bob@example.test",
      role: "member",
      createdAt: 20,
    },
  },
  { status: "last_admin" },
  { status: "actor_not_admin" },
  { status: "installation_admin" },
  { status: "not_found" },
  { status: "removed" },
  { status: "removed" },
  { status: "last_admin" },
  { status: "has_project" },
  { status: "actor_not_admin" },
  { status: "created", project: { id: "prj_wrec_old", createdAt: 32 } },
  { status: "duplicate", project: { id: "prj_wrec_old", createdAt: 32 } },
  [{ id: "prj_wrec_old", createdAt: 32 }],
  null,
  null,
  null,
  "renamed",
  "not_found",
];

it("sends the SQL of its baseline, apart from formatting", async () => {
  await env.CONTROL_DB.batch([
    ...[
      ["usr_wrec_ann", 1],
      ["usr_wrec_bob", 1],
      ["usr_wrec_carl", 1],
      ["usr_wrec_root", 1],
      ["usr_wrec_unverified", 0],
    ].map(([id, verified]) =>
      sql(
        `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
         VALUES (?, '', ?, ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
      ).bind(id, `${id}@example.test`, verified),
    ),
    // A workspace from before workspaces got their project.
    sql(`INSERT INTO workspaces (id, name, created_by, created_at)
         VALUES ('wsp_wrec_old', 'Old', 'usr_wrec_bob', 1)`),
    sql(`INSERT INTO memberships (workspace_id, user_id, role, created_at)
         VALUES ('wsp_wrec_old', 'usr_wrec_bob', 'admin', 1)`),
  ]);
  const { db, calls } = recordStatements(env.CONTROL_DB);
  const store = createD1WorkspaceStore(db);
  const root = ["usr_wrec_root@example.test", "usr_wrec_unverified@example.test"];
  const ann = actorScopeForTest("usr_wrec_ann");
  const bob = actorScopeForTest("usr_wrec_bob");
  const workspace = (id: string, idempotencyKey: string | null, organization: string) => ({
    id: `wsp_wrec_${id}`,
    name: id,
    createdAt: 10,
    idempotencyKey,
    projectId: `prj_wrec_${id}`,
    organization: {
      kind: organization.startsWith("new:") ? ("new" as const) : ("existing" as const),
      id: organization.replace("new:", ""),
    },
  });
  const inAnn = (user: string) => workspaceScopeForTest("wsp_wrec_ann", user);
  const inOld = (user: string) => workspaceScopeForTest("wsp_wrec_old", user);
  const change = (n: number) => ({ id: `chg_wrec_${n}`, createdAt: 100 + n });

  const outcomes = [
    await store.create(ann, workspace("ann", "once", "new:org_wrec_ann"), 3, root),
    await store.create(ann, workspace("ann_again", "once", "new:org_wrec_again"), 3, root),
    await store.create(ann, workspace("ann_two", null, "org_wrec_ann"), 3, []),
    await store.create(bob, workspace("bob_in_ann", null, "org_wrec_ann"), 3, []),
    await store.create(ann, workspace("ann_over", null, "new:org_wrec_over"), 2, []),
    // A pending invitation, which the add ends, and an accepted one, which the removal deletes.
    await env.CONTROL_DB.batch([
      sql(`INSERT INTO invitations (id, workspace_id, email, role, token_hash, invited_by,
             issued_at, expires_at)
           VALUES ('inv_wrec_carl', 'wsp_wrec_ann', 'usr_wrec_carl@example.test', 'member',
             'hash_wrec_carl', 'usr_wrec_ann', 1, 99999)`),
      sql(`INSERT INTO invitations (id, workspace_id, email, role, token_hash, invited_by,
             issued_at, expires_at, accepted_at)
           VALUES ('inv_wrec_bob', 'wsp_wrec_ann', 'usr_wrec_bob@example.test', 'member',
             'hash_wrec_bob', 'usr_wrec_ann', 1, 99999, 2)`),
    ]).then(() => "invited"),
    await store.listForActor(ann),
    await store.get(inAnn("usr_wrec_ann")),
    await store.get(workspaceScopeForTest("wsp_wrec_none", "usr_wrec_ann")),
    await store.setSendApprovalRequired(inAnn("usr_wrec_ann"), true, change(1)),
    await store.setSendApprovalRequired(inAnn("usr_wrec_ann"), true, change(2)),
    await store.setSendApprovalRequired(inAnn("usr_wrec_bob"), false, change(3)),
    await store.addMember(
      inAnn("usr_wrec_ann"),
      { email: "usr_wrec_bob@example.test", role: "member", createdAt: 20 },
      change(4),
    ),
    await store.addMember(
      inAnn("usr_wrec_ann"),
      { email: "usr_wrec_bob@example.test", role: "admin", createdAt: 21 },
      change(5),
    ),
    await store.addMember(
      inAnn("usr_wrec_ann"),
      { email: "usr_wrec_none@example.test", role: "member", createdAt: 22 },
      change(6),
    ),
    await store.addMember(
      inAnn("usr_wrec_bob"),
      { email: "usr_wrec_carl@example.test", role: "member", createdAt: 23 },
      change(7),
    ),
    await store.addMember(
      inAnn("usr_wrec_ann"),
      { email: "usr_wrec_carl@example.test", role: "member", createdAt: 24 },
      change(8),
    ),
    await store.listMembers(inAnn("usr_wrec_ann")),
    await store.setMemberRole(inAnn("usr_wrec_ann"), "usr_wrec_root", "member", root, change(9)),
    await store.setMemberRole(inAnn("usr_wrec_ann"), "usr_wrec_none", "member", root, change(10)),
    await store.setMemberRole(inAnn("usr_wrec_bob"), "usr_wrec_carl", "admin", root, change(11)),
    await store.setMemberRole(inAnn("usr_wrec_ann"), "usr_wrec_bob", "admin", root, change(12)),
    await store.setMemberRole(inAnn("usr_wrec_ann"), "usr_wrec_bob", "admin", root, change(13)),
    await store.setMemberRole(inAnn("usr_wrec_ann"), "usr_wrec_bob", "member", root, change(14)),
    await store.setMemberRole(inOld("usr_wrec_bob"), "usr_wrec_bob", "member", [], change(15)),
    await store.removeMember(inAnn("usr_wrec_carl"), "usr_wrec_bob", root, change(16)),
    await store.removeMember(inAnn("usr_wrec_ann"), "usr_wrec_root", root, change(17)),
    await store.removeMember(inAnn("usr_wrec_ann"), "usr_wrec_none", root, change(18)),
    await store.removeMember(inAnn("usr_wrec_ann"), "usr_wrec_carl", root, change(19)),
    await store.removeMember(inAnn("usr_wrec_ann"), "usr_wrec_bob", root, change(20)),
    await store.removeMember(inOld("usr_wrec_bob"), "usr_wrec_bob", [], change(21)),
    await store.createProject(inAnn("usr_wrec_ann"), {
      id: "prj_wrec_second",
      createdAt: 30,
      idempotencyKey: null,
    }),
    await store.createProject(inOld("usr_wrec_ann"), {
      id: "prj_wrec_refused",
      createdAt: 31,
      idempotencyKey: "proj",
    }),
    await store.createProject(inOld("usr_wrec_bob"), {
      id: "prj_wrec_old",
      createdAt: 32,
      idempotencyKey: "proj",
    }),
    await store.createProject(inOld("usr_wrec_bob"), {
      id: "prj_wrec_old_again",
      createdAt: 33,
      idempotencyKey: "proj",
    }),
    await store.listProjects(inOld("usr_wrec_bob")),
    await store.ensureInstallationAdminMemberships("usr_wrec_root", root, 40),
    await store.ensureInstallationAdminMemberships("usr_wrec_carl", root, 41),
    await store.removeInstallationAdminMemberships("usr_wrec_root", root),
    await store.renameOrganization(
      organizationScopeForTest("org_wrec_ann", "usr_wrec_ann"),
      "Renamed",
    ),
    await store.renameOrganization(
      organizationScopeForTest("org_wrec_ann", "usr_wrec_bob"),
      "Refused",
    ),
  ];
  // As JSON, so a write that answers nothing reads as null.
  expect(JSON.parse(JSON.stringify(outcomes))).toEqual(OUTCOMES);
  expect(sent(calls)).toEqual(sent(WORKSPACE_STORE_STATEMENTS));
});
