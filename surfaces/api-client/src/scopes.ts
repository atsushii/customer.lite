// SPDX-License-Identifier: AGPL-3.0-only
// What an OAuth grant may hold (ADR 0051), for the dashboard's consent page.
// Core owns these lists; test/scopes.test.ts fails when this copy differs.

/** The API scopes, in the order the consent page lists them. */
export const API_SCOPES = ["read", "write", "send", "admin"] as const;
export type ApiScope = (typeof API_SCOPES)[number];

/** Each scope's name on the consent page and Connected assistants. */
export const SCOPE_PERMISSION_NAMES: Record<ApiScope, string> = {
  read: "Read",
  write: "Write",
  send: "Send mail directly",
  admin: "Go live and manage sending",
};

/** The API scopes each workspace role may give a grant. */
export const GRANT_SCOPES_OF_ROLE: Record<"member" | "admin", readonly ApiScope[]> = {
  member: ["read", "write", "send"],
  admin: API_SCOPES,
};
