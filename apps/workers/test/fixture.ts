// SPDX-License-Identifier: AGPL-3.0-only
import { ApiError, createApiClient } from "@customer-lite/api-client";
import { actions, hashApiKey, mcpToolName } from "@customer-lite/core";
import { approveLatestVersion } from "@customer-lite/core/testing";
import { env, runDurableObjectAlarm, SELF } from "cloudflare:test";
import { expect, vi } from "vitest";
import { clock, waitForRunningDeliveries } from "./worker";

export const DAY_MS = 24 * 60 * 60 * 1000;

/** `EMAIL_PROVIDER=ses` with placeholder values; the Regions come from the test bindings. */
export const sesTestEnv = {
  EMAIL_PROVIDER: "ses",
  SES_ACCESS_KEY_ID: "AKIDPLACEHOLDER",
  SES_SECRET_ACCESS_KEY: "placeholder-secret-access-key",
  SES_CONFIGURATION_SET_TRANSACTIONAL: "cl-{region}-transactional",
  SES_CONFIGURATION_SET_MARKETING: "cl-{region}-marketing",
  SES_EVENTS_SECRET: "placeholder-events-secret",
};

/** A `send_email` binding that sends nothing. */
export const unusedSystemMail = {
  send: async () => ({ messageId: "unused" }),
} as unknown as SendEmail;

/** Cloud mode needs `email` approval delivery, so its system mail settings come with it. */
export const cloudModeTestEnv = {
  CUSTOMER_LITE_CLOUD: "1",
  SEND_APPROVAL_DELIVERY: "email",
  SYSTEM_MAIL: unusedSystemMail,
  SYSTEM_MAIL_FROM: "approvals@system.test",
};

export interface TestProject {
  workspaceId: string;
  projectId: string;
  apiKey: string;
  /** The stored ID of `apiKey`. */
  keyId: string;
}

/**
 * The isolation fixture (docs/architecture.md glossary): two workspaces, the
 * first with two projects. IDs are unique per call so test files never share data.
 * Each workspace has `example.test` verified, provisioned through the operator
 * endpoint, so each project store has the replica (ADR 0034, ADR 0035). Send
 * approval is off in both, the default, unless `sendApprovalRequired` turns it on
 * in both (ADR 0044).
 */
export async function seedIsolationFixture({
  sendApprovalRequired = false,
}: { sendApprovalRequired?: boolean } = {}): Promise<{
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
  const statements = [wsA, wsB].map((workspaceId) =>
    env.CONTROL_DB.prepare(
      "INSERT INTO workspaces (id, created_at, send_approval_required) VALUES (?, ?, ?)",
    ).bind(workspaceId, now, sendApprovalRequired ? 1 : 0),
  );
  for (const p of Object.values(fixture)) {
    statements.push(
      env.CONTROL_DB.prepare(
        "INSERT INTO projects (id, workspace_id, created_at) VALUES (?, ?, ?)",
      ).bind(p.projectId, p.workspaceId, now),
      env.CONTROL_DB.prepare(
        "INSERT INTO api_keys (id, key_hash, project_id, prefix, last4, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(p.keyId, hashApiKey(p.apiKey), p.projectId, "cl_sk_", p.apiKey.slice(-4), now),
    );
  }
  await env.CONTROL_DB.batch(statements);
  for (const workspaceId of [wsA, wsB]) {
    const provisioned = await operator(
      "PUT",
      `/operator/workspaces/${workspaceId}/sending-domains/example.test`,
      { status: "verified" },
    );
    expect(provisioned.status).toBe(200);
  }
  return fixture;
}

/** Calls an operator endpoint (ADR 0035) with the test operator token. */
export async function operator(method: string, path: string, body?: unknown): Promise<ApiResponse> {
  const response = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: { authorization: `Bearer ${env.OPERATOR_TOKEN}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

export interface ApiResponse {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

export async function api(
  project: TestProject | { apiKey: string },
  method: string,
  path: string,
  body?: unknown,
): Promise<ApiResponse> {
  const response = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: { authorization: `Bearer ${project.apiKey}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

let nextRpcId = 1;

/** Sends one JSON-RPC message to the MCP endpoint; a message without `id` is a notification. */
export async function mcp(
  project: TestProject | { apiKey: string },
  method: string,
  params?: unknown,
  options: { notification?: boolean } = {},
): Promise<ApiResponse> {
  const message = {
    jsonrpc: "2.0",
    ...(options.notification ? {} : { id: nextRpcId++ }),
    method,
    ...(params === undefined ? {} : { params }),
  };
  const response = await SELF.fetch("https://api.test/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${project.apiKey}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(message),
  });
  const text = await response.text();
  return { status: response.status, body: text === "" ? null : JSON.parse(text) };
}

/** Calls an MCP tool and returns its result (`structuredContent`, or `isError` with the error text). */
export async function callTool(project: TestProject, name: string, args: unknown) {
  const response = await mcp(project, "tools/call", { name, arguments: args });
  expect(response.status).toBe(200);
  expect(response.body.error).toBeUndefined();
  return response.body.result;
}

export type Surface = "rest" | "mcp";

/** An action's answer on either surface: its output, or the `{ error }` body both surfaces return. */
export interface ActionResult {
  ok: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

/** Calls a registry action by name through REST or MCP, with the same input. */
export async function callAction(
  surface: Surface,
  project: TestProject,
  name: string,
  input: Record<string, unknown> = {},
): Promise<ActionResult> {
  const action = actions.find((a) => a.name === name);
  if (action?.kind !== "api") throw new Error(`no api action ${name}`);
  if (surface === "mcp") {
    const result = await callTool(project, mcpToolName(action), input);
    return result.isError
      ? { ok: false, body: JSON.parse(result.content[0].text) }
      : { ok: true, body: result.structuredContent };
  }
  // REST goes through the client generated from OpenAPI, so every case also checks it.
  const call = apiClient(project).call as (name: string, input: unknown) => Promise<unknown>;
  try {
    return { ok: true, body: await call(name, input) };
  } catch (error) {
    if (error instanceof ApiError) return { ok: false, body: error.body };
    throw error;
  }
}

/**
 * Calls an action that can start sends through both calls of ADR 0050, as a
 * client told to go ahead would: without a confirmation, then, if that answers
 * `confirmation_required`, with its token. Gives the action's own result in
 * `body`, or the refusal's error body.
 */
export async function confirmedAction(
  surface: Surface,
  project: TestProject,
  name: string,
  input: Record<string, unknown> = {},
): Promise<ActionResult> {
  let answer = await callAction(surface, project, name, input);
  if (answer.ok && answer.body.status === "confirmation_required") {
    const confirmation = answer.body.confirmation.token;
    answer = await callAction(surface, project, name, { ...input, confirmation });
  }
  if (!answer.ok) return answer;
  expect(answer.body.status).toBe("done");
  return { ok: true, body: answer.body.result };
}

/**
 * `POST /api/workflows/:id/activate` through both calls of ADR 0050: the
 * preview, then the confirmation with its token. Gives the status and body of
 * the last call, with the body of a `done` answer replaced by its result.
 */
export async function activate(
  project: TestProject | { apiKey: string },
  workflowId: string,
): Promise<ApiResponse> {
  const path = `/api/workflows/${workflowId}/activate`;
  let answer = await api(project, "POST", path, {});
  if (answer.status === 200 && answer.body.status === "confirmation_required") {
    answer = await api(project, "POST", path, { confirmation: answer.body.confirmation.token });
  }
  return answer.status === 200 && answer.body.status === "done"
    ? { status: 200, body: answer.body.result }
    : answer;
}

/** The dashboard's client, against this Worker with the project's API key. */
export function apiClient(project: TestProject | { apiKey: string }) {
  return createApiClient({
    baseUrl: "https://api.test",
    fetch: (input, init) => SELF.fetch(input as string, init),
    headers: () => ({ authorization: `Bearer ${project.apiKey}` }),
  });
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

/** Posts JSON to an unauthenticated route, as the approval page does. */
export async function postJson(path: string, body: unknown): Promise<ApiResponse> {
  const response = await SELF.fetch(`https://api.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

/**
 * Makes the workflow's sending latest version live: `workflows.activate` on the
 * given surface, confirmed (ADR 0050), in a workspace that does not require send
 * approval, the default (ADR 0060).
 */
export async function makeLive(
  project: TestProject,
  workflowId: string,
  surface: Surface = "rest",
): Promise<void> {
  const result = await confirmedAction(surface, project, "workflows.activate", { id: workflowId });
  expect(result).toMatchObject({ ok: true, body: { status: "active", sendApproval: null } });
  expect(result.body.liveVersion).toBe(result.body.latestVersion);
}

/**
 * Lets the workflow's sending latest version go live in a workspace that requires
 * send approval: `workflows.activate` on the given surface, then the decision
 * through the link that `response` delivery returns (ADR 0033).
 */
export async function approveWorkflow(
  project: TestProject,
  workflowId: string,
  surface: Surface = "rest",
): Promise<void> {
  await approveLatestVersion({
    activate: async () => {
      const result = await confirmedAction(surface, project, "workflows.activate", {
        id: workflowId,
      });
      expect(result.ok).toBe(true);
      return result.body;
    },
    post: postJson,
  });
}

export async function setUpSignupFlow(project: TestProject, customerId: string): Promise<void> {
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
 * Moves the clock past the delay and fires the project's DO alarm, as the platform would.
 * Delivery batches the queue consumer has already started finish first, since the projects
 * share the clock; enqueued or delayed messages that have not reached the consumer are not waited for.
 */
export async function passTime(project: TestProject, ms: number): Promise<void> {
  await waitForRunningDeliveries();
  clock.advance(ms);
  const stub = env.PROJECTS.get(env.PROJECTS.idFromName(project.projectId));
  await runDurableObjectAlarm(stub);
}

export async function messagesOf(project: TestProject, customerId: string) {
  const response = await api(project, "GET", `/api/messages?customerId=${customerId}`);
  expect(response.status).toBe(200);
  return response.body.messages as Array<Record<string, unknown>>;
}

/** Waits until the queue consumer and the provider webhooks have settled the customer's message. */
export async function waitForDelivery(project: TestProject, customerId: string) {
  await vi.waitFor(
    async () => {
      const [message] = await messagesOf(project, customerId);
      expect(message).toMatchObject({ state: "accepted", deliveryStatus: "delivered" });
    },
    { timeout: 10_000, interval: 50 },
  );
}
