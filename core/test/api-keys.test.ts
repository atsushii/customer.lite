// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  actions,
  hashApiKey,
  invokeApiAction,
  type ActionDeps,
  type ApiAction,
  type ApiKeyRecord,
  type ApiKeyStore,
  type UserCaller,
  type WorkspaceRole,
  unrestrictedApiAccess,
} from "../src/index";
import { scopeForTest } from "../src/testing";

// A project's API keys (ADR 0026, ADR 0041) on the one dispatch path: only an
// admin's session reaches them, for the project its header selects; the
// plaintext key appears in the creating response only and is never stored;
// the store's answers map to errors. The write-time admin check, the
// idempotency key, and revocation are the store's, tested by its contract.

const action = (name: string) => actions.find((a) => a.name === name) as ApiAction;
const [create, list, revoke] = ["apiKeys.create", "apiKeys.list", "apiKeys.revoke"].map(action) as [
  ApiAction,
  ApiAction,
  ApiAction,
];

const ann = (project: string | null = "prj_a"): UserCaller => ({
  principal: "user",
  credential: "session",
  userId: "usr_ann",
  signInMethod: "email_code",
  selectedWorkspaceId: undefined,
  selectedProjectId: project ?? undefined,
});
/** The scope core/auth mints for Ann's session in `prj_a`. */
const annScope = scopeForTest("wsp_a", "prj_a");
/** What `ids.secret()` gives in these tests: 43 base64url characters, as the real one does. */
const RANDOM = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde";
const SECRET = `cl_sk_${RANDOM}`;
const record: ApiKeyRecord = {
  id: "key_new",
  name: "Production server",
  prefix: "cl_sk_",
  last4: "bcde",
  createdAt: 1_000,
  createdBy: "usr_ann",
  revokedAt: null,
  lastUsedAt: null,
};

/** Ann's role in `wsp_a` only, and a key store that records each call and answers with `answers`. */
function deps(annRole: WorkspaceRole, answers: Partial<Record<keyof ApiKeyStore, unknown>> = {}) {
  const calls: Array<[string, ...unknown[]]> = [];
  const apiKeys = new Proxy({} as ApiKeyStore, {
    get:
      (_target, method: string) =>
      async (...args: unknown[]) => {
        calls.push([method, ...args]);
        if (!(method in answers)) throw new Error(`unexpected store call ${method}`);
        return answers[method as keyof ApiKeyStore];
      },
  });
  const value = {
    apiAccess: unrestrictedApiAccess,
    controlStore: {
      findProjectRole: async (projectId: string, userId: string) =>
        projectId === "prj_a" && userId === "usr_ann"
          ? { project: { workspaceId: "wsp_a", projectId: "prj_a" }, role: annRole }
          : null,
    },
    apiKeys,
    ids: { next: (prefix: string) => `${prefix}_new`, secret: () => RANDOM },
    clock: { now: () => 1_000 },
  } as unknown as ActionDeps;
  return { deps: value, calls };
}

describe("apiKeys.create", () => {
  it("stores the key's hash and redacted form, and returns the plaintext once", async () => {
    const { deps: d, calls } = deps("admin", { create: { status: "created", key: record } });
    await expect(
      invokeApiAction(create, ann(), d, { name: "  Production server ", idempotencyKey: "k1" }),
    ).resolves.toEqual({
      key: record,
      secret: SECRET,
    });
    expect(calls).toEqual([
      [
        "create",
        annScope,
        "usr_ann",
        {
          id: "key_new",
          // Trimmed: the name is stored as people will read it.
          name: "Production server",
          keyHash: hashApiKey(SECRET),
          prefix: "cl_sk_",
          last4: "bcde",
          createdAt: 1_000,
          idempotencyKey: "k1",
        },
        // The change the store records if it creates the key (ADR 0057).
        { id: "chg_new", createdAt: 1_000 },
      ],
    ]);
    // Nothing the store receives holds the plaintext, or the random part of it.
    expect(JSON.stringify(calls)).not.toContain(RANDOM);
  });

  it("answers conflict for a repeated idempotency key, naming the key but never its secret", async () => {
    const { deps: d } = deps("admin", { create: { status: "duplicate", key: record } });
    const refused = (await invokeApiAction(create, ann(), d, { idempotencyKey: "k1" }).then(
      () => null,
      (error: unknown) => error,
    )) as (Error & { code: string; issues?: unknown }) | null;
    expect(refused).toMatchObject({ code: "conflict" });
    const said = JSON.stringify({ message: refused?.message, issues: refused?.issues });
    expect(said).toContain("key_new");
    expect(said).not.toContain(RANDOM);
  });

  it("answers forbidden when the caller stopped being an admin before the write", async () => {
    const { deps: d } = deps("admin", { create: { status: "actor_not_admin" } });
    await expect(invokeApiAction(create, ann(), d, {})).rejects.toMatchObject({
      code: "forbidden",
    });
  });

  it.each([
    ["omitted", {}],
    ["null", { name: null }],
  ])("stores no name when it is %s", async (_case, input) => {
    const unnamed = { ...record, name: null };
    const { deps: d, calls } = deps("admin", { create: { status: "created", key: unnamed } });
    await expect(invokeApiAction(create, ann(), d, input)).resolves.toMatchObject({
      key: { name: null },
    });
    expect(calls[0]?.[3]).toMatchObject({ name: null, idempotencyKey: null });
  });

  it.each([
    ["empty", ""],
    ["only spaces", "   "],
    ["over 100 characters", "k".repeat(101)],
    ["a line break", "web\nserver"],
    ["a bidirectional override", "web\u202eserver"],
    ["a zero-width character", "web\u200bserver"],
    ["not a string", 42],
    ["a pasted key", "cl_sk_AbCdEfGhIjKlMnOpQrStUv"],
    ["a key inside other text", "prod CL_SK_abcdefghijklmnop"],
    ["another credential", "hook cl_whsec_abc"],
  ])("refuses a name that is %s, before the store", async (_case, name) => {
    const { deps: d, calls } = deps("admin");
    await expect(invokeApiAction(create, ann(), d, { name })).rejects.toMatchObject({
      code: "validation_error",
      issues: [expect.objectContaining({ path: "name" })],
    });
    expect(calls).toEqual([]);
  });

  it("refuses unknown fields, so no input names a project, a key ID, or a secret", async () => {
    const { deps: d, calls } = deps("admin");
    await expect(
      invokeApiAction(create, ann(), d, { secret: "cl_sk_chosen_by_the_caller_000" }),
    ).rejects.toMatchObject({ code: "validation_error" });
    expect(calls).toEqual([]);
  });
});

describe("apiKeys.list", () => {
  it("lists the project's keys in their redacted form, whatever else the store returns", async () => {
    const leaked = { ...record, keyHash: hashApiKey(SECRET), secret: SECRET };
    const { deps: d, calls } = deps("admin", { list: [leaked] });
    const listed = await invokeApiAction(list, ann(), d, {});
    expect(listed).toEqual({ keys: [record] });
    expect(JSON.stringify(listed)).not.toContain(RANDOM);
    expect(calls).toEqual([["list", annScope]]);
  });
});

describe("apiKeys.revoke", () => {
  it("revokes the key by its ID, as the signed-in admin", async () => {
    const revoked = { ...record, revokedAt: 1_000 };
    const { deps: d, calls } = deps("admin", { revoke: { status: "revoked", key: revoked } });
    await expect(invokeApiAction(revoke, ann(), d, { id: "key_new" })).resolves.toEqual(revoked);
    expect(calls).toEqual([
      ["revoke", annScope, "usr_ann", "key_new", 1_000, { id: "chg_new", createdAt: 1_000 }],
    ]);
  });

  it("answers not_found for an ID that names no key of the project", async () => {
    const { deps: d } = deps("admin", { revoke: { status: "not_found" } });
    await expect(invokeApiAction(revoke, ann(), d, { id: "key_other" })).rejects.toMatchObject({
      code: "not_found",
      message: "API key not found",
    });
  });

  it("answers forbidden when the caller stopped being an admin before the write", async () => {
    const { deps: d } = deps("admin", { revoke: { status: "actor_not_admin" } });
    await expect(invokeApiAction(revoke, ann(), d, { id: "key_new" })).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});

describe("who reaches a project's keys", () => {
  const inputs = new Map([
    [create, {}],
    [list, {}],
    [revoke, { id: "key_new" }],
  ]);
  const cases = [...inputs].map(([a, input]) => [a.name, a, input] as const);

  it.each(cases)("%s refuses a member with forbidden, before the store", async (_n, a, input) => {
    const { deps: d, calls } = deps("member");
    await expect(invokeApiAction(a, ann(), d, input)).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(calls).toEqual([]);
  });

  it.each(cases)(
    "%s answers not_found for a project the caller is not a member of, before the store",
    async (_n, a, input) => {
      const { deps: d, calls } = deps("admin");
      await expect(invokeApiAction(a, ann("prj_b"), d, input)).rejects.toMatchObject({
        code: "not_found",
        message: "project not found",
      });
      expect(calls).toEqual([]);
    },
  );

  it.each(cases)("%s needs the project header", async (_n, a, input) => {
    const { deps: d, calls } = deps("admin");
    await expect(invokeApiAction(a, ann(null), d, input)).rejects.toMatchObject({
      code: "validation_error",
    });
    expect(calls).toEqual([]);
  });
});
