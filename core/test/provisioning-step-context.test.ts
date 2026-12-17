// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import type { ClaimedProvisioningJob } from "../src/ports";
import {
  createStepContext,
  type AccountCheck,
  type ProvisioningRunnerDeps,
} from "../src/sending-domains/provisioning/context";
import { initialPacing } from "../src/sending-domains/provisioning/pacing";

// Tenant calls first (ADR 0039, amendment "Tenant calls first, and a refused identity read"): the
// step context refuses a call naming a resource by ARN until a tenant call answered `ok`.

const NOW = 1_800_000_000_000;

function stepContext(account: AccountCheck) {
  const deps = {
    clock: { now: () => NOW },
    settings: {
      intervalMs: 1_000,
      tenantPrefix: null,
      environment: "test",
      callLimits: [],
      probeDomains: new Map(),
    },
    pacing: { read: () => Promise.resolve(null), write: () => Promise.resolve() },
    provider: { name: "fake" },
  } as unknown as ProvisioningRunnerDeps;
  const job = {
    id: "pjb_1",
    workspaceId: "wsp_1",
    domainId: null,
    step: null,
  } as unknown as ClaimedProvisioningJob;
  return createStepContext(deps, job, { current: initialPacing(1_000) }, account).context;
}

describe("the step context's tenant-first guard", () => {
  it.each(["associate", "disassociate", "listTenantsOf"] as const)(
    "refuses %s before a tenant ok, without calling the provider",
    async (operation) => {
      const invoke = vi.fn(() => Promise.resolve({ status: "ok" as const }));
      await expect(stepContext({ confirmed: false }).call(operation, invoke)).rejects.toThrow(
        /before a tenant call/,
      );
      expect(invoke).not.toHaveBeenCalled();
    },
  );

  it("lets an ARN-named call through once a tenant call answered ok, and not after another answer", async () => {
    const account: AccountCheck = { confirmed: false };
    await stepContext(account).call("getTenant", () =>
      Promise.resolve({ status: "unavailable" as const, providerReason: "provider_configuration" }),
    );
    expect(account.confirmed).toBe(false);
    await stepContext(account).call("getTenant", () => Promise.resolve({ status: "ok" as const }));
    expect(account.confirmed).toBe(true);
    const invoke = vi.fn(() => Promise.resolve({ status: "ok" as const }));
    await stepContext(account).call("associate", invoke);
    expect(invoke).toHaveBeenCalledOnce();
  });
});
