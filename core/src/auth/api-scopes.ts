// SPDX-License-Identifier: AGPL-3.0-only
/** What an API key or an OAuth grant may do (ADR 0026); every API action requires one of them. */
export const API_SCOPES = ["read", "write", "send", "admin"] as const;
export type ApiScope = (typeof API_SCOPES)[number];

/**
 * Each scope's name as the consent page and Connected assistants show it (ADR 0051), so a
 * refusal for a missing scope names the box the person ticks to grant it.
 */
export const SCOPE_PERMISSION_NAMES: Record<ApiScope, string> = {
  read: "Read",
  write: "Write",
  send: "Send mail directly",
  admin: "Go live and manage sending",
};

/** Whether a value is one of the API scopes. */
export function isApiScope(scope: string): scope is ApiScope {
  return (API_SCOPES as readonly string[]).includes(scope);
}
