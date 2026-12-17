// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import {
  authenticateApiKey,
  authenticateRequest,
  authenticateOperator,
  authenticateSession,
  hashApiKey,
  SessionRateLimitedError,
  readAuthorization,
  type ControlStore,
  type SessionVerifier,
} from "../src/index";

const key = "cl_sk_0123456789abcdefghij";
const clock = { now: () => 1_000_000_000 };
const control: ControlStore = {
  findApiKey: async (hash) =>
    hash === hashApiKey(key)
      ? {
          keyId: "key_stored",
          project: { workspaceId: "wsp_1", projectId: "prj_1" },
          // Used just now, so no test of this file but the last-used ones writes it.
          lastUsedAt: clock.now(),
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
  findMembershipRole: async () => null,
  isOrganizationAdmin: async () => false,
  adminOrganizationsOf: async () => [],
  findProjectRole: async () => null,
  insertGrant: async () => {},
  findGrant: async () => null,
  findGrants: async () => [],
  endGrant: async () => {},
  listMemberGrants: async () => [],
  recordGrantUse: async () => {},
};

describe("authenticateApiKey", () => {
  it("mints a scope from a known secret key, granting every API scope", async () => {
    expect(await authenticateApiKey(control, clock, key)).toEqual({
      principal: "project_key",
      credential: "api_key",
      keyId: "key_stored",
      scope: { workspaceId: "wsp_1", projectId: "prj_1" },
      apiScopes: ["read", "write", "send", "admin"],
    });
  });

  it("names the key by its stored ID, which is the same on every request and is not its secret", async () => {
    const first = await authenticateApiKey(control, clock, key);
    const again = await authenticateApiKey(control, clock, key);
    expect(first?.keyId).toBe("key_stored");
    expect(again?.keyId).toBe(first?.keyId);
  });

  it.each(["", `Bearer ${key}`, "cl_pk_0123456789abcdefghij", "cl_sk_short"])(
    "refuses %s",
    async (token) => {
      expect(await authenticateApiKey(control, clock, token)).toBeNull();
    },
  );

  it("refuses an unknown key", async () => {
    expect(await authenticateApiKey(control, clock, "cl_sk_unknownunknownunknown")).toBeNull();
  });
});

describe("authenticateApiKey's last-used time (ADR 0026)", () => {
  const NOW = 1_000_000_000;
  const MINUTE = 60_000;
  /** A key last used at `lastUsedAt`, and the uses recorded for it, or a failing write. */
  function keyLastUsed(lastUsedAt: number | null, write: () => Promise<void> = async () => {}) {
    const uses: unknown[] = [];
    const store: ControlStore = {
      ...control,
      findApiKey: async (hash) =>
        hash === hashApiKey(key)
          ? {
              keyId: "key_stored",
              project: { workspaceId: "wsp_1", projectId: "prj_1" },
              lastUsedAt,
            }
          : null,
      recordApiKeyUse: async (use) => {
        uses.push(use);
        await write();
      },
    };
    return { store, uses };
  }

  it("records the first use of a key at the clock's time", async () => {
    const { store, uses } = keyLastUsed(null);
    expect(await authenticateApiKey(store, clock, key)).not.toBeNull();
    // The write holds only if no other request recorded a use in the last five minutes.
    expect(uses).toEqual([
      { projectId: "prj_1", keyId: "key_stored", at: NOW, unlessUsedAfter: NOW - 5 * MINUTE },
    ]);
  });

  it("writes nothing while the recorded use is under five minutes old", async () => {
    const { store, uses } = keyLastUsed(NOW - 5 * MINUTE + 1);
    expect(await authenticateApiKey(store, clock, key)).not.toBeNull();
    expect(uses).toEqual([]);
  });

  it("records the use again once the recorded one is five minutes old", async () => {
    const { store, uses } = keyLastUsed(NOW - 5 * MINUTE);
    expect(await authenticateApiKey(store, clock, key)).not.toBeNull();
    expect(uses).toEqual([
      { projectId: "prj_1", keyId: "key_stored", at: NOW, unlessUsedAfter: NOW - 5 * MINUTE },
    ]);
  });

  it("still authenticates the key when the write fails, and logs only the failure", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { store } = keyLastUsed(null, async () => {
        throw new Error(`D1 refused ${key}`);
      });
      expect(await authenticateApiKey(store, clock, key)).toMatchObject({ keyId: "key_stored" });
      expect(logged).toHaveBeenCalledOnce();
      expect(JSON.stringify(logged.mock.calls)).not.toContain(key);
    } finally {
      logged.mockRestore();
    }
  });

  it("records nothing for a key that does not authenticate", async () => {
    const { store, uses } = keyLastUsed(null);
    expect(await authenticateApiKey(store, clock, "cl_sk_unknownunknownunknown")).toBeNull();
    expect(uses).toEqual([]);
  });
});

describe("authenticateOperator", () => {
  const token = `cl_op_${"a".repeat(32)}`;

  it.each([`Bearer ${token}`, `bearer ${token}`, `BEARER  ${token}`])("accepts %s", (header) => {
    expect(authenticateOperator(token, header)).toBe(true);
  });

  it.each([
    undefined,
    "",
    token,
    `Basic ${token}`,
    `Bearerx ${token}`,
    "Bearer",
    `Bearer\t${token}`,
    `Bearer cl_op_${"b".repeat(32)}`,
  ])("refuses %j", (header) => {
    expect(authenticateOperator(token, header)).toBe(false);
  });
});

describe("readAuthorization", () => {
  it.each([
    ["Bearer abc", { kind: "token", token: "abc" }],
    ["bearer abc", { kind: "token", token: "abc" }],
    ["BEARER  abc ", { kind: "token", token: "abc" }],
    ["Bearer", { kind: "no_token" }],
    ["Bearer   ", { kind: "no_token" }],
    ["Bearer\tabc", { kind: "not_bearer" }],
    ["Bearer\u00a0abc", { kind: "not_bearer" }],
    ["Bearerx abc", { kind: "not_bearer" }],
    ["Basic abc", { kind: "not_bearer" }],
    ["", { kind: "not_bearer" }],
    ["abc", { kind: "not_bearer" }],
  ])("reads %j", (header, reading) => {
    expect(readAuthorization(header)).toEqual(reading);
  });
});

describe("authenticateSession", () => {
  const sessions: SessionVerifier = {
    verify: async (cookie) =>
      cookie === "__Host-cl_session=valid"
        ? { userId: "usr_1", signInMethod: "email_code" as const }
        : null,
  };

  const cookie = "__Host-cl_session=valid";

  it("gives the session's user and the workspace and project headers as sent, unverified", async () => {
    expect(
      await authenticateSession(sessions, { cookie, workspace: "wsp_1", project: "prj_1" }),
    ).toEqual({
      principal: "user",
      credential: "session",
      userId: "usr_1",
      signInMethod: "email_code",
      selectedWorkspaceId: "wsp_1",
      selectedProjectId: "prj_1",
    });
    expect(
      await authenticateSession(sessions, { cookie, workspace: "", project: "" }),
    ).toMatchObject({ selectedWorkspaceId: undefined, selectedProjectId: undefined });
  });

  it("refuses a cookie without a valid session", async () => {
    const forged = { cookie: "__Host-cl_session=forged", project: "prj_1" };
    expect(await authenticateSession(sessions, forged)).toBeNull();
    expect(await authenticateSession(sessions, {})).toBeNull();
  });

  it("throws the wait of a session read that is rate limited", async () => {
    const limited = (retryAfterSeconds: number | null): SessionVerifier => ({
      verify: async () => ({ rateLimited: { retryAfterSeconds } }),
    });
    for (const retryAfterSeconds of [42, null]) {
      const refusal = authenticateSession(limited(retryAfterSeconds), { cookie });
      await expect(refusal).rejects.toEqual(new SessionRateLimitedError(retryAfterSeconds));
      await expect(refusal).rejects.toMatchObject({ retryAfterSeconds });
    }
  });
});

describe("authenticateRequest", () => {
  const sessions: SessionVerifier = {
    verify: async (cookie) =>
      cookie === "__Host-cl_session=valid"
        ? { userId: "usr_1", signInMethod: "email_code" as const }
        : null,
  };
  const cookie = "__Host-cl_session=valid";

  it("takes a request with an Authorization header as a key's, never falling back to the cookie", async () => {
    expect(
      await authenticateRequest(
        control,
        clock,
        { authorization: `Bearer ${key}`, cookie },
        { sessions },
      ),
    ).toMatchObject({ caller: { principal: "project_key", credential: "api_key" } });
    expect(
      await authenticateRequest(
        control,
        clock,
        { authorization: "Bearer cl_sk_bad", cookie },
        { sessions },
      ),
    ).toEqual({ refusal: "invalid_token" });
  });

  it("never falls back to the cookie when the Authorization header is empty", async () => {
    expect(
      await authenticateRequest(control, clock, { authorization: "", cookie }, { sessions }),
    ).toEqual({
      refusal: "missing",
    });
  });

  it("takes a request with only a cookie as the session's, with the workspace and project headers", async () => {
    const headers = { cookie, workspace: "wsp_1", project: "prj_1" };
    expect(await authenticateRequest(control, clock, headers, { sessions })).toEqual({
      caller: {
        principal: "user",
        credential: "session",
        userId: "usr_1",
        signInMethod: "email_code",
        selectedWorkspaceId: "wsp_1",
        selectedProjectId: "prj_1",
      },
    });
  });

  it("gives a key its own project, whatever project or workspace the headers name", async () => {
    const headers = { authorization: `Bearer ${key}`, workspace: "wsp_2", project: "prj_2" };
    expect(await authenticateRequest(control, clock, headers, { sessions })).toEqual({
      caller: {
        principal: "project_key",
        credential: "api_key",
        keyId: "key_stored",
        scope: { workspaceId: "wsp_1", projectId: "prj_1" },
        apiScopes: ["read", "write", "send", "admin"],
      },
    });
  });

  it("matches the Bearer scheme case-insensitively (RFC 7235)", async () => {
    expect(
      await authenticateRequest(control, clock, { authorization: `bearer ${key}` }),
    ).toMatchObject({
      caller: { principal: "project_key" },
    });
  });

  it("authenticates only keys without a session verifier, as on MCP", async () => {
    expect(await authenticateRequest(control, clock, { cookie })).toEqual({ refusal: "missing" });
    expect(
      await authenticateRequest(control, clock, { authorization: `Bearer ${key}` }),
    ).toMatchObject({
      caller: { principal: "project_key" },
    });
  });

  it("says why it refuses: no credential presented, or a bearer token that is not valid (RFC 6750)", async () => {
    expect(await authenticateRequest(control, clock, {}, { sessions })).toEqual({
      refusal: "missing",
    });
    expect(await authenticateRequest(control, clock, {})).toEqual({ refusal: "missing" });
    // A session cookie is not a bearer token: one that does not verify presented no token.
    expect(
      await authenticateRequest(
        control,
        clock,
        { cookie: "__Host-cl_session=forged" },
        { sessions },
      ),
    ).toEqual({ refusal: "missing" });
    for (const authorization of [
      "Bearer cl_sk_unknownunknownunknown",
      "bearer cl_sk_bad",
      "Bearer cl_oat_x",
      "Bearer a b",
      "Bearer",
    ]) {
      expect(await authenticateRequest(control, clock, { authorization })).toEqual({
        refusal: "invalid_token",
      });
    }
    // Another scheme, a tab separator, or an empty header presents no bearer token.
    for (const authorization of ["Basic abc", "Bearerx abc", "Bearer\tabc", ""]) {
      expect(await authenticateRequest(control, clock, { authorization })).toEqual({
        refusal: "missing",
      });
    }
  });
});
