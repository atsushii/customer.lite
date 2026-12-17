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

// Who may pause, resume, and read all sending of a project (ADR 0044): pausing is the safe
// direction, so a key that may edit may pause; resuming releases held mail, so it needs `admin`,
// is annotated destructive, and is confirmed (ADR 0050); reading needs `read`.

const scope = scopeForTest("wsp_1", "prj_1");
const action = (name: string) => apiActions.find((a) => a.name === name) as ApiAction;

const pause = { at: 5, by: { kind: "project_key", id: "key_write" } };

describe("sending.pause, sending.resume, and sending.get", () => {
  it("lets a key with write but not admin pause, and refuses its resume before the store is read", async () => {
    const commands: string[] = [];
    const deps = {
      apiAccess: unrestrictedApiAccess,
      clock: { now: () => 0 },
      executor: {
        execute: async (_scope: unknown, command: string) => {
          commands.push(command);
          return { paused: pause };
        },
      },
      controlStore: { sendApprovalRequired: async () => true },
    } as unknown as ActionDeps;
    const caller = {
      principal: "project_key" as const,
      credential: "api_key" as const,
      keyId: "key_write",
      scope,
      apiScopes: ["read" as const, "write" as const],
    };
    await expect(invokeApiAction(action("sending.pause"), caller, deps, {})).resolves.toEqual({
      projectId: "prj_1",
      paused: pause,
      sendApprovalRequired: true,
    });
    expect(commands).toEqual(["pauseSending"]);

    await expect(invokeApiAction(action("sending.resume"), caller, deps, {})).rejects.toMatchObject(
      { code: "forbidden" },
    );
    expect(commands).toEqual(["pauseSending"]);
  });

  it("annotates the pause idempotent, the resume destructive and confirmed, and the read read-only", () => {
    expect(action("sending.pause")).toMatchObject({
      method: "POST",
      path: "/api/project/sending/pause",
      scope: "write",
      role: "member",
      annotations: { readOnly: false, idempotent: true, destructive: false },
    });
    expect(action("sending.pause").startsSends).toBeUndefined();
    expect(action("sending.resume")).toMatchObject({
      method: "POST",
      path: "/api/project/sending/resume",
      scope: "admin",
      role: "admin",
      annotations: { readOnly: false, idempotent: true, destructive: true },
    });
    expect(action("sending.resume").startsSends).toBeDefined();
    expect(action("sending.get")).toMatchObject({
      method: "GET",
      path: "/api/project/sending",
      scope: "read",
      role: "member",
      annotations: { readOnly: true, idempotent: true, destructive: false },
    });
  });
});
