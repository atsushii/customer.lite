// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  actions,
  API_SCOPES,
  invokeApiAction,
  type ActionDeps,
  type ApiAction,
  type ApiCaller,
  type WorkspaceRole,
  type WorkspaceStore,
} from "../src/index";
import { scopeForTest } from "../src/testing";

// workspaces.setSendApproval (ADR 0044, ADR 0060): only a signed-in admin turns
// send approval on or off; no project key or MCP grant reaches it, in either
// direction, so the user's AI cannot turn off the check that holds it back.

const setSendApproval = actions.find((a) => a.name === "workspaces.setSendApproval") as ApiAction;

const session = (workspace = "wsp_a"): ApiCaller => ({
  principal: "user",
  credential: "session",
  userId: "usr_ann",
  signInMethod: "email_code",
  selectedWorkspaceId: workspace,
  selectedProjectId: undefined,
});
const scope = scopeForTest("wsp_a", "prj_a");
const projectKey: ApiCaller = {
  principal: "project_key",
  credential: "api_key",
  keyId: "key_a",
  scope,
  apiScopes: API_SCOPES,
};
// A grant of Ann's, who is an admin: it acts as her, and is refused all the same.
const grant: ApiCaller = {
  principal: "user",
  credential: "oauth_grant",
  grantId: "grt_a",
  userId: "usr_ann",
  scope,
  apiScopes: API_SCOPES,
  selectedWorkspaceId: undefined,
  selectedProjectId: undefined,
};
const workspace = { id: "wsp_a", name: "Acme", createdAt: 7, sendApprovalRequired: true };

/** Ann's role in `wsp_a` only, and a store that records each call and answers with `answer`. */
function deps(annRole: WorkspaceRole, answer?: unknown) {
  const calls: unknown[][] = [];
  const store = {
    setSendApprovalRequired: async (...args: unknown[]) => {
      calls.push(args);
      if (answer === undefined) throw new Error("unexpected store call");
      return answer;
    },
  } as unknown as WorkspaceStore;
  const value = {
    controlStore: {
      findMembershipRole: async (workspaceId: string, userId: string) =>
        workspaceId === "wsp_a" && userId === "usr_ann" ? annRole : null,
    },
    clock: { now: () => 1_000 },
    ids: { next: (prefix: string) => `${prefix}_new` },
    workspaces: { store },
  } as unknown as ActionDeps;
  return { deps: value, calls };
}

describe("workspaces.setSendApproval", () => {
  it.each([true, false])(
    "sets it for an admin's session in the selected workspace, recording the change (required: %s)",
    async (required) => {
      const { deps: d, calls } = deps("admin", {
        status: "updated",
        workspace: { ...workspace, sendApprovalRequired: required },
      });
      await expect(invokeApiAction(setSendApproval, session(), d, { required })).resolves.toEqual({
        id: "wsp_a",
        name: "Acme",
        createdAt: 7,
        sendApprovalRequired: required,
      });
      expect(calls).toEqual([
        [
          { workspaceId: "wsp_a", userId: "usr_ann" },
          required,
          { id: "chg_new", createdAt: 1_000 },
        ],
      ]);
    },
  );

  it.each([
    ["a project key", projectKey],
    ["an MCP grant of an admin", grant],
  ])("refuses %s with forbidden in both directions, before the store", async (_label, caller) => {
    for (const required of [true, false]) {
      const { deps: d, calls } = deps("admin");
      await expect(invokeApiAction(setSendApproval, caller, d, { required })).rejects.toMatchObject(
        { code: "forbidden" },
      );
      expect(calls).toEqual([]);
    }
  });

  it("refuses a member's session with forbidden, before the store", async () => {
    const { deps: d, calls } = deps("member");
    await expect(
      invokeApiAction(setSendApproval, session(), d, { required: false }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(calls).toEqual([]);
  });

  it("answers not_found for a workspace the caller is not a member of, before the store", async () => {
    const { deps: d, calls } = deps("admin");
    await expect(
      invokeApiAction(setSendApproval, session("wsp_b"), d, { required: true }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(calls).toEqual([]);
  });

  it("answers forbidden when the caller stopped being an admin before the write", async () => {
    const { deps: d } = deps("admin", { status: "actor_not_admin" });
    await expect(
      invokeApiAction(setSendApproval, session(), d, { required: true }),
    ).rejects.toMatchObject({ code: "forbidden", message: "this action needs the admin role" });
  });

  it.each([
    ["no value", {}],
    ["a string", { required: "true" }],
    ["a workspace in the body", { required: true, workspaceId: "wsp_b" }],
  ])("refuses %s with validation_error, before the store", async (_label, input) => {
    const { deps: d, calls } = deps("admin");
    await expect(invokeApiAction(setSendApproval, session(), d, input)).rejects.toMatchObject({
      code: "validation_error",
    });
    expect(calls).toEqual([]);
  });
});
