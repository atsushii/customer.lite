// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectCommands } from "../src/commands";
import type { ProjectScope } from "../src/auth/scope";
import type { ProjectExecutor } from "../src/ports";
import {
  recordEngagementJobs,
  type EngagementRecordingDeps,
} from "../src/tracking/record-engagements";
import type { TrackingJob } from "../src/tracking/engagement";

afterEach(() => {
  vi.restoreAllMocks();
});

function job(projectId: string, eventId: string): TrackingJob {
  return {
    v: 1,
    kind: "click",
    eventId,
    projectId,
    messageId: "msg_1",
    linkIndex: 0,
    at: 0,
    class: "direct",
    reason: null,
    classifierVersion: "v",
  };
}

function deps(failing: ReadonlySet<string>, applied: string[]): EngagementRecordingDeps {
  const executor = {
    async execute(scope: ProjectScope, _name: string, input: { jobs: TrackingJob[] }) {
      if (failing.has(scope.projectId)) throw new Error("store unavailable");
      applied.push(...input.jobs.map((j) => j.eventId));
      return { applied: input.jobs.length, duplicates: 0, unmatched: 0, capped: 0, closed: 0 };
    },
  } as unknown as ProjectExecutor<ProjectCommands>;
  return {
    executor,
    control: {
      findProject: async (projectId) =>
        projectId === "prj_gone" ? null : { workspaceId: "ws_1", projectId },
    },
    windows: { prefetchMs: 60_000, burstMs: 2_000 },
    maxRecordsPerMessage: 100,
  };
}

describe("recording a batch of clicks and opens", () => {
  it("applies every project's clicks, and names only the projects whose store failed", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const applied: string[] = [];
    const result = await recordEngagementJobs(deps(new Set(["prj_b"]), applied), [
      job("prj_a", "evt_1"),
      job("prj_b", "evt_2"),
      job("prj_c", "evt_3"),
      job("prj_gone", "evt_4"),
    ]);
    expect(applied).toEqual(["evt_1", "evt_3"]);
    expect([...result.failed]).toEqual(["prj_b"]);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("recording clicks and opens of project prj_b failed"),
      expect.anything(),
    );
  });

  it("names a project whose scope the control plane could not give", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const d = deps(new Set(), []);
    d.control = {
      findProject: async () => {
        throw new Error("control plane unavailable");
      },
    };
    const result = await recordEngagementJobs(d, [job("prj_a", "evt_1")]);
    expect([...result.failed]).toEqual(["prj_a"]);
  });
});
