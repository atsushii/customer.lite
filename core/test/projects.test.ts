// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  actions,
  invokeApiAction,
  type ActionDeps,
  type ApiAction,
  type ProjectRecord,
  type UserCaller,
  type WorkspaceRole,
  type WorkspaceStore,
} from "../src/index";

// A workspace's projects (ADR 0041) on the one dispatch path: who may call
// each action, what reaches the store, how the store's answers map to errors,
// and that a new project's store receives the workspace's sender setup. The
// one-project rule and the acting-admin check are the store's conditional
// statement, tested by the workspace store contract.

const action = (name: string) => actions.find((a) => a.name === name) as ApiAction;
const [create, list] = ["projects.create", "projects.list"].map(action) as [ApiAction, ApiAction];

const ann = (workspace = "wsp_a"): UserCaller => ({
  principal: "user",
  credential: "session",
  userId: "usr_ann",
  signInMethod: "email_code",
  selectedWorkspaceId: workspace,
  selectedProjectId: undefined,
});
/** The scope core/auth mints for Ann's session in `wsp_a`. */
const annScope = { workspaceId: "wsp_a", userId: "usr_ann" };
const project: ProjectRecord = { id: "prj_new", createdAt: 1_000 };
/** The tracking settings in `prj_new`'s store, which every view of the project shows. */
const tracking = { opens: true, clicks: false };
const projectView = { ...project, tracking };
/** The workspace's current sender setup, as the control plane gives it. */
const replica = {
  version: 4,
  providerTenant: null,
  providerRegion: "eu-west-1",
  sendingDomains: [{ domain: "example.test", status: "verified" }],
};

/**
 * Ann's role in `wsp_a` only; a store that records each call and answers with
 * `answers`; and the sender setup, whose replication to each project store is
 * recorded, failing for the projects in `failing` (a test may empty it to
 * let a retry succeed). `listed` is the projects the control plane lists.
 */
function deps(
  annRole: WorkspaceRole,
  answers: Partial<Record<keyof WorkspaceStore, unknown>> = {},
  failing: string[] = [],
  listed: string[] = ["prj_new"],
) {
  const calls: Array<[string, ...unknown[]]> = [];
  const replicated: Array<{ projectId: string; input: unknown }> = [];
  /** The project stores the tracking settings were read from, by workspace and project. */
  const trackingReads: Array<{ workspaceId: string; projectId: string }> = [];
  const store = new Proxy({} as WorkspaceStore, {
    get:
      (_target, method: string) =>
      async (...args: unknown[]) => {
        calls.push([method, ...args]);
        if (!(method in answers)) throw new Error(`unexpected store call ${method}`);
        return answers[method as keyof WorkspaceStore];
      },
  });
  const value = {
    controlStore: {
      findMembershipRole: async (workspaceId: string, userId: string) =>
        workspaceId === "wsp_a" && userId === "usr_ann" ? annRole : null,
    },
    executor: {
      execute: async (
        scope: { workspaceId: string; projectId: string },
        command: string,
        input: unknown,
      ) => {
        if (command === "getTrackingSettings") {
          trackingReads.push({ workspaceId: scope.workspaceId, projectId: scope.projectId });
          return tracking;
        }
        if (command !== "replaceSenderReplica") throw new Error(`unexpected command ${command}`);
        if (failing.includes(scope.projectId)) throw new Error("project store unavailable");
        replicated.push({ projectId: scope.projectId, input });
      },
    },
    ids: { next: (prefix: string) => `${prefix}_new`, secret: () => "" },
    clock: { now: () => 1_000 },
    workspaces: {
      store,
      maxPerUser: 3,
      installationAdmins: [],
      directMemberAdd: true,
      signInList: null,
      senderSetup: {
        replicaOf: async (workspaceId: string) => (workspaceId === "wsp_a" ? replica : null),
        listProjects: async (workspaceId: string) =>
          workspaceId === "wsp_a" ? listed.map((projectId) => ({ workspaceId, projectId })) : [],
      },
      providerRegions: null,
    },
  } as unknown as ActionDeps;
  return { deps: value, calls, replicated, trackingReads };
}

describe("projects.create", () => {
  it("creates the workspace's project and gives its store the workspace's sender setup", async () => {
    const {
      deps: d,
      calls,
      replicated,
      trackingReads,
    } = deps("admin", {
      createProject: { status: "created", project },
    });
    await expect(invokeApiAction(create, ann(), d, { idempotencyKey: "k1" })).resolves.toEqual({
      ...project,
      tracking: { opens: true, clicks: true },
    });
    expect(calls).toEqual([
      ["createProject", annScope, { id: "prj_new", createdAt: 1_000, idempotencyKey: "k1" }],
    ]);
    expect(replicated).toEqual([{ projectId: "prj_new", input: replica }]);
    // A new project has the default tracking, answered without reading its store (ADR 0046).
    expect(trackingReads).toEqual([]);
  });

  it("returns the project a repeated idempotency key created, and replicates again", async () => {
    const {
      deps: d,
      replicated,
      trackingReads,
    } = deps("admin", {
      createProject: { status: "duplicate", project },
    });
    await expect(invokeApiAction(create, ann(), d, { idempotencyKey: "k1" })).resolves.toEqual(
      projectView,
    );
    expect(replicated).toEqual([{ projectId: "prj_new", input: replica }]);
    // A replay shows the tracking the project's store has now, which may differ from the default.
    expect(trackingReads).toEqual([{ workspaceId: "wsp_a", projectId: "prj_new" }]);
  });

  it("answers conflict when the workspace already has a project, after writing its sender setup", async () => {
    const { deps: d, replicated } = deps("admin", { createProject: { status: "has_project" } });
    await expect(invokeApiAction(create, ann(), d, {})).rejects.toMatchObject({
      code: "conflict",
      message: "this workspace already has a project; a workspace has one project for now",
    });
    expect(replicated).toEqual([{ projectId: "prj_new", input: replica }]);
  });

  it("refuses a member with forbidden, before the store", async () => {
    const { deps: d, calls } = deps("member");
    await expect(invokeApiAction(create, ann(), d, {})).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(calls).toEqual([]);
  });

  it("answers forbidden when the caller stopped being an admin before the write", async () => {
    const { deps: d, replicated } = deps("admin", { createProject: { status: "actor_not_admin" } });
    await expect(invokeApiAction(create, ann(), d, {})).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(replicated).toEqual([]);
  });

  it("fails when the new project's store did not get the sender setup; a keyless retry writes it and answers conflict", async () => {
    const failing = ["prj_new"];
    const answers: Partial<Record<keyof WorkspaceStore, unknown>> = {
      createProject: { status: "created", project },
    };
    const { deps: d, replicated } = deps("admin", answers, failing);
    await expect(invokeApiAction(create, ann(), d, {})).rejects.toThrow(
      "the project's sender setup was not written; retry to finish it",
    );
    expect(replicated).toEqual([]);
    failing.length = 0;
    answers.createProject = { status: "has_project" };
    await expect(invokeApiAction(create, ann(), d, {})).rejects.toMatchObject({ code: "conflict" });
    expect(replicated).toEqual([{ projectId: "prj_new", input: replica }]);
  });

  it("fails while the sender setup still cannot be written, also when the workspace has its project", async () => {
    const { deps: d } = deps("admin", { createProject: { status: "has_project" } }, ["prj_new"]);
    await expect(invokeApiAction(create, ann(), d, {})).rejects.toThrow(
      "the project's sender setup was not written; retry to finish it",
    );
  });

  it("fails a keyed create whose copy failed, and the retry with the key returns the project", async () => {
    const failing = ["prj_new"];
    const answers: Partial<Record<keyof WorkspaceStore, unknown>> = {
      createProject: { status: "created", project },
    };
    const { deps: d, replicated } = deps("admin", answers, failing);
    await expect(invokeApiAction(create, ann(), d, { idempotencyKey: "k1" })).rejects.toThrow(
      "the project's sender setup was not written; retry to finish it",
    );
    failing.length = 0;
    answers.createProject = { status: "duplicate", project };
    await expect(invokeApiAction(create, ann(), d, { idempotencyKey: "k1" })).resolves.toEqual(
      projectView,
    );
    expect(replicated).toEqual([{ projectId: "prj_new", input: replica }]);
  });

  it("fails a keyed replay while the sender setup still cannot be written", async () => {
    const { deps: d } = deps("admin", { createProject: { status: "duplicate", project } }, [
      "prj_new",
    ]);
    await expect(invokeApiAction(create, ann(), d, { idempotencyKey: "k1" })).rejects.toThrow(
      "the project's sender setup was not written; retry to finish it",
    );
  });

  it("fails when the control plane does not list the new project, so no copy reached it", async () => {
    const { deps: d, replicated } = deps(
      "admin",
      { createProject: { status: "created", project } },
      [],
      [],
    );
    await expect(invokeApiAction(create, ann(), d, {})).rejects.toThrow(
      "the project's sender setup was not written; retry to finish it",
    );
    expect(replicated).toEqual([]);
  });

  it("refuses unknown fields, so no input names a project ID", async () => {
    const { deps: d, calls } = deps("admin");
    await expect(invokeApiAction(create, ann(), d, { id: "prj_mine" })).rejects.toMatchObject({
      code: "validation_error",
    });
    expect(calls).toEqual([]);
  });
});

describe("projects.list", () => {
  it("lists the workspace's projects to a member, each with the tracking its own store has", async () => {
    const { deps: d, calls, trackingReads } = deps("member", { listProjects: [project] });
    await expect(invokeApiAction(list, ann(), d, {})).resolves.toEqual({
      projects: [projectView],
    });
    expect(calls).toEqual([["listProjects", annScope]]);
    expect(trackingReads).toEqual([{ workspaceId: "wsp_a", projectId: "prj_new" }]);
  });

  it.each([create, list].map((a) => [a.name, a] as const))(
    "%s answers not_found for a workspace the caller is not a member of, before the store",
    async (_name, a) => {
      const { deps: d, calls } = deps("admin");
      await expect(invokeApiAction(a, ann("wsp_b"), d, {})).rejects.toMatchObject({
        code: "not_found",
        message: "workspace not found",
      });
      expect(calls).toEqual([]);
    },
  );
});
