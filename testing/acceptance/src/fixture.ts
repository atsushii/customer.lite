// SPDX-License-Identifier: AGPL-3.0-only
import { ApiError, createApiClient } from "@customer-lite/api-client";
import { actions, hashApiKey, mcpToolName } from "@customer-lite/core";
import { expect, vi } from "vitest";
import type { AcceptanceHarness, ControlPlaneRows } from "./harness";

export const DAY_MS = 24 * 60 * 60 * 1000;

export interface TestProject {
  workspaceId: string;
  projectId: string;
  apiKey: string;
  /** The stored ID of `apiKey`. */
  keyId: string;
}

/** A bearer token on its own: a project key, a grant's access token, or a forged one. */
export interface Bearer {
  apiKey: string;
}

export type Surface = "rest" | "mcp";

/** An action's answer on either surface: its output, or the `{ error }` body both surfaces return. */
export interface ActionResult {
  ok: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

export interface ApiResponse {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

/** The walking-skeleton workflow: signup → wait a day → still on trial? → welcome email. */
export const signupWorkflow = {
  name: "Trial welcome",
  definition: {
    trigger: { type: "event", event: "signup" },
    steps: [
      { id: "wait-a-day", type: "delay", seconds: 24 * 60 * 60 },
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

/** The suite's steps, each through the harness: what a client or the platform would do. */
export function acceptanceFixture(harness: AcceptanceHarness) {
  async function request(path: string, init: RequestInit): Promise<ApiResponse> {
    const response = await harness.fetch(new Request(`https://api.test${path}`, init));
    return { status: response.status, body: await response.json() };
  }

  function bearer(token: string, method: string, body: unknown): RequestInit {
    return {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    };
  }

  async function api(
    project: Bearer,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<ApiResponse> {
    return request(path, bearer(project.apiKey, method, body));
  }

  /** Posts JSON to an unauthenticated route, as the approval page does. */
  async function postJson(path: string, body: unknown): Promise<ApiResponse> {
    return request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  let nextRpcId = 1;

  /** Sends one JSON-RPC message to the MCP endpoint, with extra headers if given. */
  async function mcp(
    project: Bearer,
    method: string,
    params?: unknown,
    headers: Record<string, string> = {},
  ): Promise<ApiResponse> {
    const message = {
      jsonrpc: "2.0",
      id: nextRpcId++,
      method,
      ...(params === undefined ? {} : { params }),
    };
    const response = await harness.fetch(
      new Request("https://api.test/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${project.apiKey}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...headers,
        },
        body: JSON.stringify(message),
      }),
    );
    const text = await response.text();
    return { status: response.status, body: text === "" ? null : JSON.parse(text) };
  }

  /** Calls an MCP tool: its output, or the error body of a refusal, as `callAction` gives them. */
  async function callTool(
    project: Bearer,
    name: string,
    args: unknown,
    headers?: Record<string, string>,
  ): Promise<ActionResult> {
    const response = await mcp(project, "tools/call", { name, arguments: args }, headers);
    expect(response.status).toBe(200);
    expect(response.body.error).toBeUndefined();
    const { result } = response.body;
    return result.isError
      ? { ok: false, body: JSON.parse(result.content[0].text) }
      : { ok: true, body: result.structuredContent };
  }

  /** The dashboard's client, generated from OpenAPI, against the root with these headers. */
  function apiClient(headers: () => Record<string, string>) {
    return createApiClient({
      baseUrl: "https://api.test",
      fetch: (input, init) => harness.fetch(new Request(input as string, init)),
      headers,
    });
  }

  /** Calls an action by name with the generated client: its output, or the refusal's error body. */
  async function callWithClient(
    client: ReturnType<typeof apiClient>,
    name: string,
    input: Record<string, unknown>,
  ): Promise<ActionResult> {
    const call = client.call as (name: string, input: unknown) => Promise<unknown>;
    try {
      return { ok: true, body: await call(name, input) };
    } catch (error) {
      if (error instanceof ApiError) return { ok: false, body: error.body };
      throw error;
    }
  }

  /**
   * Calls a registry action by name through REST or MCP, with the same input. REST goes
   * through the client generated from OpenAPI, so every case also checks it.
   */
  async function callAction(
    surface: Surface,
    project: Bearer,
    name: string,
    input: Record<string, unknown> = {},
  ): Promise<ActionResult> {
    const action = actions.find((a) => a.name === name);
    if (action?.kind !== "api") throw new Error(`no api action ${name}`);
    if (surface === "mcp") return callTool(project, mcpToolName(action), input);
    const client = apiClient(() => ({ authorization: `Bearer ${project.apiKey}` }));
    return callWithClient(client, name, input);
  }

  /**
   * The isolation fixture (docs/architecture.md glossary): two workspaces, the
   * first with two projects. IDs are unique per call so tests never share data.
   * Each workspace has `example.test` verified, provisioned through the operator
   * endpoint, so each project store has the replica (ADR 0034, ADR 0035). Send
   * approval is off in both, the default (ADR 0044).
   */
  async function seedIsolationFixture(): Promise<{
    p1: TestProject;
    p2: TestProject;
    p3: TestProject;
  }> {
    const run = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
    const wsA = `wsp_a_${run}`;
    const wsB = `wsp_b_${run}`;
    const make = (workspaceId: string, n: number): TestProject => ({
      workspaceId,
      projectId: `prj_${n}_${run}`,
      apiKey: `cl_sk_test${n}${run}${"x".repeat(16)}`,
      keyId: `key_${n}_${run}`,
    });
    const fixture = { p1: make(wsA, 1), p2: make(wsA, 2), p3: make(wsB, 3) };
    const now = Date.now();
    const projects = Object.values(fixture);
    const rows: ControlPlaneRows = {
      workspaces: [wsA, wsB].map((id) => ({ id, createdAt: now, sendApprovalRequired: false })),
      projects: projects.map((p) => ({
        id: p.projectId,
        workspaceId: p.workspaceId,
        createdAt: now,
      })),
      apiKeys: projects.map((p) => ({
        id: p.keyId,
        keyHash: hashApiKey(p.apiKey),
        projectId: p.projectId,
        prefix: "cl_sk_",
        last4: p.apiKey.slice(-4),
        createdAt: now,
      })),
    };
    await harness.seedControlPlane(rows);
    for (const workspaceId of [wsA, wsB]) {
      const provisioned = await request(
        `/operator/workspaces/${workspaceId}/sending-domains/example.test`,
        bearer(harness.settings.operatorToken, "PUT", { status: "verified" }),
      );
      expect(provisioned.status).toBe(200);
    }
    return fixture;
  }

  /**
   * `POST /api/workflows/:id/activate` through both calls of ADR 0050, as a client
   * told to go ahead would: the preview, then the confirmation with its token. Gives
   * the status and body of the last call, with the body of a `done` answer replaced
   * by its result.
   */
  async function activate(project: Bearer, workflowId: string): Promise<ApiResponse> {
    const path = `/api/workflows/${workflowId}/activate`;
    let answer = await api(project, "POST", path, {});
    if (answer.status === 200 && answer.body.status === "confirmation_required") {
      answer = await api(project, "POST", path, { confirmation: answer.body.confirmation.token });
    }
    return answer.status === 200 && answer.body.status === "done"
      ? { status: 200, body: answer.body.result }
      : answer;
  }

  /**
   * Activates the workflow; in a workspace that does not require send approval, the
   * default (ADR 0060), its latest version is then live.
   */
  async function makeLive(project: TestProject, workflowId: string): Promise<void> {
    const answer = await activate(project, workflowId);
    expect(answer).toMatchObject({ status: 200, body: { status: "active", sendApproval: null } });
    expect(answer.body.liveVersion).toBe(answer.body.latestVersion);
  }

  async function setUpSignupFlow(project: TestProject, customerId: string): Promise<void> {
    expect((await api(project, "PUT", "/api/workflows/trial-welcome", signupWorkflow)).status).toBe(
      200,
    );
    await makeLive(project, "trial-welcome");
    const customer = await api(project, "PUT", `/api/customers/${customerId}`, {
      email: `${customerId}@example.test`,
      attributes: { plan: "trial" },
    });
    expect(customer.status).toBe(200);
  }

  /**
   * Moves the clock and fires the project's due wake, as the platform would.
   * Delivery work already started finishes first, since the projects share the
   * clock; queued work that has not started is not waited for.
   */
  async function passTime(project: TestProject, ms: number): Promise<void> {
    await harness.driver.finishStartedDeliveries();
    harness.clock.advance(ms);
    await harness.driver.fireDueWake(project.projectId);
  }

  async function messagesOf(project: TestProject, customerId: string) {
    const response = await api(project, "GET", `/api/messages?customerId=${customerId}`);
    expect(response.status).toBe(200);
    return response.body.messages as Array<Record<string, unknown>>;
  }

  /** Waits until delivery and the provider webhooks have settled the customer's message. */
  async function waitForDelivery(project: TestProject, customerId: string): Promise<void> {
    await vi.waitFor(
      async () => {
        const [message] = await messagesOf(project, customerId);
        expect(message).toMatchObject({ state: "accepted", deliveryStatus: "delivered" });
      },
      { timeout: 10_000, interval: 50 },
    );
  }

  /** The emails the fake provider was asked to send for the project, oldest first. */
  function sentMailOf(project: TestProject) {
    return harness.recorders.sentMail().filter((m) => m.tags.projectId === project.projectId);
  }

  /** Posts a fake provider webhook, as the fake provider does. */
  async function postFakeWebhook(webhook: { headers: Record<string, string>; body: string }) {
    const response = await harness.fetch(
      new Request("https://api.test/provider-events/fake", {
        method: "POST",
        headers: webhook.headers,
        body: webhook.body,
      }),
    );
    return { status: response.status, body: (await response.json()) as Record<string, number> };
  }

  return {
    activate,
    api,
    apiClient,
    callAction,
    callTool,
    callWithClient,
    mcp,
    messagesOf,
    passTime,
    postFakeWebhook,
    postJson,
    seedIsolationFixture,
    sentMailOf,
    setUpSignupFlow,
    waitForDelivery,
  };
}
