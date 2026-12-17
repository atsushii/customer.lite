// SPDX-License-Identifier: AGPL-3.0-only
import type { Signer } from "@customer-lite/core";

// HMAC-SHA256 through WebCrypto (ADR 0059), the same code on Workers and Node.

export const webCryptoSigner: Signer = {
  async hmacSha256(key, message) {
    const hmacKey = await crypto.subtle.importKey(
      "raw",
      Uint8Array.from(key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    return new Uint8Array(await crypto.subtle.sign("HMAC", hmacKey, Uint8Array.from(message)));
  },
};
