// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  apiActions,
  authenticateRequest,
  callerRequirements,
  credentialIdentity,
  defineApiAction,
  hashApiKey,
  invokeApiAction,
  MissingScopeError,
  type ActionDeps,
  type ApiScope,
  type ControlStore,
  type GrantCaller,
  type GrantVerifier,
  type SessionVerifier,
  type WorkspaceRole,
  unrestrictedApiAccess,
} from "../src/index";
import { probeApiAction, probeSessionAction, scopeForTest } from "../src/testing";

// An OAuth grant as a credential on /mcp (ADR 0051): `authenticateRequest`
// selects it by the `cl_oat_` prefix and checks the membership; dispatch admits
// it only on `any` actions, with the grant's scopes ∩ the user's current role.

const TOKEN = `cl_oat_${"a".repeat(43)}`;
const KEY = "cl_sk_0123456789abcdefghij";
const COOKIE = "__Host-cl_session=valid";
const clock = { now: () => 1_000 };

/** Ann's grant on `prj_a1` of `wsp_a`, with read and write. */
const verifier: GrantVerifier = {
  verify: async (token) =>
    token === TOKEN
      ? {
          grantId: "grt_1",
          userId: "usr_ann",
          project: { workspaceId: "wsp_a", projectId: "prj_a1" },
          apiScopes: ["read", "write"],
          lastUsedAt: null,
        }
      : null,
};
const sessions: SessionVerifier = {
  verify: async (cookie) =>
    cookie === COOKIE ? { userId: "usr_ann", signInMethod: "email_code" as const } : null,
};

/** Ann's current memberships, read on every call, so a test can change them between calls. */
function controlWith(memberships: Map<string, WorkspaceRole>): ControlStore {
  return {
    findApiKey: async (hash) =>
      hash === hashApiKey(KEY)
        ? {
            keyId: "key_k",
            project: { workspaceId: "wsp_k", projectId: "prj_k" },
            lastUsedAt: null,
          }
        : null,
    recordApiKeyUse: async () => {},
    findOpenProject: async () => null,
    adminAddressesOf: async () => [],
    organizationAdminAddressesOf: async () => [],
    findProject: async () => null,
    approversOf: async () => [],
    sendApprovalRequired: async () => false,
    findUser: async () => null,
    findMembershipRole: async (workspaceId, userId) =>
      userId === "usr_ann" ? (memberships.get(workspaceId) ?? null) : null,
    isOrganizationAdmin: async () => false,
    adminOrganizationsOf: async () => [],
    findProjectRole: async () => null,
    insertGrant: async () => {
      throw new Error("authentication and dispatch only read");
    },
    findGrant: async () => null,
    findGrants: async () => [],
    endGrant: async () => {},
    listMemberGrants: async () => [],
    recordGrantUse: async () => {},
  };
}

const grant = (overrides: Partial<GrantCaller> = {}): GrantCaller => ({
  principal: "user",
  credential: "oauth_grant",
  userId: "usr_ann",
  grantId: "grt_1",
  scope: scopeForTest("wsp_a", "prj_a1"),
  apiScopes: ["read", "write"],
  selectedWorkspaceId: undefined,
  selectedProjectId: undefined,
  ...overrides,
});

describe("authenticateRequest with a grant", () => {
  const member = controlWith(new Map([["wsp_a", "member"]]));

  it("takes a cl_oat_ bearer token as a grant: its user, project, and scopes, and the headers as sent", async () => {
    const headers = { authorization: `Bearer ${TOKEN}`, workspace: "wsp_x", project: "prj_x" };
    expect(await authenticateRequest(member, clock, headers, { grants: verifier })).toEqual({
      caller: grant({ selectedWorkspaceId: "wsp_x", selectedProjectId: "prj_x" }),
    });
  });

  it("refuses a grant token where no grant verifier is wired, as on REST", async () => {
    const authorization = `Bearer ${TOKEN}`;
    expect(await authenticateRequest(member, clock, { authorization }, { sessions })).toEqual({
      refusal: "invalid_token",
    });
  });

  it("refuses a grant token the verifier does not know", async () => {
    const authorization = `Bearer cl_oat_${"b".repeat(43)}`;
    expect(
      await authenticateRequest(member, clock, { authorization }, { grants: verifier }),
    ).toEqual({
      refusal: "invalid_token",
    });
  });

  it("refuses a grant whose user is no longer a member of its project's workspace", async () => {
    const left = controlWith(new Map([["wsp_b", "admin"]]));
    expect(
      await authenticateRequest(
        left,
        clock,
        { authorization: `Bearer ${TOKEN}` },
        { grants: verifier },
      ),
    ).toEqual({ refusal: "invalid_token" });
  });

  it("never falls back to the session cookie from a grant token that does not verify", async () => {
    const left = controlWith(new Map());
    const headers = { authorization: `Bearer ${TOKEN}`, cookie: COOKIE };
    expect(await authenticateRequest(left, clock, headers, { sessions, grants: verifier })).toEqual(
      {
        refusal: "invalid_token",
      },
    );
  });

  it("still takes cl_sk_ as a key and anything else as invalid_token, with a grant verifier wired", async () => {
    expect(
      await authenticateRequest(
        member,
        clock,
        { authorization: `Bearer ${KEY}` },
        { grants: verifier },
      ),
    ).toMatchObject({ caller: { credential: "api_key" } });
    for (const token of ["cl_ort_" + "a".repeat(43), "cl_oac_abc", "opaque"]) {
      expect(
        await authenticateRequest(
          member,
          clock,
          { authorization: `Bearer ${token}` },
          { grants: verifier },
        ),
      ).toEqual({ refusal: "invalid_token" });
    }
  });
});

describe("the credentials each principal admits", () => {
  it("admits a grant on any actions only", () => {
    const of = (principal: "project_key" | "user" | "any") =>
      callerRequirements({
        principal,
        target: principal === "user" ? "actor" : "project",
        scope: principal === "user" ? null : "read",
        role: principal === "user" ? null : "member",
      }).credentials;
    expect(of("any")).toEqual(["api_key", "session", "oauth_grant"]);
    expect(of("project_key")).toEqual(["api_key"]);
    expect(of("user")).toEqual(["session"]);
  });

  it("admits no key on a workspace write, while a grant still needs its scope (ADR 0041)", () => {
    const workspace = (scope: "read" | "admin") =>
      callerRequirements({ principal: "any", target: "workspace", scope, role: "admin" });
    const write = workspace("admin");
    expect(write.credentials).toEqual(["session", "oauth_grant"]);
    expect(write.apiScope).toBe("admin");
    expect(write.descriptionSuffix).toContain("a project API key gets forbidden");
    const read = workspace("read");
    expect(read.credentials).toEqual(["api_key", "session", "oauth_grant"]);
    expect(read.apiScope).toBe("read");
    expect(read.descriptionSuffix).toBeNull();
  });
});

/** The deps of a grant's dispatch: only the control plane's memberships. */
const depsWith = (memberships: Map<string, WorkspaceRole>) =>
  ({
    apiAccess: unrestrictedApiAccess,
    clock: { now: () => 0 },
    controlStore: controlWith(memberships),
  }) as unknown as ActionDeps;

describe("dispatch of a grant", () => {
  const anyProbe = (scope: ApiScope = "read", role: WorkspaceRole = "member") =>
    probeApiAction({ principal: "any", scope, role });

  it("gives an any action the grant's project, whatever the user's other memberships", async () => {
    const { action, scopes } = anyProbe();
    const deps = depsWith(
      new Map([
        ["wsp_a", "member"],
        ["wsp_b", "admin"],
      ]),
    );
    await invokeApiAction(action, grant(), deps, { n: 1 });
    expect(scopes).toEqual([{ workspaceId: "wsp_a", projectId: "prj_a1" }]);
  });

  it("tells the handler it acts for the grant: its credential, grant ID, user, the user's role, and the scopes that role allows", async () => {
    const callers: unknown[] = [];
    const action = defineApiAction({
      kind: "api",
      name: "probes.caller",
      description: "A probe of the acting caller.",
      method: "POST",
      path: "/api/probes/caller",
      principal: "any",
      target: "project",
      role: "member",
      scope: "read",
      annotations: { readOnly: true, idempotent: true, destructive: false },
      errors: ["forbidden"],
      input: z.object({}),
      output: z.object({ ok: z.boolean() }),
      handler: async (ctx) => {
        callers.push(ctx.caller);
        return { ok: true };
      },
    });
    const withAdmin = grant({ apiScopes: ["read", "admin"] });
    await invokeApiAction(action, grant(), depsWith(new Map([["wsp_a", "member"]])), {});
    // A grant with `admin` whose user is now a member: the role allows no `admin` scope.
    await invokeApiAction(action, withAdmin, depsWith(new Map([["wsp_a", "member"]])), {});
    await invokeApiAction(action, withAdmin, depsWith(new Map([["wsp_a", "admin"]])), {});
    const of = { credential: "oauth_grant", grantId: "grt_1", userId: "usr_ann" };
    expect(callers).toEqual([
      { ...of, role: "member", permission: ["read", "write"] },
      { ...of, role: "member", permission: ["read"] },
      { ...of, role: "admin", permission: ["read", "admin"] },
    ]);
  });

  it("refuses a grant on a project-key action, naming the grant", async () => {
    const { action, calls } = probeApiAction();
    await expect(
      invokeApiAction(action, grant(), depsWith(new Map([["wsp_a", "admin"]])), { n: 1 }),
    ).rejects.toMatchObject({
      code: "forbidden",
      message: "this action needs a project API key, not an OAuth grant",
    });
    expect(calls).toEqual([]);
  });

  it.each(apiActions.filter((a) => a.principal === "user").map((a) => [a.name, a] as const))(
    "%s refuses a grant with forbidden, before reading anything",
    async (_name, action) => {
      await expect(
        invokeApiAction(
          action,
          grant(),
          { apiAccess: unrestrictedApiAccess, clock: { now: () => 0 } } as unknown as ActionDeps,
          {},
        ),
      ).rejects.toMatchObject({
        code: "forbidden",
        message: "this action needs a signed-in user's session, not an OAuth grant",
      });
    },
  );

  it("refuses a grant on session-only probes of every target, before running them", async () => {
    for (const probe of [
      probeSessionAction({ target: "actor" }),
      probeSessionAction({ target: "workspace", role: "member" }),
    ]) {
      await expect(
        invokeApiAction(probe.action, grant(), depsWith(new Map([["wsp_a", "admin"]])), {}),
      ).rejects.toMatchObject({ code: "forbidden" });
      expect(probe.scopes).toEqual([]);
    }
  });

  it("answers a scope the grant lacks with missing_scope: forbidden, naming the permission and how to get it", async () => {
    const { action, calls } = anyProbe("send");
    const refusal = invokeApiAction(action, grant(), depsWith(new Map([["wsp_a", "admin"]])), {
      n: 1,
    });
    await expect(refusal).rejects.toBeInstanceOf(MissingScopeError);
    await expect(refusal).rejects.toMatchObject({
      code: "forbidden",
      scope: "send",
      message:
        'this connection lacks the "Send mail directly" permission (the send scope): reconnect the assistant and tick "Send mail directly" when asked',
    });
    expect(calls).toEqual([]);
  });

  it("names Go live and manage sending for a grant without admin, as the consent page does", async () => {
    const { action } = anyProbe("admin", "admin");
    await expect(
      invokeApiAction(action, grant(), depsWith(new Map([["wsp_a", "admin"]])), { n: 1 }),
    ).rejects.toMatchObject({
      code: "forbidden",
      scope: "admin",
      message:
        'this connection lacks the "Go live and manage sending" permission (the admin scope): reconnect the assistant and tick "Go live and manage sending" when asked',
    });
  });

  it("refuses a role too low as plain forbidden, even with the scope", async () => {
    const { action, calls } = anyProbe("write", "admin");
    const refusal = invokeApiAction(action, grant(), depsWith(new Map([["wsp_a", "member"]])), {
      n: 1,
    });
    await expect(refusal).rejects.toMatchObject({
      code: "forbidden",
      message: "this action needs the admin role",
    });
    await expect(refusal).rejects.not.toBeInstanceOf(MissingScopeError);
    expect(calls).toEqual([]);
  });

  it("answers a role too low as plain forbidden before the scope: no reconnection could help", async () => {
    // A member's grant cannot hold admin; the action needs the admin role and scope.
    const { action, calls } = anyProbe("admin", "admin");
    const refusal = invokeApiAction(action, grant(), depsWith(new Map([["wsp_a", "member"]])), {
      n: 1,
    });
    await expect(refusal).rejects.toMatchObject({
      code: "forbidden",
      message: "this action needs the admin role",
    });
    await expect(refusal).rejects.not.toBeInstanceOf(MissingScopeError);
    expect(calls).toEqual([]);
  });

  it("gives a demoted admin's grant no admin scope, even on an action a member may run", async () => {
    const { action, calls } = anyProbe("admin", "member");
    const memberships = new Map<string, WorkspaceRole>([["wsp_a", "admin"]]);
    const deps = depsWith(memberships);
    const adminGrant = grant({ apiScopes: ["read", "write", "admin"] });
    await invokeApiAction(action, adminGrant, deps, { n: 1 });
    memberships.set("wsp_a", "member");
    const refusal = invokeApiAction(action, adminGrant, deps, { n: 2 });
    await expect(refusal).rejects.toMatchObject({
      code: "forbidden",
      message: "the member role does not allow the admin scope",
    });
    await expect(refusal).rejects.not.toBeInstanceOf(MissingScopeError);
    expect(calls).toEqual([{ n: 1 }]);
  });

  it("checks the admin scope like any other: only admin is not write, and write is not admin", async () => {
    const admin = depsWith(new Map([["wsp_a", "admin"]]));
    const write = anyProbe("write", "member");
    await expect(
      invokeApiAction(write.action, grant({ apiScopes: ["admin"] }), admin, { n: 1 }),
    ).rejects.toBeInstanceOf(MissingScopeError);
    const adminOnly = anyProbe("admin", "admin");
    await expect(
      invokeApiAction(adminOnly.action, grant({ apiScopes: ["read", "write", "send"] }), admin, {
        n: 1,
      }),
    ).rejects.toMatchObject({ code: "forbidden", scope: "admin" });
    expect([...write.calls, ...adminOnly.calls]).toEqual([]);
    await invokeApiAction(adminOnly.action, grant({ apiScopes: ["admin"] }), admin, { n: 2 });
    expect(adminOnly.calls).toEqual([{ n: 2 }]);
  });

  it("applies a demotion between two calls of the same grant on the second call", async () => {
    const { action, calls } = anyProbe("write", "admin");
    const memberships = new Map<string, WorkspaceRole>([["wsp_a", "admin"]]);
    const deps = depsWith(memberships);
    await invokeApiAction(action, grant(), deps, { n: 1 });
    memberships.set("wsp_a", "member");
    await expect(invokeApiAction(action, grant(), deps, { n: 2 })).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(calls).toEqual([{ n: 1 }]);
  });

  it("answers not_found once the membership is gone, before reading the input", async () => {
    const { action } = anyProbe();
    await expect(
      invokeApiAction(action, grant(), depsWith(new Map()), { n: "not a number" }),
    ).rejects.toMatchObject({ code: "not_found", message: "project not found" });
  });

  it("ignores tenant headers that name its own project, and answers not_found to one naming another", async () => {
    const { action, scopes } = anyProbe();
    const deps = depsWith(
      new Map([
        ["wsp_a", "admin"],
        ["wsp_b", "admin"],
      ]),
    );
    await invokeApiAction(
      action,
      grant({ selectedWorkspaceId: "wsp_a", selectedProjectId: "prj_a1" }),
      deps,
      { n: 1 },
    );
    for (const named of [
      { selectedProjectId: "prj_a2" },
      { selectedProjectId: "prj_b1" },
      { selectedWorkspaceId: "wsp_b" },
    ]) {
      await expect(invokeApiAction(action, grant(named), deps, { n: 1 })).rejects.toMatchObject({
        code: "not_found",
        message: "project not found",
      });
    }
    expect(scopes).toEqual([{ workspaceId: "wsp_a", projectId: "prj_a1" }]);
  });
});

describe("forbidden wording", () => {
  it("names the credential the caller presented", async () => {
    const { action } = probeSessionAction({ target: "actor" });
    const key = {
      principal: "project_key" as const,
      credential: "api_key" as const,
      keyId: "key_k",
      scope: scopeForTest("wsp_k", "prj_k"),
      apiScopes: ["read"] as const,
    };
    await expect(
      invokeApiAction(
        action,
        key,
        { apiAccess: unrestrictedApiAccess, clock: { now: () => 0 } } as unknown as ActionDeps,
        {},
      ),
    ).rejects.toMatchObject({
      message: "this action needs a signed-in user's session, not an API key",
    });
    const { action: keyOnly } = probeApiAction();
    const session = {
      principal: "user" as const,
      credential: "session" as const,
      userId: "usr_ann",
      signInMethod: null,
      selectedWorkspaceId: undefined,
      selectedProjectId: "prj_a1",
    };
    await expect(
      invokeApiAction(
        keyOnly,
        session,
        { apiAccess: unrestrictedApiAccess, clock: { now: () => 0 } } as unknown as ActionDeps,
        {
          n: 1,
        },
      ),
    ).rejects.toMatchObject({
      message: "this action needs a project API key, not a session",
    });
  });
});

describe("the credential identity a send confirmation binds (ADR 0050)", () => {
  it("is the grant's ID: the same through a refreshed token, another for another grant or a session", () => {
    expect(credentialIdentity(grant())).toBe("oauth_grant:grt_1");
    expect(credentialIdentity(grant({ grantId: "grt_2" }))).not.toBe(credentialIdentity(grant()));
    const session = {
      principal: "user" as const,
      credential: "session" as const,
      userId: "usr_ann",
      signInMethod: null,
      selectedWorkspaceId: undefined,
      selectedProjectId: undefined,
    };
    expect(credentialIdentity(session)).not.toBe(credentialIdentity(grant()));
  });
});
