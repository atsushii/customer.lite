// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { randomIdGenerator } from "../src/index";

describe("randomIdGenerator.secret", () => {
  it("returns 256 random bits as unpadded base64url, different on every call", () => {
    const secrets = Array.from({ length: 64 }, () => randomIdGenerator.secret());
    for (const secret of secrets) {
      expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const bytes = Buffer.from(secret, "base64url");
      expect(bytes).toHaveLength(32);
      expect(bytes.toString("base64url")).toBe(secret);
    }
    expect(new Set(secrets).size).toBe(secrets.length);
  });
});
