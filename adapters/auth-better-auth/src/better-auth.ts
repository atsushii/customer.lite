// SPDX-License-Identifier: AGPL-3.0-only
import { hmacSha256Hex } from "@customer-lite/adapter-webcrypto";
import {
  isTermsVersion,
  logError,
  normalizeEmail,
  SESSION_COOKIE_NAME,
  type SignInMethod,
} from "@customer-lite/core";
import { betterAuth } from "better-auth";
import {
  addOAuthServerContext,
  APIError,
  createAuthMiddleware,
  getOAuthState,
} from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";
import { isAdmitted } from "./allowlist";
import { bootstrapPlugin } from "./bootstrap";
import { deleteUser, endEverySessionInRead, findUserEmail, sessionReadUser } from "./internals";
import { IPV6_KEY_PREFIX } from "./limit-keys";
import { runHook } from "./notification-hooks";
import { storeBusyBehind } from "./store-busy";
import { mcpOAuthPlugins } from "./mcp-oauth";
import type { SignInOptions } from "./options";
import { retryAfterLimits, type RateLimitRule } from "./rate-limits";
import { createSignUpScreening, TURNSTILE_TOKEN_FIELD } from "./sign-up-screening";
import {
  AUTH_BASE_PATH,
  BOOTSTRAP_PATH,
  CODE_SIGN_IN_PATH,
  GOOGLE_SIGN_IN_PATH,
  PROVIDER_CALLBACK_PATTERN,
  GET_SESSION_PATH,
  SEND_CODE_PATH,
} from "./routes";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Where Better Auth sends a browser after a refused Google sign-in, with `?error=<code>`. */
export const SIGN_IN_ERROR_PATH = "/sign-in";

/** How long a sign-in code is valid, as the mail says. */
const OTP_LIFETIME_MINUTES = 5;

/**
 * Per address, keyed by an HMAC of it (ADR 0040): code requests, then code
 * sign-ins. Every address is counted, listed or not, so the answers do not tell
 * which addresses are on the list.
 */
const PER_EMAIL_LIMITS: Record<string, readonly RateLimitRule[]> = {
  [SEND_CODE_PATH]: [
    { window: 15 * MINUTE, max: 5 },
    { window: DAY, max: 10 },
  ],
  [CODE_SIGN_IN_PATH]: [
    { window: 15 * MINUTE, max: 5 },
    { window: DAY, max: 15 },
  ],
};

/**
 * How a session was signed in, by the endpoint that creates it (ADR 0071): the code sign-in,
 * Google's callback (`PROVIDER_CALLBACK_PATTERN`, which serves Google only), or the bootstrap
 * route. Recorded on the session; an acceptance of the Terms records it in turn.
 */
const SIGN_IN_METHOD_OF_PATH: Readonly<Record<string, SignInMethod>> = {
  [CODE_SIGN_IN_PATH]: "email_code",
  [PROVIDER_CALLBACK_PATTERN]: "google",
  [BOOTSTRAP_PATH]: "bootstrap",
};

const SIGN_IN_METHODS: readonly string[] = Object.values(SIGN_IN_METHOD_OF_PATH);

/** The sign-in method a session row records, or null: none for a session from before it was recorded. */
export function signInMethodOf(session: object): SignInMethod | null {
  const method = (session as { signInMethod?: unknown }).signInMethod;
  return typeof method === "string" && SIGN_IN_METHODS.includes(method)
    ? (method as SignInMethod)
    : null;
}

/**
 * The field of a sign-in's body that names the version of the Terms the sign-in screen's box was
 * ticked for (ADR 0071): the code sign-in's, and Google's start, which keeps it in the state of
 * its round trip for the callback.
 */
const ACCEPTED_TERMS_FIELD = "acceptedTermsVersion";

/** The Terms version a sign-in's body, or its state's server context, names; null when it names none. */
function termsVersionIn(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const version = (value as Record<string, unknown>)[ACCEPTED_TERMS_FIELD];
  return typeof version === "string" && isTermsVersion(version) ? version : null;
}

/**
 * The Terms version the sign-in that creates a user or a session carries: the code sign-in's
 * body, or the server context Google's start put in the state, which the callback checked against
 * the browser's state cookie. Nothing a callback's own query adds counts. Null for every other
 * route, the bootstrap included.
 */
async function carriedTermsVersion(ctx: { path?: string; body?: unknown } | null | undefined) {
  if (!ctx) return null;
  if (ctx.path === CODE_SIGN_IN_PATH) return termsVersionIn(ctx.body);
  if (ctx.path === PROVIDER_CALLBACK_PATTERN) {
    return termsVersionIn((await getOAuthState())?.serverContext);
  }
  return null;
}

/** Provider tokens are never kept: we call no Google API (ADR 0021). */
const withoutProviderTokens = <T extends object>(account: T) => ({
  data: { ...account, accessToken: null, refreshToken: null, idToken: null },
});

/** Better Auth configured as ADR 0040 decides. Only the mount reaches its handler. */
export function createBetterAuth(options: SignInOptions) {
  // The list, or ADR 0070's invitation or membership while a list restricts sign-in.
  const admitted = (email: string) => isAdmitted(options.allowlist, options.admitsUnlisted, email);
  // The user each request's sign-up created, by the request's endpoint context, which the hooks share.
  const signedUpIn = new WeakMap<object, string>();
  const hmac = (purpose: string, value: string) =>
    hmacSha256Hex(options.secret, `${purpose}:${value}`);
  const screening = createSignUpScreening(options);

  return betterAuth({
    appName: "Customer.lite",
    baseURL: options.appOrigin,
    basePath: AUTH_BASE_PATH,
    secret: options.secret,
    trustedOrigins: [options.appOrigin],
    database: { db: options.db, type: options.dialect, transaction: false },
    telemetry: { enabled: false },
    // Our table names and snake_case columns, like the rest of the control plane.
    user: {
      modelName: "users",
      fields: { emailVerified: "email_verified", createdAt: "created_at", updatedAt: "updated_at" },
    },
    session: {
      modelName: "sessions",
      expiresIn: 7 * DAY,
      updateAge: DAY,
      // Rows are read on every request, so sign-out and revocation apply at once.
      cookieCache: { enabled: false },
      // Written by the session hook below, never by a request's input.
      additionalFields: {
        signInMethod: {
          type: "string",
          required: false,
          input: false,
          fieldName: "sign_in_method",
        },
      },
      fields: {
        userId: "user_id",
        expiresAt: "expires_at",
        ipAddress: "ip_address",
        userAgent: "user_agent",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
    },
    account: {
      modelName: "accounts",
      // Linked only when Google reports the address verified and ours is verified too.
      accountLinking: { enabled: true, trustedProviders: [] },
      fields: {
        userId: "user_id",
        accountId: "account_id",
        providerId: "provider_id",
        accessToken: "access_token",
        refreshToken: "refresh_token",
        idToken: "id_token",
        accessTokenExpiresAt: "access_token_expires_at",
        refreshTokenExpiresAt: "refresh_token_expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
    },
    verification: {
      modelName: "verifications",
      // Identifiers contain the address.
      storeIdentifier: { hash: (identifier) => hmac("identifier", identifier) },
      fields: { expiresAt: "expires_at", createdAt: "created_at", updatedAt: "updated_at" },
    },
    emailAndPassword: { enabled: false },
    socialProviders:
      options.google === null
        ? {}
        : {
            google: {
              clientId: options.google.clientId,
              clientSecret: options.google.clientSecret,
              prompt: "select_account",
              // Only the redirect flow, whose state and PKCE the callback checks.
              disableIdTokenSignIn: true,
            },
          },
    rateLimit: { enabled: true, window: MINUTE, max: 100, customStorage: options.rateLimits },
    advanced: {
      // Better Auth checks the Origin and every callback URL against the trusted origins, except
      // where NODE_ENV is `test` or TEST is set, which it reads from the process: always on, so no
      // environment variable of a Node installation turns it off (ADR 0079, decision 22).
      disableOriginCheck: false,
      // `useSecureCookies` would prefix every name with `__Secure-`, `__Host-` ones included;
      // Secure comes from the attributes instead.
      useSecureCookies: false,
      cookiePrefix: "__Host-cl",
      defaultCookieAttributes: { secure: true, httpOnly: true, sameSite: "lax", path: "/" },
      cookies: { session_token: { name: SESSION_COOKIE_NAME } },
      // IPv6 by its /64, as every limit of ours (limit-keys.ts).
      ipAddress: { ipAddressHeaders: [options.clientIpHeader], ipv6Subnet: IPV6_KEY_PREFIX },
      backgroundTasks: { handler: options.runInBackground },
      // Every query Better Auth joins runs as one statement, each a round trip to D1's region:
      // the session with its user on every read, and Google sign-in's account with its user.
      database: { joins: true },
    },
    // Only a level and a fixed code: the library's messages may quote an address (ADR 0032).
    logger: {
      level: "warn",
      log: (level) => {
        if (level === "warn" || level === "error") logError(`better_auth_${level}`);
      },
    },
    // Unexpected errors leave the handler, so the mount logs them by name instead of
    // better-call printing them; the browser goes to the dashboard's sign-in page on a refusal.
    onAPIError: { throw: true, errorURL: `${options.appOrigin}${SIGN_IN_ERROR_PATH}` },
    databaseHooks: {
      user: {
        create: {
          async before(user, ctx) {
            // An unverified Google address, or one the list and ADR 0070 do not let in, creates no user.
            if (!user.emailVerified || !(await admitted(user.email))) {
              throw new APIError("FORBIDDEN");
            }
            screening.screenSignUp(user.email);
            // Signing up is accepting the Terms (ADR 0071): no user without the current version.
            const { terms } = options;
            if (terms.required && (await carriedTermsVersion(ctx)) !== terms.version) {
              throw new APIError("FORBIDDEN", {
                code: "TERMS_NOT_ACCEPTED",
                message: "accept the current Terms of Service and Privacy Policy to sign up",
              });
            }
            // Last, so a sign-up refused for another reason spends none of the client's limit.
            await screening.countSignUp(ctx);
            return { data: user };
          },
          async after(user, ctx) {
            if (ctx) signedUpIn.set(ctx, user.id);
          },
        },
      },
      account: {
        create: { before: async (account) => withoutProviderTokens(account) },
        update: { before: async (account) => withoutProviderTokens(account) },
      },
      session: {
        create: {
          // The list is checked at every sign-in, not only when the user is created.
          async before(session, ctx) {
            if (options.allowlist.mode === "list") {
              // Without the endpoint's context there is no user to check: refuse.
              // Better Auth passes undefined, not null, outside an endpoint.
              const email = !ctx ? null : await findUserEmail(ctx.context, session.userId);
              if (email === null || !(await admitted(email))) throw new APIError("FORBIDDEN");
            }
            const signInMethod = (ctx && SIGN_IN_METHOD_OF_PATH[ctx.path]) ?? null;
            // Any sign-in that carries the current version records it; the store keeps the first (ADR 0071).
            // Before `onSignIn`, so a failure here leaves nothing of it to undo.
            const { terms } = options;
            if (terms.required && (await carriedTermsVersion(ctx)) === terms.version) {
              try {
                await terms.acceptances.record({
                  userId: session.userId,
                  version: terms.version,
                  acceptedAt: Date.now(),
                  signInMethod,
                });
              } catch (error) {
                // A user this request created would stay without the acceptance that let it be
                // created: remove it, its Google account included, so the next sign-up starts again.
                if (ctx && signedUpIn.get(ctx) === session.userId) {
                  try {
                    await deleteUser(ctx.context, session.userId);
                  } catch (removal) {
                    const name = removal instanceof Error ? removal.name : "unknown";
                    logError(
                      `sign-up could not remove its user after a failed acceptance: ${name}`,
                    );
                  }
                }
                throw error;
              }
            }
            await options.onSignIn(session.userId);
            // Session rows keep no IP address or user agent.
            return { data: { ...session, signInMethod, ipAddress: null, userAgent: null } };
          },
          // A sign-up is reported once its first session is written, so never one undone for a
          // failed acceptance.
          async after(session, ctx) {
            if (ctx && signedUpIn.get(ctx) === session.userId)
              runHook("onSignUp", options.onSignUp);
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Google's start keeps the Terms version its box was ticked for in the state of the
        // round trip, where the callback reads it (ADR 0071); the client cannot add it later.
        if (ctx.path === GOOGLE_SIGN_IN_PATH) {
          const version = termsVersionIn(ctx.body);
          if (version !== null) await addOAuthServerContext({ [ACCEPTED_TERMS_FIELD]: version });
          return;
        }
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        if (typeof body.email !== "string") return; // Better Auth refuses the body itself.
        // Every code request is screened before any per-address limit, whatever those limits say.
        if (ctx.path === SEND_CODE_PATH) {
          if (body.type !== "sign-in") throw new APIError("BAD_REQUEST");
          await screening.screenCodeRequest(ctx, body.email, body[TURNSTILE_TOKEN_FIELD]);
        }
        const limits = PER_EMAIL_LIMITS[ctx.path];
        if (limits === undefined) return;
        // An address off the list takes the same path as a listed one: the code is
        // stored and checked, and only the mail is skipped (sendVerificationOTP below).
        const email = normalizeEmail(body.email);
        const retryAfter = await retryAfterLimits(
          options.rateLimits,
          limits.map((rule) => [`email:${email}|${ctx.path}|${rule.window}`, rule] as const),
        );
        if (retryAfter !== null) {
          logError(`auth route ${ctx.path} refused: per-address limit`);
          throw new APIError("TOO_MANY_REQUESTS", undefined, { "retry-after": String(retryAfter) });
        }
      }),
      // Every call of `/get-session`, the dashboard's and `auth.api.getSession`'s (the API's
      // and the OAuth mount's `currentUser`), ends here with the session it found: on an
      // installation whose list restricts sign-in, a user whose address left the list and whom
      // ADR 0070 does not let in (no pending invitation, no membership an invitation let in)
      // loses every session, and the read answers signed out, without reading again. Only this
      // endpoint: other routes also leave a session on the context, and their own reads skip
      // hooks.
      after: createAuthMiddleware(async (ctx) => {
        // An endpoint whose database was busy, which Better Auth may have turned into its own 500
        // refusal (its session read does), ends with the busy store itself, so the mount and the
        // session verifier answer it as REST and MCP do: 503 (ADR 0079, decision 15).
        const busy = storeBusyBehind(ctx.context.returned);
        if (busy !== null) throw busy;
        if (ctx.path !== GET_SESSION_PATH || options.allowlist.mode !== "list") return;
        const user = sessionReadUser(ctx);
        if (user === null || (await admitted(user.email))) return;
        return endEverySessionInRead(ctx, user.id);
      }),
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: OTP_LIFETIME_MINUTES * MINUTE,
        allowedAttempts: 3,
        // Keyed: an unkeyed hash of a 6-digit code is reversed by trying every code.
        storeOTP: { hash: (otp) => hmac("otp", otp) },
        async sendVerificationOTP({ email, otp }) {
          if (!(await admitted(email))) return;
          const result = await options.mailer.send({
            to: email,
            subject: "Your Customer.lite sign-in code",
            text: [
              "Hi,",
              "",
              "Here is your code to sign in to Customer.lite:",
              "",
              otp,
              "",
              `It works for the next ${OTP_LIFETIME_MINUTES} minutes. If you didn't try to sign in, you can ignore this email.`,
            ].join("\n"),
          });
          // The caller gets the same answer either way; the dashboard offers to send another code.
          if (result.status !== "accepted") {
            logError(`sign-in code mail ${result.status} (${result.providerReason})`);
          }
        },
      }),
      bootstrapPlugin({
        db: options.db,
        dialect: options.dialect,
        token: options.bootstrapToken,
        allowlist: options.allowlist,
        undoSignIn: options.undoSignIn,
      }),
      ...(options.mcpOAuth === null ? [] : mcpOAuthPlugins(options, options.mcpOAuth)),
    ],
  });
}

export type BetterAuthInstance = ReturnType<typeof createBetterAuth>;
