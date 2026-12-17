// SPDX-License-Identifier: AGPL-3.0-only
import { isDisposableEmail, logError } from "@customer-lite/core";
import { APIError } from "better-auth/api";
import { ipKeyOf } from "./limit-keys";
import type { SignInOptions } from "./options";
import { retryAfterLimits, type RateLimitRule } from "./rate-limits";
import { verifyTurnstile } from "./turnstile";

// Open sign-up's screening (ADR 0040, amendment of 2026-12-06), in one place: Turnstile on every
// code request wherever it is configured, and while anyone may sign in, the disposable domains and
// the per-IP limits. A list already says who may sign in, so it needs neither.

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Per client IP, IPv6 by its /64 (limit-keys.ts): code requests that passed Turnstile, beyond
 * Better Auth's 3 a minute, since each one mails; and the users created, by any sign-in method.
 */
const PER_IP_CODE_REQUEST_LIMITS: readonly RateLimitRule[] = [{ window: HOUR, max: 10 }];
const PER_IP_SIGN_UP_LIMITS: readonly RateLimitRule[] = [
  { window: HOUR, max: 5 },
  { window: DAY, max: 20 },
];

/** The body field of a code request that carries the Turnstile widget's token; the api-client's `requestCode` sends it. */
export const TURNSTILE_TOKEN_FIELD = "turnstileToken";

/**
 * Each refusal is logged by a fixed reason, never the address, the IP, or the token (ADR 0032), so
 * the operator sees the abuse it stops.
 */
const refused = (reason: string, error: APIError): APIError => {
  logError(`open sign-up screening refused: ${reason}`);
  return error;
};

/**
 * The refusals. Their messages say what to do, not which check tripped beyond that: the dashboard
 * words them itself.
 */
const humanCheckFailed = () =>
  new APIError("FORBIDDEN", {
    code: "HUMAN_CHECK_FAILED",
    message: "the browser check did not pass: reload the page and try again",
  });
const humanCheckUnavailable = () =>
  new APIError("SERVICE_UNAVAILABLE", {
    code: "HUMAN_CHECK_UNAVAILABLE",
    message: "sign-in is not available right now",
  });
const disposableEmail = () =>
  new APIError("FORBIDDEN", {
    code: "DISPOSABLE_EMAIL",
    message: "use a permanent email address",
  });

/** What the screening reads of an endpoint's context: its request's headers, absent outside a request. */
export type EndpointHeaders = { headers?: Headers | undefined } | null | undefined;

/** The screening of one installation's sign-in, as `createBetterAuth` calls it. */
export interface SignUpScreening {
  /**
   * A code request for `email` carrying `token`: Turnstile, then the disposable domains, then the
   * client's hourly limit, all before the per-address limits. So a failed check spends no
   * address's limits, and junk requests from a shared network spend no one's IP limit; Better
   * Auth's own 3 a minute per IP bounds the Siteverify calls.
   */
  screenCodeRequest(ctx: EndpointHeaders, email: string, token: unknown): Promise<void>;
  /** A user about to be created for `email`, by any sign-in method: the disposable domains. */
  screenSignUp(email: string): void;
  /**
   * Counts a sign-up against the client's limits; throws a 429 once one is past. Called last, so a
   * sign-up refused for another reason spends none of them.
   */
  countSignUp(ctx: EndpointHeaders): Promise<void>;
}

export function createSignUpScreening(
  options: Pick<SignInOptions, "allowlist" | "turnstile" | "rateLimits" | "clientIpHeader">,
): SignUpScreening {
  const open = options.allowlist.mode === "open";
  const clientIpOf = (ctx: EndpointHeaders) => ctx?.headers?.get(options.clientIpHeader) ?? null;
  const limitClient = async (
    ctx: EndpointHeaders,
    purpose: string,
    rules: readonly RateLimitRule[],
  ) => {
    // The mount refuses a request without a usable client IP before Better Auth runs, and no
    // user is created outside a request while anyone may sign in; so this refuses nothing real.
    const key = ipKeyOf(clientIpOf(ctx));
    if (key === null) throw new APIError("FORBIDDEN");
    const retryAfter = await retryAfterLimits(
      options.rateLimits,
      rules.map((rule) => [`${purpose}:ip:${key}|${rule.window}`, rule] as const),
    );
    if (retryAfter !== null) {
      throw refused(
        `${purpose} per-IP limit`,
        new APIError("TOO_MANY_REQUESTS", undefined, { "retry-after": String(retryAfter) }),
      );
    }
  };
  return {
    async screenCodeRequest(ctx, email, token) {
      if (options.turnstile !== null) {
        const outcome = await verifyTurnstile(options.turnstile, token, clientIpOf(ctx));
        if (outcome === "failed") throw refused("human check failed", humanCheckFailed());
        if (outcome === "unavailable") throw humanCheckUnavailable();
      }
      if (!open) return;
      if (isDisposableEmail(email)) throw refused("disposable address", disposableEmail());
      await limitClient(ctx, "code-request", PER_IP_CODE_REQUEST_LIMITS);
    },
    screenSignUp(email) {
      if (open && isDisposableEmail(email)) throw refused("disposable address", disposableEmail());
    },
    async countSignUp(ctx) {
      if (open) await limitClient(ctx, "sign-up", PER_IP_SIGN_UP_LIMITS);
    },
  };
}
