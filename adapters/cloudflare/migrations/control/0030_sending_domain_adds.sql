-- SPDX-License-Identifier: AGPL-3.0-only
-- How many sending domains a workspace added on one UTC day, for `sendingDomains.add`'s limit of
-- adds a day (ADR 0039, Abuse controls): the day the count is for, and the count. An add of a day
-- after `sending_domain_adds_day` starts the count again at one. A count on the workspace, not
-- rows of the domains, so a domain removed and added again still counts twice. The add checks it
-- in the same write that inserts the domain.
ALTER TABLE workspaces ADD COLUMN sending_domain_adds_day INTEGER;
ALTER TABLE workspaces ADD COLUMN sending_domain_adds INTEGER NOT NULL DEFAULT 0
  CHECK (sending_domain_adds >= 0);
