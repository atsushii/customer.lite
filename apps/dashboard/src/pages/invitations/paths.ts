// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Where an invitation's link opens (ADR 0070). A copy of core's `INVITATION_ACCEPT_PATH`, since
 * the dashboard may not import core (ADR 0018); test/invitation-path.test.ts compares the two.
 */
export const ACCEPT_INVITATION_PATH = "/invitations/accept";
