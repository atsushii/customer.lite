// SPDX-License-Identifier: AGPL-3.0-only
import type { SecretBinding, SecretCipher, SecretProvider } from "@customer-lite/core";

// AES-256-GCM for stored secrets (ADR 0021), the same code on Workers and Node. A ciphertext is
// `<kid>.<iv>.<sealed>`, both parts base64url without padding, so the key ring finds the key that
// made it. The additional data is the binding as a JSON array, which keeps its parts apart.

const IV_BYTES = 12;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

const additionalData = (b: SecretBinding) =>
  encoder.encode(JSON.stringify([b.projectId, b.purpose, b.recordId]));

async function aesKey(raw: Uint8Array, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", Uint8Array.from(raw), "AES-GCM", false, [usage]);
}

export function createSecretCipher(provider: SecretProvider): SecretCipher {
  return {
    async encrypt(plaintext, binding) {
      const kid = provider.encryptingKid;
      const raw = await provider.getKey(kid);
      if (raw === null) throw new Error("the encrypting key is not set");
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: additionalData(binding) },
        await aesKey(raw, "encrypt"),
        encoder.encode(plaintext),
      );
      return `${kid}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(sealed))}`;
    },
    async decrypt(ciphertext, binding) {
      const [kid, ivText, sealedText, ...rest] = ciphertext.split(".");
      const iv = ivText === undefined ? null : fromBase64Url(ivText);
      const sealed = sealedText === undefined ? null : fromBase64Url(sealedText);
      if (!kid || rest.length > 0 || iv?.length !== IV_BYTES || sealed === null) {
        return { ok: false, reason: "invalid" };
      }
      const raw = await provider.getKey(kid);
      if (raw === null) return { ok: false, reason: "key_unavailable" };
      try {
        const opened = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv, additionalData: additionalData(binding) },
          await aesKey(raw, "decrypt"),
          sealed,
        );
        return { ok: true, plaintext: decoder.decode(opened) };
      } catch {
        return { ok: false, reason: "invalid" };
      }
    },
  };
}
