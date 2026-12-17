// SPDX-License-Identifier: AGPL-3.0-only
import { PROJECT_HEADER } from "@customer-lite/core";
import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { api, mcp, signupWorkflow } from "./fixture";
import { applySessionEnv, asUser, signInUser, type SessionUser } from "./session";
import { clock } from "./worker";

// A project's API keys on the Worker (ADR 0026, ADR 0041): an admin's session
// creates, lists, and revokes the keys of the project its Customer-Lite-Project
// header selects; the plaintext appears once; a revoked key stops at once; no
// one reaches another workspace's keys. The acceptance suite's isolation run checks that keys and
// MCP get forbidden. Each test makes its own users, workspace, and project.

beforeEach(applySessionEnv);

const createKey = (user: SessionUser, project: string, body: unknown = {}) =>
  asUser(user, "POST", "/api/api-keys", { project, body });
const listKeys = (user: SessionUser, project: string) =>
  asUser(user, "GET", "/api/api-keys", { project });
const revokeKey = (user: SessionUser, project: string, id: string) =>
  asUser(user, "POST", `/api/api-keys/${id}/revoke`, { project });

/** A new workspace with an admin and a member, and its project. */
async function team() {
  const admin = await signInUser("admin");
  const member = await signInUser("member");
  const created = await asUser(admin, "POST", "/api/workspaces", { body: { name: "Team" } });
  const { id: workspace, projectId: project } = created.body as { id: string; projectId: string };
  const added = await asUser(admin, "POST", "/api/workspace/members", {
    workspace,
    body: { email: member.email, role: "member" },
  });
  expect(added.status).toBe(200);
  return { workspace, project, admin, member };
}

/** The project's stored key rows, as the control plane holds them. */
async function keyRows(project: string) {
  const { results } = await env.CONTROL_DB.prepare(
    "SELECT * FROM api_keys WHERE project_id = ? ORDER BY created_at",
  )
    .bind(project)
    .all<Record<string, unknown>>();
  return results;
}

const customer = { email: "first@example.test", attributes: { plan: "trial" } };

describe("an admin manages the project's keys", () => {
  it("creates a key that acts on the project, shown once and stored only hashed", async () => {
    const { project, admin, member } = await team();
    const created = await createKey(admin, project, { name: " Production server " });
    expect(created).toEqual({
      status: 200,
      body: {
        key: {
          id: expect.stringMatching(/^key_[0-9a-f]{32}$/),
          name: "Production server",
          prefix: "cl_sk_",
          last4: (created.body.secret as string).slice(-4),
          createdAt: expect.any(Number),
          createdBy: admin.userId,
          revokedAt: null,
          lastUsedAt: null,
        },
        secret: expect.stringMatching(/^cl_sk_[A-Za-z0-9_-]{43}$/),
      },
    });
    const secret = created.body.secret as string;
    const key = { apiKey: secret };
    expect(await api(key, "PUT", "/api/customers/first", customer)).toMatchObject({
      status: 200,
    });
    // The customer is in the session's project: the key acts on that project.
    expect(await asUser(member, "GET", "/api/customers/first", { project })).toMatchObject({
      status: 200,
      body: customer,
    });
    // The key's use is recorded at its first request.
    expect(await listKeys(admin, project)).toEqual({
      status: 200,
      body: { keys: [{ ...created.body.key, lastUsedAt: clock.now() }] },
    });
    // Neither the list nor the store holds the plaintext.
    const rows = await keyRows(project);
    expect(JSON.stringify(rows)).not.toContain(secret.slice(6));
    expect(JSON.stringify((await listKeys(admin, project)).body)).not.toContain(secret.slice(6));
    expect(rows).toEqual([
      expect.objectContaining({ id: created.body.key.id, created_by: admin.userId }),
    ]);
  });

  it("revokes a key, which stops authenticating at once, on REST and MCP", async () => {
    const { project, admin } = await team();
    const created = (await createKey(admin, project)).body;
    const key = { apiKey: created.secret as string };
    expect((await api(key, "GET", "/api/customers/nobody")).status).toBe(404);
    const revoked = await revokeKey(admin, project, created.key.id);
    expect(revoked).toEqual({
      status: 200,
      body: { ...created.key, revokedAt: expect.any(Number), lastUsedAt: clock.now() },
    });
    expect(await api(key, "GET", "/api/customers/nobody")).toMatchObject({ status: 401 });
    const tools = await mcp(key, "tools/list");
    expect(tools.status).toBe(401);
    // A retry returns the key as the first revoke left it.
    expect(await revokeKey(admin, project, created.key.id)).toEqual(revoked);
    expect((await listKeys(admin, project)).body).toEqual({ keys: [revoked.body] });
  });

  it("answers conflict for a repeated idempotency key, naming the first key, and creates no second", async () => {
    const { project, admin } = await team();
    const first = await createKey(admin, project, { idempotencyKey: "create-once" });
    expect(first.status).toBe(200);
    const again = await createKey(admin, project, { idempotencyKey: "create-once" });
    expect(again).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
    expect(again.body.error.message).toContain(first.body.key.id);
    expect(JSON.stringify(again.body)).not.toContain("cl_sk_");
    expect(await keyRows(project)).toHaveLength(1);
  });

  it("refuses a member each action with forbidden, and writes nothing", async () => {
    const { project, admin, member } = await team();
    const created = (await createKey(admin, project)).body;
    const forbidden = { status: 403, body: { error: { code: "forbidden" } } };
    expect(await createKey(member, project)).toMatchObject(forbidden);
    expect(await listKeys(member, project)).toMatchObject(forbidden);
    expect(await revokeKey(member, project, created.key.id)).toMatchObject(forbidden);
    expect(await keyRows(project)).toEqual([expect.objectContaining({ revoked_at: null })]);
  });
});

describe("a key's last use (ADR 0026)", () => {
  const lastUsed = async (admin: SessionUser, project: string) =>
    ((await listKeys(admin, project)).body as { keys: Array<{ lastUsedAt: number | null }> })
      .keys[0]!.lastUsedAt;

  it("is recorded by a REST or an MCP request, at most once every five minutes", async () => {
    const { project, admin } = await team();
    const key = { apiKey: (await createKey(admin, project)).body.secret as string };
    expect(await lastUsed(admin, project)).toBeNull();

    const first = clock.now();
    expect((await api(key, "GET", "/api/customers/nobody")).status).toBe(404);
    expect(await lastUsed(admin, project)).toBe(first);
    // Under five minutes later, a request writes nothing.
    clock.advance(5 * 60_000 - 1);
    expect((await mcp(key, "tools/list")).status).toBe(200);
    expect(await lastUsed(admin, project)).toBe(first);
    // Five minutes after the recorded use, an MCP request records it again.
    clock.advance(1);
    expect((await mcp(key, "tools/list")).status).toBe(200);
    expect(await lastUsed(admin, project)).toBe(clock.now());
  });

  it("is not recorded by a request a revoked key makes", async () => {
    const { project, admin } = await team();
    const created = (await createKey(admin, project)).body;
    await revokeKey(admin, project, created.key.id);
    expect(
      (await api({ apiKey: created.secret as string }, "GET", "/api/customers/nobody")).status,
    ).toBe(401);
    expect(await lastUsed(admin, project)).toBeNull();
  });
});

describe("what else holds the plaintext and a revoked key", () => {
  it("tells every cache not to store the creating response", async () => {
    const { project, admin } = await team();
    const response = await SELF.fetch("https://api.test/api/api-keys", {
      method: "POST",
      headers: {
        cookie: admin.cookie,
        origin: "https://api.test",
        "content-type": "application/json",
        [PROJECT_HEADER]: project,
      },
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses a cross-origin or form write to create and revoke, and writes nothing", async () => {
    const { project, admin } = await team();
    const created = (await createKey(admin, project)).body;
    const crossOrigin = { origin: "https://attacker.example" };
    const form = { "content-type": "application/x-www-form-urlencoded" };
    for (const path of ["/api/api-keys", `/api/api-keys/${created.key.id}/revoke`]) {
      expect(await asUser(admin, "POST", path, { project, headers: crossOrigin })).toMatchObject({
        status: 403,
        body: { error: { code: "forbidden" } },
      });
      expect(await asUser(admin, "POST", path, { project, headers: form })).toMatchObject({
        status: 415,
        body: { error: { code: "unsupported_media_type" } },
      });
    }
    expect(await keyRows(project)).toEqual([
      expect.objectContaining({ id: created.key.id, revoked_at: null }),
    ]);
  });

  it("refuses to confirm, once the key is revoked, the sends that key previewed", async () => {
    const { project, admin } = await team();
    const created = (await createKey(admin, project)).body;
    const key = { apiKey: created.secret as string };
    expect((await api(key, "PUT", "/api/workflows/welcome", signupWorkflow)).status).toBe(200);
    const preview = await api(key, "POST", "/api/workflows/welcome/activate", {});
    expect(preview).toMatchObject({ status: 200, body: { status: "confirmation_required" } });
    expect((await revokeKey(admin, project, created.key.id)).status).toBe(200);
    const confirmation = preview.body.confirmation.token as string;
    expect(
      await api(key, "POST", "/api/workflows/welcome/activate", { confirmation }),
    ).toMatchObject({ status: 401 });
    // Nothing went live: a session's preview still finds no live version.
    expect(
      await asUser(admin, "POST", "/api/workflows/welcome/activate", { project }),
    ).toMatchObject({
      status: 200,
      body: { status: "confirmation_required", preview: { workflow: { liveVersion: null } } },
    });
  });
});

describe("isolation: no one reaches another workspace's keys", () => {
  it("answers not_found to an admin of another workspace, and changes nothing", async () => {
    const ours = await team();
    const theirs = await team();
    const theirKey = (await createKey(theirs.admin, theirs.project)).body;
    const notFound = { status: 404, body: { error: { code: "not_found" } } };
    expect(await createKey(ours.admin, theirs.project)).toMatchObject(notFound);
    expect(await listKeys(ours.admin, theirs.project)).toMatchObject(notFound);
    expect(await revokeKey(ours.admin, theirs.project, theirKey.key.id)).toMatchObject(notFound);
    // Through their own project, the other key's ID names nothing.
    expect(await revokeKey(ours.admin, ours.project, theirKey.key.id)).toMatchObject({
      status: 404,
      body: { error: { code: "not_found", message: "API key not found" } },
    });
    expect(await keyRows(theirs.project)).toEqual([expect.objectContaining({ revoked_at: null })]);
    expect((await api({ apiKey: theirKey.secret }, "GET", "/api/customers/x")).status).toBe(404);
  });

  it("gives a key only its own project", async () => {
    const ours = await team();
    const theirs = await team();
    const ourKey = { apiKey: (await createKey(ours.admin, ours.project)).body.secret as string };
    expect((await api(ourKey, "PUT", "/api/customers/first", customer)).status).toBe(200);
    expect(
      await asUser(theirs.admin, "GET", "/api/customers/first", { project: theirs.project }),
    ).toMatchObject({ status: 404 });
  });

  it("needs the project header", async () => {
    const { admin } = await team();
    expect(await asUser(admin, "GET", "/api/api-keys")).toMatchObject({
      status: 400,
      body: { error: { code: "validation_error" } },
    });
  });
});

describe("the record of key and member changes (ADR 0057)", () => {
  const changes = (user: SessionUser, project: string) =>
    asUser(user, "GET", "/api/changes", { project });

  it("lists each key and member change to an admin's session, and none to a member's or a key", async () => {
    // Each call a second after the one before, so the newest-first order is the calls' order.
    const later = async <T>(call: Promise<T>) => {
      const result = await call;
      clock.advance(1_000);
      return result;
    };
    const { workspace, project, admin, member } = await later(team());
    const created = await later(createKey(admin, project));
    const keyId = (created.body.key as { id: string }).id;
    // A replay of the idempotency key and a second revoke change nothing, and record nothing.
    expect((await later(createKey(admin, project, { idempotencyKey: "once" }))).status).toBe(200);
    expect((await later(createKey(admin, project, { idempotencyKey: "once" }))).status).toBe(409);
    expect((await later(revokeKey(admin, project, keyId))).status).toBe(200);
    expect((await later(revokeKey(admin, project, keyId))).status).toBe(200);
    const role = (r: string) =>
      later(
        asUser(admin, "PUT", `/api/workspace/members/${member.userId}/role`, {
          workspace,
          body: { role: r },
        }),
      );
    expect((await role("member")).status).toBe(200);
    expect((await role("admin")).status).toBe(200);

    const listed = await changes(admin, project);
    expect(listed.status).toBe(200);
    expect(listed.body.workspaceChanges).toBe("included");
    const kinds = (listed.body.changes as Array<{ kind: string; by: unknown }>).map((c) => c.kind);
    expect(kinds).toEqual([
      "member_role_changed",
      "api_key_revoked",
      "api_key_created",
      "api_key_created",
      "member_added",
    ]);
    for (const change of listed.body.changes as Array<{ by: unknown }>) {
      expect(change.by).toEqual({ kind: "user", id: admin.userId });
    }
    expect(JSON.stringify(listed.body)).not.toContain(created.body.secret as string);
    for (const address of [member.email, admin.email]) {
      expect(JSON.stringify(listed.body)).not.toContain(address);
    }

    // Demoted again, the member reads no workspace change, and a key reads none either.
    expect((await role("member")).status).toBe(200);
    expect(await changes(member, project)).toEqual({
      status: 200,
      body: { changes: [], nextCursor: null, workspaceChanges: "admin_only" },
    });
    const key = { apiKey: (await createKey(admin, project)).body.secret as string };
    expect((await api(key, "GET", "/api/changes")).body).toEqual({
      changes: [],
      nextCursor: null,
      workspaceChanges: "admin_only",
    });
  });
});
