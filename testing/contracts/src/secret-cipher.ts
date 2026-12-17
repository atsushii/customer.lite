// SPDX-License-Identifier: AGPL-3.0-only
import type { SecretBinding, SecretCipher, SecretProvider } from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// The SecretCipher contract (ADR 0021): AES-256-GCM under a key ring of `SECRET_KEK_<kid>`, the
// ciphertext prefixed with its kid, and the additional data (project_id, purpose, record_id), so a
// ciphertext decrypts only where it was made, while its key is set.

/** Obviously fake 32-byte keys, for this suite only: never a real secret. */
const KEYS: Record<string, Uint8Array> = {
  k1: Uint8Array.from({ length: 32 }, (_, i) => i),
  k2: Uint8Array.from({ length: 32 }, (_, i) => 255 - i),
};

export function contractSecretProvider(
  encryptingKid: string,
  kids: readonly string[] = Object.keys(KEYS),
): SecretProvider {
  return {
    encryptingKid,
    getKey: async (kid) => (kids.includes(kid) ? (KEYS[kid] ?? null) : null),
  };
}

const binding: SecretBinding = {
  projectId: "prj_contract",
  purpose: "webhook_signing_secret",
  recordId: "whk_contract",
};
const SECRET = "cl_whsec_contract+secret/value0000000000000000=";

/** Runs the contract on the runtime of the calling test suite, with the cipher `make` builds over a key ring. */
export function describeSecretCipher(
  runtime: string,
  make: (provider: SecretProvider) => SecretCipher,
): void {
  describe(`SecretCipher contract on ${runtime}`, () => {
    it("decrypts what it encrypted, under the same binding", async () => {
      const cipher = make(contractSecretProvider("k1"));
      const ciphertext = await cipher.encrypt(SECRET, binding);
      expect(await cipher.decrypt(ciphertext, binding)).toEqual({ ok: true, plaintext: SECRET });
    });

    it("prefixes the ciphertext with its kid, holds no plaintext, and never repeats itself", async () => {
      const cipher = make(contractSecretProvider("k1"));
      const [a, b] = [await cipher.encrypt(SECRET, binding), await cipher.encrypt(SECRET, binding)];
      expect(a.startsWith("k1.")).toBe(true);
      expect(a).not.toContain("contract");
      expect(a).not.toBe(b);
    });

    it("refuses another project, purpose, or record as invalid", async () => {
      const cipher = make(contractSecretProvider("k1"));
      const ciphertext = await cipher.encrypt(SECRET, binding);
      for (const other of [
        { ...binding, projectId: "prj_other" },
        { ...binding, purpose: "source_secret" },
        { ...binding, recordId: "whk_other" },
        // The parts are kept apart: moving a character from one to the next changes the binding.
        { ...binding, projectId: "prj_contractw", recordId: "hk_contract" },
      ]) {
        expect(await cipher.decrypt(ciphertext, other)).toEqual({ ok: false, reason: "invalid" });
      }
    });

    it("refuses a changed or malformed ciphertext as invalid", async () => {
      const cipher = make(contractSecretProvider("k1"));
      const ciphertext = await cipher.encrypt(SECRET, binding);
      const last = ciphertext.at(-1) === "A" ? "B" : "A";
      for (const bad of [
        `${ciphertext.slice(0, -1)}${last}`,
        "k1.",
        "k1.not-base64!",
        "k1",
        "",
        `k1.${ciphertext.slice(3, 10)}`,
      ]) {
        expect(await cipher.decrypt(bad, binding), bad).toEqual({ ok: false, reason: "invalid" });
      }
    });

    it("encrypts with SECRET_KEK_ID's key and still decrypts with every key that is set", async () => {
      const before = await make(contractSecretProvider("k1")).encrypt(SECRET, binding);
      const rotated = make(contractSecretProvider("k2"));
      const after = await rotated.encrypt(SECRET, binding);
      expect(after.startsWith("k2.")).toBe(true);
      expect(await rotated.decrypt(before, binding)).toEqual({ ok: true, plaintext: SECRET });
      expect(await rotated.decrypt(after, binding)).toEqual({ ok: true, plaintext: SECRET });
    });

    it("answers key_unavailable once the ciphertext's key is no longer set", async () => {
      const ciphertext = await make(contractSecretProvider("k1")).encrypt(SECRET, binding);
      const without = make(contractSecretProvider("k2", ["k2"]));
      expect(await without.decrypt(ciphertext, binding)).toEqual({
        ok: false,
        reason: "key_unavailable",
      });
    });

    it("keeps text outside ASCII", async () => {
      const cipher = make(contractSecretProvider("k1"));
      const text = "clé – 秘密";
      expect(await cipher.decrypt(await cipher.encrypt(text, binding), binding)).toEqual({
        ok: true,
        plaintext: text,
      });
    });
  });
}
