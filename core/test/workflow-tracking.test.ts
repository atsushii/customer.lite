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

// workflows.setTracking (ADR 0046, amendment of 2026-11-23) on the one dispatch path: only an
// admin, and only with the admin scope, changes a workflow's tracking, in the store of the
// project the caller reaches. It applies at once: it makes no version and needs no approval.

const setTracking = actions.find((a) => a.name === "workflows.setTracking") as ApiAction;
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
        if (command !== "setWorkflowTracking") throw new Error(`unexpected ${command}`);
        const { id, opens, clicks } = input as { id: string; opens: boolean; clicks: boolean };
        return id === "welcome" ? { opens, clicks } : null;
      },
    },
  } as unknown as ActionDeps;
  return { deps: value, commands };
}

describe("workflows.setTracking", () => {
  it("lets an admin's session set a workflow's tracking, in the selected project's store", async () => {
    const { deps: d, commands } = deps("admin");
    await expect(
      invokeApiAction(setTracking, session(), d, { id: "welcome", ...off }),
    ).resolves.toEqual({ workflowId: "welcome", tracking: off });
    expect(commands).toEqual([
      {
        projectId: "prj_a1",
        command: "setWorkflowTracking",
        // The change is recorded as the caller's (ADR 0057).
        input: { id: "welcome", ...off, by: { kind: "user", id: "usr_ann" } },
      },
    ]);
  });

  it("answers a workflow the project does not have as not found", async () => {
    const { deps: d } = deps("admin");
    await expect(
      invokeApiAction(setTracking, session(), d, { id: "other", ...off }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses a member with forbidden, before the store", async () => {
    const { deps: d, commands } = deps("member");
    await expect(
      invokeApiAction(setTracking, session(), d, { id: "welcome", ...off }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(commands).toEqual([]);
  });

  it("answers a project of another workspace as not found, before the store", async () => {
    const { deps: d, commands } = deps("admin");
    await expect(
      invokeApiAction(setTracking, session("prj_b1"), d, { id: "welcome", ...off }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(commands).toEqual([]);
  });

  it("needs the admin scope: an admin's grant or key without it is refused", async () => {
    const { deps: d, commands } = deps("admin");
    for (const caller of [grant(["read", "write", "send"]), key(["read", "write", "send"])]) {
      await expect(
        invokeApiAction(setTracking, caller, d, { id: "welcome", ...off }),
      ).rejects.toMatchObject({ code: "forbidden" });
    }
    expect(commands).toEqual([]);
    for (const caller of [grant(["admin"]), key(["admin"])]) {
      await expect(
        invokeApiAction(setTracking, caller, d, { id: "welcome", ...on }),
      ).resolves.toEqual({ workflowId: "welcome", tracking: on });
    }
  });

  it.each([
    ["a missing field", { id: "welcome", opens: false }],
    ["a value that is not a boolean", { id: "welcome", opens: "false", clicks: true }],
    ["an unknown field, such as a project ID", { id: "welcome", ...off, projectId: "prj_b1" }],
    ["an empty workflow ID", { id: "", ...off }],
  ])("refuses %s with validation_error, before the store", async (_case, input) => {
    const { deps: d, commands } = deps("admin");
    await expect(invokeApiAction(setTracking, session(), d, input)).rejects.toMatchObject({
      code: "validation_error",
    });
    expect(commands).toEqual([]);
  });
});
