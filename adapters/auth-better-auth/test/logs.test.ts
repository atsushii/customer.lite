// SPDX-License-Identifier: AGPL-3.0-only
import { unrestrictedApiAccess } from "@customer-lite/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBetterAuth, type BetterAuthInstance } from "../src/better-auth";
import {
  createOAuthMount,
  METADATA_PATHS,
  OAUTH_ROUTES,
  type OAuthMountOptions,
} from "../src/oauth-routes";
import { createRateLimitStore } from "../src/rate-limits";
import {
  call,
  codeFrom,
  cookieHeader,
  db,
  freshEmail,
  harness,
  newHarnessState,
  ORIGIN,
  SECRET,
  signInOptions,
} from "./harness";
import {
  authorizePath,
  consentQuery,
  consentTo,
  exchange,
  newUser,
  oauthHarness,
  pkce,
  seedTenants,
  send,
} from "./oauth";
import { controlPlane } from "./control-plane";

// ADR 0032 and ADR 0040: a whole sign-in, failures included, writes no code,
// address, IP address, or token to any log. Better Auth's own logger passes
// only a level and a fixed code.

afterEach(() => vi.restoreAllMocks());

function captureConsole(): string[] {
  const lines: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map((a) => (a instanceof Error ? `${a.stack}` : String(a))).join(" "));
    });
  }
  return lines;
}

describe("logs", () => {
  it("carry no code, address, IP address, or token through a sign-in and its failures", async () => {
    const lines = captureConsole();
    const h = harness();
    const email = freshEmail("logged");
    const ip = "192.0.2.77";
    const at = (n: number) => `192.0.2.${n}`;

    await call(h, "/api/auth/email-otp/send-verification-otp", {
      body: { email, type: "sign-in" },
      ip,
    });
    const otp = codeFrom(h.mails.at(-1)!);
    // A wrong code, a malformed body, an unknown route, a foreign Origin, a missing IP, a
    // form body, a refused and an unknown mail, too many requests, then the right code.
    await call(h, "/api/auth/sign-in/email-otp", { body: { email, otp: "999999" }, ip });
    await call(h, "/api/auth/sign-in/email-otp", { body: { email }, ip: at(78) });
    await call(h, "/api/auth/nope", { body: { email }, ip: at(79) });
    await call(h, "/api/auth/sign-in/email-otp", {
      body: { email, otp },
      ip: at(80),
      origin: "https://evil.example",
    });
    await call(h, "/api/auth/email-otp/send-verification-otp", {
      body: { email, type: "sign-in" },
      ip: null,
    });
    await call(h, "/api/auth/email-otp/send-verification-otp", {
      body: { email, type: "sign-in" },
      ip: at(81),
      contentType: "application/x-www-form-urlencoded",
    });
    for (const outcome of ["rejected", "unknown"] as const) {
      h.mailOutcome = outcome;
      await call(h, "/api/auth/email-otp/send-verification-otp", {
        body: { email: freshEmail("refused"), type: "sign-in" },
        ip: at(82),
      });
    }
    h.mailOutcome = "accepted";
    for (let i = 0; i < 3; i++) {
      await call(h, "/api/auth/email-otp/send-verification-otp", {
        body: { email: freshEmail("burst"), type: "sign-in" },
        ip: at(82),
      });
    }
    const signedIn = await call(h, "/api/auth/sign-in/email-otp", {
      body: { email, otp },
      ip: at(83),
    });
    expect(signedIn.status).toBe(200);
    const sessionToken = /__Host-cl_session=([^.;]+)/.exec(cookieHeader(signedIn))![1]!;
    await call(h, "/api/auth/get-session", { cookie: cookieHeader(signedIn), ip: at(84) });
    await call(h, "/api/auth/sign-out", { body: {}, cookie: cookieHeader(signedIn), ip: at(85) });

    const all = lines.join("\n");
    expect(all).not.toContain(email);
    expect(all).not.toMatch(/@example\.com/);
    expect(all).not.toContain(otp);
    expect(all).not.toContain("192.0.2.");
    expect(all).not.toContain(sessionToken);
    // Only fixed lines: the two mail outcomes, the missing client IP, and the burst past Better
    // Auth's limit of 3 code requests a minute from one IP.
    expect(lines).toEqual([
      "refusing an auth request without a client IP in the cf-connecting-ip header (CLIENT_IP_HEADER and TRUSTED_PROXIES on a container installation)",
      "sign-in code mail rejected (test_refusal)",
      "sign-in code mail unknown (test_refusal)",
      "auth route /email-otp/send-verification-otp refused: Better Auth's per-IP limit",
      "auth route /email-otp/send-verification-otp refused: Better Auth's per-IP limit",
    ]);
  });

  it("map Better Auth's warn and error to a fixed code, and drop info and debug", () => {
    const lines = captureConsole();
    const auth = createBetterAuth(signInOptions(newHarnessState()));
    // Called as Better Auth calls it: a level, a message, and arguments.
    const log = auth.options.logger!.log! as (level: string, ...args: unknown[]) => void;
    for (const level of ["debug", "info", "success", "warn", "error"] as const) {
      log(level, "user ann@example.com from 192.0.2.1 sent 123456", { email: "ann@example.com" });
    }
    expect(lines).toEqual(["better_auth_warn", "better_auth_error"]);
  });
});

describe("a server error an OAuth route's plugin answers itself", () => {
  it("is logged with the route and the status, and nothing else is", async () => {
    const h = oauthHarness();
    const t = await seedTenants();
    const user = await newUser(h, t);
    const { verifier, challenge } = await pkce();
    const authorized = await send(h, authorizePath({ challenge, scope: "read offline_access" }), {
      cookie: user.cookie,
    });
    const consented = await consentTo(h, user, consentQuery(authorized), {
      project: t.a1,
      scopes: ["read"],
    });
    const code = new URL(((await consented.json()) as { url: string }).url).searchParams.get(
      "code",
    )!;
    // The code's request loses its scope (better-auth 1.7.25 stores it as JSON): the
    // plugin's token endpoint answers 500 itself.
    await db()
      .prepare(
        `UPDATE verifications SET value = ${
          controlPlane().dialect === "postgres"
            ? "(value::jsonb #- '{query,scope}')::text"
            : "json_remove(value, '$.query.scope')"
        }
         WHERE id = (SELECT id FROM verifications WHERE value LIKE '%"authorization_code"%'
                     ORDER BY created_at DESC LIMIT 1)`,
      )
      .run();
    const lines = captureConsole();
    const response = await exchange(h, code, verifier);
    expect(response.status).toBe(500);
    // The answer is still the plugin's own.
    expect(await response.json()).toMatchObject({ error: "invalid_scope" });
    expect(lines).toEqual(["auth route /oauth2/token answered 500"]);
  });

  /** The mount over a plugin whose every answer is a 503 with `body`: by default a constant code and a message that quotes the request. */
  function mountAnswering503(
    currentUser: OAuthMountOptions["currentUser"] = async () => null,
    body: unknown = { code: "FAILED_TO_ANSWER", message: "for ann@example.com from 192.0.2.9" },
  ) {
    const handler = async () => Response.json(body, { status: 503 });
    const kysely = controlPlane().kysely();
    return createOAuthMount({
      auth: { handler } as unknown as BetterAuthInstance,
      rateLimits: createRateLimitStore(kysely, SECRET),
      clientIpHeader: "cf-connecting-ip",
      db: kysely,
      appOrigin: ORIGIN,
      mcpOrigin: ORIGIN,
      secret: SECRET,
      apiAccess: unrestrictedApiAccess,
      control: controlPlane().controlStore(),
      currentUser,
      admitted: async () => true,
    });
  }
  const routeOf = (path: string) => OAUTH_ROUTES.find((r) => r.path === path)!;
  const ip = { "cf-connecting-ip": "192.0.2.9" };

  it("names the code it answered with when that is a constant, never its message, on every route", async () => {
    // A query the plugin signed, for the consent route's check of its signature.
    const h = oauthHarness();
    const user = await newUser(h, await seedTenants());
    const { challenge } = await pkce();
    const oauthQuery = consentQuery(
      await send(h, authorizePath({ challenge, scope: "read" }), { cookie: user.cookie }),
    );
    const mount = mountAnswering503(async () => ({ id: user.userId, email: user.email }));
    const lines = captureConsole();

    const metadata = await mount.serveMetadata(
      new Request(`${ORIGIN}${METADATA_PATHS[0]}`),
      METADATA_PATHS[0],
    );
    const authorize = await mount.serve(
      new Request(`${ORIGIN}${authorizePath({ challenge })}`, { headers: ip }),
      routeOf("/oauth2/authorize"),
    );
    const token = await mount.serve(
      new Request(`${ORIGIN}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { ...ip, "content-type": "application/x-www-form-urlencoded" },
        body: "grant_type=client_credentials",
      }),
      routeOf("/oauth2/token"),
    );
    const consent = await mount.serve(
      new Request(`${ORIGIN}/api/auth/oauth2/consent`, {
        method: "POST",
        headers: { ...ip, "content-type": "application/json" },
        body: JSON.stringify({ accept: false, oauth_query: oauthQuery }),
      }),
      routeOf("/oauth2/consent"),
    );

    expect([metadata, authorize, token, consent].map((r) => r.status)).toEqual([
      503, 503, 503, 503,
    ]);
    expect(lines).toEqual([
      `auth route ${METADATA_PATHS[0]} answered 503 FAILED_TO_ANSWER`,
      "auth route /oauth2/authorize answered 503 FAILED_TO_ANSWER",
      "auth route /oauth2/token answered 503 FAILED_TO_ANSWER",
      "auth route /oauth2/consent answered 503 FAILED_TO_ANSWER",
    ]);
  });

  it("leaves out a code that is not a constant", async () => {
    const lines = captureConsole();
    for (const code of ["for ann@example.com", "server_error", "RATE LIMITED"]) {
      for (const body of [{ code }, { error: { code } }]) {
        await mountAnswering503(undefined, body).serveMetadata(
          new Request(`${ORIGIN}${METADATA_PATHS[0]}`),
          METADATA_PATHS[0],
        );
      }
    }
    expect(lines).toEqual(Array(6).fill(`auth route ${METADATA_PATHS[0]} answered 503`));
  });
});
