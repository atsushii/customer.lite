// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  actions,
  hashInvitationToken,
  invitationMail,
  invokeApiAction,
  linkInvitationDelivery,
  type ActionDeps,
  type ApiAction,
  type InvitationDelivery,
  type InvitationStore,
  type SystemMailResult,
  type UserCaller,
  type WorkspaceRole,
} from "../src/index";
import { emailInvitationDelivery } from "../src/invitations/delivery";

// Invitations (ADR 0070) on the one dispatch path: who may call each action, what reaches the
// store (a hash, never the token), how the store's answers map to errors, and how delivery is
// answered. The store's guards (acting admin, member check, issue limits, one accept) are its
// conditional statements, tested by the invitation store contract.

const action = (name: string) => actions.find((a) => a.name === name) as ApiAction;
const [create, list, revoke, accept] = [
  "invitations.create",
  "invitations.list",
  "invitations.revoke",
  "invitations.accept",
].map(action) as [ApiAction, ApiAction, ApiAction, ApiAction];

const NOW = 1_000;
const WEEK = 7 * 24 * 60 * 60 * 1000;
const TOKEN = "cl_inv_SECRETsecretSECRETsecretSECRETsecretSEC";
const annScope = { workspaceId: "wsp_a", userId: "usr_ann" };
const CHANGE = { id: "chg_new", createdAt: NOW };
const bobInvitation = {
  id: "inv_new",
  email: "bob@example.test",
  role: "member" as const,
  invitedBy: "usr_ann",
  issuedAt: NOW,
  expiresAt: NOW + WEEK,
};

const ann = (workspace = "wsp_a"): UserCaller => ({
  principal: "user",
  credential: "session",
  userId: "usr_ann",
  signInMethod: "email_code",
  selectedWorkspaceId: workspace,
  selectedProjectId: undefined,
});

/** Bob's session with no workspace selected, as accepting is called. */
const bob: UserCaller = {
  principal: "user",
  credential: "session",
  userId: "usr_bob",
  signInMethod: "email_code",
  selectedWorkspaceId: undefined,
  selectedProjectId: undefined,
};

function deps(
  annRole: WorkspaceRole,
  answers: Partial<Record<keyof InvitationStore, unknown>> = {},
  delivery: InvitationDelivery = linkInvitationDelivery("https://app.example.test"),
  signInList: ReadonlySet<string> | null = null,
) {
  const calls: Array<[string, ...unknown[]]> = [];
  const store = new Proxy({} as InvitationStore, {
    get:
      (_target, method: string) =>
      async (...args: unknown[]) => {
        calls.push([method, ...args]);
        if (!(method in answers)) throw new Error(`unexpected store call ${method}`);
        return answers[method as keyof InvitationStore];
      },
  });
  const delivered: unknown[] = [];
  const value = {
    controlStore: {
      findMembershipRole: async (workspaceId: string, userId: string) =>
        workspaceId === "wsp_a" && userId === "usr_ann" ? annRole : null,
      findUser: async (userId: string) =>
        userId === "usr_ann"
          ? { id: "usr_ann", email: "ann@example.test", emailVerified: true }
          : null,
    },
    clock: { now: () => NOW },
    ids: { next: (prefix: string) => `${prefix}_new`, secret: () => TOKEN.slice("cl_inv_".length) },
    workspaces: {
      store: {
        get: async () => ({ id: "wsp_a", name: "Acme", createdAt: 1, sendApprovalRequired: false }),
      },
      signInList,
    },
    invitations: {
      store,
      delivery: {
        deliver: async (invitation: unknown) => {
          delivered.push(invitation);
          return delivery.deliver(invitation as never);
        },
      },
    },
  } as unknown as ActionDeps;
  return { deps: value, calls, delivered };
}

afterEach(() => vi.restoreAllMocks());

describe("who may manage invitations", () => {
  it.each([create, list, revoke].map((a) => [a.name, a] as const))(
    "refuses a member %s with forbidden, before the store",
    async (_name, a) => {
      const { deps: d, calls } = deps("member");
      const input = { [create.name]: { email: "x@example.test", role: "member" }, [list.name]: {} }[
        a.name
      ] ?? { invitationId: "inv_x" };
      await expect(invokeApiAction(a, ann(), d, input)).rejects.toMatchObject({
        code: "forbidden",
      });
      expect(calls).toEqual([]);
    },
  );

  it("answers not_found for a workspace the caller is not a member of, before the store", async () => {
    const { deps: d, calls } = deps("admin");
    await expect(invokeApiAction(list, ann("wsp_b"), d, {})).rejects.toMatchObject({
      code: "not_found",
    });
    expect(calls).toEqual([]);
  });

  it("makes every action session-only", () => {
    for (const a of [create, list, revoke, accept]) {
      expect(a).toMatchObject({ principal: "user", scope: null });
    }
    expect(accept).toMatchObject({ target: "actor", role: null });
  });
});

describe("invitations.create", () => {
  it("stores the address in normal form and the token's hash, and answers the link without mail", async () => {
    const {
      deps: d,
      calls,
      delivered,
    } = deps("admin", {
      issue: { status: "issued", invitation: bobInvitation },
    });
    await expect(
      invokeApiAction(create, ann(), d, { email: "Bob@Example.TEST", role: "member" }),
    ).resolves.toEqual({
      invitation: bobInvitation,
      delivery: "link",
      link: `https://app.example.test/invitations/accept#token=${TOKEN}`,
    });
    expect(calls).toEqual([
      [
        "issue",
        annScope,
        {
          id: "inv_new",
          email: "bob@example.test",
          role: "member",
          tokenHash: hashInvitationToken(TOKEN),
          issuedAt: NOW,
          expiresAt: NOW + WEEK,
        },
        {
          since: NOW - 24 * 60 * 60 * 1000,
          perWorkspace: 20,
          perUser: 20,
          perAddress: 3,
        },
        CHANGE,
      ],
    ]);
    expect(JSON.stringify(calls)).not.toContain(TOKEN);
    expect(delivered).toEqual([
      {
        to: "bob@example.test",
        token: TOKEN,
        role: "member",
        workspaceName: "Acme",
        inviterEmail: "ann@example.test",
        expiresAt: NOW + WEEK,
      },
    ]);
  });

  it("lets only a listed admin invite while a list restricts sign-in, before the store", async () => {
    const link = linkInvitationDelivery("https://app.example.test");
    const input = { email: "bob@example.test", role: "member" };
    const unlisted = deps("admin", {}, link, new Set(["someone@example.test"]));
    await expect(invokeApiAction(create, ann(), unlisted.deps, input)).rejects.toMatchObject({
      code: "forbidden",
      message: expect.stringContaining("sign-in list"),
    });
    expect(unlisted.calls).toEqual([]);
    const listed = deps(
      "admin",
      { issue: { status: "issued", invitation: bobInvitation } },
      link,
      new Set(["ann@example.test"]),
    );
    await expect(invokeApiAction(create, ann(), listed.deps, input)).resolves.toMatchObject({
      delivery: "link",
    });
  });

  it.each([
    [{ status: "actor_not_admin" }, "forbidden"],
    [{ status: "already_member" }, "conflict"],
    [{ status: "rate_limited", limit: "workspace" }, "rate_limited"],
    [{ status: "rate_limited", limit: "user" }, "rate_limited"],
    [{ status: "rate_limited", limit: "address" }, "rate_limited"],
  ] as const)("maps the store's %j to %s, delivering nothing", async (answer, code) => {
    const { deps: d, delivered } = deps("admin", { issue: answer });
    await expect(
      invokeApiAction(create, ann(), d, { email: "bob@example.test", role: "member" }),
    ).rejects.toMatchObject({ code });
    expect(delivered).toEqual([]);
  });

  it.each([
    [{ status: "rejected", providerReason: "SYSTEM_MAIL_not_configured" }, "could not be sent"],
    [{ status: "unknown", providerReason: "timeout" }, "may not have been sent"],
  ] as const)(
    "answers invitation_delivery_failed for a mail %j, logging no address or token",
    async (result: SystemMailResult, message) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const mailer = { send: vi.fn(async () => result) };
      const { deps: d } = deps(
        "admin",
        { issue: { status: "issued", invitation: bobInvitation } },
        emailInvitationDelivery("https://app.example.test", mailer),
      );
      await expect(
        invokeApiAction(create, ann(), d, { email: "bob@example.test", role: "member" }),
      ).rejects.toMatchObject({
        code: "invitation_delivery_failed",
        message: expect.stringContaining(message),
      });
      expect(mailer.send).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(log.mock.calls);
      expect(logged).toContain(result.status === "accepted" ? "" : result.providerReason);
      expect(logged).not.toMatch(/bob@|ann@|cl_inv_/);
    },
  );

  it("answers email delivery and no link once the mail is accepted", async () => {
    const mailer = {
      send: vi.fn(async () => ({ status: "accepted" as const, providerMessageId: "m" })),
    };
    const { deps: d } = deps(
      "admin",
      { issue: { status: "issued", invitation: bobInvitation } },
      emailInvitationDelivery("https://app.example.test", mailer),
    );
    await expect(
      invokeApiAction(create, ann(), d, { email: "bob@example.test", role: "member" }),
    ).resolves.toEqual({ invitation: bobInvitation, delivery: "email", link: null });
    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: "bob@example.test", text: expect.stringContaining(TOKEN) }),
    );
  });
});

describe("invitations.revoke and list", () => {
  it("revokes in the selected workspace, and maps not_found and a demoted admin", async () => {
    const { deps: d, calls } = deps("admin", { revoke: { status: "revoked" } });
    await expect(invokeApiAction(revoke, ann(), d, { invitationId: "inv_1" })).resolves.toEqual({
      invitationId: "inv_1",
      revoked: true,
    });
    expect(calls).toEqual([["revoke", annScope, "inv_1", NOW, CHANGE]]);
    for (const [answer, code] of [
      [{ status: "not_found" }, "not_found"],
      [{ status: "actor_not_admin" }, "forbidden"],
    ] as const) {
      const { deps: refused } = deps("admin", { revoke: answer });
      await expect(
        invokeApiAction(revoke, ann(), refused, { invitationId: "inv_1" }),
      ).rejects.toMatchObject({ code });
    }
  });

  it("lists the pending invitations without any token", async () => {
    const { deps: d } = deps("admin", { list: [bobInvitation] });
    await expect(invokeApiAction(list, ann(), d, {})).resolves.toEqual({
      invitations: [bobInvitation],
    });
  });
});

describe("invitations.accept", () => {
  const workspace = { id: "wsp_a", name: "Acme", createdAt: 1, sendApprovalRequired: false };

  it("accepts by the token's hash, as the caller, and answers the workspace with their role", async () => {
    const { deps: d, calls } = deps("member", {
      accept: { status: "accepted", workspace: { ...workspace, role: "member" } },
    });
    await expect(invokeApiAction(accept, bob, d, { token: TOKEN })).resolves.toEqual({
      ...workspace,
      role: "member",
    });
    expect(calls).toEqual([
      ["accept", { userId: "usr_bob" }, hashInvitationToken(TOKEN), NOW, CHANGE, null],
    ]);
  });

  it.each([
    ["not_found", "not_found", "not valid"],
    ["wrong_address", "forbidden", "another address"],
    ["used", "conflict", "already been used"],
    ["revoked", "conflict", "revoked"],
    ["expired", "conflict", "expired"],
    ["inviter_not_admin", "conflict", "can no longer invite"],
  ] as const)("maps %s to %s", async (status, code, message) => {
    const { deps: d } = deps("member", { accept: { status } });
    await expect(invokeApiAction(accept, bob, d, { token: TOKEN })).rejects.toMatchObject({
      code,
      message: expect.stringContaining(message),
    });
  });
});

describe("the invitation mail", () => {
  it("carries the link, the role, the inviter, and the quoted name, and nothing a user chose in its subject", () => {
    const mail = invitationMail("https://app.example.test", {
      to: "bob@example.test",
      token: TOKEN,
      role: "admin",
      workspaceName: "Acme",
      inviterEmail: "ann@example.test",
      expiresAt: NOW + WEEK,
    });
    expect(mail).toEqual({
      to: "bob@example.test",
      subject: "You're invited to a workspace on Customer.lite",
      text: [
        "Hi,",
        "",
        "ann@example.test has invited you to join a workspace on Customer.lite as an admin.",
        'The workspace is called "Acme" (that is the name its admins gave it).',
        "",
        "To accept, open this link and sign in as bob@example.test:",
        `https://app.example.test/invitations/accept#token=${TOKEN}`,
        "",
        "Only bob@example.test can accept it. The link works once, until 8 Jan 1970, 00:00 UTC.",
        "",
        "If you weren't expecting this, just ignore this email. Nothing happens unless you accept.",
      ].join("\n"),
    });
  });
});
