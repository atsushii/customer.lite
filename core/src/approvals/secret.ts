// SPDX-License-Identifier: AGPL-3.0-only
import { CREDENTIAL_PREFIXES } from "../auth";
import { sha256Hex } from "../hash";
import type { IdGenerator } from "../ports";

/**
 * A new approval link secret: 256 random bits behind a credential prefix, so
 * log redaction masks it like any other credential (ADR 0032).
 */
export function mintApprovalSecret(ids: IdGenerator): string {
  return `${CREDENTIAL_PREFIXES.approvalLinkSecret}${ids.secret()}`;
}

/** The only form of a link secret that is stored. */
export function hashApprovalSecret(secret: string): string {
  return sha256Hex(secret);
}
