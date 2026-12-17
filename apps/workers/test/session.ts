// SPDX-License-Identifier: AGPL-3.0-only
import { ApiError, createApiClient } from "@customer-lite/api-client";
import { PASSING_TURNSTILE_TOKEN } from "./turnstile";
import { PROJECT_HEADER, WORKSPACE_HEADER, type WorkspaceRole } from "@customer-lite/core";
import { env, SELF } from "cloudflare:test";
import { expect, vi } from "vitest";
import type { WorkerEnv } from "../src/index";
import type { ActionResult, ApiResponse } from "./fixture";
import { envOverrides } from "./worker";

// Signed-in users for the tests of session-authenticated `api` actions (ADR
// 0041): each signs in with an emailed code through /api/auth/*, as the
// dashboard does. A self-hosted Worker revokes the session of an address that
// leaves ALLOWED_EMAILS, so every test that uses a session must run with
// `applySessionEnv` (call it in `beforeEach`).

const ORIGIN = "https://api.test";
const sentCodes: Array<{ to: string; text: string }> = [];
const allowed = new Set<string>();

/** System mail through a binding that records each message, which `systemMail` reads. */
export const recordedSystemMailEnv: Partial<WorkerEnv> = {
  SYSTEM_MAIL: {
    async send(message: { to: string; text: string }) {
      sentCodes.push({ to: message.to, text: message.text });
      return { messageId: `system-${sentCodes.length}` };
    },
  } as unknown as SendEmail,
  SYSTEM_MAIL_FROM: "system@system.test",
};

const sessionEnv = (): Partial<WorkerEnv> => ({
  ALLOWED_EMAILS: [...allowed].join(","),
  ...recordedSystemMailEnv,
});

/** The system mail sent through the session settings' binding (codes, invitations), oldest first. */
export const systemMail = (): ReadonlyArray<{ to: string; text: string }> => sentCodes;

/** The system mail sent to `to`, oldest first. */
export const systemMailTo = (to: string) => sentCodes.filter((m) => m.to === to);

/** Takes `email` off ALLOWED_EMAILS, as an operator would, and applies the settings again. */
export function unlist(email: string): void {
  allowed.delete(email);
  applySessionEnv();
}

/** Layers the sign-in settings of the signed-in users over the test bindings. */
export function applySessionEnv(): void {
  Object.assign(envOverrides, sessionEnv());
}

export interface SessionUser {
  userId: string;
  email: string;
  cookie: string;
}

let counter = 0;

/** A new address; `name` only makes it readable. */
export const newEmail = (name: string) =>
  `${name}.${Date.now().toString(36)}${++counter}@example.test`;

/**
 * Requests a code for `email` and signs in with it, from a fresh client IP; the sign-in response
 * and that IP. `acceptedTermsVersion` is the Terms version the sign-in page's box was ticked for
 * (ADR 0071), sent with the code as the dashboard sends it.
 */
export async function codeSignIn(
  email: string,
  { listed = true, acceptedTermsVersion }: SignInChoices = {},
): Promise<{ response: Response; ip: string }> {
  // Unlisted, only an invitation lets the address in (ADR 0070).
  if (listed) allowed.add(email);
  applySessionEnv();
  // A fresh client IP per sign-in, so the sign-in rate limits never meet across tests.
  const ip = `203.0.113.${(++counter % 250) + 1}`;
  const post = (path: string, body: unknown) =>
    SELF.fetch(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "cf-connecting-ip": ip },
      body: JSON.stringify(body),
    });
  const earlier = sentCodes.length;
  expect(
    (
      await post("/api/auth/email-otp/send-verification-otp", {
        email,
        type: "sign-in",
        turnstileToken: PASSING_TURNSTILE_TOKEN,
      })
    ).status,
  ).toBe(200);
  const mail = await vi.waitFor(() => {
    const found = sentCodes.slice(earlier).find((m) => m.to === email);
    if (found === undefined) throw new Error("no code yet");
    return found;
  });
  const otp = /\b(\d{6})\b/.exec(mail.text)![1]!;
  return {
    response: await post("/api/auth/sign-in/email-otp", { email, otp, acceptedTermsVersion }),
    ip,
  };
}

/** How a test signs in: whether the address is listed, and the Terms version its box was ticked for. */
export interface SignInChoices {
  listed?: boolean;
  acceptedTermsVersion?: string;
}

/**
 * A user signed in with a code: a new one, or the user of `email` again (a new
 * session). `name` only makes a new address readable.
 */
export async function signInUser(
  name: string,
  email = newEmail(name),
  options: SignInChoices = {},
): Promise<SessionUser> {
  const { response: signedIn, ip } = await codeSignIn(email, options);
  expect(signedIn.status).toBe(200);
  const cookie = signedIn.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const session = await SELF.fetch(`${ORIGIN}/api/auth/get-session`, {
    headers: { cookie, "cf-connecting-ip": ip },
  });
  const read = (await session.json()) as { user: { id: string } } | null;
  if (read === null)
    throw new Error(`no session: ${session.status} cookie names ${cookie.replace(/=[^;]*/g, "")}`);
  const { user } = read;
  return { userId: user.id, email, cookie };
}

/**
 * Calls the REST API with a user's session cookie, as the dashboard does: a
 * write is same-origin with a JSON body unless `headers` says otherwise.
 */
export async function asUser(
  user: SessionUser,
  method: string,
  path: string,
  options: {
    body?: unknown;
    workspace?: string;
    project?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<ApiResponse> {
  const headers: Record<string, string> = { cookie: user.cookie };
  if (method !== "GET")
    Object.assign(headers, { origin: ORIGIN, "content-type": "application/json" });
  if (options.workspace !== undefined) headers[WORKSPACE_HEADER] = options.workspace;
  if (options.project !== undefined) headers[PROJECT_HEADER] = options.project;
  Object.assign(headers, options.headers);
  const response = await SELF.fetch(`${ORIGIN}${path}`, {
    method,
    headers,
    ...(method === "GET" ? {} : { body: JSON.stringify(options.body ?? {}) }),
  });
  return { status: response.status, body: await response.json() };
}

/**
 * Calls a registry action by name as the dashboard does: the client generated
 * from OpenAPI, with the user's session cookie, the same origin, and the
 * project header naming `projectId`.
 */
export async function callActionAsUser(
  user: SessionUser,
  projectId: string,
  name: string,
  input: Record<string, unknown> = {},
): Promise<ActionResult> {
  const client = createApiClient({
    baseUrl: ORIGIN,
    fetch: (url, init) => SELF.fetch(url as string, init),
    headers: () => ({ cookie: user.cookie, origin: ORIGIN, [PROJECT_HEADER]: projectId }),
  });
  const call = client.call as (name: string, input: unknown) => Promise<unknown>;
  try {
    return { ok: true, body: await call(name, input) };
  } catch (error) {
    if (error instanceof ApiError) return { ok: false, body: error.body };
    throw error;
  }
}

/**
 * Makes the user a member of a workspace the operator made before users existed,
 * as the isolation fixture's are, by writing the membership row: until
 * `projects.create` exists, no action makes a user a member of a workspace
 * with a project.
 */
export async function addMembership(
  workspaceId: string,
  userId: string,
  role: WorkspaceRole,
): Promise<void> {
  await env.CONTROL_DB.prepare(
    "INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)",
  )
    .bind(workspaceId, userId, role, Date.now())
    .run();
}
