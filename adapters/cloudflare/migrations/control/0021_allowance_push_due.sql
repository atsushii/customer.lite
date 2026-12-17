-- SPDX-License-Identifier: AGPL-3.0-only
-- When each organization's next allowance push is due (ADR 0068): set to the time its version is
-- taken, so a push that fails or never finishes is retried, and once a push is answered, to the
-- end of the allowance period it pushed while another one follows, or null when only an operator
-- change or a verified event brings one. The minute job pushes those due, through the index.
ALTER TABLE organizations ADD COLUMN allowance_push_due_at INTEGER;

CREATE INDEX organizations_by_allowance_push_due ON organizations (allowance_push_due_at)
  WHERE allowance_push_due_at IS NOT NULL;

-- Every existing organization is due at once, so the first run pushes each one's allowance to its
-- budget, which is new: until now each workspace had a budget of its own.
UPDATE organizations SET allowance_push_due_at = 0;
