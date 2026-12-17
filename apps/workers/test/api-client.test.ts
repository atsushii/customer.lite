// SPDX-License-Identifier: AGPL-3.0-only
import { ApiError } from "@customer-lite/api-client";
import { beforeAll, describe, expect, it } from "vitest";
import { apiClient, seedIsolationFixture, type TestProject } from "./fixture";

// The parity and isolation tests call every action through the client with a
// valid key (fixture.ts `callAction`); this covers a refused key.

let p1: TestProject;

beforeAll(async () => {
  ({ p1 } = await seedIsolationFixture());
});

describe("api-client against the Worker", () => {
  it("throws a refused API key as an unauthorized ApiError", async () => {
    const error = await apiClient({ ...p1, apiKey: "cl_sk_wrong" })
      .call("metrics.get")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 401, code: "unauthorized" });
  });
});
