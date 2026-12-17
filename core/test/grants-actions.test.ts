// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import {
  apiActions,
  GRANT_CODE_EXCHANGE_MS,
  invokeApiAction,
  type ActionDeps,
  type ApiCaller,
  type AuthorizationServerStore,
  type MemberGrantRecord,
} from "../src/index";
import { displayedClientName, MAX_CLIENT_NAME_LENGTH } from "../src/actions/grants";
import { ManualClock, scopeForTest } from "../src/testing";

// grants.list and grants.revoke (ADR 0051): a signed-in user's own grants. The list shows only
// grants that can still be used, and revoking ends the grant before its tokens, so the tokens
// are refused even if deleting them fails. Another user's grant is not found.

const NOW = 1_800_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const list = apiActions.find((a) => a.name === "grants.list")!;
const revoke = apiActions.find((a) => a.name === "grants.revoke")!;

const grant = (id: string, overrides: Partial<MemberGrantRecord> = {}): MemberGrantRecord => ({
  id,
  userId: "usr_ann",
  clientId: "https://claude.ai/oauth/claude-code-client-metadata",
  workspaceId: "wsp_a",
  workspaceName: "Acme",
  projectId: "prj_a1",
  apiScopes: ["read", "write"],
  createdAt: NOW - DAY_MS,
  expiresAt: NOW + DAY_MS,
  revokedAt: null,
  lastUsedAt: null,
  ...overrides,
});

const session = (userId = "usr_ann"): ApiCaller => ({
  principal: "user",
  credential: "session",
  userId,
  signInMethod: "email_code",
  selectedWorkspaceId: undefined,
  selectedProjectId: undefined,
});

interface World {
  grants: MemberGrantRecord[];
  /** Grants with a live token. */
  withTokens?: string[];
  names?: Record<string, string>;
  failDelete?: boolean;
}

function depsOf(world: World) {
  const calls: string[] = [];
  const authorizationServer: AuthorizationServerStore = {
    grantsWithLiveTokens: async (ids, now) => {
      expect(now).toBe(NOW);
      calls.push(`tokens:${ids.join(",")}`);
      return new Set(ids.filter((id) => world.withTokens?.includes(id)));
    },
    clientNames: async (clientIds) => {
      calls.push(`names:${clientIds.join(",")}`);
      return new Map(Object.entries(world.names ?? {}).filter(([id]) => clientIds.includes(id)));
    },
    deleteTokensOf: async (grantId) => {
      calls.push(`delete:${grantId}`);
      if (world.failDelete) throw new Error("D1 unavailable");
    },
  };
  const deps = {
    clock: new ManualClock(NOW),
    controlStore: {
      // As the store answers: the actor's grants that stand at `at`.
      listMemberGrants: async (actor: { userId: string }, at: number) =>
        world.grants.filter(
          (g) => g.userId === actor.userId && g.revokedAt === null && g.expiresAt > at,
        ),
      findGrant: async (id: string) => world.grants.find((g) => g.id === id) ?? null,
      endGrant: async (id: string, at: number) => {
        calls.push(`end:${id}`);
        const found = world.grants.find((g) => g.id === id);
        if (found && found.revokedAt === null) found.revokedAt = at;
      },
    },
    authorizationServer,
  } as unknown as ActionDeps;
  return { deps, calls };
}

describe("grants.list", () => {
  it("lists the caller's usable grants with their client's name, and never a token", async () => {
    const { deps } = depsOf({
      grants: [grant("grt_2", { lastUsedAt: NOW - 60_000 }), grant("grt_1")],
      withTokens: ["grt_1", "grt_2"],
      names: { "https://claude.ai/oauth/claude-code-client-metadata": "Claude Code" },
    });
    const listed = await invokeApiAction(list, session(), deps, {});
    expect(listed).toEqual({
      grants: [
        {
          id: "grt_2",
          clientId: "https://claude.ai/oauth/claude-code-client-metadata",
          clientName: "Claude Code",
          workspaceId: "wsp_a",
          workspaceName: "Acme",
          projectId: "prj_a1",
          scopes: ["read", "write"],
          createdAt: NOW - DAY_MS,
          expiresAt: NOW + DAY_MS,
          lastUsedAt: NOW - 60_000,
        },
        expect.objectContaining({ id: "grt_1", clientName: "Claude Code", lastUsedAt: null }),
      ],
    });
  });

  it("leaves out revoked, expired, and token-less grants, but keeps one whose code may still be exchanged", async () => {
    const { deps, calls } = depsOf({
      grants: [
        grant("grt_live"),
        grant("grt_revoked", { revokedAt: NOW - 1 }),
        grant("grt_expired", { expiresAt: NOW }),
        grant("grt_ended_tokens"),
        grant("grt_just_consented", { createdAt: NOW - GRANT_CODE_EXCHANGE_MS + 1 }),
        grant("grt_never_exchanged", { createdAt: NOW - GRANT_CODE_EXCHANGE_MS }),
      ],
      withTokens: ["grt_live", "grt_revoked", "grt_expired"],
    });
    const listed = (await invokeApiAction(list, session(), deps, {})) as {
      grants: Array<{ id: string; clientName: string | null }>;
    };
    expect(listed.grants.map((g) => g.id)).toEqual(["grt_live", "grt_just_consented"]);
    expect(listed.grants[0]!.clientName).toBeNull();
    // Only grants that stand are asked about, and each client once.
    expect(calls).toEqual([
      "tokens:grt_live,grt_ended_tokens,grt_just_consented,grt_never_exchanged",
      "names:https://claude.ai/oauth/claude-code-client-metadata",
    ]);
  });

  it("asks the authorization server nothing for a user with no grants", async () => {
    const { deps, calls } = depsOf({ grants: [grant("grt_bob", { userId: "usr_bob" })] });
    expect(await invokeApiAction(list, session(), deps, {})).toEqual({ grants: [] });
    expect(calls).toEqual([]);
  });

  it("refuses an unknown input field", async () => {
    const { deps } = depsOf({ grants: [] });
    await expect(
      invokeApiAction(list, session(), deps, { userId: "usr_bob" }),
    ).rejects.toMatchObject({ code: "validation_error" });
  });
});

describe("grants.revoke", () => {
  it("ends the grant, then deletes its tokens", async () => {
    const world = { grants: [grant("grt_1")] };
    const { deps, calls } = depsOf(world);
    expect(await invokeApiAction(revoke, session(), deps, { id: "grt_1" })).toEqual({
      id: "grt_1",
      revoked: true,
    });
    expect(calls).toEqual(["end:grt_1", "delete:grt_1"]);
    expect(world.grants[0]!.revokedAt).toBe(NOW);
  });

  it("answers not_found for another user's grant and an unknown one, and ends nothing", async () => {
    const { deps, calls } = depsOf({ grants: [grant("grt_bob", { userId: "usr_bob" })] });
    for (const id of ["grt_bob", "grt_unknown"]) {
      await expect(invokeApiAction(revoke, session(), deps, { id })).rejects.toMatchObject({
        code: "not_found",
      });
    }
    expect(calls).toEqual([]);
  });

  it("succeeds again on a grant that has ended, keeping its first revocation time", async () => {
    const world = { grants: [grant("grt_1", { revokedAt: NOW - 5 })] };
    const { deps } = depsOf(world);
    expect(await invokeApiAction(revoke, session(), deps, { id: "grt_1" })).toEqual({
      id: "grt_1",
      revoked: true,
    });
    expect(world.grants[0]!.revokedAt).toBe(NOW - 5);
  });

  it("answers revoked, and logs without the grant's ID, when deleting its tokens fails", async () => {
    const world = { grants: [grant("grt_1")], failDelete: true };
    const { deps } = depsOf(world);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await invokeApiAction(revoke, session(), deps, { id: "grt_1" })).toEqual({
        id: "grt_1",
        revoked: true,
      });
      expect(world.grants[0]!.revokedAt).toBe(NOW);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logged.mock.calls)).not.toContain("grt_1");
    } finally {
      logged.mockRestore();
    }
  });

  it("refuses an ID that is not a grant's with validation_error, naming the field", async () => {
    const { deps, calls } = depsOf({ grants: [grant("grt_1")] });
    for (const id of ["key_1", "grt_", "grt_1/x", "", `grt_${"a".repeat(61)}`]) {
      await expect(invokeApiAction(revoke, session(), deps, { id })).rejects.toMatchObject({
        code: "validation_error",
      });
    }
    expect(calls).toEqual([]);
  });

  it("is session-only: a project key and a grant are forbidden", async () => {
    const { deps } = depsOf({ grants: [grant("grt_1")] });
    const scope = scopeForTest("wsp_a", "prj_a1");
    const callers: ApiCaller[] = [
      {
        principal: "project_key",
        credential: "api_key",
        keyId: "key_1",
        scope,
        apiScopes: ["read", "write", "send", "admin"],
      },
      {
        principal: "user",
        credential: "oauth_grant",
        userId: "usr_ann",
        grantId: "grt_1",
        scope,
        apiScopes: ["read", "write", "send", "admin"],
        selectedWorkspaceId: undefined,
        selectedProjectId: undefined,
      },
    ];
    for (const caller of callers) {
      for (const [action, input] of [
        [list, {}],
        [revoke, { id: "grt_1" }],
      ] as const) {
        await expect(invokeApiAction(action, caller, deps, input)).rejects.toMatchObject({
          code: "forbidden",
        });
      }
    }
  });
});

describe("displayedClientName", () => {
  it("keeps a plain name, and gives null for none or nothing left", () => {
    expect(displayedClientName("Claude Code")).toBe("Claude Code");
    expect(displayedClientName(undefined)).toBeNull();
    expect(displayedClientName(" \u200b\u202e\n ")).toBeNull();
  });

  it("removes what could disguise the host beside it, and collapses whitespace", () => {
    expect(displayedClientName("Claude\u202e edoC")).toBe("Claude edoC");
    expect(displayedClientName("a\u200bb\u2066c\u0000d\ufeff")).toBe("a b c d");
    expect(displayedClientName("x\u061cy\u00adz\u{e0041}w")).toBe("x y z w");
    expect(displayedClientName("  Line\none\t two  ")).toBe("Line one two");
  });

  it("cuts a long name to the limit, by characters", () => {
    const long = "😀".repeat(MAX_CLIENT_NAME_LENGTH + 20);
    expect([...displayedClientName(long)!]).toHaveLength(MAX_CLIENT_NAME_LENGTH);
  });
});
