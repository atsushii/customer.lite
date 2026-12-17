// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ConfigurationError,
  PROVISIONING_BACKSTOP_CRON,
  runScheduledTask,
  type Ports,
} from "../src";
import type { Settings } from "../src/settings";

// The provisioning runners' backstop (ADR 0039) among the scheduled tasks (ADR 0079, decision 1):
// it wakes the runner of every allowed Region through the root's runners, and resolves either way,
// so a lost alarm delays a job by minutes and a failed wake waits for the next run.

/** Provisions with the fake in two Regions, the first the default. */
const FAKE: Settings = {
  PROVIDER_PROVISIONING: "fake",
  SES_REGION: "eu-west-1",
  SES_REGIONS: "eu-west-1,ap-southeast-2",
};

/** The ports the backstop reads, with runners that record each Region they wake. */
function portsWith(settings: Settings, wake: (region: string) => Promise<void>) {
  const woken: string[] = [];
  const ports = {
    settings,
    provisioningRunners: () => ({
      wake: (region: string) => {
        woken.push(region);
        return wake(region);
      },
    }),
  } as unknown as Ports;
  return { ports, woken };
}

afterEach(() => vi.restoreAllMocks());

describe("the provisioning backstop", () => {
  it("wakes the runner of every allowed Region", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ports, woken } = portsWith(FAKE, async () => {});
    await runScheduledTask(PROVISIONING_BACKSTOP_CRON, ports);
    expect(woken.sort()).toEqual(["ap-southeast-2", "eu-west-1"]);
    expect(log).not.toHaveBeenCalled();
  });

  it("logs a Region's failed wake and still wakes the others", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ports, woken } = portsWith(FAKE, async (region) => {
      if (region === "eu-west-1") throw new Error("unreachable");
    });
    await runScheduledTask(PROVISIONING_BACKSTOP_CRON, ports);
    expect(woken.sort()).toEqual(["ap-southeast-2", "eu-west-1"]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toBe("a provisioning runner was not woken by the backstop");
  });

  it("wakes nothing where nothing is provisioned", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ports, woken } = portsWith({}, async () => {});
    await runScheduledTask(PROVISIONING_BACKSTOP_CRON, ports);
    expect(woken).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });

  it("logs a refused setting by its name and resolves, waking nothing", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ports, woken } = portsWith(
      { ...FAKE, PROVISIONING_INTERVAL_MS: "soon" },
      async () => {},
    );
    await runScheduledTask(PROVISIONING_BACKSTOP_CRON, ports);
    expect(woken).toEqual([]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toBe("the provisioning backstop did not run");
    expect(String(log.mock.calls[0]![1])).toContain("PROVISIONING_INTERVAL_MS");
    expect(String(log.mock.calls[0]![1])).not.toContain("soon");
  });

  it("logs a root without runners by the setting's name", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const ports = {
      settings: FAKE,
      provisioningRunners: () => {
        throw new ConfigurationError("PROVISIONING_RUNNERS", "must be bound");
      },
    } as unknown as Ports;
    await runScheduledTask(PROVISIONING_BACKSTOP_CRON, ports);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]![1])).toContain("PROVISIONING_RUNNERS");
  });
});
