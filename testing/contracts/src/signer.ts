// SPDX-License-Identifier: AGPL-3.0-only
import { bytesToBase64, webhookSigningKey, type Signer } from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// The Signer contract (ADR 0059): HMAC-SHA256 over bytes. Checked against RFC 4231 and against
// the Standard Webhooks specification's own vector (its reference libraries' sign test), with
// the vector's `whsec_` secret in our `cl_whsec_` form, so a receiver's library verifies what we sign.

const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Runs the contract on the runtime of the calling test suite. */
export function describeSigner(runtime: string, signer: Signer): void {
  describe(`Signer contract on ${runtime}`, () => {
    it("computes RFC 4231's HMAC-SHA256 test case 2", async () => {
      const mac = await signer.hmacSha256(ascii("Jefe"), ascii("what do ya want for nothing?"));
      expect(hex(mac)).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    });

    it("signs the Standard Webhooks vector to its signature", async () => {
      const key = webhookSigningKey("cl_whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw")!;
      const content = `msg_p5jXN8AQM9LWM0D4loKWxJek.1614265330.{"test": 2432232314}`;
      const mac = await signer.hmacSha256(key, ascii(content));
      expect(`v1,${bytesToBase64(mac)}`).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
    });

    it("signs bytes outside ASCII as given", async () => {
      const key = ascii("key");
      const a = await signer.hmacSha256(key, Uint8Array.of(0xc3, 0xa9));
      const b = await signer.hmacSha256(key, Uint8Array.of(0xe9));
      expect(a).toHaveLength(32);
      expect(hex(a)).not.toBe(hex(b));
    });
  });
}
