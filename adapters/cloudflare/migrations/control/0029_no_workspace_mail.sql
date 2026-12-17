-- SPDX-License-Identifier: AGPL-3.0-only
-- The mail that an organization has no open workspace while its subscription continues (ADR 0068)
-- is sent once each time its workspaces are all closed: `no_workspace_mailed_at` holds the latest
-- closure time of its workspaces when its admins were mailed, so a repeated close, or two closes
-- of its last workspaces at once, mail once, and a later closure after a reopen mails again.
ALTER TABLE organizations ADD COLUMN no_workspace_mailed_at INTEGER;
