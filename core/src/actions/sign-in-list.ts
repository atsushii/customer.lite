// SPDX-License-Identifier: AGPL-3.0-only
import { normalizeEmail } from "../email";
import { ActionError, type ApiActionDeps } from "./define";

/**
 * ADR 0070: while a list restricts sign-in, only a user whose address it names may create a
 * workspace or issue an invitation, so that everything a user let in by an invitation can reach
 * was given to them by listed users. `forbidden` for anyone else; nothing is read when anyone may
 * sign in.
 */
export async function requireListedWhileRestricted(
  deps: ApiActionDeps,
  userId: string,
  what: string,
): Promise<void> {
  const list = deps.workspaces.signInList;
  if (list === null) return;
  const user = await deps.controlStore.findUser(userId);
  if (user !== null && user.emailVerified && list.has(normalizeEmail(user.email))) return;
  throw new ActionError(
    "forbidden",
    `on this installation, only an address the sign-in list names may ${what}; ask an admin of the installation`,
  );
}
