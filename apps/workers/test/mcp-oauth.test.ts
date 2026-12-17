// SPDX-License-Identifier: AGPL-3.0-only
import { actions } from "@customer-lite/core";
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { api, callAction, mcp, seedIsolationFixture, type TestProject } from "./fixture";
import { applyGrantEnv, grantFor, refreshed } from "./grants";
import { addMembership, callActionAsUser, signInUser } from "./session";

// ADR 0051's invariants that need the whole Worker: confirmations bound to the
// grant, the approval path closed to grants, and a demotion applied on the next call.

beforeEach(applyGrantEnv);

const welcome = {
  name: "Welcome",
  definition: {
    trigger: { type: "event", event: "signup" },
    steps: [
      { id: "mail", type: "send_email", from: "team@example.test", subject: "Hi", body: "Hello" },
    ],
  },
};

async function setUp(role: "admin" | "member" = "admin") {
  const { p1 } = await seedIsolationFixture();
  expect((await api(p1, "PUT", "/api/workflows/welcome", welcome)).status).toBe(200);
  const user = await signInUser("grant-user");
  await addMembership(p1.workspaceId, user.userId, role);
  return { p1, user };
}

const preview = (holder: TestProject) =>
  callAction("mcp", holder, "workflows.activate", { id: "welcome" });
const confirm = (holder: TestProject, confirmation: string) =>
  callAction("mcp", holder, "workflows.activate", { id: "welcome", confirmation });

describe("a confirmation previewed through a grant", () => {
  it("is confirmed through the same grant after an access-token refresh", async () => {
    const { p1, user } = await setUp();
    const grant = await grantFor(user, p1);
    const { token } = (await preview(grant)).body.confirmation;
    const later = await refreshed(grant);
    expect(later.apiKey).not.toBe(grant.apiKey);
    expect(await confirm(later, token)).toMatchObject({ ok: true, body: { status: "done" } });
  });

  it("is refused through a session, a project key, and another grant of the same user", async () => {
    const { p1, user } = await setUp();
    const grant = await grantFor(user, p1);
    const other = await grantFor(user, p1);
    const { token } = (await preview(grant)).body.confirmation;
    const refusal = { ok: false, body: { error: { code: "confirmation_invalid" } } };
    expect(await confirm(other, token)).toMatchObject(refusal);
    expect(await confirm(p1, token)).toMatchObject(refusal);
    expect(
      await callActionAsUser(user, p1.projectId, "workflows.activate", {
        id: "welcome",
        confirmation: token,
      }),
    ).toMatchObject(refusal);
    // Still the grant's: refusals elsewhere did not consume it.
    expect(await confirm(grant, token)).toMatchObject({ ok: true });
  });
});

describe("the approval path", () => {
  it("is closed to a grant: no endpoint action is a tool, and user-only actions are forbidden", async () => {
    const { p1, user } = await setUp();
    const grant = await grantFor(user, p1);
    const listed = await mcp(grant, "tools/list");
    const names = (listed.body.result.tools as Array<{ name: string }>).map((t) => t.name);
    const endpoints = actions.filter((a) => a.kind === "endpoint").map((a) => a.name);
    expect(endpoints).toContain("sendApprovals.decide");
    for (const endpoint of endpoints) {
      expect(
        names.some((name) => name.includes(endpoint.replace(".", "")) || name === endpoint),
      ).toBe(false);
      for (const name of [endpoint, endpoint.replace(".", "_")]) {
        const called = await mcp(grant, "tools/call", { name, arguments: {} });
        expect(called.body.error ?? called.body.result?.isError).toBeTruthy();
      }
    }
    // Every user-only action is forbidden to grants (the isolation fixture calls each); one here.
    const created = await callAction("mcp", grant, "workspaces.create", { name: "Elsewhere" });
    expect(created).toMatchObject({ ok: false, body: { error: { code: "forbidden" } } });
  });
});

describe("a demotion", () => {
  it("applies to a grant on its next call", async () => {
    const { p1, user } = await setUp("admin");
    const grant = await grantFor(user, p1);
    const { token } = (await preview(grant)).body.confirmation;
    expect(token).toMatch(/^cl_conf_/);
    await env.CONTROL_DB.prepare(
      "UPDATE memberships SET role = 'member' WHERE workspace_id = ? AND user_id = ?",
    )
      .bind(p1.workspaceId, user.userId)
      .run();
    expect(await preview(grant)).toMatchObject({
      ok: false,
      body: { error: { code: "forbidden" } },
    });
    // A write stays within the member role.
    expect(
      (await callAction("mcp", grant, "workflows.upsert", { id: "welcome", ...welcome })).ok,
    ).toBe(true);
  });
});
