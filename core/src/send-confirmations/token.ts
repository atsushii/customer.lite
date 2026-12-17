// SPDX-License-Identifier: AGPL-3.0-only
import { CREDENTIAL_PREFIXES } from "../auth";
import { canonicalJson, sha256Hex } from "../hash";
import type { IdGenerator } from "../ports";

// Send confirmation tokens (ADR 0050): what a token binds, and how it is
// minted and stored. Only the SHA-256 hash of a token is stored.

/** How long a used or expired token is kept, so a retried confirming call still gets its result. */
export const SEND_CONFIRMATION_GRACE_MS = 60 * 60 * 1000;

/** The window `SEND_CONFIRMATION_RATE_LIMIT` counts the tokens a project was issued in. */
export const SEND_CONFIRMATION_RATE_WINDOW_MS = 60 * 60 * 1000;

const TOKEN_PATTERN = new RegExp(`^${CREDENTIAL_PREFIXES.sendConfirmation}[A-Za-z0-9_-]{43}$`);

/** A new token: `cl_conf_` and 256 random bits. */
export function mintSendConfirmationToken(ids: IdGenerator): string {
  return `${CREDENTIAL_PREFIXES.sendConfirmation}${ids.secret()}`;
}

/** Whether `value` has the form of a token, so nothing else is looked up. */
export function isSendConfirmationToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

export function hashSendConfirmationToken(token: string): string {
  return sha256Hex(token);
}

/**
 * What a confirming call presents: the hash of its token, and the hash of the
 * call it confirms. Dispatch computes it; a command that commits sends checks
 * it, and uses the token, in the transaction of the commit.
 */
export interface SendConfirmationClaim {
  tokenHash: string;
  requestHash: string;
}

/**
 * The hash of a call that can start sends: the credential identity, the action,
 * and the RFC 8785 canonical JSON of its validated input, without the client's
 * idempotency key, which a retry may change.
 */
export function sendRequestHash(
  credential: string,
  action: string,
  input: Record<string, unknown>,
): string {
  const { idempotencyKey: _retryKey, ...bound } = input;
  return sha256Hex(canonicalJson({ credential, action, input: bound }));
}

/** The hash a token is stored with: the call, and the values its preview showed and binds. */
export function sendBindingHash(requestHash: string, bound: unknown): string {
  return sha256Hex(canonicalJson({ request: requestHash, bound }));
}
