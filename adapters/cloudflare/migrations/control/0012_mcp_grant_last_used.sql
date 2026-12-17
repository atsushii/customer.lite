-- SPDX-License-Identifier: AGPL-3.0-only
-- A grant's coarse last use (ADR 0051, amendment of 2026-11-24): written by the
-- grant verifier at most once per five minutes per grant; null until first used.
ALTER TABLE mcp_grants ADD COLUMN last_used_at INTEGER;
