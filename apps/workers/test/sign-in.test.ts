// SPDX-License-Identifier: AGPL-3.0-only
import { applyD1Migrations, createExecutionContext, env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ConfigurationError,
  deferredSystemMailerFromEnv,
  directMemberAddFromEnv,
  signInListFromEnv,
  signInSettingsFromEnv,
} from "../src/config";
import { createWorker, SIGN_IN_CLEANUP_CRON } from "../src/worker";
import { cloudModeTestEnv } from "./fixture";
import { openSignUpTestEnv, PASSING_TURNSTILE_TOKEN, passingTurnstileFetch } from "./turnstile";
import { clock } from "./worker";

// Sign-in as the `api` Worker serves it (ADR 0040): /api/auth/* goes to the
// Better Auth adapter, with settings that refuse only sign-in when they are
// wrong, codes through the SYSTEM_MAIL binding, and the daily cleanup cron.

afterEach(() => vi.restoreAllMocks());

const ORIGIN = "https://api.test";
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
let counter = 0;
const freshEmail = () => `signin${++counter}.${Date.now()}@example.com`;
const freshIp = () => `198.51.100.${(++counter % 250) + 1}`;

interface SentMail {
  from: string;
  to: string;
  subject: string;
  text: string;
}

function mailBinding() {
  const sent: SentMail[] = [];
  const binding = {
    async send(message: SentMail) {
      sent.push(message);
      return { messageId: `system-${sent.length}` };
    },
  } as unknown as SendEmail;
  return { binding, sent };
}

function worker(overrides: Partial<Cloudflare.Env>) {
  const handler = createWorker({ clock, turnstileFetch: passingTurnstileFetch });
  // One environment object per worker, as the platform passes one per isolate.
  const workerEnv = { ...env, ...overrides };
  const fetch = (path: string, init: RequestInit & { ip?: string; cookie?: string } = {}) => {
    const headers = new Headers(init.headers);
    headers.set("cf-connecting-ip", init.ip ?? freshIp());
    if (init.cookie) headers.set("cookie", init.cookie);
    if (init.body !== undefined) {
      headers.set("content-type", "application/json");
      headers.set("origin", ORIGIN);
    }
    return handler.fetch!(
      new Request(`${ORIGIN}${path}`, { ...init, headers, redirect: "manual" }) as Parameters<
        NonNullable<typeof handler.fetch>
      >[0],
      workerEnv,
      ctx,
    );
  };
  const scheduled = (cron = SIGN_IN_CLEANUP_CRON) =>
    handler.scheduled!(
      { cron, scheduledTime: Date.now(), noRetry: () => {} },
      workerEnv,
      createExecutionContext(),
    );
  return { fetch, scheduled };
}

const json = (body: unknown) => ({ method: "POST", body: JSON.stringify(body) });

const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

function captureErrors(): string[] {
  const lines: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  return lines;
}

const AUTH_REQUESTS: Array<[string, RequestInit?]> = [
  ["/api/auth/email-otp/send-verification-otp", json({ email: "a@example.com", type: "sign-in" })],
  ["/api/auth/sign-in/email-otp", json({ email: "a@example.com", otp: "000000" })],
  ["/api/auth/sign-in/social", json({ provider: "google", callbackURL: "/" })],
  ["/api/auth/callback/google?code=c&state=s"],
  ["/api/auth/get-session"],
  ["/api/auth/sign-out", json({})],
  ["/api/auth/bootstrap", json({ token: "x", email: "a@example.com" })],
];

describe("sign-in on the api Worker", () => {
  it("mails a code through SYSTEM_MAIL and signs in to a session the session read returns", async () => {
    const email = freshEmail();
    const mail = mailBinding();
    const w = worker({
      ALLOWED_EMAILS: email,
      SYSTEM_MAIL: mail.binding,
      SYSTEM_MAIL_FROM: "system@system.test",
    });
    const ip = freshIp();
    const sent = await w.fetch("/api/auth/email-otp/send-verification-otp", {
      ...json({ email, type: "sign-in" }),
      ip,
    });
    expect(sent.status).toBe(200);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]).toMatchObject({ from: "system@system.test", to: email });
    const otp = /\b(\d{6})\b/.exec(mail.sent[0]!.text)![1]!;
    const signedIn = await w.fetch("/api/auth/sign-in/email-otp", { ...json({ email, otp }), ip });
    expect(signedIn.status).toBe(200);
    expect(JSON.stringify(await signedIn.json())).not.toContain('"token"');
    const read = await w.fetch("/api/auth/get-session", { cookie: cookieOf(signedIn) });
    expect(await read.json()).toMatchObject({ user: { email, emailVerified: true } });
  });

  it("answers a code request before its mail is sent (waitUntil)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const gated = {
      async send() {
        await gate;
        return { messageId: "system-gated" };
      },
    } as unknown as SendEmail;
    const w = worker({
      ALLOWED_EMAILS: "ann@example.com",
      SYSTEM_MAIL: gated,
      SYSTEM_MAIL_FROM: "system@system.test",
    });
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const answer = w.fetch(
        "/api/auth/email-otp/send-verification-otp",
        json({ email: "ann@example.com", type: "sign-in" }),
      );
      const timeout = new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), 2_000);
      });
      const first = await Promise.race([answer, timeout]);
      expect(first).not.toBe("timeout");
      expect((first as Response).status).toBe(200);
    } finally {
      clearTimeout(timer);
      release();
    }
  });

  it("answers a code request without SYSTEM_MAIL like a sent one, and logs the setting", async () => {
    const errors = captureErrors();
    const w = worker({ ALLOWED_EMAILS: "ann@example.com", SYSTEM_MAIL: undefined });
    const response = await w.fetch(
      "/api/auth/email-otp/send-verification-otp",
      json({ email: "ann@example.com", type: "sign-in" }),
    );
    expect(response.status).toBe(200);
    expect(errors).toEqual(["sign-in code mail rejected (SYSTEM_MAIL_not_configured)"]);
  });

  it("creates the first user with BOOTSTRAP_TOKEN before system mail is configured", async () => {
    // A control database of its own: the first-boot route needs one with no users.
    await applyD1Migrations(env.BOOTSTRAP_CONTROL_DB, env.TEST_MIGRATIONS);
    const token = `cl_boot_${"a".repeat(40)}`;
    const w = worker({
      CONTROL_DB: env.BOOTSTRAP_CONTROL_DB,
      ADMIN_EMAILS: "owner@example.com",
      BOOTSTRAP_TOKEN: token,
    });
    const response = await w.fetch(
      "/api/auth/bootstrap",
      json({ token, email: "owner@example.com" }),
    );
    expect(response.status).toBe(200);
    const read = await w.fetch("/api/auth/get-session", { cookie: cookieOf(response) });
    expect(await read.json()).toMatchObject({ user: { email: "owner@example.com" } });
  });
});

describe("the Worker's runtime", () => {
  it("sets nodejs_als, without which Better Auth's list-mode session check fails", () => {
    expect(env.WRANGLER_RUNTIME.api.flags).toContain("nodejs_als");
    expect(env.WRANGLER_RUNTIME.test.flags).toContain("nodejs_als");
  });
});

describe("sign-in settings", () => {
  const settings = (overrides: Partial<Cloudflare.Env>) =>
    signInSettingsFromEnv({ ...env, ...overrides });
  const TOKEN = `cl_boot_${"a".repeat(40)}`;

  const refusals: Array<[string, Partial<Cloudflare.Env>, string]> = [
    [
      "a self-hosted installation with neither list",
      { ALLOWED_EMAILS: undefined, ADMIN_EMAILS: undefined },
      "ALLOWED_EMAILS or ADMIN_EMAILS must list who may sign in",
    ],
    [
      "no BETTER_AUTH_SECRET",
      { ALLOWED_EMAILS: "ann@example.com", BETTER_AUTH_SECRET: undefined },
      "BETTER_AUTH_SECRET must be set",
    ],
    [
      "a short BETTER_AUTH_SECRET",
      { ALLOWED_EMAILS: "ann@example.com", BETTER_AUTH_SECRET: "short" },
      "BETTER_AUTH_SECRET must be set",
    ],
    [
      "half a Google client",
      { ALLOWED_EMAILS: "ann@example.com", GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com" },
      "GOOGLE_CLIENT_SECRET must be set with the other Google client setting",
    ],
    [
      "a malformed BOOTSTRAP_TOKEN",
      { ALLOWED_EMAILS: "ann@example.com", BOOTSTRAP_TOKEN: "cl_boot_short" },
      "BOOTSTRAP_TOKEN must be cl_boot_",
    ],
    [
      "BOOTSTRAP_TOKEN in cloud mode",
      { ...cloudModeTestEnv, ALLOWED_EMAILS: "ann@example.com", BOOTSTRAP_TOKEN: TOKEN },
      "BOOTSTRAP_TOKEN cannot be set in cloud mode",
    ],
    [
      "ADMIN_EMAILS in cloud mode",
      { ...cloudModeTestEnv, ALLOWED_EMAILS: "ann@example.com", ADMIN_EMAILS: "ann@example.com" },
      "ADMIN_EMAILS cannot be set in cloud mode",
    ],
    [
      "an ALLOWED_EMAILS that lists no addresses",
      { ALLOWED_EMAILS: ", ," },
      "ALLOWED_EMAILS lists no addresses",
    ],
    [
      "an ADMIN_EMAILS that lists no addresses",
      { ALLOWED_EMAILS: undefined, ADMIN_EMAILS: "," },
      "ADMIN_EMAILS lists no addresses",
    ],
    [
      "a malformed ALLOWED_EMAILS",
      { ALLOWED_EMAILS: "ann@example.com, not an address" },
      "ALLOWED_EMAILS must be a comma-separated list of email addresses",
    ],
    [
      "cloud mode with neither ALLOWED_EMAILS nor SIGN_IN_OPEN",
      { ...cloudModeTestEnv, ALLOWED_EMAILS: undefined, SIGN_IN_OPEN: undefined },
      "ALLOWED_EMAILS or SIGN_IN_OPEN=true must be set in cloud mode",
    ],
    [
      "SIGN_IN_OPEN with ALLOWED_EMAILS",
      { ...cloudModeTestEnv, ALLOWED_EMAILS: "ann@example.com", SIGN_IN_OPEN: "true" },
      "SIGN_IN_OPEN cannot be set with ALLOWED_EMAILS",
    ],
    [
      "SIGN_IN_OPEN other than true",
      { ...cloudModeTestEnv, SIGN_IN_OPEN: "yes" },
      'SIGN_IN_OPEN must be "true" or unset',
    ],
    [
      "SIGN_IN_OPEN without Turnstile's keys",
      { ...cloudModeTestEnv, SIGN_IN_OPEN: "true" },
      "TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY must be set with SIGN_IN_OPEN",
    ],
    [
      "half a Turnstile key pair",
      { ALLOWED_EMAILS: "ann@example.com", TURNSTILE_SITE_KEY: "aaaa" },
      "TURNSTILE_SECRET_KEY must be set with the other Turnstile key",
    ],
    [
      "the other half of a Turnstile key pair",
      { ALLOWED_EMAILS: "ann@example.com", TURNSTILE_SECRET_KEY: "aaaa" },
      "TURNSTILE_SITE_KEY must be set with the other Turnstile key",
    ],
    [
      "a Turnstile site key with a space",
      {
        ALLOWED_EMAILS: "ann@example.com",
        TURNSTILE_SITE_KEY: "a a",
        TURNSTILE_SECRET_KEY: "aaaa",
      },
      "TURNSTILE_SITE_KEY must be a Turnstile key",
    ],
    [
      "a Turnstile key with a space",
      {
        ALLOWED_EMAILS: "ann@example.com",
        TURNSTILE_SITE_KEY: "aaaa",
        TURNSTILE_SECRET_KEY: "a a",
      },
      "TURNSTILE_SECRET_KEY must be a Turnstile key",
    ],
    [
      "SIGN_IN_OPEN on a self-hosted installation",
      { ALLOWED_EMAILS: "ann@example.com", SIGN_IN_OPEN: "true" },
      "SIGN_IN_OPEN can be set only in cloud mode",
    ],
  ];

  it.each(refusals)(
    "refuse %s, naming the setting and not its value",
    (_case, overrides, message) => {
      let thrown: unknown;
      try {
        settings(overrides);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ConfigurationError);
      expect((thrown as Error).message).toContain(message);
      expect((thrown as Error).message).not.toMatch(/short|not an address|aaaa|yes/);
    },
  );

  it("let a self-hosted installation in ALLOWED_EMAILS ∪ ADMIN_EMAILS, in normal form", () => {
    const result = settings({ ALLOWED_EMAILS: "Ann@Example.com", ADMIN_EMAILS: "bob@example.com" });
    expect(result.allowlist).toEqual({
      mode: "list",
      emails: new Set(["ann@example.com", "bob@example.com"]),
    });
    expect(result.bootstrapToken).toBeNull();
    expect(result.google).toBeNull();
    expect(result.turnstile).toBeNull();
  });

  it("let a self-hosted installation opt in to Turnstile", () => {
    const result = settings({
      ALLOWED_EMAILS: "ann@example.com",
      TURNSTILE_SITE_KEY: "site-key",
      TURNSTILE_SECRET_KEY: "secret-key",
    });
    expect(result.turnstile).toEqual({ siteKey: "site-key", secretKey: "secret-key" });
  });

  it("open the managed service only with SIGN_IN_OPEN=true, and close it with ALLOWED_EMAILS", () => {
    expect(settings({ ...cloudModeTestEnv, ...openSignUpTestEnv }).allowlist).toEqual({
      mode: "open",
    });
    expect(settings({ ...cloudModeTestEnv, ALLOWED_EMAILS: "ann@example.com" }).allowlist).toEqual({
      mode: "list",
      emails: new Set(["ann@example.com"]),
    });
  });

  it("refuse every auth route with a wrong setting, and log it, while the API serves", async () => {
    const errors = captureErrors();
    const w = worker({ ALLOWED_EMAILS: "ann@example.com", BETTER_AUTH_SECRET: "short" });
    for (const [path, init] of AUTH_REQUESTS) {
      const response = await w.fetch(path, init);
      expect([path, response.status]).toEqual([path, 500]);
    }
    expect(errors).toEqual(
      AUTH_REQUESTS.map(
        () => "refusing sign-in: BETTER_AUTH_SECRET must be set to at least 32 characters",
      ),
    );
    expect((await w.fetch("/api/openapi.json")).status).toBe(200);
  });

  it("answer the OAuth metadata 404 with MCP_OAUTH off, whatever the sign-in setting", async () => {
    const errors = captureErrors();
    for (const flag of [{}, { MCP_OAUTH: "false" }]) {
      const w = worker({ ALLOWED_EMAILS: "ann@example.com", BETTER_AUTH_SECRET: "short", ...flag });
      for (const path of [
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-authorization-server/api/auth",
      ]) {
        expect([path, (await w.fetch(path)).status]).toEqual([path, 404]);
      }
    }
    expect(errors).toEqual([]);
  });

  it("answer the OAuth metadata 404 with a wrong MCP_OAUTH, logging why once per isolate", async () => {
    const errors = captureErrors();
    const w = worker({ ALLOWED_EMAILS: "ann@example.com", MCP_OAUTH: "yes" });
    for (let i = 0; i < 3; i++) {
      expect((await w.fetch("/.well-known/oauth-protected-resource/mcp")).status).toBe(404);
    }
    expect(errors).toEqual(['refusing MCP OAuth: MCP_OAUTH must be "true", "false", or unset']);
  });

  it("answer a session unauthorized with a wrong setting, logging it once per isolate", async () => {
    const errors = captureErrors();
    const w = worker({ ALLOWED_EMAILS: "ann@example.com", BETTER_AUTH_SECRET: "short" });
    for (let i = 0; i < 3; i++) {
      const response = await w.fetch("/api/workspaces", { cookie: "__Host-cl_session=any" });
      expect(response.status).toBe(401);
    }
    expect(errors).toEqual([
      "refusing sessions: BETTER_AUTH_SECRET must be set to at least 32 characters",
    ]);
  });

  it("refuse the API as well as sign-in with ADMIN_EMAILS in cloud mode", async () => {
    captureErrors();
    const w = worker({
      ...cloudModeTestEnv,
      SIGN_IN_OPEN: "true",
      ADMIN_EMAILS: "ann@example.com",
    });
    expect((await w.fetch(...AUTH_REQUESTS[0]!)).status).toBe(500);
    expect((await w.fetch("/api/openapi.json")).status).toBe(500);
  });

  it("keep the managed service closed, sending no code, until a setting opens it", async () => {
    const errors = captureErrors();
    const mail = mailBinding();
    const request = () => json({ email: freshEmail(), type: "sign-in" });
    const closed = worker({ ...cloudModeTestEnv, SYSTEM_MAIL: mail.binding });
    const refused = await closed.fetch("/api/auth/email-otp/send-verification-otp", request());
    expect(refused.status).toBe(500);
    expect(errors).toEqual([
      "refusing sign-in: ALLOWED_EMAILS or SIGN_IN_OPEN=true must be set in cloud mode: sign-in is closed until then",
    ]);
    expect(mail.sent).toHaveLength(0);

    const open = worker({ ...cloudModeTestEnv, ...openSignUpTestEnv, SYSTEM_MAIL: mail.binding });
    const sent = await open.fetch(
      "/api/auth/email-otp/send-verification-otp",
      json({ email: freshEmail(), type: "sign-in", turnstileToken: PASSING_TURNSTILE_TOKEN }),
    );
    expect(sent.status).toBe(200);
    expect(mail.sent).toHaveLength(1);
  });

  it("asks open sign-up's code requests for a Turnstile token Siteverify passes", async () => {
    const mail = mailBinding();
    const w = worker({ ...cloudModeTestEnv, ...openSignUpTestEnv, SYSTEM_MAIL: mail.binding });
    const send = (body: Record<string, unknown>) =>
      w.fetch("/api/auth/email-otp/send-verification-otp", json(body));
    const email = freshEmail();
    for (const token of [undefined, "placeholder-wrong-token"]) {
      const refused = await send({ email, type: "sign-in", turnstileToken: token });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: "HUMAN_CHECK_FAILED" });
    }
    const disposable = await send({
      email: "someone@mailinator.com",
      type: "sign-in",
      turnstileToken: PASSING_TURNSTILE_TOKEN,
    });
    expect(disposable.status).toBe(403);
    expect(await disposable.json()).toMatchObject({ code: "DISPOSABLE_EMAIL" });
    expect(mail.sent).toHaveLength(0);
    const sent = await send({ email, type: "sign-in", turnstileToken: PASSING_TURNSTILE_TOKEN });
    expect(sent.status).toBe(200);
    expect(mail.sent.map((m) => m.to)).toEqual([email]);
  });

  it("let ALLOWED_EMAILS admit only its addresses on the managed service", async () => {
    const mail = mailBinding();
    const w = worker({
      ...cloudModeTestEnv,
      SYSTEM_MAIL: mail.binding,
      ALLOWED_EMAILS: "ann@example.com",
    });
    await w.fetch(
      "/api/auth/email-otp/send-verification-otp",
      json({ email: freshEmail(), type: "sign-in" }),
    );
    expect(mail.sent).toHaveLength(0);
  });
});

// ADR 0041: members.add adds users directly only while sign-in lets in a list of addresses.
describe("direct member adding", () => {
  it.each<[string, boolean, Partial<Cloudflare.Env>]>([
    [
      "invalid sign-in settings (fails closed)",
      false,
      { ...cloudModeTestEnv, SIGN_IN_OPEN: "yes" },
    ],
    [
      "a self-hosted installation with only ADMIN_EMAILS",
      true,
      { ALLOWED_EMAILS: undefined, ADMIN_EMAILS: "ann@example.com" },
    ],
    [
      "the managed service with ALLOWED_EMAILS",
      true,
      { ...cloudModeTestEnv, ALLOWED_EMAILS: "ann@example.com" },
    ],
    [
      "the managed service with SIGN_IN_OPEN=true",
      false,
      { ...cloudModeTestEnv, ...openSignUpTestEnv, ALLOWED_EMAILS: undefined },
    ],
  ])("%s: allowed is %s", (_label, allowed, overrides) => {
    expect(directMemberAddFromEnv({ ...env, ...overrides })).toBe(allowed);
  });

  it("gives the sign-in list for ADR 0070: the listed addresses, null when open, none when invalid", () => {
    expect(
      signInListFromEnv({
        ...env,
        ALLOWED_EMAILS: "Ann@Example.com",
        ADMIN_EMAILS: "root@example.com",
      }),
    ).toEqual(new Set(["ann@example.com", "root@example.com"]));
    expect(
      signInListFromEnv({
        ...env,
        ...cloudModeTestEnv,
        ...openSignUpTestEnv,
        ALLOWED_EMAILS: undefined,
      }),
    ).toBeNull();
    expect(signInListFromEnv({ ...env, ...cloudModeTestEnv, ALLOWED_EMAILS: undefined })).toEqual(
      new Set(),
    );
  });
});

describe("the sign-in mailer", () => {
  it("rethrows an error other than a missing setting", async () => {
    const broken = { ...env } as Cloudflare.Env;
    Object.defineProperty(broken, "SYSTEM_MAIL", {
      get() {
        throw new TypeError("binding unavailable");
      },
    });
    const mail = { to: "ann@example.com", subject: "s", text: "t" };
    await expect(deferredSystemMailerFromEnv(broken).send(mail)).rejects.toThrow(TypeError);
  });
});

describe("the daily cron", () => {
  it("runs on the schedule both wrangler configurations declare", () => {
    expect(env.WRANGLER_RUNTIME.api.crons).toEqual([SIGN_IN_CLEANUP_CRON]);
    expect(env.WRANGLER_RUNTIME.test.crons).toEqual([SIGN_IN_CLEANUP_CRON]);
  });

  it("deletes expired sign-in rows", async () => {
    // Wiring only: the adapter's tests cover each kind of row.
    const past = new Date(Date.now() - 60_000).toISOString();
    await env.CONTROL_DB.batch([
      env.CONTROL_DB.prepare(
        "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES ('usr_cron', '', ?, 1, ?, ?)",
      ).bind(freshEmail(), past, past),
      env.CONTROL_DB.prepare(
        "INSERT INTO sessions (id, expires_at, token, created_at, updated_at, user_id) VALUES ('ses_old', ?, 'tok_old', ?, ?, 'usr_cron')",
      ).bind(past, past, past),
    ]);
    await worker({ ALLOWED_EMAILS: "ann@example.com" }).scheduled();
    const left = await env.CONTROL_DB.prepare(
      "SELECT id FROM sessions WHERE id = 'ses_old'",
    ).first();
    expect(left).toBeNull();
  });

  it("logs a wrong sign-in setting and resolves", async () => {
    const errors = captureErrors();
    await expect(worker({ ALLOWED_EMAILS: undefined }).scheduled()).resolves.toBeUndefined();
    expect(errors).toEqual([
      "refusing sign-in: ALLOWED_EMAILS or ADMIN_EMAILS must list who may sign in to a self-hosted installation",
    ]);
  });

  it("logs a failed cleanup with a fixed code and resolves", async () => {
    const errors = captureErrors();
    const failing = {
      prepare() {
        throw new Error("D1 unavailable");
      },
    } as unknown as D1Database;
    await expect(
      worker({ ALLOWED_EMAILS: "ann@example.com", CONTROL_DB: failing }).scheduled(),
    ).resolves.toBeUndefined();
    // Sign-in's cleanup and the invitations' (ADR 0070) each log their own failure.
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatch(/^sign_in_cleanup_failed /);
    expect(errors[1]).toMatch(/^invitation_cleanup_failed /);
  });

  it("logs a cron it does not know and runs nothing", async () => {
    const errors = captureErrors();
    await worker({ ALLOWED_EMAILS: "ann@example.com" }).scheduled("0 0 * * *");
    expect(errors).toEqual(["ignoring an unknown cron trigger 0 0 * * *"]);
  });
});
