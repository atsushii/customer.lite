// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The one normal form of an email address that addresses are compared in:
 * trimmed, lower case. Sign-in stores users' addresses in it (ADR 0040), and
 * the allowlists, approvers, and `members.add` compare in it.
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
