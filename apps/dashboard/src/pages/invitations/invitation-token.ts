// SPDX-License-Identifier: AGPL-3.0-only
// An invitation's token on its way through sign-in (ADR 0070). The link carries it in the
// fragment, `/invitations/accept#token=…`, so it reaches no server log or Referer. The accept
// page keeps it in this tab's session storage, because signing in with Google leaves the page
// and comes back without the fragment, and takes it out of the address. It is never shown,
// logged, or put in a URL again.

const STORAGE_KEY = "customer-lite.invitation-token";

// Where storage is blocked, the token lasts only while the page stays open: enough for sign-in
// by code, which stays on the page, though not for one that leaves it.
let inMemory: string | null = null;

/** The token in a link's fragment (`#token=…`), or null. */
export function tokenFromFragment(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, "")).get("token")?.trim();
  return token === undefined || token === "" ? null : token;
}

/** Keeps the token for this tab until it is used or refused. */
export function keepToken(token: string): void {
  inMemory = token;
  try {
    sessionStorage.setItem(STORAGE_KEY, token);
  } catch {
    // Kept in memory only.
  }
}

/** The token kept in this tab, or null. */
export function keptToken(): string | null {
  try {
    return inMemory ?? sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return inMemory;
  }
}

/** Forgets the kept token, once it has been used or can no longer be. */
export function forgetToken(): void {
  inMemory = null;
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing was kept.
  }
}
