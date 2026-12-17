// SPDX-License-Identifier: AGPL-3.0-only
import { noTermsOfService, type SystemMail, type SystemMailResult } from "@customer-lite/core";
import {
  createRateLimitStore,
  createSignIn,
  type Allowlist,
  type SignInAdapter,
  type SignInOptions,
} from "../src/index";
import { controlPlane, type StatementHook } from "./control-plane";

// Sign-in on the control plane's database, D1 or Postgres (control-plane.ts), as the composition
// root wires it, with a mailer that records each mail. Placeholder values only.

export const ORIGIN = "https://app.test";

/** MCP OAuth's origins with MCP on the app's origin, as before ADR 0053's split. */
export const SINGLE_ORIGIN = { mcpOrigin: ORIGIN, ownOrigins: [ORIGIN] };
export const SECRET = "test-secret-not-a-real-one-0123456789abcdef";
export const GOOGLE_CLIENT_ID = "placeholder-client-id.apps.googleusercontent.com";
export const DAY = 24 * 60 * 60 * 1000;

export const db = () => controlPlane().db;

export interface Harness {
  signIn: SignInAdapter;
  mails: SystemMail[];
  /** What the mailer answers next. */
  mailOutcome: SystemMailResult["status"];
  /** Tasks handed to `runInBackground`; `call` awaits them before it returns. */
  background: Promise<unknown>[];
}

/** A harness's state before its adapter is built. */
export const newHarnessState = (): Omit<Harness, "signIn"> => ({
  mails: [],
  mailOutcome: "accepted",
  background: [],
});

/**
 * The adapter's options over the control plane's database, with a mailer that records into
 * `mails`; `hook` sees each of the adapter's statements.
 */
export function signInOptions(h: Omit<Harness, "signIn">, hook?: StatementHook): SignInOptions {
  const kysely = controlPlane().kysely(hook);
  return {
    db: kysely,
    dialect: controlPlane().dialect,
    mailer: {
      async send(mail) {
        h.mails.push(mail);
        if (h.mailOutcome === "accepted") return { status: "accepted", providerMessageId: "m" };
        return { status: h.mailOutcome, providerReason: "test_refusal" };
      },
    },
    secret: SECRET,
    appOrigin: ORIGIN,
    google: { clientId: GOOGLE_CLIENT_ID, clientSecret: "placeholder-client-secret" },
    allowlist: { mode: "open" },
    admitsUnlisted: async () => false,
    bootstrapToken: null,
    clientIpHeader: "cf-connecting-ip",
    rateLimits: createRateLimitStore(kysely, SECRET),
    turnstile: null,
    runInBackground: (task) => void h.background.push(task),
    onSignIn: async () => {},
    undoSignIn: async () => {},
    terms: noTermsOfService,
    onSignInStarted: () => {},
    onSignUp: () => {},
    mcpOAuth: null,
  };
}

/** A harness; `hook` sees each of the adapter's statements. */
export function harness(overrides: Partial<SignInOptions> = {}, hook?: StatementHook): Harness {
  const h: Harness = { ...newHarnessState(), signIn: undefined as never };
  h.signIn = createSignIn({ ...signInOptions(h, hook), ...overrides });
  return h;
}

/** A self-hosted installation's list. */
export const listOf = (...emails: string[]): Allowlist => ({
  mode: "list",
  emails: new Set(emails),
});

/**
 * A hook for the control plane's database that throws for a statement matching `pattern` while
 * `failing.on` is true: a write that fails partway through a route.
 */
export function failingStatements(pattern: RegExp) {
  const failing = { on: true };
  const hook: StatementHook = (query) => {
    if (failing.on && pattern.test(query)) throw new Error("injected database failure");
  };
  return { hook, failing };
}

let counter = 0;
/** A fresh address and IP per call, so the per-address and per-IP limits of one test do not reach another. */
export const freshEmail = (label = "user") => `${label}${++counter}.${Date.now()}@example.com`;
export const freshIp = () => `198.51.${Math.floor(counter / 250) % 250}.${(++counter % 250) + 1}`;

export interface CallInit {
  method?: string;
  body?: unknown;
  cookie?: string;
  ip?: string | null;
  origin?: string | null;
  contentType?: string;
  userAgent?: string;
}

export async function call(h: Harness, path: string, init: CallInit = {}): Promise<Response> {
  const headers = new Headers();
  if (init.origin !== null) headers.set("origin", init.origin ?? ORIGIN);
  if (init.ip !== null) headers.set("cf-connecting-ip", init.ip ?? freshIp());
  if (init.cookie) headers.set("cookie", init.cookie);
  if (init.userAgent) headers.set("user-agent", init.userAgent);
  let body: string | undefined;
  if (init.body !== undefined) {
    headers.set("content-type", init.contentType ?? "application/json");
    body = JSON.stringify(init.body);
  }
  const response = await h.signIn.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: init.method ?? (body === undefined ? "GET" : "POST"),
      headers,
      body,
      redirect: "manual",
    }),
  );
  // As the platform runs them after the response, before the test reads the mails.
  await Promise.all(h.background.splice(0));
  return response;
}

/** `name=value` of every cookie a response sets, for the next request's Cookie header. */
export function cookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

export function sessionCookieOf(response: Response): string | undefined {
  return response.headers.getSetCookie().find((c) => c.startsWith("__Host-cl_session="));
}

export function codeFrom(mail: SystemMail): string {
  const match = /\b(\d{6})\b/.exec(mail.text);
  if (!match) throw new Error("no code in the mail");
  return match[1]!;
}

export async function requestCode(h: Harness, email: string, ip?: string): Promise<string> {
  const sent = await call(h, "/api/auth/email-otp/send-verification-otp", {
    body: { email, type: "sign-in" },
    ip,
  });
  if (sent.status !== 200) throw new Error(`code request answered ${sent.status}`);
  return codeFrom(h.mails.at(-1)!);
}

/**
 * Requests a code and signs in with it; the sign-in response. `extra` joins the sign-in's body, as
 * the dashboard's `acceptedTermsVersion` does (ADR 0071).
 */
export async function signInWithCode(
  h: Harness,
  email: string,
  ip?: string,
  extra: Record<string, unknown> = {},
): Promise<Response> {
  const otp = await requestCode(h, email, ip);
  return call(h, "/api/auth/sign-in/email-otp", { body: { email, otp, ...extra }, ip });
}

export async function userIdOf(email: string): Promise<string> {
  const row = await db()
    .prepare("SELECT id FROM users WHERE email = ?")
    .bind(email)
    .first<{ id: string }>();
  if (!row) throw new Error("no such user");
  return row.id;
}
