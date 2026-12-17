// SPDX-License-Identifier: AGPL-3.0-only
import type {
  ControlStore,
  SenderSetupStore,
  WorkspaceRole,
  WorkspaceStore,
} from "@customer-lite/core";
import {
  actorScopeForTest,
  organizationScopeForTest,
  workspaceScopeForTest,
} from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";

// The workspaces and memberships of the control plane (ADR 0041). Every
// control-plane adapter runs this suite: `WorkspaceStore` creates and lists
// workspaces, and `ControlStore.findMembershipRole` and `findProjectRole` read
// the memberships that `core/auth` checks on every session request.

export interface WorkspaceStoreHarness {
  workspaceStore: WorkspaceStore;
  controlStore: ControlStore;
  /** Closes and reopens workspaces (ADR 0064). */
  senderSetupStore: SenderSetupStore;
  /** Inserts a new user, as sign-in would, with this address (in normal form) or a unique one, and returns its ID. */
  seedUser(email?: string): Promise<string>;
  /** Marks a user's address as not verified. */
  unverifyUser(userId: string): Promise<void>;
  /**
   * Inserts a workspace with its creator as admin and no project, as
   * `workspaces.create` made them before it created the project too. A
   * `projectId` in `workspace` is ignored.
   */
  seedWorkspaceWithoutProject(
    creatorId: string,
    workspace: { id: string; name: string; createdAt: number; idempotencyKey: string | null },
  ): Promise<void>;
}

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(++counter).toString(36)}`;
/** The ID and time of the change a write may record (ADR 0057). */
const stamp = () => ({ id: `chg_contract_${unique()}`, createdAt: 1_700_000_000_000 + counter });
const newWorkspace = (name = "Acme", idempotencyKey: string | null = null) => ({
  id: `wsp_contract_${unique()}`,
  name,
  createdAt: 1_700_000_000_000 + counter,
  idempotencyKey,
  projectId: `prj_contract_${unique()}`,
  organization: { kind: "new" as const, id: `org_contract_${unique()}` },
});

/** What a replay of the call that gave `created` returns while its creator is still its admin. */
function duplicateOf(created: Awaited<ReturnType<WorkspaceStore["create"]>>) {
  if (created.status !== "created") throw new Error(`expected created, got ${created.status}`);
  const { role, ...workspace } = created.workspace;
  return {
    status: "duplicate",
    workspace,
    callerRole: role,
    project: created.project,
    organizationId: created.organizationId,
  };
}

/** The project a create made; throws for any other answer. */
function projectOf(created: Awaited<ReturnType<WorkspaceStore["create"]>>) {
  if (created.status !== "created") throw new Error(`expected created, got ${created.status}`);
  return created.project;
}

/** How the target runs the workspace store suite. */
export interface WorkspaceStoreSuiteOptions {
  /**
   * For a target whose write can fail under concurrent writes, with nothing written: whether
   * `error` is that failure. Postgres runs each write at `SERIALIZABLE` and tries it at most three
   * times (ADR 0079, decision 15), so more concurrent writes than that on one row set can exhaust
   * the tries. Absent by default: D1's single writer never fails one, so any error fails the suite.
   */
  isExhaustedRetry?: (error: unknown) => boolean;
}

export function describeWorkspaceStore(
  name: string,
  harness: () => WorkspaceStoreHarness,
  { isExhaustedRetry }: WorkspaceStoreSuiteOptions = {},
): void {
  describe(`workspace store contract: ${name}`, () => {
    it("creates a workspace with its creator as admin, and lists and gets it", async () => {
      const { workspaceStore, controlStore, seedUser } = harness();
      const user = await seedUser();
      const workspace = newWorkspace("Acme");
      const created = await workspaceStore.create(actorScopeForTest(user), workspace, 3, []);
      const record = {
        id: workspace.id,
        name: "Acme",
        role: "admin",
        createdAt: workspace.createdAt,
        // Off by default (ADR 0044, ADR 0060).
        sendApprovalRequired: false,
      };
      const project = { id: workspace.projectId, createdAt: workspace.createdAt };
      expect(created).toEqual({
        status: "created",
        workspace: record,
        project,
        organizationId: workspace.organization.id,
      });
      expect(await controlStore.findMembershipRole(workspace.id, user)).toBe("admin");
      // The workspace's one project is created in the same write (ADR 0041).
      expect(await controlStore.findProject(workspace.projectId)).toEqual({
        workspaceId: workspace.id,
        projectId: workspace.projectId,
      });
      expect(await workspaceStore.listProjects(workspaceScopeForTest(workspace.id, user))).toEqual([
        project,
      ]);
      expect(await workspaceStore.listForActor(actorScopeForTest(user))).toEqual([record]);
      expect(await workspaceStore.get(workspaceScopeForTest(workspace.id))).toEqual({
        id: workspace.id,
        name: "Acme",
        createdAt: workspace.createdAt,
        sendApprovalRequired: false,
      });
      expect(await controlStore.sendApprovalRequired(workspace.id)).toBe(false);
    });

    it("sets send approval for an admin, which the control plane then reads, and only for that workspace", async () => {
      const { workspaceStore, controlStore, seedUser } = harness();
      const user = await seedUser();
      const [ours, theirs] = [newWorkspace("Ours"), newWorkspace("Theirs")];
      await workspaceStore.create(actorScopeForTest(user), ours, 3, []);
      await workspaceStore.create(actorScopeForTest(user), theirs, 3, []);
      const scope = workspaceScopeForTest(ours.id, user);
      const on = await workspaceStore.setSendApprovalRequired(scope, true, stamp());
      expect(on).toEqual({
        status: "updated",
        workspace: {
          id: ours.id,
          name: "Ours",
          createdAt: ours.createdAt,
          sendApprovalRequired: true,
        },
      });
      expect(await controlStore.sendApprovalRequired(ours.id)).toBe(true);
      expect(await controlStore.sendApprovalRequired(theirs.id)).toBe(false);
      expect(await workspaceStore.get(scope)).toMatchObject({ sendApprovalRequired: true });
      expect(await workspaceStore.listForActor(actorScopeForTest(user))).toMatchObject([
        { id: ours.id, sendApprovalRequired: true },
        { id: theirs.id, sendApprovalRequired: false },
      ]);
      // Setting the value it has answers updated, and back off works too.
      expect(await workspaceStore.setSendApprovalRequired(scope, true, stamp())).toMatchObject({
        status: "updated",
        workspace: { sendApprovalRequired: true },
      });
      await workspaceStore.setSendApprovalRequired(scope, false, stamp());
      expect(await controlStore.sendApprovalRequired(ours.id)).toBe(false);
      expect(await controlStore.sendApprovalRequired(`wsp_unknown_${unique()}`)).toBe(false);
    });

    it("makes the creator the only admin of the workspace's organization, which a workspace admin added later is not", async () => {
      const { workspaceStore, controlStore, seedUser } = harness();
      const ann = await seedUser();
      const bobEmail = `bob.${unique()}@example.test`;
      const bob = await seedUser(bobEmail);
      const [ours, theirs] = [newWorkspace("Ours"), newWorkspace("Theirs")];
      await workspaceStore.create(actorScopeForTest(ann), ours, 3, []);
      await workspaceStore.create(actorScopeForTest(bob), theirs, 3, []);
      await workspaceStore.addMember(
        workspaceScopeForTest(ours.id, ann),
        { email: bobEmail, role: "admin", createdAt: 1 },
        stamp(),
      );
      // ADR 0068: workspace membership, even as admin, never makes an organization admin.
      expect(await controlStore.findMembershipRole(ours.id, bob)).toBe("admin");
      expect(await controlStore.isOrganizationAdmin(ours.organization.id, ann)).toBe(true);
      expect(await controlStore.isOrganizationAdmin(ours.organization.id, bob)).toBe(false);
      expect(await controlStore.isOrganizationAdmin(theirs.organization.id, ann)).toBe(false);
      expect(await controlStore.isOrganizationAdmin(`org_unknown_${unique()}`, ann)).toBe(false);
      // An organization ID that is a workspace's never matches.
      expect(await controlStore.isOrganizationAdmin(ours.id, ann)).toBe(false);
      expect(await controlStore.adminOrganizationsOf(ann)).toEqual([
        {
          id: ours.organization.id,
          name: "Ours",
          createdAt: ours.createdAt,
          workspaces: [{ id: ours.id, name: "Ours", closed: false }],
        },
      ]);
      expect(await controlStore.adminOrganizationsOf(bob)).toEqual([
        {
          id: theirs.organization.id,
          name: "Theirs",
          createdAt: theirs.createdAt,
          workspaces: [{ id: theirs.id, name: "Theirs", closed: false }],
        },
      ]);
      expect(await controlStore.adminOrganizationsOf(`usr_unknown_${unique()}`)).toEqual([]);
    });

    it("lists only the actor's workspaces, and finds no membership elsewhere", async () => {
      const { workspaceStore, controlStore, seedUser } = harness();
      const [ann, bob] = [await seedUser(), await seedUser()];
      const annWorkspace = newWorkspace("Ann's");
      await workspaceStore.create(actorScopeForTest(ann), annWorkspace, 3, []);
      expect(await workspaceStore.listForActor(actorScopeForTest(bob))).toEqual([]);
      expect(await controlStore.findMembershipRole(annWorkspace.id, bob)).toBeNull();
      expect(await controlStore.findMembershipRole(`wsp_unknown_${unique()}`, ann)).toBeNull();
      expect(await workspaceStore.get(workspaceScopeForTest(`wsp_unknown_${unique()}`))).toBeNull();
    });

    it("refuses a workspace over the creator's cap, and writes nothing", async () => {
      const { workspaceStore, controlStore, seedUser } = harness();
      const user = await seedUser();
      const actor = actorScopeForTest(user);
      for (const n of [1, 2]) {
        const result = await workspaceStore.create(actor, newWorkspace(`W${n}`), 2, []);
        expect(result.status).toBe("created");
      }
      const over = newWorkspace("W3");
      expect(await workspaceStore.create(actor, over, 2, [])).toEqual({ status: "limit_reached" });
      expect((await workspaceStore.listForActor(actor)).map((w) => w.name)).toEqual(["W1", "W2"]);
      expect(await workspaceStore.get(workspaceScopeForTest(over.id))).toBeNull();
      expect(await controlStore.findProject(over.projectId)).toBeNull();
    });

    // A backend that serializes writes (D1, SQLite) passes this even with a naive
    // count-then-insert; it guards the single conditional statement on backends that do not.
    it("never passes the cap under concurrent creates", async () => {
      const { workspaceStore, seedUser } = harness();
      const actor = actorScopeForTest(await seedUser());
      const settled = await Promise.allSettled(
        Array.from({ length: 6 }, (_, n) =>
          workspaceStore.create(actor, newWorkspace(`C${n}`), 3, []),
        ),
      );
      const failed = settled.flatMap((s) => (s.status === "rejected" ? [s.reason as unknown] : []));
      const results = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
      // Only the failure the target names, which writes nothing, may stand in for an answer.
      expect(failed.filter((error) => !isExhaustedRetry?.(error))).toEqual([]);
      const created = results.filter((r) => r.status === "created");
      expect(results.filter((r) => r.status !== "created")).toEqual(
        Array.from({ length: results.length - created.length }, () => ({
          status: "limit_reached",
        })),
      );
      // Without failures, exactly the cap. With them, a failed create may leave the cap unreached,
      // so this alone does not prove the cap; Postgres's stepped two-connection case does.
      if (failed.length === 0) expect(created).toHaveLength(3);
      else expect(created.length).toBeLessThanOrEqual(3);
      expect(await workspaceStore.listForActor(actor)).toHaveLength(created.length);
    });

    it("returns the first workspace and its project for a repeated idempotency key, per creator", async () => {
      const { workspaceStore, controlStore, seedUser } = harness();
      const [ann, bob] = [await seedUser(), await seedUser()];
      const first = newWorkspace("First", "create-1");
      const created = await workspaceStore.create(actorScopeForTest(ann), first, 3, []);
      const second = newWorkspace("Second", "create-1");
      const repeated = await workspaceStore.create(actorScopeForTest(ann), second, 3, []);
      expect(repeated).toEqual(duplicateOf(created));
      expect(await workspaceStore.listForActor(actorScopeForTest(ann))).toHaveLength(1);
      // A replay writes no second project.
      expect(await controlStore.findProject(second.projectId)).toBeNull();
      expect(await workspaceStore.listProjects(workspaceScopeForTest(first.id, ann))).toEqual([
        projectOf(created),
      ]);
      // Another user's key is their own.
      const bobs = await workspaceStore.create(
        actorScopeForTest(bob),
        newWorkspace("Bob's", "create-1"),
        3,
        [],
      );
      expect(bobs.status).toBe("created");
    });
    it("returns the first workspace for the last key a creator at the cap repeats", async () => {
      const { workspaceStore, seedUser } = harness();
      const actor = actorScopeForTest(await seedUser());
      await workspaceStore.create(actor, newWorkspace("First", "key-1"), 2, []);
      const lastInput = newWorkspace("Last", "key-2");
      const last = await workspaceStore.create(actor, lastInput, 2, []);
      expect(last.status).toBe("created");
      const replayed = await workspaceStore.create(actor, newWorkspace("Again", "key-2"), 2, []);
      expect(replayed).toEqual(duplicateOf(last));
    });

    it("creates one workspace and one project for concurrent calls with the same key", async () => {
      const { workspaceStore, seedUser } = harness();
      const user = await seedUser();
      const actor = actorScopeForTest(user);
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, n) =>
          workspaceStore.create(actor, newWorkspace(`Same ${n}`, "same-key"), 3, []),
        ),
      );
      const created = results.filter((r) => r.status === "created");
      expect(created).toHaveLength(1);
      const ids = new Set(
        results.map((r) =>
          r.status === "limit_reached" || r.status === "organization_not_found"
            ? null
            : r.workspace.id,
        ),
      );
      expect(ids).toEqual(
        new Set([created[0]!.status === "created" ? created[0]!.workspace.id : ""]),
      );
      expect(await workspaceStore.listForActor(actor)).toHaveLength(1);
      const project = projectOf(created[0]!);
      const workspaceId = (created[0] as { workspace: { id: string } }).workspace.id;
      expect(
        results.map((r) =>
          r.status === "limit_reached" || r.status === "organization_not_found" ? null : r.project,
        ),
      ).toEqual(results.map(() => project));
      expect(await workspaceStore.listProjects(workspaceScopeForTest(workspaceId, user))).toEqual([
        project,
      ]);
    });

    it("gives no project on a replay of a workspace made before workspaces had one", async () => {
      const { workspaceStore, seedUser, seedWorkspaceWithoutProject } = harness();
      const ann = await seedUser();
      const older = newWorkspace("Older", "older-key");
      await seedWorkspaceWithoutProject(ann, older);
      const replayed = await workspaceStore.create(
        actorScopeForTest(ann),
        newWorkspace("Older", "older-key"),
        3,
        [],
      );
      expect(replayed).toEqual({
        status: "duplicate",
        workspace: {
          id: older.id,
          name: "Older",
          createdAt: older.createdAt,
          sendApprovalRequired: false,
        },
        callerRole: "admin",
        project: null,
        // A workspace seeded with no organization, as none was before ADR 0068's migration.
        organizationId: null,
      });
      expect(await workspaceStore.listProjects(workspaceScopeForTest(older.id, ann))).toEqual([]);
      // Once an admin creates its project, a replay gives that project.
      const project = { id: `prj_contract_${unique()}`, createdAt: 5, idempotencyKey: null };
      await workspaceStore.createProject(workspaceScopeForTest(older.id, ann), project);
      expect(
        await workspaceStore.create(
          actorScopeForTest(ann),
          newWorkspace("Older", "older-key"),
          3,
          [],
        ),
      ).toMatchObject({ status: "duplicate", project: { id: project.id, createdAt: 5 } });
    });

    it("finds a repeated key's workspace after its creator was removed, without their membership", async () => {
      const { workspaceStore, controlStore, seedUser } = harness();
      const ann = await seedUser();
      const bobEmail = `bob.${unique()}@example.test`;
      await seedUser(bobEmail);
      const actor = actorScopeForTest(ann);
      const first = newWorkspace("First", "key-1");
      await workspaceStore.create(actor, first, 3, []);
      const scope = workspaceScopeForTest(first.id, ann);
      await workspaceStore.addMember(
        scope,
        { email: bobEmail, role: "admin", createdAt: 1 },
        stamp(),
      );
      expect((await workspaceStore.removeMember(scope, ann, [], stamp())).status).toBe("removed");
      const replayed = await workspaceStore.create(actor, newWorkspace("First", "key-1"), 3, []);
      expect(replayed).toEqual({
        status: "duplicate",
        workspace: {
          id: first.id,
          name: "First",
          createdAt: first.createdAt,
          sendApprovalRequired: false,
        },
        callerRole: null,
        project: { id: first.projectId, createdAt: first.createdAt },
        organizationId: first.organization.id,
      });
      expect(await workspaceStore.listForActor(actor)).toEqual([]);
      expect(await controlStore.findMembershipRole(first.id, ann)).toBeNull();
    });

    it("never makes a capped creator a member of another user's workspace with the same ID", async () => {
      const { workspaceStore, controlStore, seedUser } = harness();
      const [ann, bob] = [await seedUser(), await seedUser()];
      const bobs = newWorkspace("Bob's");
      await workspaceStore.create(actorScopeForTest(bob), bobs, 3, []);
      const annActor = actorScopeForTest(ann);
      await workspaceStore.create(annActor, newWorkspace("Ann's"), 1, []);
      // Ann is at her cap, so her workspace row is not inserted; the ID is Bob's.
      const clash = { ...newWorkspace("Clash"), id: bobs.id };
      expect(await workspaceStore.create(annActor, clash, 1, [])).toEqual({
        status: "limit_reached",
      });
      expect(await controlStore.findMembershipRole(bobs.id, ann)).toBeNull();
      expect(await controlStore.findMembershipRole(bobs.id, bob)).toBe("admin");
      // Nor gives that workspace a project of Ann's.
      expect(await controlStore.findProject(clash.projectId)).toBeNull();
    });
  });

  // ADR 0068: an organization admin adds a workspace to an organization they administer, so the
  // workspaces share its billing. The admin check is part of the conditional write.
  describe(`workspace store contract, in an existing organization: ${name}`, () => {
    /** A workspace of `user`'s, and so an organization `user` is the only admin of. */
    async function organizationOf(h: WorkspaceStoreHarness, user: string, name = "First") {
      const first = newWorkspace(name);
      expect((await h.workspaceStore.create(actorScopeForTest(user), first, 5, [])).status).toBe(
        "created",
      );
      return first;
    }
    /** A new workspace that joins `organizationId` rather than creating its own. */
    const joining = (organizationId: string, name = "Second", key: string | null = null) => ({
      ...newWorkspace(name, key),
      organization: { kind: "existing" as const, id: organizationId },
    });

    it("creates the workspace in the organization, with no new organization or organization admin", async () => {
      const h = harness();
      // An installation admin becomes an admin of the workspace, as of any new one, and not of its
      // organization.
      const rootEmail = `root.${unique()}@example.test`;
      const root = await h.seedUser(rootEmail);
      const ann = await h.seedUser();
      const first = await organizationOf(h, ann);
      const second = joining(first.organization.id);
      const created = await h.workspaceStore.create(actorScopeForTest(ann), second, 5, [rootEmail]);
      expect(await h.controlStore.findMembershipRole(second.id, root)).toBe("admin");
      expect(await h.controlStore.isOrganizationAdmin(first.organization.id, root)).toBe(false);
      expect(created).toEqual({
        status: "created",
        workspace: {
          id: second.id,
          name: "Second",
          role: "admin",
          createdAt: second.createdAt,
          sendApprovalRequired: false,
        },
        project: { id: second.projectId, createdAt: second.createdAt },
        organizationId: first.organization.id,
      });
      expect(await h.controlStore.findMembershipRole(second.id, ann)).toBe("admin");
      expect(await h.controlStore.findProject(second.projectId)).toEqual({
        workspaceId: second.id,
        projectId: second.projectId,
      });
      expect(await h.controlStore.adminOrganizationsOf(ann)).toEqual([
        {
          id: first.organization.id,
          // Named after its first workspace; a workspace joining it renames nothing.
          name: "First",
          createdAt: first.createdAt,
          workspaces: [
            { id: first.id, name: "First", closed: false },
            { id: second.id, name: "Second", closed: false },
          ],
        },
      ]);
    });

    it("renames an organization for one of its admins only, and nothing else", async () => {
      const h = harness();
      const [ann, bob] = [await h.seedUser(), await h.seedUser()];
      const ours = await organizationOf(h, ann, "Ours");
      const theirs = await organizationOf(h, bob, "Theirs");
      expect(
        await h.workspaceStore.renameOrganization(
          organizationScopeForTest(ours.organization.id, ann),
          "Acme Inc",
        ),
      ).toBe("renamed");
      // Its current name again is a rename too, so a retry answers as the first call did.
      expect(
        await h.workspaceStore.renameOrganization(
          organizationScopeForTest(ours.organization.id, ann),
          "Acme Inc",
        ),
      ).toBe("renamed");
      // Not an admin of it, an unknown organization, and a workspace's ID write nothing.
      for (const [organizationId, user] of [
        [theirs.organization.id, ann],
        [`org_unknown_${unique()}`, ann],
        [ours.id, ann],
      ] as const) {
        expect(
          await h.workspaceStore.renameOrganization(
            organizationScopeForTest(organizationId, user),
            "Taken",
          ),
        ).toBe("not_found");
      }
      const [mine] = await h.controlStore.adminOrganizationsOf(ann);
      expect(mine).toMatchObject({
        name: "Acme Inc",
        workspaces: [{ id: ours.id, name: "Ours", closed: false }],
      });
      expect((await h.controlStore.adminOrganizationsOf(bob))[0]!.name).toBe("Theirs");
    });

    it("refuses an organization the actor is not an admin of, an unknown one, and a workspace ID, writing nothing", async () => {
      const h = harness();
      const bobEmail = `bob.${unique()}@example.test`;
      const [ann, bob] = [await h.seedUser(), await h.seedUser(bobEmail)];
      const annFirst = await organizationOf(h, ann, "Ann's");
      const bobFirst = await organizationOf(h, bob, "Bob's");
      // An admin of a workspace of Ann's organization is not an admin of the organization.
      await h.workspaceStore.addMember(
        workspaceScopeForTest(annFirst.id, ann),
        { email: bobEmail, role: "admin", createdAt: 1 },
        stamp(),
      );
      const bobActor = actorScopeForTest(bob);
      for (const organizationId of [
        annFirst.organization.id,
        `org_unknown_${unique()}`,
        annFirst.id,
        bobFirst.id,
      ]) {
        const refused = joining(organizationId, "Nope", `key-${unique()}`);
        expect(await h.workspaceStore.create(bobActor, refused, 5, [])).toEqual({
          status: "organization_not_found",
        });
        expect(await h.workspaceStore.get(workspaceScopeForTest(refused.id))).toBeNull();
        expect(await h.controlStore.findProject(refused.projectId)).toBeNull();
        expect(await h.controlStore.findMembershipRole(refused.id, bob)).toBeNull();
      }
      expect((await h.controlStore.adminOrganizationsOf(ann))[0]!.workspaces).toEqual([
        { id: annFirst.id, name: "Ann's", closed: false },
      ]);
      expect((await h.workspaceStore.listForActor(bobActor)).map((w) => w.name)).toEqual([
        "Ann's",
        "Bob's",
      ]);
    });

    it("answers the cap in an organization the actor is an admin of, and a refused key can be used again", async () => {
      const h = harness();
      const ann = await h.seedUser();
      const first = await organizationOf(h, ann);
      const actor = actorScopeForTest(ann);
      // At the cap of one, a workspace in her own organization is over it.
      expect(await h.workspaceStore.create(actor, joining(first.organization.id), 1, [])).toEqual({
        status: "limit_reached",
      });
      // An organization she is not an admin of answers as such, at the cap too.
      expect(
        await h.workspaceStore.create(actor, joining(`org_unknown_${unique()}`), 1, []),
      ).toEqual({ status: "organization_not_found" });
      const key = `key-${unique()}`;
      expect(
        await h.workspaceStore.create(actor, joining(`org_unknown_${unique()}`, "X", key), 5, []),
      ).toEqual({ status: "organization_not_found" });
      // Nothing was written under that key.
      const later = joining(first.organization.id, "Later", key);
      expect((await h.workspaceStore.create(actor, later, 5, [])).status).toBe("created");
    });

    it("gives the earlier workspace's organization on a replay, which writes nothing", async () => {
      const h = harness();
      const ann = await h.seedUser();
      const first = await organizationOf(h, ann);
      const own = newWorkspace("Own", `own-${unique()}`);
      await h.workspaceStore.create(actorScopeForTest(ann), own, 5, []);
      const key = `key-${unique()}`;
      const second = joining(first.organization.id, "Second", key);
      const created = await h.workspaceStore.create(actorScopeForTest(ann), second, 5, []);
      const replayed = await h.workspaceStore.create(
        actorScopeForTest(ann),
        joining(first.organization.id, "Second", key),
        5,
        [],
      );
      expect(replayed).toEqual(duplicateOf(created));
      // A replay of a workspace that made its own organization gives that organization.
      expect(
        await h.workspaceStore.create(
          actorScopeForTest(ann),
          newWorkspace("Own", own.idempotencyKey),
          5,
          [],
        ),
      ).toMatchObject({ status: "duplicate", organizationId: own.organization.id });
      expect((await h.controlStore.adminOrganizationsOf(ann)).map((o) => o.id)).toEqual([
        first.organization.id,
        own.organization.id,
      ]);
    });

    it("creates the workspace in an organization whose workspaces are all closed", async () => {
      const h = harness();
      const ann = await h.seedUser();
      const first = await organizationOf(h, ann);
      await h.senderSetupStore.closeWorkspace(first.id, 1_700_000_000_000);
      const second = joining(first.organization.id);
      expect((await h.workspaceStore.create(actorScopeForTest(ann), second, 5, [])).status).toBe(
        "created",
      );
      expect(
        (await h.workspaceStore.listForActor(actorScopeForTest(ann))).map((w) => w.id),
      ).toEqual([second.id]);
      expect((await h.controlStore.adminOrganizationsOf(ann))[0]!.workspaces).toEqual([
        { id: first.id, name: "First", closed: true },
        { id: second.id, name: "Second", closed: false },
      ]);
    });

    it("lists a closed workspace for none of its members, refuses a replay of its creation, and shows it again after a reopen", async () => {
      const h = harness();
      const ann = await h.seedUser();
      const actor = actorScopeForTest(ann);
      const [closed, open] = [newWorkspace("Closed", `idem_${unique()}`), newWorkspace("Open")];
      for (const workspace of [closed, open]) {
        expect((await h.workspaceStore.create(actor, workspace, 3, [])).status).toBe("created");
      }
      expect(await h.senderSetupStore.closeWorkspace(closed.id, 1_700_000_000_001)).not.toBeNull();
      expect((await h.workspaceStore.listForActor(actor)).map((w) => w.id)).toEqual([open.id]);
      // A replay finds it as one the caller is no longer in, which is refused.
      expect(
        await h.workspaceStore.create(actor, newWorkspace("Closed", closed.idempotencyKey), 3, []),
      ).toMatchObject({ status: "duplicate", callerRole: null });
      expect(await h.senderSetupStore.reopenWorkspace(closed.id)).toBe("reopened");
      expect((await h.workspaceStore.listForActor(actor)).map((w) => w.id).sort()).toEqual(
        [closed.id, open.id].sort(),
      );
    });
  });
}

/**
 * The members of the control plane's workspaces (ADR 0041): listing, adding by
 * address, changing a role, and removing, each write checking the acting admin
 * and the last-admin rule in the same statement.
 */
export function describeWorkspaceMembers(name: string, harness: () => WorkspaceStoreHarness): void {
  describe(`workspace members contract: ${name}`, () => {
    const emailFor = (label: string) => `${label}.${unique()}@example.test`;

    /** A new workspace whose creator is its only admin, and a scope that acts as `actor` in it. */
    async function newTeam() {
      const { workspaceStore, seedUser } = harness();
      const admin = await seedUser();
      const workspace = newWorkspace("Team");
      await workspaceStore.create(actorScopeForTest(admin), workspace, 3, []);
      const as = (actor: string) => workspaceScopeForTest(workspace.id, actor);
      return { admin, workspaceId: workspace.id, as };
    }

    /** A new user with a known address, added to `team` with `role` by its admin. */
    async function addUser(team: Awaited<ReturnType<typeof newTeam>>, role: WorkspaceRole) {
      const { workspaceStore, seedUser } = harness();
      const email = emailFor("user");
      const userId = await seedUser(email);
      const added = await workspaceStore.addMember(
        team.as(team.admin),
        {
          email,
          role,
          createdAt: 1,
        },
        stamp(),
      );
      expect(added.status).toBe("member");
      return { userId, email };
    }

    it("adds an existing user by address, and lists the members oldest first", async () => {
      const { workspaceStore, controlStore, seedUser } = harness();
      const team = await newTeam();
      const bobEmail = emailFor("bob");
      const bob = await seedUser(bobEmail);
      const createdAt = 2_000_000_000_000;
      const added = await workspaceStore.addMember(
        team.as(team.admin),
        {
          email: bobEmail,
          role: "member",
          createdAt,
        },
        stamp(),
      );
      const bobRecord = { userId: bob, email: bobEmail, role: "member", createdAt };
      expect(added).toEqual({ status: "member", member: bobRecord });
      expect(await controlStore.findMembershipRole(team.workspaceId, bob)).toBe("member");
      const members = await workspaceStore.listMembers(team.as(bob));
      expect(members.map((m) => [m.userId, m.role])).toEqual([
        [team.admin, "admin"],
        [bob, "member"],
      ]);
      expect(members[1]).toEqual(bobRecord);
    });

    it("has its current admins as its approvers, and no other workspace's", async () => {
      const { workspaceStore, controlStore } = harness();
      const team = await newTeam();
      const other = await newTeam();
      const approverIds = async (workspaceId = team.workspaceId) =>
        (await controlStore.approversOf(workspaceId)).map(({ id }) => id).sort();
      const bob = await addUser(team, "admin");
      const cy = await addUser(team, "member");
      await addUser(other, "admin");

      const admins = [team.admin, bob.userId].sort();
      expect(await approverIds()).toEqual(admins);
      expect(await controlStore.approversOf(team.workspaceId)).toContainEqual({
        id: bob.userId,
        email: bob.email,
      });

      // Promoted, demoted, and removed: each read answers the roles as they are now.
      const us = team.as(team.admin);
      await workspaceStore.setMemberRole(us, cy.userId, "admin", [], stamp());
      expect(await approverIds()).toEqual([...admins, cy.userId].sort());
      await workspaceStore.setMemberRole(us, cy.userId, "member", [], stamp());
      await workspaceStore.removeMember(us, bob.userId, [], stamp());
      expect(await approverIds()).toEqual([team.admin]);
      expect(await approverIds(other.workspaceId)).toHaveLength(2);
      expect(await approverIds(`wsp_unknown_${unique()}`)).toEqual([]);
    });

    it("leaves an admin whose address is not verified out of its approvers and admin addresses", async () => {
      const { controlStore, unverifyUser } = harness();
      const team = await newTeam();
      const bob = await addUser(team, "admin");
      await unverifyUser(bob.userId);
      expect((await controlStore.approversOf(team.workspaceId)).map(({ id }) => id)).toEqual([
        team.admin,
      ]);
      expect(await controlStore.adminAddressesOf(team.workspaceId)).toHaveLength(1);
      await unverifyUser(team.admin);
      expect(await controlStore.approversOf(team.workspaceId)).toEqual([]);
    });

    it("answers user_not_found for an address no user signed in with, and writes nothing", async () => {
      const { workspaceStore } = harness();
      const team = await newTeam();
      const nobody = { email: emailFor("nobody"), role: "admin" as const, createdAt: 1 };
      expect(await workspaceStore.addMember(team.as(team.admin), nobody, stamp())).toEqual({
        status: "user_not_found",
      });
      expect(await workspaceStore.listMembers(team.as(team.admin))).toHaveLength(1);
    });

    it("gives an existing member's membership, and keeps their role", async () => {
      const { workspaceStore, controlStore } = harness();
      const team = await newTeam();
      const bob = await addUser(team, "member");
      const again = await workspaceStore.addMember(
        team.as(team.admin),
        {
          email: bob.email,
          role: "admin",
          createdAt: 2,
        },
        stamp(),
      );
      expect(again).toEqual({
        status: "member",
        member: { userId: bob.userId, email: bob.email, role: "member", createdAt: 1 },
      });
      expect(await controlStore.findMembershipRole(team.workspaceId, bob.userId)).toBe("member");
    });

    it("adds one membership for concurrent adds of one address with different roles", async () => {
      const { workspaceStore, seedUser } = harness();
      const team = await newTeam();
      const email = emailFor("bob");
      await seedUser(email);
      const results = await Promise.all(
        (["member", "admin"] as const).map((role) =>
          workspaceStore.addMember(team.as(team.admin), { email, role, createdAt: 1 }, stamp()),
        ),
      );
      const roles = results.map((r) => (r.status === "member" ? r.member.role : r.status));
      // Both give the one membership the first write made.
      expect(new Set(roles).size).toBe(1);
      expect(await workspaceStore.listMembers(team.as(team.admin))).toHaveLength(2);
    });

    it("reads and writes only the scope's workspace", async () => {
      const { workspaceStore, controlStore } = harness();
      const [ours, theirs] = [await newTeam(), await newTeam()];
      // A non-admin member of the other workspace: promoting or removing them
      // there would pass the last-admin rule, so only the workspace check stops it.
      const x = await addUser(theirs, "member");
      const us = ours.as(ours.admin);
      expect(await workspaceStore.setMemberRole(us, x.userId, "admin", [], stamp())).toEqual({
        status: "not_found",
      });
      expect(await workspaceStore.removeMember(us, x.userId, [], stamp())).toEqual({
        status: "not_found",
      });
      expect(await controlStore.findMembershipRole(theirs.workspaceId, x.userId)).toBe("member");
      expect(await controlStore.findMembershipRole(ours.workspaceId, x.userId)).toBeNull();
      expect((await workspaceStore.listMembers(us)).map((m) => m.userId)).toEqual([ours.admin]);
      const unknown = workspaceScopeForTest(`wsp_unknown_${unique()}`, ours.admin);
      expect(await workspaceStore.listMembers(unknown)).toEqual([]);
    });

    it("changes a member's role", async () => {
      const { workspaceStore, controlStore } = harness();
      const team = await newTeam();
      const bob = await addUser(team, "member");
      const us = team.as(team.admin);
      expect(await workspaceStore.setMemberRole(us, bob.userId, "admin", [], stamp())).toEqual({
        status: "updated",
        member: { userId: bob.userId, email: bob.email, role: "admin", createdAt: 1 },
      });
      expect(await controlStore.findMembershipRole(team.workspaceId, bob.userId)).toBe("admin");
      expect(
        (await workspaceStore.setMemberRole(us, bob.userId, "member", [], stamp())).status,
      ).toBe("updated");
      // Keeping a member a member, beside a single admin, demotes no admin.
      expect(
        (await workspaceStore.setMemberRole(us, bob.userId, "member", [], stamp())).status,
      ).toBe("updated");
      expect(await controlStore.findMembershipRole(team.workspaceId, bob.userId)).toBe("member");
    });

    it("removes a member", async () => {
      const { workspaceStore, controlStore } = harness();
      const team = await newTeam();
      const bob = await addUser(team, "member");
      const us = team.as(team.admin);
      expect(await workspaceStore.removeMember(us, bob.userId, [], stamp())).toEqual({
        status: "removed",
      });
      expect(await controlStore.findMembershipRole(team.workspaceId, bob.userId)).toBeNull();
      expect(await workspaceStore.removeMember(us, bob.userId, [], stamp())).toEqual({
        status: "not_found",
      });
    });

    it("never demotes or removes the last admin", async () => {
      const { workspaceStore, controlStore } = harness();
      const team = await newTeam();
      const us = team.as(team.admin);
      expect(await workspaceStore.setMemberRole(us, team.admin, "member", [], stamp())).toEqual({
        status: "last_admin",
      });
      expect(await workspaceStore.removeMember(us, team.admin, [], stamp())).toEqual({
        status: "last_admin",
      });
      expect(await controlStore.findMembershipRole(team.workspaceId, team.admin)).toBe("admin");
      // Keeping the last admin an admin demotes no one.
      expect(
        (await workspaceStore.setMemberRole(us, team.admin, "admin", [], stamp())).status,
      ).toBe("updated");
    });

    it("lets one of two admins go, and then keeps the other", async () => {
      const { workspaceStore, controlStore } = harness();
      const team = await newTeam();
      const bob = await addUser(team, "admin");
      expect(
        await workspaceStore.removeMember(team.as(bob.userId), team.admin, [], stamp()),
      ).toEqual({
        status: "removed",
      });
      expect(
        await workspaceStore.setMemberRole(team.as(bob.userId), bob.userId, "member", [], stamp()),
      ).toEqual({ status: "last_admin" });
      expect(await controlStore.findMembershipRole(team.workspaceId, bob.userId)).toBe("admin");
    });

    it("refuses every write by a scope whose user is no longer an admin, and writes nothing", async () => {
      const { workspaceStore, controlStore, seedUser } = harness();
      const team = await newTeam();
      const bob = await addUser(team, "admin");
      const carlEmail = emailFor("carl");
      const carl = await seedUser(carlEmail);
      // Bob's request was admitted as an admin; he is demoted before it writes.
      const bobs = team.as(bob.userId);
      await workspaceStore.setMemberRole(team.as(team.admin), bob.userId, "member", [], stamp());
      const refused = { status: "actor_not_admin" };
      expect(
        await workspaceStore.addMember(
          bobs,
          { email: carlEmail, role: "admin", createdAt: 1 },
          stamp(),
        ),
      ).toEqual(refused);
      expect(await workspaceStore.setMemberRole(bobs, bob.userId, "admin", [], stamp())).toEqual(
        refused,
      );
      expect(await workspaceStore.removeMember(bobs, team.admin, [], stamp())).toEqual(refused);
      expect(await workspaceStore.setSendApprovalRequired(bobs, true, stamp())).toEqual(refused);
      expect(await controlStore.sendApprovalRequired(team.workspaceId)).toBe(false);
      // Removed altogether, the same.
      await workspaceStore.removeMember(team.as(team.admin), bob.userId, [], stamp());
      expect(await workspaceStore.setMemberRole(bobs, team.admin, "member", [], stamp())).toEqual(
        refused,
      );
      expect(await workspaceStore.setSendApprovalRequired(bobs, true, stamp())).toEqual(refused);
      // A workspace that does not exist has no admin to change it.
      expect(
        await workspaceStore.setSendApprovalRequired(
          workspaceScopeForTest(`wsp_unknown_${unique()}`, team.admin),
          true,
          stamp(),
        ),
      ).toEqual(refused);
      expect(await controlStore.findMembershipRole(team.workspaceId, carl)).toBeNull();
      expect(await controlStore.findMembershipRole(team.workspaceId, team.admin)).toBe("admin");
    });

    // Proves that concurrent demotions and removals always leave an admin. On D1,
    // whose one writer runs statements one at a time, it fails with an
    // unconditional UPDATE or DELETE. On Postgres it proves `SERIALIZABLE`
    // (ADR 0079, decision 15) only if the harness runs the calls on separate
    // connections.
    // Each admin acting on the other is also refused by the acting-admin check
    // once the other's write lands; each acting on themselves is refused only by
    // the last-admin rule.
    it.each([
      ["demote each other", "demote", "demote", "other"],
      ["remove each other", "remove", "remove", "other"],
      ["demote and remove each other", "demote", "remove", "other"],
      ["demote themselves", "demote", "demote", "self"],
      ["remove themselves", "remove", "remove", "self"],
      ["demote and remove themselves", "demote", "remove", "self"],
    ] as const)(
      "always leaves an admin when two admins %s at once",
      async (_label, a, b, target) => {
        const { workspaceStore } = harness();
        const team = await newTeam();
        const bob = await addUser(team, "admin");
        const act = (kind: "demote" | "remove", actor: string, other: string) => {
          const member = target === "self" ? actor : other;
          return kind === "demote"
            ? workspaceStore.setMemberRole(team.as(actor), member, "member", [], stamp())
            : workspaceStore.removeMember(team.as(actor), member, [], stamp());
        };
        const results = await Promise.all([
          act(a, team.admin, bob.userId),
          act(b, bob.userId, team.admin),
        ]);
        const refused = results.filter((r) => r.status !== "updated" && r.status !== "removed");
        // Acting on themselves, each is still an admin: only the last-admin rule refuses.
        expect(refused.map((r) => r.status)).toEqual(
          target === "self"
            ? ["last_admin"]
            : [expect.stringMatching(/^(last_admin|actor_not_admin)$/)],
        );
        const remaining = await workspaceStore.listMembers(team.as(team.admin));
        expect(remaining.filter((m) => m.role === "admin")).toHaveLength(1);
      },
    );
  });
}

/**
 * The memberships of a self-hosted installation's `ADMIN_EMAILS` users (ADR
 * 0041): `admin` of every workspace, written when a workspace is created and at
 * each of their sign-ins. The store is given the addresses (`normalizeEmail`'s
 * form) and writes only for users who signed in with one of them.
 */
export function describeInstallationAdmins(
  name: string,
  harness: () => WorkspaceStoreHarness,
): void {
  describe(`installation admins contract: ${name}`, () => {
    const emailFor = (label: string) => `${label}.${unique()}@example.test`;

    /** A new user who signed in with an address of their own, and that address. */
    async function newUser(label: string) {
      const email = emailFor(label);
      return { id: await harness().seedUser(email), email };
    }

    /** Each member's role in the workspace, by user ID. */
    async function rolesIn(workspaceId: string, actor: string) {
      const members = await harness().workspaceStore.listMembers(
        workspaceScopeForTest(workspaceId, actor),
      );
      return Object.fromEntries(members.map((m) => [m.userId, m.role]));
    }

    it("makes the installation admins who have signed in admins of a new workspace, and no one else", async () => {
      const { workspaceStore } = harness();
      const [ann, root, bob] = [await newUser("ann"), await newUser("root"), await newUser("bob")];
      const workspace = newWorkspace("Ann's");
      const admins = [root.email, emailFor("not-signed-in")];
      const created = await workspaceStore.create(actorScopeForTest(ann.id), workspace, 3, admins);
      expect(created.status).toBe("created");
      expect(await rolesIn(workspace.id, ann.id)).toEqual({
        [ann.id]: "admin",
        [root.id]: "admin",
      });
      expect(await workspaceStore.listForActor(actorScopeForTest(bob.id))).toEqual([]);
    });

    it("keeps one admin membership for a creator who is an installation admin", async () => {
      const { workspaceStore } = harness();
      const root = await newUser("root");
      const workspace = newWorkspace("Root's");
      await workspaceStore.create(actorScopeForTest(root.id), workspace, 3, [root.email]);
      expect(await rolesIn(workspace.id, root.id)).toEqual({ [root.id]: "admin" });
    });

    it("writes no installation admin for a replayed or capped create", async () => {
      const { workspaceStore, controlStore } = harness();
      const [ann, root] = [await newUser("ann"), await newUser("root")];
      const actor = actorScopeForTest(ann.id);
      const first = newWorkspace("First", "key-1");
      await workspaceStore.create(actor, first, 1, []);
      const replay = newWorkspace("First", "key-1");
      expect((await workspaceStore.create(actor, replay, 1, [root.email])).status).toBe(
        "duplicate",
      );
      const over = newWorkspace("Over");
      expect(await workspaceStore.create(actor, over, 1, [root.email])).toEqual({
        status: "limit_reached",
      });
      expect(await controlStore.findMembershipRole(first.id, root.id)).toBeNull();
      expect(await controlStore.findMembershipRole(over.id, root.id)).toBeNull();
      expect(await controlStore.findMembershipRole(replay.id, root.id)).toBeNull();
      // A capped create whose ID is another user's workspace adds no one to it.
      const bob = await newUser("bob");
      const bobs = newWorkspace("Bob's");
      await workspaceStore.create(actorScopeForTest(bob.id), bobs, 3, []);
      const clash = { ...newWorkspace("Clash"), id: bobs.id };
      expect(await workspaceStore.create(actor, clash, 1, [root.email])).toEqual({
        status: "limit_reached",
      });
      expect(await rolesIn(bobs.id, bob.id)).toEqual({ [bob.id]: "admin" });
    });

    it("makes a listed user admin of every workspace at sign-in, promoting a member, and is idempotent", async () => {
      const { workspaceStore, controlStore } = harness();
      const [ann, bob, root] = [await newUser("ann"), await newUser("bob"), await newUser("root")];
      const annsWorkspace = newWorkspace("Ann's");
      const bobsWorkspace = newWorkspace("Bob's");
      await workspaceStore.create(actorScopeForTest(ann.id), annsWorkspace, 3, []);
      await workspaceStore.create(actorScopeForTest(bob.id), bobsWorkspace, 3, []);
      const bobs = workspaceScopeForTest(bobsWorkspace.id, bob.id);
      await workspaceStore.addMember(
        bobs,
        { email: root.email, role: "member", createdAt: 7 },
        stamp(),
      );

      await workspaceStore.ensureInstallationAdminMemberships(
        root.id,
        [root.email],
        1_800_000_000_000,
      );
      expect(await rolesIn(annsWorkspace.id, ann.id)).toEqual({
        [ann.id]: "admin",
        [root.id]: "admin",
      });
      expect(await rolesIn(bobsWorkspace.id, bob.id)).toEqual({
        [bob.id]: "admin",
        [root.id]: "admin",
      });
      const before = await workspaceStore.listMembers(bobs);
      // A promoted member keeps the time they joined.
      expect(before.find((m) => m.userId === root.id)?.createdAt).toBe(7);

      await workspaceStore.ensureInstallationAdminMemberships(
        root.id,
        [root.email],
        1_900_000_000_000,
      );
      expect(await workspaceStore.listMembers(bobs)).toEqual(before);
      expect(await controlStore.findMembershipRole(annsWorkspace.id, root.id)).toBe("admin");
    });

    it("writes nothing at the sign-in of a user who is not listed", async () => {
      const { workspaceStore } = harness();
      const [ann, carl, root] = [
        await newUser("ann"),
        await newUser("carl"),
        await newUser("root"),
      ];
      const workspace = newWorkspace("Ann's");
      await workspaceStore.create(actorScopeForTest(ann.id), workspace, 3, []);
      await workspaceStore.ensureInstallationAdminMemberships(
        carl.id,
        [root.email],
        1_800_000_000_000,
      );
      await workspaceStore.ensureInstallationAdminMemberships(carl.id, [], 1_800_000_000_000);
      expect(await workspaceStore.listForActor(actorScopeForTest(carl.id))).toEqual([]);
      // Nor for the listed user, who has not signed in this time.
      expect(await rolesIn(workspace.id, ann.id)).toEqual({ [ann.id]: "admin" });
    });

    it("refuses to demote or remove an installation admin, and writes nothing", async () => {
      const { workspaceStore } = harness();
      const [ann, root] = [await newUser("ann"), await newUser("root")];
      const workspace = newWorkspace("Ann's");
      const listed = [root.email];
      await workspaceStore.create(actorScopeForTest(ann.id), workspace, 3, listed);
      const anns = workspaceScopeForTest(workspace.id, ann.id);
      const refused = { status: "installation_admin" };
      expect(await workspaceStore.setMemberRole(anns, root.id, "member", listed, stamp())).toEqual(
        refused,
      );
      expect(await workspaceStore.removeMember(anns, root.id, listed, stamp())).toEqual(refused);
      // Root may not step down either, though Ann remains an admin.
      const roots = workspaceScopeForTest(workspace.id, root.id);
      expect(await workspaceStore.removeMember(roots, root.id, listed, stamp())).toEqual(refused);
      // Setting the role they have is no change.
      expect(
        (await workspaceStore.setMemberRole(anns, root.id, "admin", listed, stamp())).status,
      ).toBe("updated");
      expect(await rolesIn(workspace.id, ann.id)).toEqual({
        [ann.id]: "admin",
        [root.id]: "admin",
      });
      // Once the address leaves the list, the row is an ordinary membership.
      expect(await workspaceStore.removeMember(anns, root.id, [], stamp())).toEqual({
        status: "removed",
      });
      expect(await rolesIn(workspace.id, ann.id)).toEqual({ [ann.id]: "admin" });
    });

    it("keeps the last-admin rule over a former installation admin's membership", async () => {
      const { workspaceStore } = harness();
      const [ann, root] = [await newUser("ann"), await newUser("root")];
      const workspace = newWorkspace("Ann's");
      await workspaceStore.create(actorScopeForTest(ann.id), workspace, 3, [root.email]);
      const as = (actor: string) => workspaceScopeForTest(workspace.id, actor);
      // Ann may step down while the installation admin remains; then they are the last admin.
      expect(
        (await workspaceStore.setMemberRole(as(ann.id), ann.id, "member", [], stamp())).status,
      ).toBe("updated");
      // With the address no longer listed, only the last-admin rule refuses.
      expect(
        await workspaceStore.setMemberRole(as(root.id), root.id, "member", [], stamp()),
      ).toEqual({
        status: "last_admin",
      });
      expect(await workspaceStore.removeMember(as(root.id), root.id, [], stamp())).toEqual({
        status: "last_admin",
      });
      expect(await rolesIn(workspace.id, root.id)).toEqual({
        [ann.id]: "member",
        [root.id]: "admin",
      });
    });

    it("undoes a sign-in's memberships, but never leaves other members without an admin", async () => {
      const { workspaceStore, controlStore } = harness();
      const [ann, bob, root] = [await newUser("ann"), await newUser("bob"), await newUser("root")];
      const listed = [root.email];
      // Ann's workspace keeps Ann as admin; Bob's keeps Root as its only admin.
      const annsWorkspace = newWorkspace("Ann's");
      const bobsWorkspace = newWorkspace("Bob's");
      await workspaceStore.create(actorScopeForTest(ann.id), annsWorkspace, 3, []);
      await workspaceStore.create(actorScopeForTest(bob.id), bobsWorkspace, 3, []);
      await workspaceStore.ensureInstallationAdminMemberships(root.id, listed, 1_800_000_000_000);
      const bobs = workspaceScopeForTest(bobsWorkspace.id, bob.id);
      expect(
        (await workspaceStore.setMemberRole(bobs, bob.id, "member", listed, stamp())).status,
      ).toBe("updated");
      // Root's own workspace, where they are the only member.
      const rootsWorkspace = newWorkspace("Root's");
      await workspaceStore.create(actorScopeForTest(root.id), rootsWorkspace, 3, listed);

      await workspaceStore.removeInstallationAdminMemberships(root.id, listed);
      expect(await controlStore.findMembershipRole(annsWorkspace.id, root.id)).toBeNull();
      expect(await controlStore.findMembershipRole(rootsWorkspace.id, root.id)).toBeNull();
      expect(await rolesIn(bobsWorkspace.id, bob.id)).toEqual({
        [bob.id]: "member",
        [root.id]: "admin",
      });
      expect(await rolesIn(annsWorkspace.id, ann.id)).toEqual({ [ann.id]: "admin" });
    });

    it("undoes nothing for a user who is not listed", async () => {
      const { workspaceStore } = harness();
      const [ann, root] = [await newUser("ann"), await newUser("root")];
      const workspace = newWorkspace("Ann's");
      await workspaceStore.create(actorScopeForTest(ann.id), workspace, 3, [root.email]);
      await workspaceStore.removeInstallationAdminMemberships(ann.id, [root.email]);
      await workspaceStore.removeInstallationAdminMemberships(root.id, []);
      expect(await rolesIn(workspace.id, ann.id)).toEqual({
        [ann.id]: "admin",
        [root.id]: "admin",
      });
    });
  });
}

/**
 * The projects of the control plane's workspaces (ADR 0041): creating one,
 * which checks the acting admin and the one-project rule in the same
 * statement, and listing them.
 */
export function describeWorkspaceProjects(
  name: string,
  harness: () => WorkspaceStoreHarness,
): void {
  describe(`workspace projects contract: ${name}`, () => {
    /**
     * A workspace from before `workspaces.create` made its project, whose creator
     * is its admin, and a member added by them: the workspaces `createProject` is for.
     */
    async function newTeam() {
      const { workspaceStore, seedUser, seedWorkspaceWithoutProject } = harness();
      const admin = await seedUser();
      const memberEmail = `member.${unique()}@example.test`;
      const member = await seedUser(memberEmail);
      const workspace = newWorkspace("Team");
      await seedWorkspaceWithoutProject(admin, workspace);
      const as = (actor: string) => workspaceScopeForTest(workspace.id, actor);
      await workspaceStore.addMember(
        as(admin),
        {
          email: memberEmail,
          role: "member",
          createdAt: 1,
        },
        stamp(),
      );
      return { admin, member, workspaceId: workspace.id, as };
    }
    const newProject = (idempotencyKey: string | null = null) => ({
      id: `prj_contract_${unique()}`,
      createdAt: 1_700_000_000_000 + counter,
      idempotencyKey,
    });

    it("creates the workspace's project for an admin, which the control plane then finds", async () => {
      const { workspaceStore, controlStore } = harness();
      const team = await newTeam();
      const project = newProject();
      expect(await workspaceStore.createProject(team.as(team.admin), project)).toEqual({
        status: "created",
        project: { id: project.id, createdAt: project.createdAt },
      });
      expect(await controlStore.findProject(project.id)).toEqual({
        workspaceId: team.workspaceId,
        projectId: project.id,
      });
      expect(await workspaceStore.listProjects(team.as(team.member))).toEqual([
        { id: project.id, createdAt: project.createdAt },
      ]);
    });

    it("refuses a project in a workspace that workspaces.create made, which has one", async () => {
      const { workspaceStore, controlStore, seedUser } = harness();
      const admin = await seedUser();
      const workspace = newWorkspace("New");
      await workspaceStore.create(actorScopeForTest(admin), workspace, 3, []);
      const extra = newProject();
      expect(
        await workspaceStore.createProject(workspaceScopeForTest(workspace.id, admin), extra),
      ).toEqual({ status: "has_project" });
      expect(await controlStore.findProject(extra.id)).toBeNull();
    });

    it("refuses a second project with has_project, and writes nothing", async () => {
      const { workspaceStore, controlStore } = harness();
      const team = await newTeam();
      const first = newProject("first");
      await workspaceStore.createProject(team.as(team.admin), first);
      const second = newProject("second");
      expect(await workspaceStore.createProject(team.as(team.admin), second)).toEqual({
        status: "has_project",
      });
      expect(await controlStore.findProject(second.id)).toBeNull();
      expect(await workspaceStore.listProjects(team.as(team.admin))).toHaveLength(1);
    });

    it("creates one project for concurrent creates", async () => {
      const { workspaceStore } = harness();
      const team = await newTeam();
      const results = await Promise.all(
        [1, 2, 3].map(() => workspaceStore.createProject(team.as(team.admin), newProject())),
      );
      expect(results.filter((r) => r.status === "created")).toHaveLength(1);
      expect(results.filter((r) => r.status === "has_project")).toHaveLength(2);
      expect(await workspaceStore.listProjects(team.as(team.admin))).toHaveLength(1);
    });

    it("returns the project a repeated idempotency key created, writing nothing", async () => {
      const { workspaceStore, controlStore } = harness();
      const team = await newTeam();
      const first = newProject("retried");
      await workspaceStore.createProject(team.as(team.admin), first);
      const again = newProject("retried");
      expect(await workspaceStore.createProject(team.as(team.admin), again)).toEqual({
        status: "duplicate",
        project: { id: first.id, createdAt: first.createdAt },
      });
      expect(await controlStore.findProject(again.id)).toBeNull();
    });

    it("refuses a member, even with the key of the existing project, with actor_not_admin", async () => {
      const { workspaceStore } = harness();
      const team = await newTeam();
      const project = newProject("admins-key");
      expect(await workspaceStore.createProject(team.as(team.member), newProject())).toEqual({
        status: "actor_not_admin",
      });
      expect(await workspaceStore.listProjects(team.as(team.admin))).toEqual([]);
      await workspaceStore.createProject(team.as(team.admin), project);
      expect(
        await workspaceStore.createProject(team.as(team.member), newProject("admins-key")),
      ).toEqual({ status: "actor_not_admin" });
    });

    it("never returns another workspace's project for the same idempotency key", async () => {
      const { workspaceStore } = harness();
      const [ours, theirs] = [await newTeam(), await newTeam()];
      const theirProject = newProject("shared-key");
      await workspaceStore.createProject(theirs.as(theirs.admin), theirProject);
      const ourProject = newProject("shared-key");
      expect(await workspaceStore.createProject(ours.as(ours.admin), ourProject)).toEqual({
        status: "created",
        project: { id: ourProject.id, createdAt: ourProject.createdAt },
      });
    });

    it("answers has_project, naming no project, for a key another workspace created with", async () => {
      const { workspaceStore } = harness();
      const [ours, theirs] = [await newTeam(), await newTeam()];
      await workspaceStore.createProject(ours.as(ours.admin), newProject());
      await workspaceStore.createProject(theirs.as(theirs.admin), newProject("k"));
      expect(await workspaceStore.createProject(ours.as(ours.admin), newProject("k"))).toEqual({
        status: "has_project",
      });
    });

    it("gives concurrent creates with one key one created and duplicates of it", async () => {
      const { workspaceStore } = harness();
      const team = await newTeam();
      const results = await Promise.all(
        [1, 2].map(() => workspaceStore.createProject(team.as(team.admin), newProject("same"))),
      );
      const created = results.filter((r) => r.status === "created");
      expect(created).toHaveLength(1);
      expect(results.filter((r) => r.status === "duplicate")).toEqual([
        { status: "duplicate", project: (created[0] as { project: unknown }).project },
      ]);
      // The duplicate wrote no project of its own.
      expect(await workspaceStore.listProjects(team.as(team.admin))).toEqual([
        (created[0] as { project: unknown }).project,
      ]);
    });

    it("lists only the scope's workspace's projects", async () => {
      const { workspaceStore } = harness();
      const [ours, theirs] = [await newTeam(), await newTeam()];
      await workspaceStore.createProject(theirs.as(theirs.admin), newProject());
      expect(await workspaceStore.listProjects(ours.as(ours.admin))).toEqual([]);
    });
  });
}
