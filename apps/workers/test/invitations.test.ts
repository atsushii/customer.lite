// SPDX-License-Identifier: AGPL-3.0-only
import { createExecutionContext, env } from "cloudflare:test";
import { openSignUpTestEnv } from "./turnstile";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invitationDeliveryFromEnv } from "../src/config";
import type { WorkerEnv } from "../src/index";
import { createWorker, SIGN_IN_CLEANUP_CRON } from "../src/worker";
import { cloudModeTestEnv } from "./fixture";
import {
  applySessionEnv,
  asUser,
  codeSignIn,
  newEmail,
  signInUser,
  systemMailTo,
  unlist,
  type SessionUser,
} from "./session";
import { clock, envOverrides } from "./worker";

// Invitations on the Worker (ADR 0070): an admin's session invites an address, the system mails
// the link through SYSTEM_MAIL, and the user who signs in with that address accepts it and joins
// with the invited role. Without system mail, a self-hosted installation answers the link. Each
// test makes its own users and workspaces.

beforeEach(applySessionEnv);

const DAY = 24 * 60 * 60 * 1000;

const invite = (admin: SessionUser, workspace: string, email: string, role = "member") =>
  asUser(admin, "POST", "/api/workspace/invitations", { workspace, body: { email, role } });
const pending = (user: SessionUser, workspace: string) =>
  asUser(user, "GET", "/api/workspace/invitations", { workspace });
const revoke = (admin: SessionUser, workspace: string, id: string) =>
  asUser(admin, "POST", `/api/workspace/invitations/${id}/revoke`, { workspace });
const accept = (user: SessionUser, token: string) =>
  asUser(user, "POST", "/api/invitations/accept", { body: { token } });

/** The token of the last invitation mailed to `email`. */
function mailedToken(email: string): string {
  const tokens = systemMailTo(email).map((m) => /#token=(cl_inv_[A-Za-z0-9_-]+)/.exec(m.text)?.[1]);
  const token = tokens.filter((t) => t !== undefined).at(-1);
  if (!token) throw new Error("no invitation mail");
  return token;
}

async function team() {
  const admin = await signInUser("admin");
  const created = await asUser(admin, "POST", "/api/workspaces", { body: { name: "Team" } });
  return { admin, id: created.body.id as string };
}

describe("an invitation", () => {
  it("is mailed, and the invited address accepts it and joins with the invited role", async () => {
    const { admin, id } = await team();
    const bob = await signInUser("bob");
    const sent = await invite(admin, id, bob.email.toUpperCase(), "admin");
    expect(sent).toEqual({
      status: 200,
      body: {
        invitation: expect.objectContaining({ email: bob.email, role: "admin" }),
        delivery: "email",
        link: null,
      },
    });
    const mail = systemMailTo(bob.email).at(-1)!;
    expect(mail.text).toContain(`${admin.email} has invited you`);
    expect(mail.text).toContain('"Team"');
    expect(JSON.stringify(sent.body)).not.toContain("cl_inv_");
    expect((await pending(admin, id)).body).toEqual({ invitations: [sent.body.invitation] });

    const token = mailedToken(bob.email);
    const joined = await accept(bob, token);
    expect(joined).toEqual({
      status: 200,
      body: expect.objectContaining({ id, name: "Team", role: "admin" }),
    });
    // Accepting again answers the same; the invitation is no longer pending.
    expect(await accept(bob, token)).toEqual(joined);
    expect((await pending(admin, id)).body).toEqual({ invitations: [] });
    const members = await asUser(bob, "GET", "/api/workspace/members", { workspace: id });
    expect(members.body.members).toContainEqual(
      expect.objectContaining({ userId: bob.userId, role: "admin" }),
    );
  });

  it("is refused to another address, and once revoked, without changing anything", async () => {
    const { admin, id } = await team();
    const bob = await signInUser("bob");
    const eve = await signInUser("eve");
    const sent = await invite(admin, id, bob.email);
    const token = mailedToken(bob.email);
    expect(await accept(eve, token)).toEqual({
      status: 403,
      body: { error: expect.objectContaining({ code: "forbidden" }) },
    });
    expect((await revoke(admin, id, (sent.body.invitation as { id: string }).id)).status).toBe(200);
    expect(await accept(bob, token)).toEqual({
      status: 409,
      body: {
        error: expect.objectContaining({
          code: "conflict",
          message: expect.stringContaining("revoked"),
        }),
      },
    });
    const members = await asUser(admin, "GET", "/api/workspace/members", { workspace: id });
    expect((members.body.members as unknown[]).length).toBe(1);
  });

  it("answers alike whether or not the address has an account", async () => {
    const { admin, id } = await team();
    const bob = await signInUser("bob");
    const nobody = `nobody-${crypto.randomUUID()}@example.test`;
    const [known, unknown] = [await invite(admin, id, bob.email), await invite(admin, id, nobody)];
    const shape = (answer: typeof known) => ({
      status: answer.status,
      keys: Object.keys(answer.body).sort(),
      invitationKeys: Object.keys(answer.body.invitation as object).sort(),
      delivery: answer.body.delivery,
      link: answer.body.link,
    });
    expect(shape(unknown)).toEqual(shape(known));
    expect(systemMailTo(nobody)).toHaveLength(1);
  });

  it("is admin only, and answers conflict for a member's address", async () => {
    const { admin, id } = await team();
    const mia = await signInUser("mia");
    await invite(admin, id, mia.email);
    await accept(mia, mailedToken(mia.email));
    expect((await invite(mia, id, "x@example.test")).status).toBe(403);
    expect((await pending(mia, id)).status).toBe(403);
    expect(await invite(admin, id, mia.email)).toMatchObject({
      status: 409,
      body: { error: { code: "conflict" } },
    });
  });

  it("is recorded for the workspace's admins: issued, accepted, and revoked", async () => {
    const { admin, id } = await team();
    const projects = await asUser(admin, "GET", "/api/workspace/projects", { workspace: id });
    const project = (projects.body.projects as Array<{ id: string }>)[0]!.id;
    const bob = await signInUser("bob");
    // Each change a second after the one before, so the newest-first order is theirs.
    await invite(admin, id, bob.email);
    clock.advance(1_000);
    await accept(bob, mailedToken(bob.email));
    clock.advance(1_000);
    const carol = await invite(admin, id, "carol@example.test");
    clock.advance(1_000);
    await revoke(admin, id, (carol.body.invitation as { id: string }).id);
    const changes = await asUser(admin, "GET", "/api/changes", { project });
    expect(
      (changes.body.changes as Array<{ kind: string; by: { id: string } }>).map((c) => [
        c.kind,
        c.by.id,
      ]),
    ).toEqual([
      ["invitation_revoked", admin.userId],
      ["invitation_issued", admin.userId],
      ["invitation_accepted", bob.userId],
      ["invitation_issued", admin.userId],
    ]);
    expect(JSON.stringify(changes.body)).not.toContain("@");
  });
});

describe("while a list restricts sign-in", () => {
  it("lets an invited address the list does not name sign in, join, and stay while a member", async () => {
    const { admin, id } = await team();
    const email = newEmail("guest");
    await invite(admin, id, email);
    const guest = await signInUser("guest", email, { listed: false });
    expect((await accept(guest, mailedToken(email))).status).toBe(200);
    expect((await asUser(guest, "GET", "/api/workspaces")).status).toBe(200);
    // Removed from the workspace, the address holds nothing that lets it in: its session ends.
    const removed = await asUser(admin, "POST", `/api/workspace/members/${guest.userId}/remove`, {
      workspace: id,
    });
    expect(removed.status).toBe(200);
    expect((await asUser(guest, "GET", "/api/workspaces")).status).toBe(401);
  });

  it("ends the sessions of an address taken off the list, although it is a member", async () => {
    const { admin } = await team();
    expect((await asUser(admin, "GET", "/api/workspaces")).status).toBe(200);
    unlist(admin.email);
    expect((await asUser(admin, "GET", "/api/workspaces")).status).toBe(401);
  });

  it("stops letting invitees in once their workspace has no listed admin", async () => {
    const { admin, id } = await team();
    const email = newEmail("guest");
    await invite(admin, id, email);
    const guest = await signInUser("guest", email, { listed: false });
    expect((await accept(guest, mailedToken(email))).status).toBe(200);
    expect((await asUser(guest, "GET", "/api/workspaces")).status).toBe(200);
    unlist(admin.email);
    expect((await asUser(guest, "GET", "/api/workspaces")).status).toBe(401);
  });

  it("lets no one in by an invitation from an inviter taken off the list", async () => {
    const { admin, id } = await team();
    const email = newEmail("guest");
    await invite(admin, id, email);
    unlist(admin.email);
    // No code is mailed, so no sign-in can follow; the request itself is answered alike.
    await expect(codeSignIn(email, { listed: false })).rejects.toThrow("no code yet");
    expect(systemMailTo(email).some((m) => /\b\d{6}\b/.test(m.text))).toBe(false);
  });

  it("lets an unlisted admin neither create a workspace, invite, nor manage members", async () => {
    const { admin, id } = await team();
    const email = newEmail("guest");
    await invite(admin, id, email, "admin");
    const guest = await signInUser("guest", email, { listed: false });
    expect((await accept(guest, mailedToken(email))).status).toBe(200);
    for (const answer of [
      await asUser(guest, "POST", "/api/workspaces", { body: { name: "Mine" } }),
      await invite(guest, id, newEmail("friend")),
      await asUser(guest, "POST", "/api/workspace/members", {
        workspace: id,
        body: { email: admin.email, role: "member" },
      }),
      await asUser(guest, "PUT", `/api/workspace/members/${admin.userId}/role`, {
        workspace: id,
        body: { role: "member" },
      }),
      await asUser(guest, "POST", `/api/workspace/members/${admin.userId}/remove`, {
        workspace: id,
      }),
    ]) {
      expect(answer).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } });
    }
    // As an admin of the workspace, they still manage what the listed admin gave them, and may
    // lessen their own role.
    expect((await pending(guest, id)).status).toBe(200);
    expect(
      await asUser(guest, "PUT", `/api/workspace/members/${guest.userId}/role`, {
        workspace: id,
        body: { role: "member" },
      }),
    ).toMatchObject({ status: 200, body: { role: "member" } });
  });

  it("refuses an invitation whose inviter was taken off the list, to an invitee let in elsewhere", async () => {
    const [first, second] = [await team(), await team()];
    const email = newEmail("guest");
    await invite(first.admin, first.id, email);
    const fromFirst = mailedToken(email);
    await invite(second.admin, second.id, email);
    const guest = await signInUser("guest", email, { listed: false });
    unlist(first.admin.email);
    // Still let in by the second workspace's invitation, but the first one's grants nothing more.
    expect((await asUser(guest, "GET", "/api/workspaces")).status).toBe(200);
    expect(await accept(guest, fromFirst)).toMatchObject({
      status: 409,
      body: { error: { code: "conflict" } },
    });
    expect((await asUser(guest, "GET", "/api/workspaces")).body).toEqual({ workspaces: [] });
  });

  it("ends the session of an invitee whose pending invitation is revoked", async () => {
    const { admin, id } = await team();
    const email = newEmail("guest");
    const sent = await invite(admin, id, email);
    const guest = await signInUser("guest", email, { listed: false });
    expect((await asUser(guest, "GET", "/api/workspaces")).status).toBe(200);
    await revoke(admin, id, (sent.body.invitation as { id: string }).id);
    expect((await asUser(guest, "GET", "/api/workspaces")).status).toBe(401);
  });
});

describe("while anyone may sign in", () => {
  it("lets a user no list names create a workspace", async () => {
    const user = await signInUser("open");
    // The managed service with open sign-in: no list of addresses, and this one on none.
    unlist(user.email);
    Object.assign(envOverrides, cloudModeTestEnv, {
      ...openSignUpTestEnv,
      ALLOWED_EMAILS: undefined,
    });
    expect((await asUser(user, "POST", "/api/workspaces", { body: { name: "Mine" } })).status).toBe(
      200,
    );
    expect((await asUser(user, "GET", "/api/workspaces")).status).toBe(200);
  });
});

describe("another workspace's invitations", () => {
  it("are out of reach of an admin of one workspace", async () => {
    const [a, b] = [await team(), await team()];
    const sent = await invite(b.admin, b.id, "bob@example.test");
    const theirs = (sent.body.invitation as { id: string }).id;
    for (const answer of [
      await pending(a.admin, b.id),
      await invite(a.admin, b.id, "x@example.test"),
      await revoke(a.admin, b.id, theirs),
      // Named in A's workspace, B's invitation is not found either.
      await revoke(a.admin, a.id, theirs),
    ]) {
      expect(answer).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    }
    expect((await pending(b.admin, b.id)).body.invitations).toHaveLength(1);
  });
});

describe("without system mail", () => {
  it("answers the link on a self-hosted installation, and mails nothing", async () => {
    const { admin, id } = await team();
    const bob = await signInUser("bob");
    const before = systemMailTo(bob.email).length;
    Object.assign(envOverrides, { SYSTEM_MAIL: undefined, SYSTEM_MAIL_FROM: "" });
    const sent = await invite(admin, id, bob.email);
    expect(sent).toMatchObject({ status: 200, body: { delivery: "link" } });
    const link = sent.body.link as string;
    expect(link).toMatch(/\/invitations\/accept#token=cl_inv_[A-Za-z0-9_-]{43}$/);
    expect(systemMailTo(bob.email)).toHaveLength(before);
    expect((await accept(bob, link.split("#token=")[1]!)).status).toBe(200);
  });

  it("answers invitation_delivery_failed when only one of the settings is set", async () => {
    const { admin, id } = await team();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    Object.assign(envOverrides, { SYSTEM_MAIL: undefined });
    expect(await invite(admin, id, "bob@example.test")).toMatchObject({
      status: 502,
      body: { error: { code: "invitation_delivery_failed" } },
    });
    expect(JSON.stringify(errors.mock.calls)).not.toMatch(/bob@|cl_inv_/);
    errors.mockRestore();
    // It stays listed, to invite again.
    expect((await pending(admin, id)).body.invitations).toHaveLength(1);
  });
});

describe("on the managed service", () => {
  it("always mails, so an installation without system mail answers no link", async () => {
    const delivery = invitationDeliveryFromEnv({
      ...env,
      ...cloudModeTestEnv,
      SYSTEM_MAIL: undefined,
      SYSTEM_MAIL_FROM: "",
    } as unknown as WorkerEnv);
    const result = await delivery.deliver({
      to: "bob@example.test",
      token: "cl_inv_x",
      role: "member",
      workspaceName: "Team",
      inviterEmail: "ann@example.test",
      expiresAt: 1,
    });
    expect(result).toEqual({
      method: "email",
      mailed: false,
      outcome: "rejected",
      providerReason: "SYSTEM_MAIL_not_configured",
    });
  });
});

describe("the daily cron", () => {
  it("deletes an invitation revoked more than 30 days before", async () => {
    const { admin, id } = await team();
    const sent = await invite(admin, id, "dora@example.test");
    const invitationId = (sent.body.invitation as { id: string }).id;
    await revoke(admin, id, invitationId);
    const count = async () =>
      (await env.CONTROL_DB.prepare("SELECT count(*) AS n FROM invitations WHERE id = ?")
        .bind(invitationId)
        .first<{ n: number }>())!.n;
    const handler = createWorker({ clock });
    const run = () =>
      handler.scheduled!(
        { cron: SIGN_IN_CLEANUP_CRON, scheduledTime: clock.now(), noRetry: () => {} },
        { ...env, ...envOverrides },
        createExecutionContext(),
      );
    await run();
    expect(await count()).toBe(1);
    clock.advance(31 * DAY);
    await run();
    expect(await count()).toBe(0);
  });
});
