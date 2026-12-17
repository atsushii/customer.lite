// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import { normalizeEmail } from "../email";
import { deriveId } from "../hash";
import type { ApprovalRecipients, Approver, ControlStore } from "../ports";

// Who approves sends for a workspace (ADR 0033): its admins (ADR 0041), or, on a
// self-hosted installation with `ADMIN_EMAILS`, the addresses listed there.

const address = z.email().max(320);

/** An approver's address in `normalizeEmail`'s form, or null if it is not one address. */
export function normalizeApproverEmail(value: string): string | null {
  const email = normalizeEmail(value);
  return address.safeParse(email).success ? email : null;
}

/**
 * The approvers of `ADMIN_EMAILS` (comma-separated addresses), the same for
 * every workspace of a self-hosted installation, or null if an entry is not an
 * address. An approver's ID is derived from the address, so it stays the same
 * while the address is listed, whatever its position, and a removed address's
 * links stop deciding.
 */
export function adminEmailApprovers(value: string): Approver[] | null {
  const emails = new Set<string>();
  for (const entry of value.split(",")) {
    if (entry.trim() === "") continue;
    const email = normalizeApproverEmail(entry);
    if (email === null) return null;
    emails.add(email);
  }
  return [...emails]
    .map((email) => ({ id: deriveId("adm", "approver", email), email }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * The recipients of `email` delivery: the workspace's admins as the control plane has them now,
 * without those whose address sign-in no longer admits, as a session or an MCP grant is refused.
 */
export function workspaceAdminApprovers(
  controlStore: ControlStore,
  admitted: (email: string) => Promise<boolean>,
): ApprovalRecipients<Approver> {
  return async (scope) => {
    const admins = await controlStore.approversOf(scope.workspaceId);
    const mayApprove = await Promise.all(admins.map(({ email }) => admitted(email)));
    return admins.filter((_, i) => mayApprove[i]);
  };
}

/** The recipients of `email` delivery on a self-hosted installation with `ADMIN_EMAILS`: the same for every workspace. */
export function listedApprovers(approvers: readonly Approver[]): ApprovalRecipients<Approver> {
  return async () => approvers;
}
