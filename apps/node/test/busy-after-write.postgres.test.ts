// SPDX-License-Identifier: AGPL-3.0-only
import type { PostgresPool, PostgresPoolClient } from "@customer-lite/adapter-postgres";
import {
  temporarilyUnavailableBody,
  WORKSPACE_HEADER,
  type SystemMailer,
} from "@customer-lite/core";
import { ManualClock } from "@customer-lite/core/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createApiHandler, type ApiFetch } from "../src/api";
import { openPools, prepareDatabase, type ProcessPools } from "../src/database";
import type { Environment } from "../src/environment";
import { nodeSettingsOf } from "../src/node-settings";
import { createBackgroundWork, nodePortsFor } from "../src/ports";
import { openInstallationDatabase, TestServer, type InstallationDatabase } from "./node-postgres";

// A busy store's 503 says the call wrote nothing (ADR 0079, decision 15, amended 2026-12-11). On
// Postgres each step of an action is a transaction of its own, so a step can commit before a later
// one stays busy: that call answers internal_error, its outcome unknown, never 503 (#510).

const ORIGIN = "https://api.test";

/** Postgres's serialization failure, as `pg` raises it. */
const serializationFailure = () =>
  Object.assign(new Error("could not serialize access due to read/write dependencies"), {
    code: "40001",
  });

/**
 * The control plane's pool, whose sessions, once armed, fail every statement to serialize: armed
 * when a statement matching `trigger` commits, at its transaction's COMMIT, or at once outside one.
 */
function failingAfterCommit(pool: PostgresPool) {
  let trigger: RegExp | null = null;
  let armed = false;
  const wrapped: PostgresPool = {
    async connect(): Promise<PostgresPoolClient> {
      const client = await pool.connect();
      let inTransaction = false;
      let triggered = false;
      return {
        async query(text, params) {
          // A session's search path is set before any try of its statement, as Postgres never
          // fails it to serialize.
          if (armed && !/^SET search_path\b/.test(text)) throw serializationFailure();
          const result = await client.query(text, params);
          if (/^BEGIN\b/i.test(text)) [inTransaction, triggered] = [true, false];
          else if (/^ROLLBACK\b/i.test(text)) inTransaction = false;
          else if (/^COMMIT\b/i.test(text)) {
            inTransaction = false;
            if (triggered) armed = true;
          } else if (trigger?.test(text)) {
            if (inTransaction) triggered = true;
            else armed = true;
          }
          return result;
        },
        release: (error) => client.release(error),
        on: (event, listener) => client.on?.(event, listener),
        removeListener: (event, listener) => client.removeListener?.(event, listener),
      };
    },
  };
  return {
    pool: wrapped,
    /** Fails every statement after the next commit of a statement matching `pattern`. */
    failAfterCommitOf(pattern: RegExp) {
      trigger = pattern;
      armed = false;
    },
    /** Fails every statement from now on. */
    failNow() {
      armed = true;
    },
    reset() {
      trigger = null;
      armed = false;
    },
  };
}

let server: TestServer;
let database: InstallationDatabase;
let pools: ProcessPools;
let control: ReturnType<typeof failingAfterCommit>;
let api: ApiFetch;
const systemMail: Array<{ to: string; text: string }> = [];
let signIns = 0;

beforeAll(async () => {
  server = await TestServer.open();
  database = await openInstallationDatabase(server);
  const env: Environment = Object.freeze({
    DATABASE_URL: database.databaseUrl,
    MIGRATION_DATABASE_URL: database.migrationDatabaseUrl,
    CLIENT_IP_HEADER: "cf-connecting-ip",
    // The requests come from 127.0.0.1, as from a proxy on the same host.
    TRUSTED_PROXIES: "127.0.0.1",
    APP_ORIGIN: ORIGIN,
    // A placeholder, not a real secret.
    BETTER_AUTH_SECRET: "test-better-auth-secret-0123456789abcdef",
    // The recorded system mail stands in for SMTP; its sender is a placeholder.
    SYSTEM_MAIL_FROM: "system@system.test",
    // Every address `requestCode` signs in with.
    ALLOWED_EMAILS: Array.from({ length: 20 }, (_, i) => `busy.${i + 1}@example.test`).join(","),
  });
  const clock = new ManualClock(Date.parse("2026-12-01T00:00:00Z"));
  const settings = nodeSettingsOf(env);
  await prepareDatabase(settings, clock, true);
  pools = await openPools(settings);
  control = failingAfterCommit(pools.control);
  const recordingMailer: SystemMailer = {
    async send(mail) {
      systemMail.push({ to: mail.to, text: mail.text });
      return { status: "accepted", providerMessageId: `system-${systemMail.length}` };
    },
  };
  const portsOf = nodePortsFor(
    {
      clock,
      pools: { ...pools, control: control.pool },
      dashboardDirectory: null,
      systemMailTransport: () => recordingMailer,
    },
    createBackgroundWork(),
  );
  api = createApiHandler({
    environment: () => env,
    forwarding: settings.forwarding,
    portsOf,
    healthy: async () => true,
  });
});

afterAll(async () => {
  await pools?.end();
  await server?.close();
});

afterEach(() => {
  control.reset();
  vi.restoreAllMocks();
});

const call = (
  path: string,
  init: { method?: string; cookie?: string; ip?: string; body?: unknown; workspace?: string },
) =>
  api(
    new Request(`${ORIGIN}${path}`, {
      method: init.method ?? "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "cf-connecting-ip": init.ip ?? "203.0.113.1",
        ...(init.cookie === undefined ? {} : { cookie: init.cookie }),
        ...(init.workspace === undefined ? {} : { [WORKSPACE_HEADER]: init.workspace }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }),
    "127.0.0.1",
  );

/** Asks for a sign-in code for a new address, from a client address of its own. */
async function requestCode(): Promise<{ email: string; otp: string; ip: string }> {
  signIns += 1;
  const email = `busy.${signIns}@example.test`;
  const ip = `203.0.113.${signIns + 1}`;
  const earlier = systemMail.length;
  const requested = await call("/api/auth/email-otp/send-verification-otp", {
    ip,
    body: { email, type: "sign-in" },
  });
  expect(requested.status).toBe(200);
  const mail = systemMail.slice(earlier).find((m) => m.to === email)!;
  return { email, otp: /\b(\d{6})\b/.exec(mail.text)![1]!, ip };
}

/** A new user, signed in with a code: their session cookie. */
async function signIn(): Promise<string> {
  const { email, otp, ip } = await requestCode();
  const signedIn = await call("/api/auth/sign-in/email-otp", { ip, body: { email, otp } });
  expect(signedIn.status).toBe(200);
  return signedIn.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

/** A new workspace of a new user: the user's cookie and the workspace's ID. */
async function ownWorkspace(): Promise<{
  cookie: string;
  workspaceId: string;
  projectId: string;
}> {
  const cookie = await signIn();
  const created = await call("/api/workspaces", { cookie, body: { name: "Acme" } });
  expect(created.status).toBe(200);
  const { id, projectId } = (await created.json()) as { id: string; projectId: string };
  return { cookie, workspaceId: id, projectId };
}

/** The signed-in user's ID. */
async function userIdOf(cookie: string): Promise<string> {
  const session = await api(
    new Request(`${ORIGIN}/api/auth/get-session`, {
      headers: { cookie, "cf-connecting-ip": "203.0.113.200" },
    }),
    "127.0.0.1",
  );
  return ((await session.json()) as { user: { id: string } }).user.id;
}

/** Runs `sql` as an operator's psql would. */
async function adminQuery(sql: string, params: unknown[]): Promise<void> {
  const admin = await database.admin();
  try {
    await admin.query(sql, params);
  } finally {
    await admin.end();
  }
}

/** The answer's status and error code. */
async function answered(response: Response) {
  const body = (await response.json()) as { error?: { code: string } };
  return { status: response.status, code: body.error?.code };
}

describe("a busy store after a step of the same call committed", () => {
  it("answers 503 when nothing was written yet", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cookie = await signIn();
    control.failAfterCommitOf(/^select/i);
    // Every statement after the request's first read stays busy: the call has written nothing.
    const response = await call("/api/workspaces", { cookie, body: { name: "Acme" } });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual(temporarilyUnavailableBody);
  });

  it("an auth route answers 503 when its first statement, the rate limit's count, stays busy", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { email, otp, ip } = await requestCode();
    control.failNow();
    const response = await call("/api/auth/sign-in/email-otp", { ip, body: { email, otp } });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual(temporarilyUnavailableBody);
  });

  it("workspaces.create: answers internal_error once the workspace is written", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cookie = await signIn();
    control.failAfterCommitOf(/^\s*insert into "?workspaces"?\s/i);
    const response = await call("/api/workspaces", { cookie, body: { name: "Acme" } });
    expect(await answered(response)).toEqual({ status: 500, code: "internal_error" });
  });

  it("projects.create: answers internal_error once the project is written", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cookie = await signIn();
    // A workspace from before workspaces got their project, which projects.create is for.
    await adminQuery("INSERT INTO control.workspaces (id, created_at) VALUES ('wsp_bare', 0)", []);
    await adminQuery(
      `INSERT INTO control.memberships (workspace_id, user_id, role, created_at)
       VALUES ('wsp_bare', $1, 'admin', 0)`,
      [await userIdOf(cookie)],
    );
    control.failAfterCommitOf(/^\s*insert into "?projects"?\s/i);
    const response = await call("/api/workspace/projects", {
      cookie,
      workspace: "wsp_bare",
      body: {},
    });
    expect(await answered(response)).toEqual({ status: 500, code: "internal_error" });
  });

  it("workspaces.invite: answers internal_error once the invitation is issued", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { cookie, workspaceId } = await ownWorkspace();
    control.failAfterCommitOf(/^\s*insert into "?invitations"?\s/i);
    const response = await call("/api/workspace/invitations", {
      cookie,
      workspace: workspaceId,
      body: { email: "invitee@example.test", role: "member" },
    });
    expect(await answered(response)).toEqual({ status: 500, code: "internal_error" });
  });

  // Its rate limit's count commits first too, so this holds whether or not the code's deletion is
  // counted; committed-writes.test.ts shows the auth database counts a delete.
  it("sign-in with a code: answers internal_error once the code is used up", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { email, otp, ip } = await requestCode();
    control.failAfterCommitOf(/^\s*delete from "?verifications"?\s/i);
    const response = await call("/api/auth/sign-in/email-otp", { ip, body: { email, otp } });
    expect(await answered(response)).toEqual({ status: 500, code: "internal_error" });
  });

  it("grants.revoke: still answers 200 once the grant is ended, its tokens' deletion left to the cron", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { cookie, workspaceId, projectId } = await ownWorkspace();
    await adminQuery(
      `INSERT INTO control.mcp_grants (id, user_id, client_id, workspace_id, project_id,
         api_scopes, created_at, expires_at) VALUES ('grt_busy', $1, 'client', $2, $3, 'read', 0, $4)`,
      [await userIdOf(cookie), workspaceId, projectId, Date.parse("2027-12-01T00:00:00Z")],
    );
    control.failAfterCommitOf(/^\s*update "?mcp_grants/i);
    const response = await call("/api/grants/grt_busy/revoke", { cookie });
    expect(response.status).toBe(200);
  });
});
