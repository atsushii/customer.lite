// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import {
  ActionError,
  actions,
  apiActions,
  assertDeclarationAllowed,
  DEFAULT_SENDING_DOMAIN_LIMITS,
  defineApiAction,
  invokeApiAction,
  noAbuseScreening,
  PROJECT_HEADER,
  WORKSPACE_HEADER,
  type ActionDeps,
  type ApiAction,
  type FunnelStep,
  type UserCaller,
  type WorkspaceRole,
  type SenderSetupStore,
  type WorkspaceStore,
  unrestrictedApiAccess,
} from "../src/index";
import {
  probeApiAction,
  probeSessionAction,
  scopeForTest,
  unusedProvisioningStore,
} from "../src/testing";

// The principal, target, and role of `api` actions (ADR 0041), on the one
// dispatch path every surface uses.

const keyCaller = {
  principal: "project_key" as const,
  credential: "api_key" as const,
  keyId: "key_test",
  scope: scopeForTest("wsp_1", "prj_1"),
  apiScopes: ["read", "write", "send", "admin"] as const,
};
const user = (selectedWorkspaceId?: string, selectedProjectId?: string): UserCaller => ({
  principal: "user",
  credential: "session",
  userId: "usr_ann",
  signInMethod: "email_code",
  selectedWorkspaceId,
  selectedProjectId,
});
/** A session that selects `projectId` with the project header. */
const inProject = (projectId: string) => user(undefined, projectId);

/** The control plane's projects: `prj_a1` and `prj_a2` in `wsp_a`, `prj_b1` in `wsp_b`. */
const projects = new Map([
  ["prj_a1", { workspaceId: "wsp_a", projectId: "prj_a1" }],
  ["prj_a2", { workspaceId: "wsp_a", projectId: "prj_a2" }],
  ["prj_b1", { workspaceId: "wsp_b", projectId: "prj_b1" }],
]);

/** Ann's current memberships, read on every call, so a test can change them between calls. */
function membershipDeps(memberships: Map<string, WorkspaceRole>, extra: Partial<ActionDeps> = {}) {
  return {
    apiAccess: unrestrictedApiAccess,
    controlStore: {
      findMembershipRole: async (workspaceId: string, userId: string) =>
        userId === "usr_ann" ? (memberships.get(workspaceId) ?? null) : null,
      findProjectRole: async (projectId: string, userId: string) => {
        const project = projects.get(projectId);
        const role = project && userId === "usr_ann" ? memberships.get(project.workspaceId) : null;
        return project && role ? { project, role } : null;
      },
    },
    ...extra,
  } as unknown as ActionDeps;
}

describe("principal", () => {
  it.each(apiActions.filter((a) => a.principal === "user").map((a) => [a.name, a] as const))(
    "%s refuses a project key with forbidden, before reading anything",
    async (_name, action) => {
      // No dependency: the refusal comes before any store is touched.
      await expect(
        invokeApiAction(
          action,
          keyCaller,
          { apiAccess: unrestrictedApiAccess, clock: { now: () => 0 } } as unknown as ActionDeps,
          {},
        ),
      ).rejects.toMatchObject({
        code: "forbidden",
      });
    },
  );

  it("refuses a session on a project-key action, before running it", async () => {
    const { action, calls } = probeApiAction();
    await expect(
      invokeApiAction(action, user("wsp_1"), membershipDeps(new Map()), { n: 1 }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(calls).toEqual([]);
  });

  it("refuses a project key on a session-only probe, before running it", async () => {
    const { action, scopes } = probeSessionAction({ target: "actor" });
    await expect(
      invokeApiAction(
        action,
        keyCaller,
        { apiAccess: unrestrictedApiAccess, clock: { now: () => 0 } } as unknown as ActionDeps,
        {},
      ),
    ).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(scopes).toEqual([]);
  });
});

describe("actor target", () => {
  it("gives the handler the signed-in user only, whatever workspace the header names", async () => {
    const { action, scopes } = probeSessionAction({ target: "actor" });
    await invokeApiAction(action, user("wsp_other"), membershipDeps(new Map()), {});
    expect(scopes).toEqual([{ userId: "usr_ann" }]);
  });
});

describe("workspace target", () => {
  it("needs the workspace header", async () => {
    const { action, scopes } = probeSessionAction({ target: "workspace", role: "member" });
    await expect(
      invokeApiAction(action, user(), membershipDeps(new Map([["wsp_a", "admin"]])), {}),
    ).rejects.toMatchObject({ code: "validation_error", issues: [{ path: WORKSPACE_HEADER }] });
    expect(scopes).toEqual([]);
  });

  it("answers not_found for a workspace the user is not a member of, or that does not exist", async () => {
    const { action, scopes } = probeSessionAction({ target: "workspace", role: "member" });
    const deps = membershipDeps(new Map([["wsp_a", "admin"]]));
    for (const other of ["wsp_b", "wsp_unknown"]) {
      await expect(invokeApiAction(action, user(other), deps, {})).rejects.toMatchObject({
        code: "not_found",
        message: "workspace not found",
      });
    }
    expect(scopes).toEqual([]);
  });

  it("gives a member the selected workspace on a member action", async () => {
    const { action, scopes } = probeSessionAction({ target: "workspace", role: "member" });
    await invokeApiAction(
      action,
      user("wsp_a"),
      membershipDeps(new Map([["wsp_a", "member"]])),
      {},
    );
    expect(scopes).toEqual([{ workspaceId: "wsp_a", userId: "usr_ann" }]);
  });

  it("refuses a member on an admin action, and lets an admin run it", async () => {
    const { action, scopes } = probeSessionAction({ target: "workspace", role: "admin" });
    const memberships = new Map<string, WorkspaceRole>([["wsp_a", "member"]]);
    const deps = membershipDeps(memberships);
    await expect(invokeApiAction(action, user("wsp_a"), deps, {})).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(scopes).toEqual([]);
    memberships.set("wsp_a", "admin");
    await invokeApiAction(action, user("wsp_a"), deps, {});
    expect(scopes).toEqual([{ workspaceId: "wsp_a", userId: "usr_ann" }]);
  });

  it("checks the current membership on every call, so a demotion or removal applies at once", async () => {
    const { action } = probeSessionAction({ target: "workspace", role: "admin" });
    const memberships = new Map<string, WorkspaceRole>([["wsp_a", "admin"]]);
    const deps = membershipDeps(memberships);
    await invokeApiAction(action, user("wsp_a"), deps, {});
    memberships.set("wsp_a", "member");
    await expect(invokeApiAction(action, user("wsp_a"), deps, {})).rejects.toMatchObject({
      code: "forbidden",
    });
    memberships.delete("wsp_a");
    await expect(invokeApiAction(action, user("wsp_a"), deps, {})).rejects.toMatchObject({
      code: "not_found",
    });
  });
});

describe("project target with a session", () => {
  const anyProbe = (scope: "read" | "admin" = "read", role: WorkspaceRole = "member") =>
    probeApiAction({ principal: "any", scope, role });

  it("needs the project header, before running anything", async () => {
    const { action, scopes } = anyProbe();
    await expect(
      invokeApiAction(action, user("wsp_a"), membershipDeps(new Map([["wsp_a", "admin"]])), {
        n: 1,
      }),
    ).rejects.toMatchObject({ code: "validation_error", issues: [{ path: PROJECT_HEADER }] });
    expect(scopes).toEqual([]);
  });

  it("answers not_found for a project of a workspace the user is not a member of, or one that does not exist", async () => {
    const { action, scopes } = anyProbe();
    const deps = membershipDeps(new Map([["wsp_a", "admin"]]));
    for (const other of ["prj_b1", "prj_unknown"]) {
      await expect(invokeApiAction(action, inProject(other), deps, { n: 1 })).rejects.toMatchObject(
        { code: "not_found", message: "project not found" },
      );
    }
    expect(scopes).toEqual([]);
  });

  it("reads the project's workspace from the control plane, not from the workspace header", async () => {
    const { action, scopes } = anyProbe();
    const deps = membershipDeps(new Map([["wsp_a", "admin"]]));
    await expect(
      invokeApiAction(action, user("wsp_a", "prj_b1"), deps, { n: 1 }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(scopes).toEqual([]);
  });

  it("scopes the project to its own workspace when the user is in both workspaces", async () => {
    const { action, scopes } = anyProbe();
    const deps = membershipDeps(
      new Map<string, WorkspaceRole>([
        ["wsp_a", "member"],
        ["wsp_b", "member"],
      ]),
    );
    await invokeApiAction(action, user("wsp_a", "prj_b1"), deps, { n: 1 });
    expect(scopes).toEqual([{ workspaceId: "wsp_b", projectId: "prj_b1" }]);
  });

  it("reads the role in the project's workspace, never in the workspace the header names", async () => {
    const { action, scopes } = anyProbe("admin", "admin");
    const deps = membershipDeps(
      new Map<string, WorkspaceRole>([
        ["wsp_a", "admin"],
        ["wsp_b", "member"],
      ]),
    );
    await expect(
      invokeApiAction(action, user("wsp_a", "prj_b1"), deps, { n: 1 }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(scopes).toEqual([]);
  });

  it("gives a member each project of their workspace, with its workspace", async () => {
    const { action, scopes } = anyProbe();
    const deps = membershipDeps(new Map([["wsp_a", "member"]]));
    await invokeApiAction(action, inProject("prj_a1"), deps, { n: 1 });
    await invokeApiAction(action, inProject("prj_a2"), deps, { n: 1 });
    expect(scopes).toEqual([
      { workspaceId: "wsp_a", projectId: "prj_a1" },
      { workspaceId: "wsp_a", projectId: "prj_a2" },
    ]);
  });

  it("refuses a member on an admin action, and lets an admin run it", async () => {
    const { action, scopes } = anyProbe("admin", "admin");
    const memberships = new Map<string, WorkspaceRole>([["wsp_a", "member"]]);
    const deps = membershipDeps(memberships);
    await expect(
      invokeApiAction(action, inProject("prj_a1"), deps, { n: 1 }),
    ).rejects.toMatchObject({ code: "forbidden", message: "this action needs the admin role" });
    expect(scopes).toEqual([]);
    memberships.set("wsp_a", "admin");
    await invokeApiAction(action, inProject("prj_a1"), deps, { n: 1 });
    expect(scopes).toEqual([{ workspaceId: "wsp_a", projectId: "prj_a1" }]);
  });

  it("checks the current membership on every call, so a demotion or removal applies at once", async () => {
    const { action } = anyProbe("admin", "admin");
    const memberships = new Map<string, WorkspaceRole>([["wsp_a", "admin"]]);
    const deps = membershipDeps(memberships);
    await invokeApiAction(action, inProject("prj_a1"), deps, { n: 1 });
    memberships.set("wsp_a", "member");
    await expect(
      invokeApiAction(action, inProject("prj_a1"), deps, { n: 1 }),
    ).rejects.toMatchObject({ code: "forbidden" });
    memberships.delete("wsp_a");
    await expect(
      invokeApiAction(action, inProject("prj_a1"), deps, { n: 1 }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("resolves the project before it reads the input", async () => {
    const { action } = anyProbe();
    const deps = membershipDeps(new Map());
    await expect(
      invokeApiAction(action, inProject("prj_a1"), deps, { n: "not a number" }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("tells the handler the session's current role, and a key's ID without a role", async () => {
    const { action, callers } = anyProbe();
    const memberships = new Map<string, WorkspaceRole>([["wsp_a", "admin"]]);
    const deps = membershipDeps(memberships);
    await invokeApiAction(action, inProject("prj_a1"), deps, { n: 1 });
    memberships.set("wsp_a", "member");
    await invokeApiAction(action, inProject("prj_a1"), deps, { n: 1 });
    await invokeApiAction(
      action,
      keyCaller,
      { apiAccess: unrestrictedApiAccess, clock: { now: () => 0 } } as unknown as ActionDeps,
      {
        n: 1,
      },
    );
    expect(callers).toEqual([
      { credential: "session", userId: "usr_ann", role: "admin" },
      { credential: "session", userId: "usr_ann", role: "member" },
      { credential: "api_key", keyId: "key_test" },
    ]);
  });

  it("still gives a project key its own project, by the key's API scope", async () => {
    const { action, scopes } = anyProbe();
    await invokeApiAction(
      action,
      keyCaller,
      { apiAccess: unrestrictedApiAccess, clock: { now: () => 0 } } as unknown as ActionDeps,
      {
        n: 1,
      },
    );
    expect(scopes).toEqual([{ workspaceId: "wsp_1", projectId: "prj_1" }]);
    const readOnlyKey = { ...keyCaller, apiScopes: ["read"] as const };
    const { action: adminAction } = anyProbe("admin", "admin");
    await expect(
      invokeApiAction(
        adminAction,
        readOnlyKey,
        { apiAccess: unrestrictedApiAccess, clock: { now: () => 0 } } as unknown as ActionDeps,
        { n: 1 },
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("workspaces.create", () => {
  const create = actions.find((a) => a.name === "workspaces.create") as ApiAction;

  /**
   * A store that records each create and answers `result`, and the sender setup,
   * whose replication to each listed project store is recorded, failing for the
   * projects in `failing`.
   */
  function createDeps(
    result: Awaited<ReturnType<WorkspaceStore["create"]>>,
    failing: string[] = [],
  ) {
    const calls: unknown[] = [];
    const replicated: Array<{ projectId: string; input: unknown }> = [];
    const trackingReads: unknown[] = [];
    const store = {
      create: async (...args: unknown[]) => {
        calls.push(args);
        return result;
      },
    } as unknown as WorkspaceStore;
    const workspaceId = "workspace" in result ? result.workspace.id : null;
    const projectId = "project" in result ? result.project?.id : null;
    const deps = membershipDeps(new Map(), {
      ids: { next: (prefix: string) => `${prefix}_new`, secret: () => "" },
      clock: { now: () => 1_000 },
      executor: {
        apiAccess: unrestrictedApiAccess,
        clock: { now: () => 0 },
        execute: async (scope: { projectId: string }, command: string, input: unknown) => {
          // The answer shows the project's tracking, read from its own store (ADR 0046).
          if (command === "getTrackingSettings") {
            trackingReads.push(scope);
            return tracking;
          }
          if (command !== "replaceSenderReplica") throw new Error(`unexpected command ${command}`);
          if (failing.includes(scope.projectId)) throw new Error("project store unavailable");
          replicated.push({ projectId: scope.projectId, input });
        },
      } as unknown as ActionDeps["executor"],
      workspaces: {
        store,
        maxPerUser: 3,
        installationAdmins: ["root@example.test"],
        directMemberAdd: true,
        signInList: null,
        senderSetup: {
          replicaOf: async (id: string) => (id === workspaceId ? replica : null),
          listProjects: async (id: string) =>
            id === workspaceId && projectId !== undefined && projectId !== null
              ? [{ workspaceId: id, projectId }]
              : [],
        } as unknown as SenderSetupStore,
        providerRegions: null,
        sendingDomains: {
          limits: DEFAULT_SENDING_DOMAIN_LIMITS,
          screening: noAbuseScreening,
          store: unusedProvisioningStore,
          provisioning: () => null,
        },
      },
    });
    return { deps, calls, replicated, trackingReads };
  }
  /** A new workspace's sender setup, as the control plane gives it. */
  const replica = { version: 1, providerTenant: null, providerRegion: null, sendingDomains: [] };
  const project = { id: "prj_new", createdAt: 1_000 };
  const tracking = { opens: true, clicks: false };

  it("creates the workspace and its project for the signed-in user, with the configured cap and installation admins", async () => {
    const workspace = {
      id: "wsp_new",
      name: "Acme",
      role: "admin" as const,
      createdAt: 1_000,
      sendApprovalRequired: false,
    };
    const { deps, calls, replicated, trackingReads } = createDeps({
      status: "created",
      workspace,
      project,
      organizationId: "org_new",
    });
    await expect(
      invokeApiAction(create, user(), deps, { name: "  Acme ", idempotencyKey: "k1" }),
    ).resolves.toEqual({
      ...workspace,
      projectId: "prj_new",
      tracking: { opens: true, clicks: true },
      organizationId: "org_new",
    });
    expect(calls).toEqual([
      [
        { userId: "usr_ann" },
        {
          id: "wsp_new",
          name: "Acme",
          createdAt: 1_000,
          idempotencyKey: "k1",
          projectId: "prj_new",
          // Its own new organization (ADR 0068).
          organization: { kind: "new", id: "org_new" },
        },
        3,
        ["root@example.test"],
      ],
    ]);
    // The new project's store receives the workspace's sender setup (ADR 0035).
    expect(replicated).toEqual([{ projectId: "prj_new", input: replica }]);
    // A new project has the default tracking, answered without reading its store (ADR 0046).
    expect(trackingReads).toEqual([]);
  });

  describe("in an organization the caller names (ADR 0068)", () => {
    const workspace = {
      id: "wsp_new",
      name: "Acme",
      role: "admin" as const,
      createdAt: 1_000,
      sendApprovalRequired: false,
    };

    it("asks the store for the workspace in that organization, which checks its admin in the write", async () => {
      const { deps, calls } = createDeps({
        status: "created",
        workspace,
        project,
        organizationId: "org_ann",
      });
      await expect(
        invokeApiAction(create, user(), deps, { name: "Acme", organizationId: "org_ann" }),
      ).resolves.toEqual({
        ...workspace,
        projectId: "prj_new",
        tracking: { opens: true, clicks: true },
        organizationId: "org_ann",
      });
      expect(calls).toEqual([
        [
          { userId: "usr_ann" },
          expect.objectContaining({ organization: { kind: "existing", id: "org_ann" } }),
          3,
          ["root@example.test"],
        ],
      ]);
    });

    it("answers not_found, naming nothing, for an organization the store finds the caller is not an admin of", async () => {
      const { deps, replicated } = createDeps({ status: "organization_not_found" });
      const refused = invokeApiAction(create, user(), deps, {
        name: "Acme",
        organizationId: "org_bob",
      });
      await expect(refused).rejects.toMatchObject({ code: "not_found" });
      await expect(refused).rejects.not.toThrow(/org_|wsp_|prj_/);
      expect(replicated).toEqual([]);
    });

    it("refuses an empty organization ID as a validation error, before the store", async () => {
      await expect(
        invokeApiAction(create, user(), unreachableStore(), { name: "Acme", organizationId: "" }),
      ).rejects.toMatchObject({ code: "validation_error", issues: [{ path: "organizationId" }] });
    });
  });

  it("lets only a listed user create a workspace while a list restricts sign-in (ADR 0070)", async () => {
    const workspace = {
      id: "wsp_new",
      name: "Acme",
      role: "admin" as const,
      createdAt: 1_000,
      sendApprovalRequired: false,
    };
    const withList = (list: string[]) => {
      const made = createDeps({ status: "created", workspace, project, organizationId: "org_new" });
      const deps = {
        ...made.deps,
        workspaces: { ...made.deps.workspaces, signInList: new Set(list) },
        controlStore: {
          ...made.deps.controlStore,
          findUser: async (id: string) =>
            id === "usr_ann" ? { id, email: "ann@example.test", emailVerified: true } : null,
        },
      } as ActionDeps;
      return { ...made, deps };
    };
    const unlisted = withList(["someone-else@example.test"]);
    await expect(
      invokeApiAction(create, user(), unlisted.deps, { name: "Acme" }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(unlisted.calls).toEqual([]);
    const listed = withList(["ann@example.test"]);
    await expect(invokeApiAction(create, user(), listed.deps, { name: "Acme" })).resolves.toEqual(
      expect.objectContaining({ id: "wsp_new" }),
    );
  });

  it("answers an internal error, not an ActionError, when the new project's store did not get the sender setup", async () => {
    const workspace = {
      id: "wsp_new",
      name: "Acme",
      role: "admin" as const,
      createdAt: 1_000,
      sendApprovalRequired: false,
    };
    const { deps, replicated } = createDeps(
      { status: "created", workspace, project, organizationId: "org_new" },
      ["prj_new"],
    );
    const refused = invokeApiAction(create, user(), deps, { name: "Acme", idempotencyKey: "k1" });
    await expect(refused).rejects.toThrow(/retry with the same idempotency key/);
    await expect(refused).rejects.not.toBeInstanceOf(ActionError);
    expect(replicated).toEqual([]);
  });

  describe("the funnel count (ADR 0080)", () => {
    const workspace = {
      id: "wsp_new",
      name: "Acme",
      role: "admin" as const,
      createdAt: 1_000,
      sendApprovalRequired: false,
    };
    const created = { status: "created", workspace, project, organizationId: "org_new" } as const;

    it("counts workspace_created, with no identifier, for a workspace the call created with its own organization", async () => {
      const counted: Array<{ step: FunnelStep; at: number }> = [];
      const made = createDeps(created);
      const deps = {
        ...made.deps,
        funnelCounts: { count: (step: FunnelStep, at: number) => void counted.push({ step, at }) },
      };
      await invokeApiAction(create, user(), deps, { name: "Acme" });
      expect(counted).toEqual([{ step: "workspace_created", at: 1_000 }]);
    });

    it("counts nothing for a workspace added to an existing organization", async () => {
      const counted: FunnelStep[] = [];
      const made = createDeps({ ...created, organizationId: "org_ann" });
      const deps = {
        ...made.deps,
        funnelCounts: { count: (step: FunnelStep) => void counted.push(step) },
      };
      await invokeApiAction(create, user(), deps, { name: "Acme", organizationId: "org_ann" });
      expect(counted).toEqual([]);
    });

    it("counts nothing for a replay, which created nothing", async () => {
      const counted: FunnelStep[] = [];
      const made = createDeps({
        status: "duplicate",
        workspace: { id: "wsp_first", name: "Acme", createdAt: 500, sendApprovalRequired: false },
        callerRole: "admin",
        project: { id: "prj_first", createdAt: 500 },
        organizationId: "org_first",
      });
      const deps = {
        ...made.deps,
        funnelCounts: { count: (step: FunnelStep) => void counted.push(step) },
      };
      await invokeApiAction(create, user(), deps, { name: "Acme", idempotencyKey: "k1" });
      expect(counted).toEqual([]);
    });

    it("still creates the workspace when counting throws", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const made = createDeps(created);
      const deps = {
        ...made.deps,
        funnelCounts: {
          count: () => {
            throw new Error("down");
          },
        },
      };
      await expect(invokeApiAction(create, user(), deps, { name: "Acme" })).resolves.toMatchObject({
        id: "wsp_new",
        projectId: "prj_new",
      });
      expect(made.replicated).toEqual([{ projectId: "prj_new", input: replica }]);
      vi.restoreAllMocks();
    });
  });

  describe("a repeated idempotency key", () => {
    const first = { id: "wsp_first", name: "Acme", createdAt: 500, sendApprovalRequired: false };
    const firstProject = { id: "prj_first", createdAt: 500 };
    const duplicate = (
      callerRole: WorkspaceRole | null,
      organizationId: string | null = "org_first",
    ) =>
      ({
        status: "duplicate",
        workspace: first,
        callerRole,
        project: firstProject,
        organizationId,
      }) as const;

    // Copying again on a replay is how a retry finishes a call whose copy failed.
    it("returns the first workspace and its project when the name is the same, and copies its setup again", async () => {
      const { deps, replicated, trackingReads } = createDeps(duplicate("member"));
      await expect(
        invokeApiAction(create, user(), deps, { name: "Acme ", idempotencyKey: "k1" }),
      ).resolves.toEqual({
        ...first,
        role: "member",
        projectId: "prj_first",
        tracking,
        organizationId: "org_first",
      });
      expect(replicated).toEqual([{ projectId: "prj_first", input: replica }]);
      // A replay shows the tracking the project's store has now.
      expect(trackingReads).toEqual([
        expect.objectContaining({ workspaceId: "wsp_first", projectId: "prj_first" }),
      ]);
    });

    it("answers conflict for a workspace created before workspaces got their project", async () => {
      const { deps, replicated } = createDeps({ ...duplicate("admin"), project: null });
      await expect(
        invokeApiAction(create, user(), deps, { name: "Acme", idempotencyKey: "k1" }),
      ).rejects.toMatchObject({
        code: "conflict",
        message: expect.stringMatching(/projects\.create/),
      });
      expect(replicated).toEqual([]);
    });

    it("answers conflict when the name differs, rather than ignore it", async () => {
      const { deps } = createDeps(duplicate("admin"));
      await expect(
        invokeApiAction(create, user(), deps, { name: "Other", idempotencyKey: "k1" }),
      ).rejects.toMatchObject({ code: "conflict" });
    });

    it("answers the first workspace with no organization when an older build left it unlinked", async () => {
      const { deps } = createDeps(duplicate("admin", null));
      await expect(
        invokeApiAction(create, user(), deps, { name: "Acme", idempotencyKey: "k1" }),
      ).resolves.toMatchObject({ id: "wsp_first", organizationId: null });
      // Naming an organization, it is not the same request.
      await expect(
        invokeApiAction(create, user(), deps, {
          name: "Acme",
          idempotencyKey: "k1",
          organizationId: "org_first",
        }),
      ).rejects.toMatchObject({ code: "conflict" });
    });

    it("answers conflict when the first call made the workspace in another organization", async () => {
      const { deps, replicated } = createDeps(duplicate("admin", "org_first"));
      const refused = invokeApiAction(create, user(), deps, {
        name: "Acme",
        idempotencyKey: "k1",
        organizationId: "org_other",
      });
      await expect(refused).rejects.toMatchObject({ code: "conflict" });
      await expect(refused).rejects.not.toThrow(/org_first/);
      expect(replicated).toEqual([]);
      // The same organization is the same request.
      await expect(
        invokeApiAction(create, user(), deps, {
          name: "Acme",
          idempotencyKey: "k1",
          organizationId: "org_first",
        }),
      ).resolves.toMatchObject({ id: "wsp_first", organizationId: "org_first" });
    });

    it("answers conflict once the creator is no longer a member, and reveals nothing of it", async () => {
      const { deps, replicated } = createDeps(duplicate(null));
      const refused = invokeApiAction(create, user(), deps, { name: "Acme", idempotencyKey: "k1" });
      await expect(refused).rejects.toMatchObject({ code: "conflict" });
      await expect(refused).rejects.not.toThrow(/wsp_|prj_/);
      expect(replicated).toEqual([]);
    });
  });

  it("answers workspace_limit_reached over the cap", async () => {
    const { deps } = createDeps({ status: "limit_reached" });
    await expect(invokeApiAction(create, user(), deps, { name: "Acme" })).rejects.toMatchObject({
      code: "workspace_limit_reached",
    });
  });

  /** Deps whose store fails the test if a refused name ever reaches it. */
  const unreachableStore = () =>
    membershipDeps(new Map(), {
      workspaces: {
        store: {
          create: () => {
            throw new Error("a refused name reached the store");
          },
        } as unknown as WorkspaceStore,
        maxPerUser: 3,
        installationAdmins: [],
        directMemberAdd: true,
        signInList: null,
        senderSetup: {} as SenderSetupStore,
        providerRegions: null,
        sendingDomains: {
          limits: DEFAULT_SENDING_DOMAIN_LIMITS,
          screening: noAbuseScreening,
          store: unusedProvisioningStore,
          provisioning: () => null,
        },
      },
    });

  it.each([
    ["empty", "   "],
    ["a line break", "Acme\r\nInjected"],
    ["a control character", "Acme\u0007"],
    ["a bidi override", "Acme\u202Egnp.exe"],
    ["a bidi isolate", "\u2066Acme\u2069"],
    ["only a zero-width space", "\u200B"],
    ["a zero-width joiner", "Ac\u200Dme"],
    ["a word joiner", "Acme\u2060"],
    ["a byte order mark", "Ac\uFEFFme"],
    ["a soft hyphen", "Ac\u00ADme"],
    ["an Arabic letter mark", "Acme\u061C"],
    ["a line separator", "Acme\u2028x"],
    ["a paragraph separator", "Acme\u2029x"],
    ["a tag character", "Acme\u{E0041}"],
  ])("refuses a name that is %s, before the store", async (_label, name) => {
    await expect(
      invokeApiAction(create, user(), unreachableStore(), { name }),
    ).rejects.toMatchObject({ code: "validation_error", issues: [{ path: "name" }] });
  });
});

// Fitness checks on the declarations (ADR 0041).
describe("action principals", () => {
  it.each(apiActions.map((a) => [a.name, a] as const))(
    "%s declares a valid principal, target, and role",
    (_name, action) => {
      const declared = { principal: action.principal, target: action.target };
      // ADR 0041: every project action accepts a key or a session, except key management,
      // which no key may do; of the workspace actions, the sending domains (ADR 0039, by its
      // amendment of 2026-11-28 to ADR 0041) too; the rest are session-only.
      if (
        (action.target === "project" && !action.name.startsWith("apiKeys.")) ||
        action.name.startsWith("sendingDomains.")
      ) {
        expect(declared.principal).toBe("any");
      } else expect(declared.principal).toBe("user");
      // Neither an actor nor an organization action takes a workspace role (ADR 0068).
      expect(action.role === null).toBe(
        action.target === "actor" || action.target === "organization",
      );
    },
  );

  it.each(apiActions.filter((a) => a.principal === "user").map((a) => [a.name, a] as const))(
    "%s says it needs a signed-in user, and declares the session refusals",
    (_name, action) => {
      expect(action.description).toContain("Needs a signed-in user's session");
      expect(action.scope).toBeNull();
      if (action.target === "workspace" || action.target === "organization") {
        expect(action.errors).toEqual(expect.arrayContaining(["validation_error", "not_found"]));
      }
    },
  );

  it.each(apiActions.filter((a) => a.principal === "any").map((a) => [a.name, a] as const))(
    "%s declares the refusals of a session's project header, and no session-only sentence",
    (_name, action) => {
      expect(action.description).not.toContain("Needs a signed-in user's session");
      expect(action.errors).toEqual(
        expect.arrayContaining(["validation_error", "not_found", "forbidden"]),
      );
    },
  );
});

// A declaration that pairs a target with the wrong principal is a bug: it is
// refused, so no handler receives a scope for another target.
describe("a mismatched target and principal", () => {
  it("never gives a project action's handler a session's workspace", async () => {
    const { action, scopes } = probeSessionAction({ target: "workspace", role: "member" }, "GET");
    // A session-only project action is allowed, so this resolves the project header, not the workspace one.
    const relabeled = { ...action, target: "project" } as unknown as ApiAction;
    const deps = membershipDeps(new Map([["wsp_a", "admin"]]));
    await expect(invokeApiAction(relabeled, user("wsp_a"), deps, {})).rejects.toMatchObject({
      code: "validation_error",
      message: `the ${PROJECT_HEADER} header is required`,
    });
    expect(scopes).toEqual([]);
  });

  it("never gives a workspace action's handler a key's project", async () => {
    const { action, calls } = probeApiAction();
    const mismatched = { ...action, target: "workspace" } as unknown as ApiAction;
    await expect(
      invokeApiAction(
        mismatched,
        keyCaller,
        { apiAccess: unrestrictedApiAccess, clock: { now: () => 0 } } as unknown as ActionDeps,
        {
          n: 1,
        },
      ),
    ).rejects.toThrow("is a workspace action declared for project_key, not user");
    expect(calls).toEqual([]);
  });

  it("never runs a key's action declared without an API scope", async () => {
    const { action, calls } = probeApiAction();
    const scopeless = { ...action, scope: null } as unknown as ApiAction;
    await expect(
      invokeApiAction(
        scopeless,
        keyCaller,
        { apiAccess: unrestrictedApiAccess, clock: { now: () => 0 } } as unknown as ActionDeps,
        {
          n: 1,
        },
      ),
    ).rejects.toThrow("must declare an API scope exactly when a project key may call it");
    expect(calls).toEqual([]);
  });

  it("never gives a workspace action's handler a scope no role check guarded", async () => {
    const { action, scopes } = probeSessionAction({ target: "workspace", role: "member" }, "GET");
    const roleless = { ...action, role: null } as unknown as ApiAction;
    const deps = membershipDeps(new Map([["wsp_a", "member"]]));
    await expect(invokeApiAction(roleless, user("wsp_a"), deps, {})).rejects.toThrow(
      "must declare a role exactly when its target takes one",
    );
    expect(scopes).toEqual([]);
  });

  it("never runs a session's action declared with an API scope", async () => {
    const { action, scopes } = probeSessionAction({ target: "actor" }, "GET");
    const scoped = { ...action, scope: "read" } as unknown as ApiAction;
    await expect(
      invokeApiAction(
        scoped,
        user(),
        { apiAccess: unrestrictedApiAccess, clock: { now: () => 0 } } as unknown as ActionDeps,
        {},
      ),
    ).rejects.toThrow("must declare an API scope exactly when a project key may call it");
    expect(scopes).toEqual([]);
  });

  it("never runs an actor action declared with a role", async () => {
    const { action, scopes } = probeSessionAction({ target: "actor" }, "GET");
    const withRole = { ...action, role: "member" } as unknown as ApiAction;
    await expect(
      invokeApiAction(
        withRole,
        user(),
        { apiAccess: unrestrictedApiAccess, clock: { now: () => 0 } } as unknown as ActionDeps,
        {},
      ),
    ).rejects.toThrow("must declare a role exactly when its target takes one");
    expect(scopes).toEqual([]);
  });

  it("refuses an unknown target by name", async () => {
    const { action, scopes } = probeSessionAction({ target: "actor" }, "GET");
    const unknown = { ...action, target: "toString" } as unknown as ApiAction;
    await expect(
      invokeApiAction(
        unknown,
        user(),
        { apiAccess: unrestrictedApiAccess, clock: { now: () => 0 } } as unknown as ActionDeps,
        {},
      ),
    ).rejects.toThrow("probes.session has an unknown target toString");
    expect(scopes).toEqual([]);
  });

  it("refuses a mismatched declaration when it is defined, not only when it is called", () => {
    const { action } = probeSessionAction({ target: "actor" }, "GET");
    expect(() =>
      defineApiAction({ ...action, target: "project" } as unknown as Parameters<
        typeof defineApiAction
      >[0]),
    ).toThrow("must declare a role exactly when its target takes one");
  });
});

describe("the registry's declarations", () => {
  it.each(apiActions.map((a) => [a.name, a] as const))(
    "%s pairs its target, principal, scope, and role as the target rules allow",
    (_name, action) => {
      expect(() => assertDeclarationAllowed(action)).not.toThrow();
    },
  );

  it("end a session-only description with the caller sentence once, even when defined again", () => {
    const { action } = probeSessionAction({ target: "actor" }, "GET");
    const again = defineApiAction(action as unknown as Parameters<typeof defineApiAction>[0]);
    const sentence = "Needs a signed-in user's session";
    expect(again.description.split(sentence)).toHaveLength(2);
  });
});

describe("the CSRF refusals", () => {
  it.each(apiActions.filter((a) => a.method !== "GET").map((a) => [a.name, a] as const))(
    "%s declares them, since REST checks them on every write before the action",
    (_name, action) => {
      expect(action.errors).toEqual(
        expect.arrayContaining(["forbidden", "unsupported_media_type"]),
      );
    },
  );
});
