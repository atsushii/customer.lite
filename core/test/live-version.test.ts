// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { WorkflowRecord } from "../src/index";
import { makeLatestLive } from "../src/workflows/live-version";

const workflow = (overrides: Partial<WorkflowRecord>): WorkflowRecord => ({
  id: "welcome",
  name: "Welcome",
  status: "draft",
  latestVersion: 1,
  liveVersion: null,
  activationEpoch: 0,
  reentryPolicy: "no-while-active",
  tracking: { opens: true, clicks: true },
  paused: null,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

describe("makeLatestLive", () => {
  it("activates a draft: the latest version goes live and the epoch increments", () => {
    expect(makeLatestLive(workflow({ latestVersion: 2 }), 5)).toEqual(
      workflow({
        status: "active",
        latestVersion: 2,
        liveVersion: 2,
        activationEpoch: 1,
        updatedAt: 5,
      }),
    );
  });

  it("activates a stopped workflow with a new epoch, even for the version that was live", () => {
    const stopped = workflow({ status: "stopped", liveVersion: 1, activationEpoch: 1 });
    expect(makeLatestLive(stopped, 5)).toMatchObject({
      status: "active",
      liveVersion: 1,
      activationEpoch: 2,
    });
  });

  it("publishes on an active workflow: the latest version goes live and the epoch stays", () => {
    const active = workflow({
      status: "active",
      latestVersion: 2,
      liveVersion: 1,
      activationEpoch: 3,
    });
    expect(makeLatestLive(active, 5)).toEqual({ ...active, liveVersion: 2, updatedAt: 5 });
  });

  it("returns null when the latest version of an active workflow is already live", () => {
    const active = workflow({ status: "active", liveVersion: 1, activationEpoch: 1 });
    expect(makeLatestLive(active, 5)).toBeNull();
  });
});
