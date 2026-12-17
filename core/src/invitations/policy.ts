// SPDX-License-Identifier: AGPL-3.0-only
import { CREDENTIAL_PREFIXES } from "../auth";
import { sha256Hex } from "../hash";
import type { IdGenerator } from "../ports";

// The numbers and the token of ADR 0070's invitations, in one place for the actions, the Worker's
// cleanup, and the tests.

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long an invitation's link works after it is issued. */
export const INVITATION_LIFETIME_MS = 7 * DAY_MS;

/** The window the issue limits count over. */
export const INVITATION_LIMIT_WINDOW_MS = DAY_MS;

/** Invitations a workspace may issue in the window, re-issues included. */
export const INVITATIONS_PER_WORKSPACE = 20;

/** Invitations one user may issue in the window, across all their workspaces. */
export const INVITATIONS_PER_USER = 20;

/** Invitations a workspace may issue to one address in the window, re-issues included. */
export const INVITATIONS_PER_ADDRESS = 3;

/**
 * How long the daily cleanup keeps a revoked or expired invitation. The cleanup deletes an
 * accepted one once its user is no longer a member of the workspace.
 */
export const ENDED_INVITATION_RETENTION_MS = 30 * DAY_MS;

/** A new invitation token: `cl_inv_` and 256 random bits. Only its hash is stored. */
export function mintInvitationToken(ids: Pick<IdGenerator, "secret">): string {
  return `${CREDENTIAL_PREFIXES.invitationToken}${ids.secret()}`;
}

/** The stored form of an invitation's token: its SHA-256, enough for 256 random bits. */
export function hashInvitationToken(token: string): string {
  return sha256Hex(token);
}
