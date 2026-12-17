// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  actions,
  invokeApiAction,
  type ActionDeps,
  type ApiAction,
  type ApiScope,
  type GrantCaller,
  type UserCaller,
  type WorkspaceRole,
  unrestrictedApiAccess,
} from "../src/index";
import { scopeForTest } from "../src/testing";

// projects.setTracking (ADR 0046) on the one dispatch path: only an admin, and
// only with the admin scope, changes the tracking of the project the caller
// reaches, which is the only store it writes.

const setTracking = actions.find((a) => a.name === "projects.setTracking") as ApiAction;
const getTracking = actions.find((a) => a.name === "projects.getTracking") as ApiAction;
const on = { opens: true, clicks: true };
const off = { opens: false, clicks: true };

const key = (apiScopes: readonly ApiScope[]) => ({
  principal: "project_key" as const,
  credential: "api_key" as const,
  keyId: "key_test",
  scope: scopeForTest("wsp_a", "prj_a1"),
  apiScopes,
});
const session = (projectId = "prj_a1"): UserCaller => ({
  principal: "user",
  credential: "session",
  userId: "usr_ann",
  signInMethod: "email_code",
  selectedWorkspaceId: undefined,
  selectedProjectId: projectId,
});
const grant = (apiScopes: readonly ApiScope[]): GrantCaller => ({
  principal: "user",
  credential: "oauth_grant",
  userId: "usr_ann",
  grantId: "grt_1",
  scope: scopeForTest("wsp_a", "prj_a1"),
  apiScopes,
  selectedWorkspaceId: undefined,
  selectedProjectId: undefined,
});

/** Ann has `role` in `wsp_a` (projects `prj_a1`); `prj_b1` is in `wsp_b`. Records each command. */
function deps(role: WorkspaceRole) {
  const commands: Array<{ projectId: string; command: string; input: unknown }> = [];
  const projects = new Map([
    ["prj_a1", { workspaceId: "wsp_a", projectId: "prj_a1" }],
    ["prj_b1", { workspaceId: "wsp_b", projectId: "prj_b1" }],
  ]);
  const value = {
    apiAccess: unrestrictedApiAccess,
    clock: { now: () => 0 },
    controlStore: {
      findMembershipRole: async (workspaceId: string) => (workspaceId === "wsp_a" ? role : null),
      findProjectRole: async (projectId: string, userId: string) => {
        const project = projects.get(projectId);
        return project?.workspaceId === "wsp_a" && userId === "usr_ann" ? { project, role } : null;
      },
    },
    executor: {
      execute: async (scope: { projectId: string }, command: string, input: unknown) => {
        commands.push({ projectId: scope.projectId, command, input });
        return command === "getTrackingSettings" ? off : input;
      },
    },
  } as unknown as ActionDeps;
  return { deps: value, commands };
}

describe("projects.setTracking", () => {
  it("lets an admin's session set the selected project's tracking, in that project's store", async () => {
    const { deps: d, commands } = deps("admin");
    await expect(invokeApiAction(setTracking, session(), d, off)).resolves.toEqual({
      projectId: "prj_a1",
      tracking: off,
    });
    // The change is recorded as the session's user (ADR 0057).
    expect(commands).toEqual([
      {
        projectId: "prj_a1",
        command: "setTrackingSettings",
        input: { ...off, by: { kind: "user", id: "usr_ann" } },
      },
    ]);
  });

  it("refuses a member with forbidden, before the store", async () => {
    const { deps: d, commands } = deps("member");
    await expect(invokeApiAction(setTracking, session(), d, off)).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(commands).toEqual([]);
  });

  it("answers a project of another workspace as not found, before the store", async () => {
    const { deps: d, commands } = deps("admin");
    await expect(invokeApiAction(setTracking, session("prj_b1"), d, off)).rejects.toMatchObject({
      code: "not_found",
    });
    expect(commands).toEqual([]);
  });

  it("needs the admin scope: an admin's grant or key without it is refused", async () => {
    const { deps: d, commands } = deps("admin");
    for (const caller of [grant(["read", "write", "send"]), key(["read", "write", "send"])]) {
      await expect(invokeApiAction(setTracking, caller, d, off)).rejects.toMatchObject({
        code: "forbidden",
      });
    }
    expect(commands).toEqual([]);
    await expect(invokeApiAction(setTracking, grant(["admin"]), d, on)).resolves.toEqual({
      projectId: "prj_a1",
      tracking: on,
    });
    await expect(invokeApiAction(setTracking, key(["admin"]), d, on)).resolves.toMatchObject({
      tracking: on,
    });
  });

  it.each([
    ["a missing field", { opens: false }],
    ["a value that is not a boolean", { opens: "false", clicks: true }],
    ["an unknown field, such as a project ID", { ...off, projectId: "prj_b1" }],
  ])("refuses %s with validation_error, before the store", async (_case, input) => {
    const { deps: d, commands } = deps("admin");
    await expect(invokeApiAction(setTracking, session(), d, input)).rejects.toMatchObject({
      code: "validation_error",
    });
    expect(commands).toEqual([]);
  });
});

describe("projects.getTracking", () => {
  it("lets a member read the selected project's tracking, from that project's store", async () => {
    const { deps: d, commands } = deps("member");
    await expect(invokeApiAction(getTracking, session(), d, {})).resolves.toEqual({
      projectId: "prj_a1",
      tracking: off,
    });
    expect(commands).toEqual([{ projectId: "prj_a1", command: "getTrackingSettings", input: {} }]);
  });

  it("lets a key or grant with the read scope read it, and answers another workspace's project as not found", async () => {
    const { deps: d, commands } = deps("member");
    for (const caller of [key(["read"]), grant(["read"])]) {
      await expect(invokeApiAction(getTracking, caller, d, {})).resolves.toMatchObject({
        projectId: "prj_a1",
      });
    }
    await expect(invokeApiAction(getTracking, session("prj_b1"), d, {})).rejects.toMatchObject({
      code: "not_found",
    });
    expect(commands.map((c) => c.projectId)).toEqual(["prj_a1", "prj_a1"]);
  });
});
