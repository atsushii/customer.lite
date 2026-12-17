// SPDX-License-Identifier: AGPL-3.0-only
import type { Role } from "../workspaces/workspaces-client";

/** How a role reads in the dashboard. */
export const ROLE_LABEL: Record<Role, string> = { admin: "Admin", member: "Member" };

/** A role in a sentence: "an admin" or "a member". */
export function roleWords(role: Role): string {
  return role === "admin" ? "an admin" : "a member";
}
