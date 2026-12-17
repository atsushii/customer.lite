// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  cloudModeStoresOf,
  ConfigurationError,
  extensionValue,
  resolveExtension,
} from "../src/index";
import type { CloudModeStores } from "../src/index";

// The cloud extensions as roots hand them over (ADR 0079, decision 1), on Node: each resolved by
// the root, what resolving one threw kept and thrown only where it is read.
describe("a resolved extension", () => {
  it("keeps the value its option gave", () => {
    const alerts = { raise: async () => {} };
    expect(extensionValue(resolveExtension(() => alerts))).toBe(alerts);
    expect(extensionValue(resolveExtension(() => null))).toBeNull();
  });

  it("keeps what its option threw, to throw it where it is read, and only there", () => {
    const failure = new ConfigurationError("TERMS_VERSION", "is not a date");
    let reads = 0;
    const resolved = resolveExtension(() => {
      reads += 1;
      throw failure;
    });
    // Resolving it did not throw; it read the option once.
    expect(reads).toBe(1);
    expect(() => extensionValue(resolved)).toThrow(failure);
    expect(() => extensionValue(resolved)).toThrow(failure);
    expect(reads).toBe(1);
  });

  it("keeps a thrown value that is not an Error as it was", () => {
    const resolved = resolveExtension(() => {
      throw "not an error";
    });
    expect(() => extensionValue(resolved)).toThrow("not an error");
  });
});

describe("the cloud-mode stores", () => {
  it("are the root's, where it has them", () => {
    const stores = {} as CloudModeStores;
    expect(cloudModeStoresOf({ cloudStores: stores })).toBe(stores);
  });

  it("are refused where the root has none, naming CUSTOMER_LITE_CLOUD, as on Node", () => {
    let caught: unknown;
    try {
      cloudModeStoresOf({ cloudStores: null });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigurationError);
    expect((caught as ConfigurationError).variable).toBe("CUSTOMER_LITE_CLOUD");
  });
});
