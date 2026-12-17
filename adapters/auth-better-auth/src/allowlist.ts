// SPDX-License-Identifier: AGPL-3.0-only
import { normalizeEmail } from "@customer-lite/core";

/**
 * Who may sign in (ADR 0040). `open` lets in any address (the managed service,
 * once its operator opens it); `list` only the addresses of `emails`, which the
 * composition root passes in normal form. There is no default: the root decides.
 */
export type Allowlist = { mode: "open" } | { mode: "list"; emails: ReadonlySet<string> };

/**
 * Whether the address may sign in: it is listed, or, while a list restricts sign-in, ADR 0070
 * lets it in (a pending invitation from a listed admin, or a membership an invitation's accept let
 * in), which `admitsUnlisted` reads only for an address off the list.
 */
export async function isAdmitted(
  allowlist: Allowlist,
  admitsUnlisted: (email: string) => Promise<boolean>,
  email: string,
): Promise<boolean> {
  if (allowlist.mode === "open" || allowlist.emails.has(normalizeEmail(email))) return true;
  return admitsUnlisted(normalizeEmail(email));
}
