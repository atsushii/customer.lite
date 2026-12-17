// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  API_SCOPES,
  invokeApiAction,
  ORGANIZATION_HEADER,
  type ActionDeps,
  type ApiCaller,
  type UserCaller,
} from "../src/index";
import { probeSessionAction, scopeForTest } from "../src/testing";

// The organization target (ADR 0068): `core/auth` mints an organization scope only from a
// signed-in user who is an admin of the organization the `Customer-Lite-Organization` header
// names. Membership in a workspace, as admin or member, never reaches it, and an organization
// admin reaches it with no workspace at all.

const ann = (selectedOrganizationId?: string, selectedWorkspaceId?: string): UserCaller => ({
  principal: "user",
  credential: "session",
  userId: "usr_ann",
  signInMethod: "email_code",
  selectedWorkspaceId,
  selectedProjectId: undefined,
  selectedOrganizationId,
});

/** Ann is an admin of `org_a` only, and an admin member of workspace `wsp_b` of `org_b`. */
function deps(admins: Map<string, Set<string>> = new Map([["org_a", new Set(["usr_ann"])]])) {
  const reads: string[] = [];
  const controlStore = {
    isOrganizationAdmin: async (organizationId: string, userId: string) => {
      reads.push(organizationId);
      return admins.get(organizationId)?.has(userId) ?? false;
    },
    findMembershipRole: async (workspaceId: string, userId: string) =>
      workspaceId === "wsp_b" && userId === "usr_ann" ? "admin" : null,
  };
  return { deps: { controlStore } as unknown as ActionDeps, reads };
}

describe("organization target", () => {
  it("gives an organization admin the selected organization and the user", async () => {
    const { action, scopes } = probeSessionAction({ target: "organization" });
    await expect(invokeApiAction(action, ann("org_a"), deps().deps, {})).resolves.toEqual({
      ok: true,
    });
    expect(scopes).toEqual([{ organizationId: "org_a", userId: "usr_ann" }]);
  });

  it("needs the organization header", async () => {
    const { action, scopes } = probeSessionAction({ target: "organization" });
    await expect(invokeApiAction(action, ann(), deps().deps, {})).rejects.toMatchObject({
      code: "validation_error",
      issues: [{ path: ORGANIZATION_HEADER, message: "required" }],
    });
    expect(scopes).toEqual([]);
  });

  it("answers not_found alike for an organization the user is not an admin of and one that does not exist", async () => {
    const { action, scopes } = probeSessionAction({ target: "organization" });
    for (const organizationId of ["org_b", "org_unknown"]) {
      await expect(
        invokeApiAction(action, ann(organizationId), deps().deps, {}),
      ).rejects.toMatchObject({ code: "not_found", message: "organization not found" });
    }
    expect(scopes).toEqual([]);
  });

  it("never lets a workspace admin of the organization's workspace through", async () => {
    // Ann is an admin member of wsp_b, org_b's workspace, but not an admin of org_b.
    const { action, scopes } = probeSessionAction({ target: "organization" });
    await expect(
      invokeApiAction(action, ann("org_b", "wsp_b"), deps().deps, {}),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(scopes).toEqual([]);
  });

  it("reads the admin row on every call, so a removed admin is refused on the next one", async () => {
    const admins = new Map([["org_a", new Set(["usr_ann"])]]);
    const { deps: d, reads } = deps(admins);
    const { action } = probeSessionAction({ target: "organization" });
    await invokeApiAction(action, ann("org_a"), d, {});
    admins.get("org_a")!.delete("usr_ann");
    await expect(invokeApiAction(action, ann("org_a"), d, {})).rejects.toMatchObject({
      code: "not_found",
    });
    expect(reads).toEqual(["org_a", "org_a"]);
  });

  it("refuses a project key and an OAuth grant with forbidden, before reading anything", async () => {
    const scope = scopeForTest("wsp_a", "prj_a");
    const callers: ApiCaller[] = [
      {
        principal: "project_key",
        credential: "api_key",
        keyId: "key_a",
        scope,
        apiScopes: API_SCOPES,
      },
      {
        principal: "user",
        credential: "oauth_grant",
        userId: "usr_ann",
        grantId: "grt_a",
        scope,
        apiScopes: API_SCOPES,
        selectedWorkspaceId: undefined,
        selectedProjectId: undefined,
      },
    ];
    const { action, scopes } = probeSessionAction({ target: "organization" });
    for (const caller of callers) {
      const { deps: d, reads } = deps();
      await expect(invokeApiAction(action, caller, d, {})).rejects.toMatchObject({
        code: "forbidden",
      });
      expect(reads).toEqual([]);
    }
    expect(scopes).toEqual([]);
  });
});
