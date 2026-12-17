// SPDX-License-Identifier: AGPL-3.0-only
import type { ApiKey } from "../../workspaces/workspaces-client";

/** How the page names a key: its prefix and last four characters, never the key. */
export function keyLabel(key: Pick<ApiKey, "prefix" | "last4">): string {
  return `${key.prefix}…${key.last4}`;
}

/**
 * How the page's messages name a key: its name, which a person wrote, then its redacted
 * form; the redacted form alone for a key without a name.
 */
export function keyTitle(key: Pick<ApiKey, "name" | "prefix" | "last4">): string {
  return key.name === null ? keyLabel(key) : `${key.name} (${keyLabel(key)})`;
}
