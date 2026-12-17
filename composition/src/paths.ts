// SPDX-License-Identifier: AGPL-3.0-only
// Paths the fetch handler routes itself, before the HTTP app (fetch-handler.ts), and that the
// dashboard routing must leave to the API.

export const MCP_PATH = "/mcp";
export const PROVIDER_EVENTS_PATH_PREFIX = "/provider-events/";
/** The payment processor's webhook (ADR 0063). */
export const PAYMENT_EVENTS_PATH_PREFIX = "/payment-events/";
/** Inbound webhooks: the API's, and on a split installation its host's alone (ADR 0053). */
export const INBOUND_PATH_PREFIX = "/in/";
/**
 * The container target's health check (ADR 0079, decision 17), which the Node root answers before
 * any routing; never the dashboard's on either root.
 */
export const HEALTH_PATH = "/healthz";

/** `/x/` → `/x`: a prefix matches the path itself as well as the paths under it. */
const asPrefix = (path: string) => path.replace(/\/$/, "");

/**
 * The path prefixes the API owns on the app domain: `/api/*` (with `/api/auth/*`),
 * `/mcp`, `/.well-known/*` (ADR 0028), the approval pages (ADR 0033), unsubscribe
 * links, provider and payment events, inbound webhooks, the operator endpoints (ADR 0035), and the
 * container target's health check (ADR 0079).
 * A path equal to a prefix, or under it, is the API's, even where no route answers. Every other
 * path is the dashboard's, where the root serves one.
 */
export const API_PATH_PREFIXES = [
  "/api",
  MCP_PATH,
  "/.well-known",
  asPrefix(INBOUND_PATH_PREFIX),
  asPrefix(PROVIDER_EVENTS_PATH_PREFIX),
  asPrefix(PAYMENT_EVENTS_PATH_PREFIX),
  "/u",
  "/approvals",
  "/operator",
  HEALTH_PATH,
] as const;

export function isApiPath(pathname: string): boolean {
  return API_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}
