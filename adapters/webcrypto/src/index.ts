// SPDX-License-Identifier: AGPL-3.0-only
import type { IdGenerator } from "@customer-lite/core";

// WebCrypto implementations that run on both targets (Workers and Node).

export const randomIdGenerator: IdGenerator = {
  next: (prefix) => `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`,
  secret: () => toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
};

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

const encoder = new TextEncoder();

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hmacSha256Hex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(data)));
}

/** Compares two strings in time that does not depend on where they differ. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export { createSecretCipher } from "./secret-cipher";
export { webCryptoSigner } from "./signer";
export { SecretKeyConfigurationError, secretKeyRingFromEnv } from "./secret-keys";
