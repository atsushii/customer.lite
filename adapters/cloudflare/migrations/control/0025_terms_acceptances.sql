-- SPDX-License-Identifier: AGPL-3.0-only
-- Terms of Service acceptance (ADR 0071).

-- How each session was signed in: `email_code`, `google`, or `bootstrap`, which Better Auth's
-- session hook writes; null for a session created before this migration. Better Auth's
-- getMigrations generates this statement from adapters/auth-better-auth's configuration, as it
-- did migration 0005.
alter table "sessions" add column "sign_in_method" text;

-- One row per user and version of the Terms they accepted: when (milliseconds since the Unix
-- epoch), and the sign-in method of the session that accepted, null when it had none. A second
-- acceptance of a version keeps the first row. Rows go with the user.
CREATE TABLE terms_acceptances (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  accepted_at INTEGER NOT NULL,
  sign_in_method TEXT CHECK (sign_in_method IN ('email_code', 'google', 'bootstrap')),
  PRIMARY KEY (user_id, version)
);

-- A user's latest acceptance, which every request of their sessions and grants reads.
CREATE INDEX terms_acceptances_latest ON terms_acceptances (user_id, accepted_at);
