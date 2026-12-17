// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  apiActions,
  invokeApiAction,
  type ActionDeps,
  type ApiAction,
  unrestrictedApiAccess,
} from "../src/index";
import { scopeForTest } from "../src/testing";

// Who may pause and resume a workflow (ADR 0044): pausing is the safe direction, so a key that
// may edit may pause; resuming releases held mail, as activation makes a version live, so it
// needs `admin` and is annotated destructive.

const scope = scopeForTest("wsp_1", "prj_1");
const action = (name: string) => apiActions.find((a) => a.name === name) as ApiAction;

const paused = {
  id: "welcome",
  name: "Welcome",
  status: "active",
  latestVersion: 1,
  liveVersion: 1,
  activationEpoch: 1,
  reentryPolicy: "no-while-active",
  tracking: { opens: true, clicks: true },
  paused: { at: 5, by: { kind: "project_key", id: "key_write" } },
  definition: { trigger: { type: "event", event: "signup" }, steps: [] },
  createdAt: 1,
  updatedAt: 5,
};

describe("workflows.pause and workflows.resume", () => {
  it("lets a key with write but not admin pause, and refuses its resume before the store is read", async () => {
    const commands: string[] = [];
    const deps = {
      apiAccess: unrestrictedApiAccess,
      clock: { now: () => 0 },
      executor: {
        execute: async (_scope: unknown, command: string) => {
          commands.push(command);
          return paused;
        },
      },
    } as unknown as ActionDeps;
    const caller = {
      principal: "project_key" as const,
      credential: "api_key" as const,
      keyId: "key_write",
      scope,
      apiScopes: ["read" as const, "write" as const],
    };
    await expect(
      invokeApiAction(action("workflows.pause"), caller, deps, { id: "welcome" }),
    ).resolves.toMatchObject({ paused: { by: { kind: "project_key", id: "key_write" } } });
    expect(commands).toEqual(["pauseWorkflow"]);

    await expect(
      invokeApiAction(action("workflows.resume"), caller, deps, { id: "welcome" }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(commands).toEqual(["pauseWorkflow"]);
  });

  it("annotates the pause idempotent and the resume destructive, which needs an admin", () => {
    expect(action("workflows.pause")).toMatchObject({
      scope: "write",
      role: "member",
      annotations: { readOnly: false, idempotent: true, destructive: false },
    });
    expect(action("workflows.pause").startsSends).toBeUndefined();
    expect(action("workflows.resume")).toMatchObject({
      scope: "admin",
      role: "admin",
      annotations: { readOnly: false, idempotent: true, destructive: true },
    });
  });
});
