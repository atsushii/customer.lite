// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  actions,
  invokeApiAction,
  type ActionDeps,
  type ApiAction,
  type UserCaller,
  type WorkspaceRole,
  type WorkspaceStore,
} from "../src/index";

// Member management (ADR 0041) on the one dispatch path: who may call each
// action, what reaches the store, and how the store's answers map to errors.
// The last-admin rule and the acting-admin check are the store's conditional
// statements, tested by the workspace members contract.

const action = (name: string) => actions.find((a) => a.name === name) as ApiAction;
const [list, add, setRole, remove] = [
  "members.list",
  "members.add",
  "members.setRole",
  "members.remove",
].map(action) as [ApiAction, ApiAction, ApiAction, ApiAction];

/** A valid input of each action, so a refusal is never validation's. */
const validInput = new Map<ApiAction, Record<string, unknown>>([
  [list, {}],
  [add, { email: "bob@example.test", role: "member" }],
  [setRole, { userId: "usr_bob", role: "admin" }],
  [remove, { userId: "usr_bob" }],
]);
const writes = [add, setRole, remove].map((a) => [a.name, a] as const);

const ann = (workspace = "wsp_a"): UserCaller => ({
  principal: "user",
  credential: "session",
  userId: "usr_ann",
  signInMethod: "email_code",
  selectedWorkspaceId: workspace,
  selectedProjectId: undefined,
});
/** The scope core/auth mints for Ann's session in `wsp_a`. */
const annScope = { workspaceId: "wsp_a", userId: "usr_ann" };
const bobRecord = {
  userId: "usr_bob",
  email: "bob@example.test",
  role: "member" as const,
  createdAt: 7,
};

/** ADMIN_EMAILS of the installation, which the store's role changes and removals keep. */
const INSTALLATION_ADMINS = ["root@example.test"];
/** The change a member write records if it changes a row (ADR 0057): a new ID, at the call's time. */
const CHANGE = { id: "chg_new", createdAt: 1_000 };

/** Ann's role in `wsp_a` only, and a store that records each call and answers with `answers`. */
function deps(
  annRole: WorkspaceRole,
  answers: Partial<Record<keyof WorkspaceStore, unknown>> = {},
  directMemberAdd = true,
  signInList: ReadonlySet<string> | null = null,
) {
  const calls: Array<[string, ...unknown[]]> = [];
  const store = new Proxy({} as WorkspaceStore, {
    get:
      (_target, method: string) =>
      async (...args: unknown[]) => {
        calls.push([method, ...args]);
        if (!(method in answers)) throw new Error(`unexpected store call ${method}`);
        return answers[method as keyof WorkspaceStore];
      },
  });
  const value = {
    controlStore: {
      findMembershipRole: async (workspaceId: string, userId: string) =>
        workspaceId === "wsp_a" && userId === "usr_ann" ? annRole : null,
      findUser: async (userId: string) =>
        userId === "usr_ann"
          ? { id: userId, email: "ann@example.test", emailVerified: true }
          : null,
    },
    clock: { now: () => 1_000 },
    ids: { next: (prefix: string) => `${prefix}_new` },
    workspaces: {
      store,
      maxPerUser: 3,
      installationAdmins: INSTALLATION_ADMINS,
      directMemberAdd,
      signInList,
    },
  } as unknown as ActionDeps;
  return { deps: value, calls };
}

describe("who may manage members", () => {
  it("lets a member list the members", async () => {
    const { deps: d, calls } = deps("member", { listMembers: [bobRecord] });
    await expect(invokeApiAction(list, ann(), d, {})).resolves.toEqual({ members: [bobRecord] });
    expect(calls).toEqual([["listMembers", annScope]]);
  });

  it.each(writes)("refuses a member %s with forbidden, before the store", async (_name, a) => {
    const { deps: d, calls } = deps("member");
    await expect(invokeApiAction(a, ann(), d, validInput.get(a))).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(calls).toEqual([]);
  });

  it.each([list, add, setRole, remove].map((a) => [a.name, a] as const))(
    "%s answers not_found for a workspace the caller is not a member of, before the store",
    async (_name, a) => {
      const { deps: d, calls } = deps("admin");
      await expect(invokeApiAction(a, ann("wsp_b"), d, validInput.get(a))).rejects.toMatchObject({
        code: "not_found",
        message: "workspace not found",
      });
      expect(calls).toEqual([]);
    },
  );

  it.each(writes)(
    "%s answers forbidden when the caller stopped being an admin before the write",
    async (_name, a) => {
      const { deps: d } = deps("admin", {
        addMember: { status: "actor_not_admin" },
        setMemberRole: { status: "actor_not_admin" },
        removeMember: { status: "actor_not_admin" },
      });
      await expect(invokeApiAction(a, ann(), d, validInput.get(a))).rejects.toMatchObject({
        code: "forbidden",
        message: "this action needs the admin role",
      });
    },
  );
});

describe("members.add", () => {
  it("adds the user by the address in normal form, in the selected workspace", async () => {
    const { deps: d, calls } = deps("admin", {
      addMember: { status: "member", member: bobRecord },
    });
    await expect(
      invokeApiAction(add, ann(), d, { email: "Bob@Example.TEST", role: "member" }),
    ).resolves.toEqual(bobRecord);
    expect(calls).toEqual([
      [
        "addMember",
        annScope,
        { email: "bob@example.test", role: "member", createdAt: 1_000 },
        CHANGE,
      ],
    ]);
  });

  it("adds only a listed address while a list restricts sign-in, answering not_found before the store (ADR 0070)", async () => {
    const signInList = new Set(["ann@example.test", "bob@example.test"]);
    const unlisted = deps("admin", {}, true, signInList);
    await expect(
      invokeApiAction(add, ann(), unlisted.deps, { email: "Guest@Example.TEST", role: "member" }),
    ).rejects.toMatchObject({
      code: "not_found",
      message: "no user has signed in with this address",
    });
    expect(unlisted.calls).toEqual([]);
    const listed = deps(
      "admin",
      { addMember: { status: "member", member: bobRecord } },
      true,
      signInList,
    );
    await expect(
      invokeApiAction(add, ann(), listed.deps, { email: "bob@example.test", role: "member" }),
    ).resolves.toEqual(bobRecord);
  });

  it("refuses an unlisted admin on others, but lets them change or remove themselves (ADR 0070)", async () => {
    const signInList = new Set(["someone@example.test"]);
    const others = deps("admin", {}, true, signInList);
    for (const [action, input] of [
      [add, { email: "someone@example.test", role: "member" }],
      [setRole, { userId: "usr_bob", role: "member" }],
      [remove, { userId: "usr_bob" }],
    ] as const) {
      await expect(invokeApiAction(action, ann(), others.deps, input)).rejects.toMatchObject({
        code: "forbidden",
      });
    }
    expect(others.calls).toEqual([]);
    const annMember = {
      ...bobRecord,
      userId: "usr_ann",
      email: "ann@example.test",
      role: "member",
    };
    const self = deps(
      "admin",
      {
        removeMember: { status: "removed" },
        setMemberRole: { status: "updated", member: annMember },
      },
      true,
      signInList,
    );
    await expect(
      invokeApiAction(setRole, ann(), self.deps, { userId: "usr_ann", role: "member" }),
    ).resolves.toEqual(annMember);
    await expect(
      invokeApiAction(remove, ann(), self.deps, { userId: "usr_ann" }),
    ).resolves.toMatchObject({ removed: true });
  });

  it("counts a listed address only once it is verified (ADR 0070)", async () => {
    const unverified = deps("admin", {}, true, new Set(["ann@example.test", "bob@example.test"]));
    const controlStore = (unverified.deps as unknown as { controlStore: Record<string, unknown> })
      .controlStore;
    controlStore.findUser = async (id: string) => ({
      id,
      email: "ann@example.test",
      emailVerified: false,
    });
    await expect(
      invokeApiAction(add, ann(), unverified.deps, { email: "bob@example.test", role: "member" }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(unverified.calls).toEqual([]);
  });

  it("is refused with forbidden while anyone may sign in, before the store", async () => {
    const { deps: d, calls } = deps("admin", {}, false);
    const refused = invokeApiAction(add, ann(), d, validInput.get(add));
    await expect(refused).rejects.toMatchObject({
      code: "forbidden",
      message: expect.stringContaining("invitations"),
    });
    await expect(refused).rejects.not.toThrow(/bob/);
    expect(calls).toEqual([]);
  });

  it("answers not_found, without the address, when no user signed in with it", async () => {
    const { deps: d } = deps("admin", { addMember: { status: "user_not_found" } });
    const refused = invokeApiAction(add, ann(), d, { email: "nobody@example.test", role: "admin" });
    await expect(refused).rejects.toMatchObject({ code: "not_found" });
    await expect(refused).rejects.not.toThrow(/nobody/);
  });

  it("returns an existing member with the same role, so a retry succeeds", async () => {
    const { deps: d } = deps("admin", { addMember: { status: "member", member: bobRecord } });
    await expect(
      invokeApiAction(add, ann(), d, { email: "bob@example.test", role: "member" }),
    ).resolves.toEqual(bobRecord);
  });

  it("answers conflict for an existing member with another role", async () => {
    const { deps: d } = deps("admin", { addMember: { status: "member", member: bobRecord } });
    await expect(
      invokeApiAction(add, ann(), d, { email: "bob@example.test", role: "admin" }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it.each([
    ["no address", { role: "member" }],
    ["not an address", { email: "bob", role: "member" }],
    ["an unknown role", { email: "bob@example.test", role: "owner" }],
    [
      "a workspace in the body",
      { email: "bob@example.test", role: "member", workspaceId: "wsp_b" },
    ],
  ])("refuses %s with validation_error, before the store", async (_label, input) => {
    const { deps: d, calls } = deps("admin");
    await expect(invokeApiAction(add, ann(), d, input)).rejects.toMatchObject({
      code: "validation_error",
    });
    expect(calls).toEqual([]);
  });
});

describe("members.setRole", () => {
  it("sets the role of the member in the selected workspace", async () => {
    const updated = { ...bobRecord, role: "admin" as const };
    const { deps: d, calls } = deps("admin", {
      setMemberRole: { status: "updated", member: updated },
    });
    await expect(
      invokeApiAction(setRole, ann(), d, { userId: "usr_bob", role: "admin" }),
    ).resolves.toEqual(updated);
    expect(calls).toEqual([
      ["setMemberRole", annScope, "usr_bob", "admin", INSTALLATION_ADMINS, CHANGE],
    ]);
  });

  it.each([
    ["not_found", "not_found"],
    ["last_admin", "conflict"],
  ])("answers %s from the store with %s", async (status, code) => {
    const { deps: d } = deps("admin", { setMemberRole: { status } });
    await expect(
      invokeApiAction(setRole, ann(), d, { userId: "usr_ann", role: "member" }),
    ).rejects.toMatchObject({ code });
  });

  it("answers conflict naming ADMIN_EMAILS for an installation admin", async () => {
    const { deps: d } = deps("admin", { setMemberRole: { status: "installation_admin" } });
    await expect(
      invokeApiAction(setRole, ann(), d, { userId: "usr_root", role: "member" }),
    ).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("ADMIN_EMAILS") });
  });
});

describe("members.remove", () => {
  it("removes the member from the selected workspace", async () => {
    const { deps: d, calls } = deps("admin", { removeMember: { status: "removed" } });
    await expect(invokeApiAction(remove, ann(), d, { userId: "usr_bob" })).resolves.toEqual({
      userId: "usr_bob",
      removed: true,
    });
    expect(calls).toEqual([["removeMember", annScope, "usr_bob", INSTALLATION_ADMINS, CHANGE]]);
  });

  it.each([
    ["not_found", "not_found"],
    ["last_admin", "conflict"],
  ])("answers %s from the store with %s", async (status, code) => {
    const { deps: d } = deps("admin", { removeMember: { status } });
    await expect(invokeApiAction(remove, ann(), d, { userId: "usr_ann" })).rejects.toMatchObject({
      code,
    });
  });

  it("answers conflict naming ADMIN_EMAILS for an installation admin", async () => {
    const { deps: d } = deps("admin", { removeMember: { status: "installation_admin" } });
    await expect(invokeApiAction(remove, ann(), d, { userId: "usr_root" })).rejects.toMatchObject({
      code: "conflict",
      message: expect.stringContaining("ADMIN_EMAILS"),
    });
  });
});
