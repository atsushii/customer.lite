// SPDX-License-Identifier: AGPL-3.0-only
import { logError } from "../log";

// The tracker's blocked-projects list (ADR 0055, the maintainer's decision of
// 2026-11-22): `TRACKER_BLOCKED_PROJECTS`, comma-separated project IDs whose
// sent links the tracker answers with 404. The operator sets it when a project
// is closed for abuse. Each target's tracker reads it.

/** The shape of a generated ID, the only kind a token carries. */
const PROJECT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Reads `TRACKER_BLOCKED_PROJECTS`. Unset or empty, nothing is blocked. The
 * list itself can always be read, since it is plain text split on commas, so
 * ADR 0055's "a list that cannot be read blocks nothing" applies entry by entry:
 * an entry that cannot be read blocks nothing, because it names no project whose
 * links could be stopped, and is reported through `logError` by its position,
 * never by its value; the entries that can be read stay blocked, so a typo
 * added later never unblocks a project closed for abuse.
 */
export function blockedProjectsFromConfig(value: string | undefined): ReadonlySet<string> {
  if (value === undefined || value.trim() === "") return new Set();
  const blocked = new Set<string>();
  value.split(",").forEach((raw, index) => {
    const entry = raw.trim();
    if (PROJECT_ID.test(entry)) blocked.add(entry);
    else
      logError(
        `TRACKER_BLOCKED_PROJECTS entry ${index + 1} is not a project ID; it blocks nothing`,
      );
  });
  return blocked;
}
