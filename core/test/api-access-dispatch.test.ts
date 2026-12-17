// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  ActionError,
  apiActions,
  callerRequirements,
  invokeApiAction,
  type ActionDeps,
  type ApiAccessEntitlement,
  type ApiCaller,
  type ControlStore,
  type WorkspaceRole,
  unrestrictedApiAccess,
} from "../src/index";
import { probeApiAction, scopeForTest } from "../src/testing";

// ADR 0076 at dispatch: on REST and MCP alike, a project API key or an OAuth grant reaches a
// project, or its workspace, only while the installation's API access lets it; a session is never
// checked, as the dashboard has its own paywall. A check that throws refuses. Unset, every
// workspace is reached, as on a self-hosted installation.

const NOW = 1_800_000_000_000;

/** Paid: `wsp_paid` only. */
function access(paid: ReadonlySet<string>, checked: Array<[string, number]> = []) {
  const entitlement: ApiAccessEntitlement = {
    checkOrganization: async () => {
      throw new Error("no organization is checked here");
    },
    check: async (workspaceId, now) => {
      checked.push([workspaceId, now]);
      return paid.has(workspaceId)
        ? { outcome: "entitled" }
        : { outcome: "subscription_required", organizationId: `org_of_${workspaceId}` };
    },
  };
  return entitlement;
}

const broken: ApiAccessEntitlement = {
  checkOrganization: async () => {
    throw new Error("no organization is checked here");
  },
  check: async () => {
    throw new Error("the control plane is unreachable");
  },
};

const memberships = new Map<string, WorkspaceRole>([
  ["wsp_paid", "admin"],
  ["wsp_unpaid", "admin"],
]);
const control = {
  findMembershipRole: async (workspaceId: string) => memberships.get(workspaceId) ?? null,
} as unknown as ControlStore;

const deps = (apiAccess: ApiAccessEntitlement) =>
  ({ controlStore: control, clock: { now: () => NOW }, apiAccess }) as unknown as ActionDeps;

const key = (workspaceId: string): ApiCaller => ({
  principal: "project_key",
  credential: "api_key",
  keyId: "key_1",
  scope: scopeForTest(workspaceId, `prj_${workspaceId}`),
  apiScopes: ["read", "write", "send", "admin"],
});

const grant = (workspaceId: string): ApiCaller => ({
  principal: "user",
  credential: "oauth_grant",
  userId: "usr_ann",
  grantId: "grt_1",
  scope: scopeForTest(workspaceId, `prj_${workspaceId}`),
  apiScopes: ["read", "write"],
  selectedWorkspaceId: undefined,
  selectedProjectId: undefined,
});

const refusal = { code: "subscription_required" };

describe("a project API key", () => {
  it("runs a project action of a workspace in a paid period, checked at the call's time", async () => {
    const { action, calls } = probeApiAction({ scope: "read" });
    const checked: Array<[string, number]> = [];
    await invokeApiAction(action, key("wsp_paid"), deps(access(new Set(["wsp_paid"]), checked)), {
      n: 1,
    });
    expect(calls).toEqual([{ n: 1 }]);
    expect(checked).toEqual([["wsp_paid", NOW]]);
  });

  it("is refused with subscription_required in a workspace in no paid period, running nothing", async () => {
    const { action, calls } = probeApiAction({ scope: "read" });
    await expect(
      invokeApiAction(action, key("wsp_unpaid"), deps(access(new Set())), { n: 1 }),
    ).rejects.toMatchObject(refusal);
    expect(calls).toEqual([]);
  });

  it("is refused on a workspace write for its credential before the paid period is told", async () => {
    const domainsAdd = apiActions.find((a) => a.name === "sendingDomains.add")!;
    await expect(
      invokeApiAction(domainsAdd, key("wsp_unpaid"), deps(access(new Set())), {
        domain: "example.test",
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("is refused on a workspace action it may read too", async () => {
    const domainsList = apiActions.find((a) => a.name === "sendingDomains.list")!;
    await expect(
      invokeApiAction(domainsList, key("wsp_unpaid"), deps(access(new Set())), {}),
    ).rejects.toMatchObject(refusal);
  });

  it("is refused for its scope before its workspace's paid period is told", async () => {
    const { action } = probeApiAction({ scope: "admin" });
    const narrow = { ...key("wsp_unpaid"), apiScopes: ["read" as const] };
    await expect(
      invokeApiAction(action, narrow, deps(access(new Set())), { n: 1 }),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("is refused, not as subscription_required, when the paid period cannot be read", async () => {
    const { action, calls } = probeApiAction({ scope: "read" });
    const call = invokeApiAction(action, key("wsp_paid"), deps(broken), { n: 1 });
    await expect(call).rejects.toThrow("could not be read");
    await expect(call).rejects.not.toBeInstanceOf(ActionError);
    expect(calls).toEqual([]);
  });

  it("reaches every workspace with the default, as on a self-hosted installation", async () => {
    const { action, calls } = probeApiAction({ scope: "read" });
    await invokeApiAction(action, key("wsp_unpaid"), deps(unrestrictedApiAccess), { n: 1 });
    expect(calls).toEqual([{ n: 1 }]);
  });
});

describe("an OAuth grant", () => {
  it("runs in a paid period and is refused, at its next call, once it is over", async () => {
    const paid = new Set(["wsp_paid"]);
    const { action, calls } = probeApiAction({ principal: "any", scope: "read" });
    await invokeApiAction(action, grant("wsp_paid"), deps(access(paid)), { n: 1 });
    paid.delete("wsp_paid");
    await expect(
      invokeApiAction(action, grant("wsp_paid"), deps(access(paid)), { n: 2 }),
    ).rejects.toMatchObject(refusal);
    expect(calls).toEqual([{ n: 1 }]);
  });

  it("is refused on a workspace action once the period is over", async () => {
    const domainsList = apiActions.find((a) => a.name === "sendingDomains.list")!;
    await expect(
      invokeApiAction(domainsList, grant("wsp_unpaid"), deps(access(new Set())), {}),
    ).rejects.toMatchObject(refusal);
  });

  it("is refused for a role it lacks before its workspace's paid period is told", async () => {
    const { action } = probeApiAction({ principal: "any", scope: "read", role: "admin" });
    const asMember = {
      ...control,
      findMembershipRole: async () => "member" as WorkspaceRole,
    } as unknown as ControlStore;
    await expect(
      invokeApiAction(
        action,
        grant("wsp_unpaid"),
        { ...deps(access(new Set())), controlStore: asMember } as ActionDeps,
        { n: 1 },
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("is refused for a role it lacks on a workspace action before the paid period is told", async () => {
    const domainsAdd = apiActions.find((a) => a.name === "sendingDomains.add")!;
    const asMember = {
      ...control,
      findMembershipRole: async () => "member" as WorkspaceRole,
    } as unknown as ControlStore;
    const admin: ApiCaller = {
      principal: "user",
      credential: "oauth_grant",
      userId: "usr_ann",
      grantId: "grt_1",
      scope: scopeForTest("wsp_unpaid", "prj_wsp_unpaid"),
      apiScopes: ["read", "write", "send", "admin"],
      selectedWorkspaceId: undefined,
      selectedProjectId: undefined,
    };
    await expect(
      invokeApiAction(
        domainsAdd,
        admin,
        { ...deps(access(new Set())), controlStore: asMember } as ActionDeps,
        { domain: "example.test" },
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("is judged by its own project's workspace, not the user's other memberships", async () => {
    const { action } = probeApiAction({ principal: "any", scope: "read" });
    // Ann is an admin of the paid workspace too; the grant is on the unpaid one.
    await expect(
      invokeApiAction(action, grant("wsp_unpaid"), deps(access(new Set(["wsp_paid"]))), { n: 1 }),
    ).rejects.toMatchObject(refusal);
  });
});

describe("a session", () => {
  it("is not checked: the dashboard's paywall is its own", async () => {
    const { action, calls } = probeApiAction({ principal: "any", scope: "read" });
    const session: ApiCaller = {
      principal: "user",
      credential: "session",
      userId: "usr_ann",
      signInMethod: "email_code",
      selectedWorkspaceId: "wsp_unpaid",
      selectedProjectId: "prj_wsp_unpaid",
    };
    const sessionControl = {
      ...control,
      findProjectRole: async () => ({
        project: { workspaceId: "wsp_unpaid", projectId: "prj_wsp_unpaid" },
        role: "admin",
      }),
    } as unknown as ControlStore;
    await invokeApiAction(
      action,
      session,
      { ...deps(broken), controlStore: sessionControl } as ActionDeps,
      { n: 1 },
    );
    expect(calls).toEqual([{ n: 1 }]);
  });
});

describe("declared errors", () => {
  it("list subscription_required on every action a key or grant may call, and on apiKeys.create", () => {
    for (const action of apiActions) {
      const { credentials } = callerRequirements(action);
      const keyOrGrant = credentials.includes("api_key") || credentials.includes("oauth_grant");
      if (keyOrGrant) {
        // Only these targets admit a key or grant, and dispatch checks both.
        expect(["project", "workspace"], action.name).toContain(action.target);
      }
      if (keyOrGrant || action.name === "apiKeys.create") {
        expect(action.errors, action.name).toContain("subscription_required");
      }
    }
    const sessionOnly = apiActions.find((a) => a.name === "workspaces.create")!;
    expect(sessionOnly.errors).not.toContain("subscription_required");
  });
});
