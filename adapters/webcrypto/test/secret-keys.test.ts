// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { SecretKeyConfigurationError, secretKeyRingFromEnv } from "../src/index";

// The key ring of stored secrets from SECRET_KEK_ID and SECRET_KEK_<kid> (ADR 0021, ADR 0059).
// The keys here are obviously fake test values, never real ones.

const key = (fill: number) => Buffer.alloc(32, fill).toString("base64");

describe("secretKeyRingFromEnv", () => {
  it("is null while SECRET_KEK_ID is unset or empty, whatever keys are set", () => {
    expect(secretKeyRingFromEnv({ SECRET_KEK_k1: key(1) })).toBeNull();
    expect(secretKeyRingFromEnv({ SECRET_KEK_ID: "", SECRET_KEK_k1: key(1) })).toBeNull();
  });

  it("encrypts with SECRET_KEK_ID's kid and holds every key that is set", async () => {
    const ring = secretKeyRingFromEnv({
      SECRET_KEK_ID: "k2",
      SECRET_KEK_k1: key(1),
      SECRET_KEK_k2: key(2),
      OTHER: "x",
    })!;
    expect(ring.encryptingKid).toBe("k2");
    expect(await ring.getKey("k1")).toEqual(new Uint8Array(32).fill(1));
    expect(await ring.getKey("k2")).toEqual(new Uint8Array(32).fill(2));
    expect(await ring.getKey("k3")).toBeNull();
    expect(await ring.getKey("ID")).toBeNull();
  });

  it.each([
    [{ SECRET_KEK_ID: "k1" }, "SECRET_KEK_ID"],
    [{ SECRET_KEK_ID: "k-1", "SECRET_KEK_k-1": key(1) }, "SECRET_KEK_ID"],
    [{ SECRET_KEK_ID: "ID" }, "SECRET_KEK_ID"],
    [{ SECRET_KEK_ID: "k1", SECRET_KEK_k1: "not base64!" }, "SECRET_KEK_k1"],
    [{ SECRET_KEK_ID: "k1", SECRET_KEK_k1: Buffer.alloc(16).toString("base64") }, "SECRET_KEK_k1"],
    [{ SECRET_KEK_ID: "k1", SECRET_KEK_k1: key(1), SECRET_KEK_old: "short" }, "SECRET_KEK_old"],
  ])("refuses %o, naming %s and never its value", (variables, variable) => {
    let thrown: unknown;
    try {
      secretKeyRingFromEnv(variables);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(SecretKeyConfigurationError);
    expect((thrown as SecretKeyConfigurationError).variable).toBe(variable);
    for (const value of Object.values(variables)) {
      if (value.length > 3) expect((thrown as Error).message).not.toContain(value);
    }
  });
});
