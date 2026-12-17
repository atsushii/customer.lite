// SPDX-License-Identifier: AGPL-3.0-only
// The path prefixes the API owns on the app domain, as the Worker routes them
// (`isApiPath` in composition/src/paths.ts, ADR 0028). A copy, because the
// dashboard may not import the Worker; apps/workers/test/dashboard.test.ts fails
// when the two lists differ.

export const API_PATH_PREFIXES = [
  "/api",
  "/mcp",
  "/.well-known",
  "/in",
  "/provider-events",
  "/payment-events",
  "/u",
  "/approvals",
  "/operator",
  "/healthz",
] as const;

/** Whether the Worker sends `pathname` to the API, so the dashboard never answers it. */
export function isApiPath(pathname: string): boolean {
  return API_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}
