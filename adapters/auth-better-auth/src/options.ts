// SPDX-License-Identifier: AGPL-3.0-only
import type {
  ControlStore,
  ApiAccessEntitlement,
  SystemMailer,
  TermsOfService,
} from "@customer-lite/core";
import type { Kysely } from "kysely";
import type { Allowlist } from "./allowlist";
import type { RateLimitStore } from "./rate-limits";
import type { TurnstileSettings } from "./turnstile";

/** The SQL dialect of the Kysely instance, as Better Auth's Kysely adapter names it. */
export type SqlDialect = "sqlite" | "postgres";

/** What the composition root gives the adapter (ADR 0040). */
export interface SignInOptions {
  /** The control plane, where `users`, `sessions`, `accounts`, `verifications`, and `auth_rate_limits` live. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  dialect: SqlDialect;
  /** Mails the sign-in codes (ADR 0029). */
  mailer: SystemMailer;
  /** `BETTER_AUTH_SECRET`: signs the cookies and keys the `otp:`, `identifier:`, and `rl:` HMACs. */
  secret: string;
  /** `APP_ORIGIN`: the only trusted origin, and where the auth routes are served. Compared as `new URL(...).origin`. */
  appOrigin: string;
  /** Google's OAuth client; null, Google sign-in is not offered. */
  google: { clientId: string; clientSecret: string } | null;
  /**
   * Who may sign in: `list`, the addresses in normal form (trimmed, lower case);
   * `open`, any address. The bootstrap route serves only a `list`.
   */
  allowlist: Allowlist;
  /**
   * Whether an address the list does not name (in normal form) may sign in by ADR 0070: it holds
   * a pending invitation from a listed admin, or its user is still a member of an open workspace
   * that an invitation's accept let it into, which still has a listed admin. Read
   * only while a list restricts sign-in, wherever the list is checked; never by the bootstrap
   * route, which serves listed addresses only.
   */
  admitsUnlisted: (email: string) => Promise<boolean>;
  /** `BOOTSTRAP_TOKEN` (`cl_boot_` and 32 to 128 letters, digits, `_` or `-`); null, the bootstrap route answers 404. */
  bootstrapToken: string | null;
  /** The request header that carries the client IP: `cf-connecting-ip` on Workers, else `CLIENT_IP_HEADER`. */
  clientIpHeader: string;
  rateLimits: RateLimitStore;
  /**
   * Cloudflare Turnstile (ADR 0040, amendment of 2026-12-06): every code request must carry, as
   * `turnstileToken`, a token of the sign-in page's widget that Siteverify passes. Null, none is
   * asked for. Required while anyone may sign in (the composition root's configuration checks it).
   */
  turnstile: TurnstileSettings | null;
  /**
   * Runs at every sign-in, bootstrap included, after the list check and before
   * the session is written; if it throws, the sign-in fails with no session. The
   * composition root writes the installation admins' memberships of ADR 0041 here.
   */
  onSignIn: (userId: string) => Promise<void>;
  /**
   * Undoes `onSignIn` for a user the bootstrap route removes because their
   * session could not be created, before the user row is deleted.
   */
  undoSignIn: (userId: string) => Promise<void>;
  /**
   * Runs a task after the response, such as the code mail, so an answer's timing
   * does not tell whether a mail was sent: `waitUntil` of `cloudflare:workers` on
   * Workers. Required, so a composition root cannot leave the timing oracle open.
   */
  runInBackground: (task: Promise<unknown>) => void;
  /**
   * The Terms of Service a sign-up accepts (ADR 0071). Where they are required, a sign-in creates
   * a user only when it carries their current version, the one the sign-in screen's box was
   * ticked for: the code sign-in in its body, Google's in the state of its round trip. Any
   * sign-in that carries the current version records that acceptance. `noTermsOfService` asks
   * for none and records none.
   */
  terms: TermsOfService;
  /**
   * Runs, after the response is built, for a code request or a Google start the mount answered
   * with success. What it throws is logged and changes no answer. The composition root counts the
   * funnel's `sign_in_started` here (ADR 0080).
   */
  onSignInStarted: () => void;
  /**
   * Runs once the first session of a user a sign-up created is written, so never for a sign-up
   * undone before it. What it throws is logged and changes no answer. The composition root counts
   * the funnel's `account_created` here (ADR 0080).
   */
  onSignUp: () => void;
  /**
   * MCP OAuth (ADR 0051), where `MCP_OAUTH` is on; null, the OAuth routes and
   * metadata documents answer 404 and no grant verifier exists.
   */
  mcpOAuth: McpOAuthSettings | null;
}

export interface McpOAuthSettings {
  /** Core's control plane: the consent writes grants through it, the verifier reads them. */
  control: ControlStore;
  /**
   * Whether a workspace may be reached through the API (ADR 0076): its organization's paid
   * subscription on the managed service, nothing on a self-hosted installation
   * (`unrestrictedApiAccess`).
   */
  apiAccess: ApiAccessEntitlement;
  /** The network under the client-metadata transport: the platform's `fetch`, a stub in tests. */
  network: typeof fetch;
  /** `MCP_ORIGIN`, where `/mcp` is served (ADR 0053): the protected resource is `{mcpOrigin}/mcp`. */
  mcpOrigin: string;
  /**
   * Every origin the installation serves: the app's, the API's, and MCP's
   * (ADR 0053). No client's metadata document is fetched from one of their hosts.
   */
  ownOrigins: readonly string[];
}
