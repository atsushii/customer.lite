// SPDX-License-Identifier: AGPL-3.0-only
import { PROJECT_HEADER } from "@customer-lite/core";
import { beforeAll, describe, expect, it, vi } from "vitest";

// The smoke scenario (ADR 0079, decision 26): the image as docker-compose.yml runs it, `all` on
// postgres:17, driven over HTTP from outside the stack with the fake email provider. It signs in
// the first user with the bootstrap token, creates a workspace, and runs the first validation
// milestone's flow (docs/architecture.md): signup event → delay → condition on current state →
// email → delivery result, once however often the event is replayed. Run it on a fresh
// installation through `pnpm test:smoke`, with the variables vitest.smoke.config.ts names.

const setting = (name: string): string => {
  const value = process.env[name] ?? "";
  if (value === "") throw new Error(`${name} is not set`);
  return value;
};

const API = setting("SMOKE_API_URL").replace(/\/+$/, "");
const TRACKER = setting("SMOKE_TRACKER_URL").replace(/\/+$/, "");
const ORIGIN = setting("APP_ORIGIN");
const EMAIL = setting("SMOKE_EMAIL");
const BOOTSTRAP_TOKEN = setting("BOOTSTRAP_TOKEN");
const OPERATOR_TOKEN = setting("OPERATOR_TOKEN");

/** How long the stack may take to deliver: the delay, a scheduler poll, and the fake's webhooks. */
const DELIVERY_TIMEOUT_MS = 30_000;

interface Answer {
  status: number;
  headers: Headers;
  // A JSON answer, read field by field as the scenario needs it.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

async function call(
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: unknown,
): Promise<Answer> {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = text === "" ? null : JSON.parse(text);
  } catch {
    // Not JSON: the text itself.
  }
  return { status: response.status, headers: response.headers, body: parsed };
}

/** The signed-in user's session, as the dashboard holds it: a write is same-origin. */
let cookie = "";
const asUser = (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) =>
  call(method, path, { cookie, ...(method === "GET" ? {} : { origin: ORIGIN }), ...extra }, body);

let apiKey = "";
const withKey = (method: string, path: string, body?: unknown) =>
  call(method, path, { authorization: `Bearer ${apiKey}` }, body);

/** The trial-welcome workflow of the walking skeleton, with a delay short enough to wait for. */
const workflow = {
  name: "Trial welcome",
  definition: {
    trigger: { type: "event", event: "signup" },
    steps: [
      { id: "wait", type: "delay", seconds: 2 },
      {
        id: "still-on-trial",
        type: "condition",
        attribute: "plan",
        operator: "equals",
        value: "trial",
      },
      {
        id: "welcome",
        type: "send_email",
        from: "team@example.test",
        subject: "Welcome",
        body: "Thanks for trying us.",
      },
    ],
  },
};

describe("the image's smoke scenario", () => {
  beforeAll(async () => {
    // The stack may still be starting: its health check answers once the database does.
    await vi.waitFor(async () => expect((await call("GET", "/healthz", {})).status).toBe(200), {
      timeout: 60_000,
      interval: 1_000,
    });
  }, 70_000);

  it("answers /healthz on the tracker's port too", async () => {
    const response = await fetch(`${TRACKER}/healthz`);
    expect(response.status).toBe(200);
  });

  it("serves the dashboard, whose bundle holds the Powered by Customer.lite notices", async () => {
    const page = await call("GET", "/", { accept: "text/html" });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toMatch(/^text\/html/);
    const scripts = [
      ...String(page.body).matchAll(/<script\b[^>]*\bsrc="(\/assets\/[^"]+\.js)"/g),
    ].map((m) => m[1]!);
    expect(scripts.length).toBeGreaterThan(0);
    const bundles = await Promise.all(
      scripts.map(async (src) => String((await call("GET", src, {})).body)),
    );
    const text = bundles.join("\n");
    expect(text).toContain("Powered by Customer.lite");
    expect(text).toContain("https://www.gnu.org/licenses/agpl-3.0.html");
    // An API path never falls back to the page.
    expect((await call("GET", "/api/nothing-here", { accept: "text/html" })).status).toBe(404);
  });

  it("signs the first user in with the bootstrap token", async () => {
    const answer = await call(
      "POST",
      "/api/auth/bootstrap",
      { origin: ORIGIN },
      { token: BOOTSTRAP_TOKEN, email: EMAIL },
    );
    expect(answer.status).toBe(200);
    cookie = answer.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const session = await asUser("GET", "/api/auth/get-session");
    expect(session).toMatchObject({ status: 200, body: { user: { email: EMAIL } } });
  });

  it("runs the first validation milestone's flow in a new workspace", async () => {
    const created = await asUser("POST", "/api/workspaces", {
      name: "Smoke",
      idempotencyKey: "smoke-workspace",
    });
    expect(created.status).toBe(200);
    const { id: workspaceId, projectId } = created.body as { id: string; projectId: string };

    // The operator verifies the workspace's sending domain (ADR 0035): `manual` provisioning.
    const domain = await call(
      "PUT",
      `/operator/workspaces/${workspaceId}/sending-domains/example.test`,
      { authorization: `Bearer ${OPERATOR_TOKEN}` },
      { status: "verified" },
    );
    expect(domain.status).toBe(200);

    const key = await asUser(
      "POST",
      "/api/api-keys",
      { name: "smoke" },
      { [PROJECT_HEADER]: projectId },
    );
    expect(key.status).toBe(200);
    apiKey = (key.body as { secret: string }).secret;

    expect((await withKey("PUT", "/api/workflows/trial-welcome", workflow)).status).toBe(200);
    let activated = await withKey("POST", "/api/workflows/trial-welcome/activate", {});
    if (activated.body?.status === "confirmation_required") {
      activated = await withKey("POST", "/api/workflows/trial-welcome/activate", {
        confirmation: activated.body.confirmation.token,
      });
    }
    expect(activated).toMatchObject({
      status: 200,
      body: { status: "done", result: { status: "active" } },
    });

    const customer = await withKey("PUT", "/api/customers/ada", {
      email: "ada@example.test",
      attributes: { plan: "trial" },
    });
    expect(customer.status).toBe(200);

    const signup = { customerId: "ada", name: "signup", idempotencyKey: "signup-ada" };
    const first = await withKey("POST", "/api/events", signup);
    expect(first).toMatchObject({ status: 200, body: { duplicate: false } });
    const replay = await withKey("POST", "/api/events", signup);
    expect(replay).toMatchObject({
      status: 200,
      body: { eventId: first.body.eventId, duplicate: true },
    });

    const messages = async () => {
      const answer = await withKey("GET", "/api/messages?customerId=ada");
      expect(answer.status).toBe(200);
      return answer.body.messages as Array<Record<string, unknown>>;
    };
    await vi.waitFor(
      async () =>
        expect(await messages()).toMatchObject([
          { state: "accepted", deliveryStatus: "delivered" },
        ]),
      { timeout: DELIVERY_TIMEOUT_MS, interval: 500 },
    );
    const [message] = await messages();
    expect(message).toMatchObject({ attemptCount: 1 });
    await vi.waitFor(
      async () =>
        expect((await withKey("GET", "/api/metrics")).body).toMatchObject({
          billableEmails: 1,
          delivered: 1,
        }),
      { timeout: DELIVERY_TIMEOUT_MS, interval: 500 },
    );
    const detail = await withKey("GET", `/api/messages/${message!.id as string}`);
    expect(detail.body.runLog.map((e: { outcome: string }) => e.outcome)).toEqual([
      "started",
      "waiting:delay",
      "completed",
      "completed:condition_met",
      "queued",
      "completed",
      "sending",
      "accepted",
    ]);
  }, 90_000);

  it("answers MCP with the project's key", async () => {
    const answer = await call(
      "POST",
      "/mcp",
      {
        authorization: `Bearer ${apiKey}`,
        accept: "application/json, text/event-stream",
      },
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
    );
    expect(answer.status).toBe(200);
    const tools = (answer.body as { result: { tools: Array<{ name: string }> } }).result.tools;
    expect(tools.length).toBeGreaterThan(0);
  });
});
