// SPDX-License-Identifier: AGPL-3.0-only
// Routing by host (ADR 0053): one root serves the app, the public REST API,
// and MCP, on one origin or on up to three. Split, each host serves only its
// own paths, and any other host serves none.

import {
  AUTH_BASE_PATH,
  MCP_PROTECTED_RESOURCE_METADATA_PATH,
} from "@customer-lite/adapter-auth-better-auth";
import { OPERATOR_PATH_PREFIX } from "@customer-lite/surface-http";
import type { ServedOrigins } from "./config";
import {
  INBOUND_PATH_PREFIX,
  MCP_PATH,
  PAYMENT_EVENTS_PATH_PREFIX,
  PROVIDER_EVENTS_PATH_PREFIX,
} from "./paths";

type HostRole = keyof ServedOrigins;

/** Whether `pathname` is `prefix` (without a trailing `/`) or under it. */
function isUnder(pathname: string, prefix: string): boolean {
  const bare = prefix.replace(/\/$/, "");
  return pathname === bare || pathname.startsWith(`${bare}/`);
}

/** The paths only the API's host serves: inbound webhooks, provider and payment events, and the operator endpoints. */
const API_HOST_PREFIXES = [
  INBOUND_PATH_PREFIX,
  PROVIDER_EVENTS_PATH_PREFIX,
  PAYMENT_EVENTS_PATH_PREFIX,
  OPERATOR_PATH_PREFIX,
] as const;

/**
 * The hosts that serve a path. `/api/*` is the API's and the app's, whose
 * dashboard calls it with its session cookie; sign-in under `/api/auth/*` is
 * the app's alone, so it is matched before `/api`. Every path not named is the app's.
 */
function rolesServing(pathname: string): readonly HostRole[] {
  if (pathname === MCP_PATH || pathname === MCP_PROTECTED_RESOURCE_METADATA_PATH) return ["mcp"];
  if (isUnder(pathname, AUTH_BASE_PATH)) return ["app"];
  if (isUnder(pathname, "/api")) return ["app", "api"];
  if (API_HOST_PREFIXES.some((prefix) => isUnder(pathname, prefix))) return ["api"];
  return ["app"];
}

/**
 * How the fetch handler treats a request by its host: `not_found` where the host does
 * not serve its path; `app` on the app's host, where the session cookie
 * counts; `service` on a host of the API or MCP alone, where it does not. On a
 * single origin every host is the app's, as before the split.
 */
export type HostRouting = "not_found" | "app" | "service";

export function hostRoutingOf(origins: ServedOrigins, url: URL): HostRouting {
  // API_ORIGIN and MCP_ORIGIN set to APP_ORIGIN itself: one origin, served on any host as before.
  if (origins.api === origins.app && origins.mcp === origins.app) return "app";
  const roles = (Object.keys(origins) as HostRole[]).filter(
    (role) => new URL(origins[role]).host === url.host,
  );
  if (!rolesServing(url.pathname).some((role) => roles.includes(role))) return "not_found";
  return roles.includes("app") ? "app" : "service";
}
