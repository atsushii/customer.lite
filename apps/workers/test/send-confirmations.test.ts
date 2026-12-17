// SPDX-License-Identifier: AGPL-3.0-only
import { hashApiKey } from "@customer-lite/core";
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, callAction, seedIsolationFixture, type Surface, type TestProject } from "./fixture";
import { grantFor } from "./grants";
import { addMembership, applySessionEnv, signInUser } from "./session";
import { envOverrides } from "./worker";

// Preview-then-confirm through the Worker (ADR 0050): the same preview, token,
// and refusals on REST and MCP, bound to the API key that asked for the preview.

afterEach(() => {
  vi.restoreAllMocks();
});

const welcome = {
  name: "Welcome",
  definition: {
    trigger: { type: "event", event: "signup" },
    steps: [
      { id: "mail", type: "send_email", from: "team@example.test", subject: "Hi", body: "Hello" },
    ],
  },
};

/** A second API key of the same project: another credential with the same access. */
async function secondKey(project: TestProject): Promise<TestProject> {
  const apiKey = `${project.apiKey.slice(0, -4)}two2`;
  const keyId = `${project.keyId}_two`;
  await env.CONTROL_DB.prepare(
    "INSERT INTO api_keys (id, key_hash, project_id, prefix, last4, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(keyId, hashApiKey(apiKey), project.projectId, "cl_sk_", apiKey.slice(-4), Date.now())
    .run();
  return { ...project, apiKey, keyId };
}

async function setUp() {
  const fixture = await seedIsolationFixture({ sendApprovalRequired: true });
  for (const project of [fixture.p1, fixture.p2]) {
    expect((await api(project, "PUT", "/api/workflows/welcome", welcome)).status).toBe(200);
  }
  return fixture;
}

const preview = (surface: Surface, project: TestProject) =>
  callAction(surface, project, "workflows.activate", { id: "welcome" });
const confirm = (surface: Surface, project: TestProject, confirmation: string) =>
  callAction(surface, project, "workflows.activate", { id: "welcome", confirmation });

describe.each<Surface>(["rest", "mcp"])("send confirmations over %s", (surface) => {
  it("previews without committing, then commits with the token", async () => {
    const { p1 } = await setUp();
    const first = await preview(surface, p1);
    expect(first).toMatchObject({
      ok: true,
      body: {
        status: "confirmation_required",
        preview: { action: "workflows.activate", sends: [{ subject: "Hi", body: "Hello" }] },
        confirmation: { token: expect.stringMatching(/^cl_conf_/) },
      },
    });
    // Nothing was requested: the workflow has no pending approval to show.
    expect(first.body.result).toBeUndefined();
    const done = await confirm(surface, p1, first.body.confirmation.token);
    expect(done).toMatchObject({
      ok: true,
      body: { status: "done", result: { status: "draft", sendApproval: { status: "pending" } } },
    });
  });

  it("refuses a token previewed with another key of the project, with a fresh preview", async () => {
    const { p1 } = await setUp();
    const other = await secondKey(p1);
    const { token } = (await preview(surface, p1)).body.confirmation;
    const refused = await confirm(surface, other, token);
    expect(refused).toMatchObject({
      ok: false,
      body: {
        error: {
          code: "confirmation_invalid",
          preview: { workflow: { id: "welcome" } },
          confirmation: { token: expect.stringMatching(/^cl_conf_/) },
        },
      },
    });
    // The fresh token is the other key's; it commits.
    const fresh = refused.body.error.confirmation.token;
    expect(await confirm(surface, other, fresh)).toMatchObject({ ok: true });
  });

  it("refuses a token previewed in another project", async () => {
    const { p1, p2 } = await setUp();
    const { token } = (await preview(surface, p1)).body.confirmation;
    expect(await confirm(surface, p2, token)).toMatchObject({
      ok: false,
      body: { error: { code: "confirmation_invalid" } },
    });
  });
});

describe("send confirmations on both surfaces", () => {
  it("answer the same preview, and the same refusal with status 409 on REST", async () => {
    const { p1 } = await setUp();
    const rest = await preview("rest", p1);
    const mcp = await preview("mcp", p1);
    expect(mcp.body.preview).toEqual(rest.body.preview);
    expect(mcp.body.confirmation.token).not.toBe(rest.body.confirmation.token);

    const bad = `cl_conf_${"A".repeat(43)}`;
    const refusedRest = await api(p1, "POST", "/api/workflows/welcome/activate", {
      confirmation: bad,
    });
    expect(refusedRest.status).toBe(409);
    const refusedMcp = await confirm("mcp", p1, bad);
    const withoutToken = (body: { error: { confirmation: unknown } }) => ({
      ...body.error,
      confirmation: undefined,
    });
    expect(withoutToken(refusedMcp.body)).toEqual(withoutToken(refusedRest.body));
  });

  it("answer rate_limited the same, with status 429 on REST, once the project's tokens are issued", async () => {
    Object.assign(envOverrides, { SEND_CONFIRMATION_RATE_LIMIT: "1" });
    const { p1 } = await setUp();
    expect((await preview("rest", p1)).body.status).toBe("confirmation_required");
    const rest = await api(p1, "POST", "/api/workflows/welcome/activate", {});
    expect(rest.status).toBe(429);
    const mcp = await preview("mcp", p1);
    expect(mcp).toMatchObject({ ok: false, body: { error: { code: "rate_limited" } } });
    expect(mcp.body).toEqual(rest.body);
  });

  it("are one credential: a token previewed over REST confirms over MCP with the same key", async () => {
    const { p1 } = await setUp();
    const { token } = (await preview("rest", p1)).body.confirmation;
    expect(await confirm("mcp", p1, token)).toMatchObject({ ok: true, body: { status: "done" } });
  });

  it("never log the token", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { p1, p2 } = await setUp();
    const tokens: string[] = [];
    for (const surface of ["rest", "mcp"] as const) {
      const { token } = (await preview(surface, p1)).body.confirmation;
      tokens.push(token);
      await confirm(surface, p2, token);
      await confirm(surface, p1, token);
      await confirm(surface, p1, token);
    }
    const logged = JSON.stringify(log.mock.calls);
    for (const token of tokens) expect(logged).not.toContain(token.slice("cl_conf_".length));
  });
});

describe("send confirmations through an OAuth grant (ADR 0051)", () => {
  beforeEach(applySessionEnv);

  it("bind the grant: preview, confirm through it, and no other credential of the user's", async () => {
    const { p1 } = await setUp();
    const admin = await signInUser("grant-confirmer");
    await addMembership(p1.workspaceId, admin.userId, "admin");
    const [first, second] = [await grantFor(admin, p1), await grantFor(admin, p1)];

    const previewed = await preview("mcp", first);
    expect(previewed).toMatchObject({ ok: true, body: { status: "confirmation_required" } });
    const { token } = previewed.body.confirmation;
    for (const other of [p1, second]) {
      expect(await confirm("mcp", other, token)).toMatchObject({
        ok: false,
        body: { error: { code: "confirmation_invalid" } },
      });
    }
    const done = await confirm("mcp", first, token);
    expect(done).toMatchObject({
      ok: true,
      body: { status: "done", result: { sendApproval: { status: "pending" } } },
    });
    // A grant never counts as a human approval, so it never gets the link a key gets.
    expect(done.body.result).not.toHaveProperty("approvalLink");
    const byKey = await confirm("mcp", p1, (await preview("mcp", p1)).body.confirmation.token);
    expect(byKey.body.result.approvalLink).toEqual(expect.any(String));
  });
});
