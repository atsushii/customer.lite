-- SPDX-License-Identifier: AGPL-3.0-only
-- A name for each API key, which a person may give it when it is created and which cannot be
-- changed (null without one, and for every key made before this migration), and the key's last
-- use (ADR 0026): written when a request it authenticates finds the recorded use at least five
-- minutes old, so it is at most that far behind the latest use; null until the key is used.
ALTER TABLE api_keys ADD COLUMN name TEXT;

ALTER TABLE api_keys ADD COLUMN last_used_at INTEGER;
