// SPDX-License-Identifier: AGPL-3.0-only
import { PROJECT_HEADER, WORKSPACE_HEADER, type WorkspaceRole } from "@customer-lite/core";
import { expect, vi } from "vitest";
import { acceptanceFixture, type ActionResult, type ApiResponse } from "./fixture";
import type { AcceptanceHarness } from "./harness";

const ORIGIN = "https://api.test";

export interface SessionUser {
  userId: string;
  email: string;
  cookie: string;
}

/**
 * Signed-in users (ADR 0041), each signed in with an emailed code through /api/auth/*, as the
 * dashboard does, and read from the root's system mail. A self-hosted root revokes the session
 * of an address that leaves ALLOWED_EMAILS, so a test that uses a session runs with
 * `applySessionSettings` (call it in `beforeEach`).
 */
export function sessionFixture(harness: AcceptanceHarness) {
  const { apiClient, callWithClient } = acceptanceFixture(harness);
  const allowed = new Set<string>();
  let counter = 0;

  /** ALLOWED_EMAILS naming every user signed in here, and MCP OAuth on, so grants reach /mcp (ADR 0051). */
  function applySessionSettings(): void {
    harness.settings.override({ ALLOWED_EMAILS: [...allowed].join(","), MCP_OAUTH: "true" });
  }

  /** A new user signed in with a code, from a fresh client address; `name` only makes it readable. */
  async function signInUser(name: string): Promise<SessionUser> {
    const email = `${name}.${Date.now().toString(36)}${++counter}@example.test`;
    allowed.add(email);
    applySessionSettings();
    // A fresh client address per sign-in, so the sign-in rate limits never meet.
    const ip = `203.0.113.${(counter % 250) + 1}`;
    const post = (path: string, body: unknown) =>
      harness.fetch(
        new Request(`${ORIGIN}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: ORIGIN, "cf-connecting-ip": ip },
          body: JSON.stringify(body),
        }),
      );
    const earlier = harness.recorders.systemMail().length;
    const requested = await post("/api/auth/email-otp/send-verification-otp", {
      email,
      type: "sign-in",
    });
    expect(requested.status).toBe(200);
    const mail = await vi.waitFor(
      () => {
        const found = harness.recorders
          .systemMail()
          .slice(earlier)
          .find((m) => m.to === email);
        if (found === undefined) throw new Error("no code yet");
        return found;
      },
      { timeout: 10_000, interval: 50 },
    );
    const otp = /\b(\d{6})\b/.exec(mail.text)![1]!;
    const signedIn = await post("/api/auth/sign-in/email-otp", { email, otp });
    expect(signedIn.status).toBe(200);
    const cookie = signedIn.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const session = await harness.fetch(
      new Request(`${ORIGIN}/api/auth/get-session`, {
        headers: { cookie, "cf-connecting-ip": ip },
      }),
    );
    const read = (await session.json()) as { user: { id: string } } | null;
    if (read === null) throw new Error(`no session: ${session.status}`);
    return { userId: read.user.id, email, cookie };
  }

  /**
   * Makes the user a member of a workspace the operator made before users existed, as the
   * isolation fixture's are, by writing the membership row: no action makes a user a member
   * of a workspace someone else created but an invitation, which needs system mail of its own.
   */
  async function addMembership(
    workspaceId: string,
    userId: string,
    role: WorkspaceRole,
  ): Promise<void> {
    await harness.seedControlPlane({
      memberships: [{ workspaceId, userId, role, createdAt: Date.now() }],
    });
  }

  /**
   * Calls the REST API with a user's session cookie, as the dashboard does: a write is
   * same-origin with a JSON body.
   */
  async function asUser(
    user: SessionUser,
    method: string,
    path: string,
    options: { body?: unknown; workspace?: string } = {},
  ): Promise<ApiResponse> {
    const headers: Record<string, string> = { cookie: user.cookie };
    if (method !== "GET")
      Object.assign(headers, { origin: ORIGIN, "content-type": "application/json" });
    if (options.workspace !== undefined) headers[WORKSPACE_HEADER] = options.workspace;
    const response = await harness.fetch(
      new Request(`${ORIGIN}${path}`, {
        method,
        headers,
        ...(method === "GET" ? {} : { body: JSON.stringify(options.body ?? {}) }),
      }),
    );
    return { status: response.status, body: await response.json() };
  }

  /**
   * Calls a registry action by name as the dashboard does: the client generated from OpenAPI,
   * with the user's session cookie, the same origin, and the project header naming `projectId`.
   */
  async function callActionAsUser(
    user: SessionUser,
    projectId: string,
    name: string,
    input: Record<string, unknown> = {},
  ): Promise<ActionResult> {
    const client = apiClient(() => ({
      cookie: user.cookie,
      origin: ORIGIN,
      [PROJECT_HEADER]: projectId,
    }));
    return callWithClient(client, name, input);
  }

  return { addMembership, applySessionSettings, asUser, callActionAsUser, signInUser };
}
