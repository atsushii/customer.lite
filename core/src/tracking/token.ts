// SPDX-License-Identifier: AGPL-3.0-only
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { constantTimeEqual } from "../hash";
import { asciiToBytes, base64UrlToAscii, bytesToBase64Url } from "./base64url";
import { TrackingSettingError } from "./setting-error";
import { isTrackableUrl } from "./url";

// Click and open tokens (ADR 0020, ADR 0046): `base64url(payload).signature`,
// where the signature is HMAC-SHA256 over the encoded payload under a rotatable
// key. A token is self-contained: the tracker verifies it and redirects to the
// URL inside it, with no storage and never to a destination from the request.
// A token holds generated IDs and the link's own URL: no customer ID, no
// address, and no secret.
//
// A token has exactly the fields of its type. The decoy link's field of ADR
// 0046 comes with the pull request that builds that link (ADR 0055); it will be
// optional, so tokens signed before it keep verifying.

/** A signing key of the installation's configuration; `kid` names it inside every token it signs. */
export interface TrackingKey {
  kid: string;
  secret: string;
}

/**
 * The installation's tracking keys: the first signs, every key verifies. A key
 * stays in the ring for as long as links it signed should work; a token of a
 * key that was removed is refused.
 */
export interface TrackingKeyRing {
  readonly signing: TrackingKey;
  readonly byKid: ReadonlyMap<string, TrackingKey>;
}

const KID = /^[A-Za-z0-9_-]{1,32}$/;
/** Below HMAC-SHA256's output size a key is weaker than the signature it makes. */
const MIN_SECRET_LENGTH = 32;
const SECRET = /^[\x21-\x7e]+$/;

/** Builds the key ring from configuration. Its errors name a key by position, never by its secret. */
export function trackingKeyRing(keys: readonly TrackingKey[]): TrackingKeyRing {
  if (keys.length === 0) throw new Error("tracking needs at least one signing key");
  const byKid = new Map<string, TrackingKey>();
  keys.forEach((key, index) => {
    const position = `tracking key ${index + 1}`;
    if (!KID.test(key.kid)) {
      throw new Error(`${position}: the key ID must be 1 to 32 letters, digits, '_' or '-'`);
    }
    if (key.secret.length < MIN_SECRET_LENGTH || !SECRET.test(key.secret)) {
      throw new Error(
        `${position}: the secret must be at least ${MIN_SECRET_LENGTH} printable ASCII characters without spaces`,
      );
    }
    if (byKid.has(key.kid)) {
      throw new Error(`${position}: its key ID is already used by an earlier key`);
    }
    byKid.set(key.kid, { kid: key.kid, secret: key.secret });
  });
  return { signing: byKid.get(keys[0]!.kid)!, byKid };
}

/**
 * Reads `TRACKING_SIGNING_KEYS` (ADR 0055): a JSON list of `{ "kid", "secret" }`, the signing key
 * first, the same list format for the API and the tracker. Its errors name the setting and a key's
 * position, never the value or a secret.
 */
export function trackingKeysFromConfig(value: string): TrackingKeyRing {
  const refused = (problem: string) => new TrackingSettingError("TRACKING_SIGNING_KEYS", problem);
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw refused("is not JSON");
  }
  if (!Array.isArray(parsed)) throw refused('must be a JSON list of { "kid", "secret" }');
  const keys = parsed.map((key: unknown, index): TrackingKey => {
    const fields = typeof key === "object" && key !== null ? Object.keys(key).sort() : [];
    const { kid, secret } = (key ?? {}) as Record<string, unknown>;
    if (fields.join() !== "kid,secret" || typeof kid !== "string" || typeof secret !== "string") {
      throw refused(`key ${index + 1} must be exactly { "kid", "secret" }, both strings`);
    }
    return { kid, secret };
  });
  try {
    return trackingKeyRing(keys);
  } catch (error) {
    throw refused(`is refused: ${(error as Error).message}`);
  }
}

/** What a click token says: which link of which message was clicked, and where it leads. */
export interface ClickTokenClaims {
  projectId: string;
  messageId: string;
  linkIndex: number;
  url: string;
}

/** What an open token says: which message's pixel was fetched. */
export interface OpenTokenClaims {
  projectId: string;
  messageId: string;
}

type TokenType = "c" | "o";

/** Generated IDs only: nothing that needs escaping in JSON or in a URL path. */
const TOKEN_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** The highest link index a token may hold. */
export const MAX_LINK_INDEX = 9999;
/** An encoded payload with the longest URL is about 3,200 characters; nothing longer is read. */
const MAX_TOKEN_LENGTH = 4096;
const TOKEN = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/;

const CLICK_FIELDS = ["kid", "t", "project_id", "message_id", "link_index", "url"] as const;
const OPEN_FIELDS = ["kid", "t", "project_id", "message_id"] as const;

function signatureOf(key: TrackingKey, encodedPayload: string): string {
  return bytesToBase64Url(hmac(sha256, asciiToBytes(key.secret), asciiToBytes(encodedPayload)));
}

function isLinkIndex(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_LINK_INDEX
  );
}

function isTokenId(value: unknown): value is string {
  return typeof value === "string" && TOKEN_ID.test(value);
}

function sign(keys: TrackingKeyRing, payload: Record<string, string | number>): string {
  const encoded = bytesToBase64Url(asciiToBytes(JSON.stringify(payload)));
  return `${encoded}.${signatureOf(keys.signing, encoded)}`;
}

/** Throws unless both IDs are generated IDs, the only IDs a token holds. */
export function assertTokenIds(claims: OpenTokenClaims): void {
  if (!isTokenId(claims.projectId) || !isTokenId(claims.messageId)) {
    throw new Error("a tracking token holds generated project and message IDs only");
  }
}

/**
 * Signs the token of one link of one message. Throws when a claim is not what a
 * token may hold: an ID that is not a generated ID, or a URL that is not an
 * http(s) URL in the form `readHttpUrl` writes.
 */
export function signClickToken(keys: TrackingKeyRing, claims: ClickTokenClaims): string {
  assertTokenIds(claims);
  if (!isLinkIndex(claims.linkIndex)) throw new Error("a click token's link index is out of range");
  if (!isTrackableUrl(claims.url)) {
    throw new Error("a click token's URL must be a normalized http(s) URL");
  }
  return sign(keys, {
    kid: keys.signing.kid,
    t: "c",
    project_id: claims.projectId,
    message_id: claims.messageId,
    link_index: claims.linkIndex,
    url: claims.url,
  });
}

/** Signs the token of one message's open pixel. */
export function signOpenToken(keys: TrackingKeyRing, claims: OpenTokenClaims): string {
  assertTokenIds(claims);
  return sign(keys, {
    kid: keys.signing.kid,
    t: "o",
    project_id: claims.projectId,
    message_id: claims.messageId,
  });
}

/**
 * The payload of `token` if its signature is that of the ring's key it names
 * and it has exactly `fields`; otherwise null. Nothing of the payload is used
 * before the signature is checked, except the key ID that selects the key.
 */
function verifiedPayload(
  keys: TrackingKeyRing,
  token: string,
  type: TokenType,
  fields: readonly string[],
): Record<string, unknown> | null {
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) return null;
  const parts = TOKEN.exec(token);
  if (parts === null) return null;
  const encoded = parts[1]!;
  const signature = parts[2]!;
  const json = base64UrlToAscii(encoded);
  if (json === null) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const kid = Object.hasOwn(record, "kid") ? record.kid : undefined;
  if (typeof kid !== "string") return null;
  const key = keys.byKid.get(kid);
  if (key === undefined) return null;
  if (!constantTimeEqual(signatureOf(key, encoded), signature)) return null;
  // Signed by this installation from here on. The checks below keep a signing
  // bug, or a token of the other type, from becoming a redirect or a record.
  if (record.t !== type) return null;
  if (
    Object.keys(record).length !== fields.length ||
    !fields.every((field) => Object.hasOwn(record, field))
  ) {
    return null;
  }
  if (!isTokenId(record.project_id) || !isTokenId(record.message_id)) return null;
  return record;
}

/**
 * Verifies a click token. The returned `url` is the only place a redirect
 * target may come from: it was signed by this installation and is an http(s)
 * URL. Null for anything else: a forged or changed token, an open token, a key
 * that is not in the ring, or malformed input. Never throws.
 */
export function verifyClickToken(keys: TrackingKeyRing, token: string): ClickTokenClaims | null {
  const payload = verifiedPayload(keys, token, "c", CLICK_FIELDS);
  if (payload === null) return null;
  const { link_index: linkIndex, url } = payload;
  if (!isLinkIndex(linkIndex)) return null;
  if (typeof url !== "string" || !isTrackableUrl(url)) return null;
  return {
    projectId: payload.project_id as string,
    messageId: payload.message_id as string,
    linkIndex,
    url,
  };
}

/** Verifies an open token; null for anything else, a click token included. Never throws. */
export function verifyOpenToken(keys: TrackingKeyRing, token: string): OpenTokenClaims | null {
  const payload = verifiedPayload(keys, token, "o", OPEN_FIELDS);
  if (payload === null) return null;
  return { projectId: payload.project_id as string, messageId: payload.message_id as string };
}
