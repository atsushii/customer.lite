// SPDX-License-Identifier: AGPL-3.0-only
import type { Role } from "../workspaces/workspaces-client";
import { ROLE_LABEL } from "./roles";

const ROLES: readonly Role[] = ["member", "admin"];

/** The `<option>`s of a role select, least access first. */
export function RoleOptions() {
  return ROLES.map((role) => (
    <option key={role} value={role}>
      {ROLE_LABEL[role]}
    </option>
  ));
}
