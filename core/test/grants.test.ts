// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  consentToGrant,
  GRANT_CODE_EXCHANGE_MS,
  GRANT_USE_RESOLUTION_MS,
  isGrantListed,
  isGrantRowLive,
  isGrantTokenLive,
  liveGrantOfToken,
  MAX_GRANT_CLIENT_ID_LENGTH,
  unrestrictedApiAccess,
  recordGrantUse,
  revokeGrant,
  type ControlStore,
  type ApiAccessEntitlement,
  type GrantRecord,
  type GrantTokenRecord,
  type IdGenerator,
  type WorkspaceRole,
} from "../src/index";
import { ManualClock } from "../src/testing";

// The grants of MCP OAuth (ADR 0051): what a consent may create, and the one
// rule that decides whether an access token and its grant are both live.

const NOW = 1_800_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const RESOURCE = "https://app.test/mcp";

/** `prj_a1` in `wsp_a`, where Ann has `role`; `prj_b1` in `wsp_b`, where she has none. */
function control(role: WorkspaceRole | null, grants: GrantRecord[] = []): ControlStore {
  return {
    findApiKey: async () => null,
    recordApiKeyUse: async () => {},
    findOpenProject: async () => null,
    adminAddressesOf: async () => [],
    organizationAdminAddressesOf: async () => [],
    findProject: async () => null,
    approversOf: async () => [],
    sendApprovalRequired: async () => false,
    findUser: async () => null,
    findMembershipRole: async () => null,
    isOrganizationAdmin: async () => false,
    adminOrganizationsOf: async () => [],
    findProjectRole: async (projectId, userId) =>
      projectId === "prj_a1" && userId === "usr_ann" && role !== null
        ? { project: { workspaceId: "wsp_a", projectId }, role }
        : null,
    insertGrant: async (grant) => void grants.push(grant),
    findGrant: async (grantId) => grants.find((g) => g.id === grantId) ?? null,
    findGrants: async (ids) => grants.filter((g) => ids.includes(g.id)),
    endGrant: async () => {},
    listMemberGrants: async () => [],
    recordGrantUse: async () => {},
  };
}

const ids: IdGenerator = { next: (prefix) => `${prefix}_new`, secret: () => "s" };
const consent = (apiScopes: string[], projectId = "prj_a1") => ({
  userId: "usr_ann",
  clientId: "https://claude.ai/oauth/claude-code-client-metadata",
  projectId,
  apiScopes,
});

describe("consentToGrant", () => {
  const deps = (store: ControlStore, entitlement = unrestrictedApiAccess) => ({
    control: store,
    ids,
    clock: new ManualClock(NOW),
    lifetimeMs: 90 * DAY_MS,
    apiAccess: entitlement,
  });
  /** The paid subscription (ADR 0076) only `wsp_a`'s organization has: `org_a`; checked at `NOW`. */
  const checked: Array<[string, number]> = [];
  const paidA: ApiAccessEntitlement = {
    checkOrganization: async () => {
      throw new Error("no organization is checked here");
    },
    check: async (workspaceId, now) => {
      checked.push([workspaceId, now]);
      return workspaceId === "wsp_a"
        ? { outcome: "entitled" }
        : { outcome: "subscription_required", organizationId: "org_other" };
    },
  };
  const unpaid: ApiAccessEntitlement = {
    checkOrganization: async () => {
      throw new Error("no organization is checked here");
    },
    check: async () => ({ outcome: "subscription_required", organizationId: "org_a" }),
  };

  it("writes a grant on the chosen project, with the chosen scopes and its expiry", async () => {
    const written: GrantRecord[] = [];
    const result = await consentToGrant(
      deps(control("member", written)),
      consent(["read", "write"]),
    );
    const grant = {
      id: "grt_new",
      userId: "usr_ann",
      clientId: "https://claude.ai/oauth/claude-code-client-metadata",
      workspaceId: "wsp_a",
      projectId: "prj_a1",
      apiScopes: ["read", "write"],
      createdAt: NOW,
      expiresAt: NOW + 90 * DAY_MS,
      revokedAt: null,
      lastUsedAt: null,
    };
    expect(result).toEqual({ ok: true, grant });
    expect(written).toEqual([grant]);
  });

  it("lets a member choose read, write, and send, and an admin all four", async () => {
    expect(
      await consentToGrant(deps(control("member")), consent(["read", "write", "send"])),
    ).toMatchObject({ ok: true });
    expect(
      await consentToGrant(deps(control("admin")), consent(["read", "write", "send", "admin"])),
    ).toMatchObject({ ok: true });
  });

  it("refuses a scope above the role, and writes nothing", async () => {
    const written: GrantRecord[] = [];
    expect(
      await consentToGrant(deps(control("member", written)), consent(["read", "admin"])),
    ).toEqual({ ok: false, reason: "scope_not_allowed" });
    expect(written).toEqual([]);
  });

  it("refuses a project of a workspace the user is not a member of, or an unknown one", async () => {
    const written: GrantRecord[] = [];
    for (const projectId of ["prj_b1", "prj_unknown"]) {
      expect(
        await consentToGrant(deps(control("admin", written)), consent(["read"], projectId)),
      ).toEqual({ ok: false, reason: "not_found" });
    }
    expect(written).toEqual([]);
  });

  it("refuses an empty client ID or one too long, and writes nothing", async () => {
    const written: GrantRecord[] = [];
    for (const clientId of ["", `https://c.test/${"x".repeat(MAX_GRANT_CLIENT_ID_LENGTH)}`]) {
      expect(
        await consentToGrant(deps(control("admin", written)), { ...consent(["read"]), clientId }),
      ).toEqual({ ok: false, reason: "invalid_client" });
    }
    expect(written).toEqual([]);
  });

  it("refuses to run with a lifetime that is not a finite, positive number", async () => {
    for (const lifetimeMs of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY]) {
      await expect(
        consentToGrant({ ...deps(control("admin")), lifetimeMs }, consent(["read"])),
      ).rejects.toThrow("lifetime");
    }
  });

  it("writes a grant on a project whose organization is entitled, checked at consent", async () => {
    checked.length = 0;
    expect(await consentToGrant(deps(control("member"), paidA), consent(["read"]))).toMatchObject({
      ok: true,
      grant: { workspaceId: "wsp_a" },
    });
    expect(checked).toEqual([["wsp_a", NOW]]);
  });

  it("refuses a project whose organization needs a paid subscription, naming it, and writes nothing", async () => {
    const written: GrantRecord[] = [];
    for (const role of ["admin", "member"] as const) {
      expect(await consentToGrant(deps(control(role, written), unpaid), consent(["read"]))).toEqual(
        { ok: false, reason: "subscription_required", organizationId: "org_a" },
      );
    }
    expect(written).toEqual([]);
  });

  it("refuses when the entitlement cannot be read: it fails closed", async () => {
    const written: GrantRecord[] = [];
    const broken: ApiAccessEntitlement = {
      checkOrganization: async () => {
        throw new Error("no organization is checked here");
      },
      check: async () => {
        throw new Error("unreachable");
      },
    };
    expect(
      await consentToGrant(deps(control("admin", written), broken), consent(["read"])),
    ).toEqual({ ok: false, reason: "api_access_unavailable" });
    expect(written).toEqual([]);
  });

  it("checks the role before the subscription: a member's admin scope is refused as such", async () => {
    expect(
      await consentToGrant(deps(control("member"), unpaid), consent(["read", "admin"])),
    ).toEqual({ ok: false, reason: "scope_not_allowed" });
  });

  it("refuses no scopes, an unknown scope, and a repeated one", async () => {
    for (const scopes of [[], ["read", "openid"], ["offline_access"], ["read", "read"]]) {
      expect(await consentToGrant(deps(control("admin")), consent(scopes))).toEqual({
        ok: false,
        reason: "invalid_scopes",
      });
    }
  });
});

describe("liveGrantOfToken", () => {
  const grantRow: GrantRecord = {
    id: "grt_1",
    userId: "usr_ann",
    clientId: "https://claude.ai/oauth/claude-code-client-metadata",
    workspaceId: "wsp_a",
    projectId: "prj_a1",
    apiScopes: ["read", "write"],
    createdAt: NOW - DAY_MS,
    expiresAt: NOW + DAY_MS,
    revokedAt: null,
    lastUsedAt: NOW - 60_000,
  };
  const token: GrantTokenRecord = {
    grantId: "grt_1",
    userId: "usr_ann",
    clientId: grantRow.clientId,
    audiences: [RESOURCE],
    expiresAt: NOW + 60_000,
    revoked: false,
  };
  const live = (t: GrantTokenRecord | null, g: GrantRecord = grantRow) =>
    liveGrantOfToken(control(null, [g]), t, RESOURCE, NOW);

  it("gives the grant of a live token whose grant is live", async () => {
    expect(await live(token)).toEqual({
      grantId: "grt_1",
      userId: "usr_ann",
      project: { workspaceId: "wsp_a", projectId: "prj_a1" },
      apiScopes: ["read", "write"],
      lastUsedAt: NOW - 60_000,
    });
  });

  it.each([
    ["no token row", null],
    ["an expired token", { ...token, expiresAt: NOW }],
    ["a token marked revoked", { ...token, revoked: true }],
    ["a token of another audience", { ...token, audiences: ["https://app.test/other"] }],
    ["a token of no audience", { ...token, audiences: [] }],
    ["a token with no grant", { ...token, grantId: null }],
    ["a token whose reference names no grant", { ...token, grantId: "unconsented:x" }],
    ["a token of another user", { ...token, userId: "usr_bob" }],
    ["a token of another client", { ...token, clientId: "https://evil.test/client" }],
  ] as const)("refuses %s", async (_label, t) => {
    expect(await live(t)).toBeNull();
  });

  it("refuses a revoked or expired grant", async () => {
    expect(await live(token, { ...grantRow, revokedAt: NOW - 1 })).toBeNull();
    expect(await live(token, { ...grantRow, expiresAt: NOW })).toBeNull();
  });

  it("refuses a token or grant whose end is not a number", async () => {
    expect(await live({ ...token, expiresAt: Number.NaN })).toBeNull();
    expect(await live(token, { ...grantRow, expiresAt: Number.NaN })).toBeNull();
  });

  it("is the two exported rules together, which S3's listing of grants reuses", () => {
    expect(isGrantRowLive(grantRow, NOW)).toBe(true);
    expect(isGrantRowLive({ ...grantRow, expiresAt: NOW }, NOW)).toBe(false);
    expect(isGrantRowLive({ ...grantRow, revokedAt: 1 }, NOW)).toBe(false);
    expect(isGrantRowLive({ ...grantRow, expiresAt: Number.NaN }, NOW)).toBe(false);
    expect(isGrantTokenLive(token, RESOURCE, NOW)).toBe(true);
    expect(isGrantTokenLive({ ...token, expiresAt: NOW }, RESOURCE, NOW)).toBe(false);
    expect(isGrantTokenLive({ ...token, revoked: true }, RESOURCE, NOW)).toBe(false);
    expect(isGrantTokenLive({ ...token, grantId: null }, RESOURCE, NOW)).toBe(false);
    expect(isGrantTokenLive(token, "https://app.test/other", NOW)).toBe(false);
    expect(isGrantTokenLive({ ...token, expiresAt: Number.NaN }, RESOURCE, NOW)).toBe(false);
  });
});

describe("isGrantListed", () => {
  const standing: GrantRecord = {
    id: "grt_1",
    userId: "usr_ann",
    clientId: "https://claude.ai/oauth/claude-code-client-metadata",
    workspaceId: "wsp_a",
    projectId: "prj_a1",
    apiScopes: ["read"],
    createdAt: NOW - DAY_MS,
    expiresAt: NOW + DAY_MS,
    revokedAt: null,
    lastUsedAt: null,
  };

  it("lists a standing grant with a live token, or one young enough to exchange its code", () => {
    expect(isGrantListed(standing, true, NOW)).toBe(true);
    expect(isGrantListed(standing, false, NOW)).toBe(false);
    const young = { ...standing, createdAt: NOW - GRANT_CODE_EXCHANGE_MS + 1 };
    expect(isGrantListed(young, false, NOW)).toBe(true);
    expect(isGrantListed({ ...young, createdAt: NOW - GRANT_CODE_EXCHANGE_MS }, false, NOW)).toBe(
      false,
    );
  });

  it("never lists a revoked or expired grant, whatever its tokens", () => {
    expect(isGrantListed({ ...standing, revokedAt: NOW - 1 }, true, NOW)).toBe(false);
    expect(isGrantListed({ ...standing, expiresAt: NOW }, true, NOW)).toBe(false);
  });
});

describe("recordGrantUse", () => {
  const verified = {
    grantId: "grt_1",
    userId: "usr_ann",
    project: { workspaceId: "wsp_a", projectId: "prj_a1" },
    apiScopes: ["read" as const],
    lastUsedAt: null as number | null,
  };
  const recording = () => {
    const writes: Array<[string, number, number]> = [];
    const store = {
      ...control(null),
      recordGrantUse: async (id: string, at: number, since: number) => {
        writes.push([id, at, since]);
      },
    };
    return { store, writes };
  };

  it("writes a first use, and one older than the resolution, conditionally on the stored one", async () => {
    for (const lastUsedAt of [null, NOW - GRANT_USE_RESOLUTION_MS - 1]) {
      const { store, writes } = recording();
      await recordGrantUse(store, { ...verified, lastUsedAt }, NOW);
      expect(writes).toEqual([["grt_1", NOW, NOW - GRANT_USE_RESOLUTION_MS]]);
    }
  });

  it("writes nothing within the resolution of the last use", async () => {
    const { store, writes } = recording();
    await recordGrantUse(store, { ...verified, lastUsedAt: NOW - GRANT_USE_RESOLUTION_MS }, NOW);
    expect(writes).toEqual([]);
  });
});

describe("revokeGrant", () => {
  const stores = (failDelete = false) => {
    const calls: string[] = [];
    const store = {
      ...control(null),
      endGrant: async (id: string, at: number) => void calls.push(`end:${id}@${at}`),
    };
    const authorizationServer = {
      grantsWithLiveTokens: async () => new Set<string>(),
      clientNames: async () => new Map<string, string>(),
      deleteTokensOf: async (id: string) => {
        calls.push(`delete:${id}`);
        if (failDelete) throw new Error("D1 unavailable");
      },
    };
    return { store, authorizationServer, calls };
  };

  it("ends the grant before deleting its tokens", async () => {
    const { store, authorizationServer, calls } = stores();
    expect(await revokeGrant(store, authorizationServer, "grt_1", NOW)).toEqual({
      tokensDeleted: true,
    });
    expect(calls).toEqual([`end:grt_1@${NOW}`, "delete:grt_1"]);
  });

  it("answers a failed deletion with its error, the grant ended", async () => {
    const { store, authorizationServer, calls } = stores(true);
    const revoked = await revokeGrant(store, authorizationServer, "grt_1", NOW);
    expect(revoked).toMatchObject({ tokensDeleted: false, error: new Error("D1 unavailable") });
    expect(calls[0]).toBe(`end:grt_1@${NOW}`);
  });
});
