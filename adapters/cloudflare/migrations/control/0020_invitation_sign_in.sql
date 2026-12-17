-- SPDX-License-Identifier: AGPL-3.0-only
-- Whether an invitation was accepted while unlisted (ADR 0070): 1 when, at the accept, a list
-- restricted sign-in, the list did not name the address, and the caller was not yet a member of
-- the workspace. Only such an accept lets its address keep signing in while a list restricts
-- sign-in. Set by the accept's guarded write; 0 otherwise.
ALTER TABLE invitations ADD COLUMN accepted_while_unlisted INTEGER NOT NULL DEFAULT 0;
