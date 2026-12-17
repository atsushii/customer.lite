// SPDX-License-Identifier: AGPL-3.0-only
import { CREDENTIAL_PREFIXES } from "../auth";
import type { IdGenerator } from "../ports";

// A webhook endpoint's signing secret (ADR 0059): `cl_whsec_` followed by the standard base64 of
// 32 random bytes, and the HMAC key is those bytes. A Standard Webhooks library takes it in its
// `whsec_…` form, the same secret without the leading `cl_`. It is shown once, in the response
// that creates or rotates it, and stored only encrypted (ADR 0021).

/** The prefix of every webhook signing secret. */
export const WEBHOOK_SIGNING_SECRET_PREFIX = CREDENTIAL_PREFIXES.webhookSigningSecret;
const PREFIX = WEBHOOK_SIGNING_SECRET_PREFIX;

/** The `purpose` of a signing secret's additional data, `(project_id, purpose, endpoint_id)` (ADR 0021). */
export const WEBHOOK_SIGNING_SECRET_PURPOSE = "webhook_signing_secret";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VALUE_OF = new Map([...ALPHABET].map((char, value) => [char, value]));

/** Standard base64 (RFC 4648 §4), padded. Core has no `btoa` (ADR 0018). */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += ALPHABET[a >> 2]!;
    out += ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    out += b === undefined ? "=" : ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    out += c === undefined ? "=" : ALPHABET[c & 63]!;
  }
  return out;
}

/**
 * The bytes of standard base64, padded or not, or null when `encoded` is not the one spelling of
 * some bytes: a character outside the alphabet, an impossible length, or unused bits not zero.
 */
export function base64ToBytes(encoded: string): Uint8Array | null {
  const body = encoded.replace(/={1,2}$/, "");
  if (body.length % 4 === 1 || (encoded !== body && encoded.length % 4 !== 0)) return null;
  const out = new Uint8Array(Math.floor((body.length * 6) / 8));
  let buffer = 0;
  let bits = 0;
  let n = 0;
  for (const char of body) {
    const value = VALUE_OF.get(char);
    if (value === undefined) return null;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (buffer >> bits) & 0xff;
      buffer &= (1 << bits) - 1;
    }
  }
  return buffer === 0 ? out : null;
}

/**
 * A new signing secret, from the generator's 256 random bits (`IdGenerator.secret`, base64url
 * without padding): base64url and standard base64 differ only in two characters and the padding.
 */
export function mintWebhookSigningSecret(ids: IdGenerator): string {
  const random = ids.secret();
  if (!/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(random)) {
    throw new Error("IdGenerator.secret must give 256 bits of base64url");
  }
  return `${PREFIX}${random.replaceAll("-", "+").replaceAll("_", "/")}=`;
}

/** The HMAC key of a signing secret: the bytes it encodes, or null when it is not one. */
export function webhookSigningKey(secret: string): Uint8Array | null {
  if (!secret.startsWith(PREFIX)) return null;
  const key = base64ToBytes(secret.slice(PREFIX.length));
  return key !== null && key.length > 0 ? key : null;
}

/**
 * The four characters that tell a secret apart where it is redacted: the last four of its base64,
 * before the padding every secret ends with.
 */
export const webhookSecretLast4 = (secret: string): string => secret.replace(/=+$/, "").slice(-4);
