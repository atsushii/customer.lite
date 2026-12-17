// SPDX-License-Identifier: AGPL-3.0-only
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { WorkerEnv } from "../src/env";
import { provisioningRunnersOf } from "../src/provisioning";

// The runners the Worker hosts (ADR 0039): the `PROVISIONING_RUNNERS` binding, which every runner
// needs; `composition` asks for them only where a runner provisions.

describe("the Worker's provisioning runners", () => {
  it("refuses a runner without its Durable Object binding, naming it", () => {
    expect(() =>
      provisioningRunnersOf({ ...env, PROVISIONING_RUNNERS: undefined } as WorkerEnv),
    ).toThrow(expect.objectContaining({ variable: "PROVISIONING_RUNNERS" }));
  });
});
