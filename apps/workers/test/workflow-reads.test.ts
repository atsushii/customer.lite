// SPDX-License-Identifier: AGPL-3.0-only
import { beforeAll, describe, expect, it } from "vitest";
import {
  api,
  callAction,
  confirmedAction,
  seedIsolationFixture,
  signupWorkflow,
  type Surface,
  type TestProject,
} from "./fixture";

// The workflow read actions on what the Worker serves: the same answers on REST
// (through the generated client) and MCP, with a version and a limit given as
// path and query text on REST and as numbers on MCP. The contract suite runs
// their behaviour on every executor; the acceptance suite's isolation run runs them across projects.

const notSending = {
  name: "Reads",
  definition: { trigger: { type: "event", event: "never" }, steps: [{ id: "end", type: "exit" }] },
};

describe.each<Surface>(["rest", "mcp"])("workflow reads over %s", (surface) => {
  let p1: TestProject;

  beforeAll(async () => {
    // Approval is on, so the sending latest version awaits one.
    ({ p1 } = await seedIsolationFixture({ sendApprovalRequired: true }));
    await callAction(surface, p1, "workflows.upsert", { id: "reads", ...notSending });
    await callAction(surface, p1, "workflows.upsert", { id: "reads", ...signupWorkflow });
    await confirmedAction(surface, p1, "workflows.activate", { id: "reads" });
  });

  it("lists the workflows with their trigger and the approval the latest version awaits", async () => {
    const listed = await callAction(surface, p1, "workflows.list", { limit: 1 });
    expect(listed).toEqual({
      ok: true,
      body: {
        workflows: [
          expect.objectContaining({
            id: "reads",
            name: signupWorkflow.name,
            latestVersion: 2,
            liveVersion: null,
            trigger: { type: "event", event: "signup" },
            sendsEmail: true,
            pendingApproval: expect.objectContaining({ version: 2, status: "pending" }),
          }),
        ],
      },
    });
  });

  it("gets the workflow with its latest definition and pending approval", async () => {
    const got = await callAction(surface, p1, "workflows.get", { id: "reads" });
    expect(got).toMatchObject({
      ok: true,
      body: {
        latestVersion: 2,
        definition: signupWorkflow.definition,
        pendingApproval: { workflowId: "reads", version: 2, status: "pending" },
      },
    });
  });

  it("lists the versions and gets one by number", async () => {
    const listed = await callAction(surface, p1, "workflows.listVersions", { id: "reads" });
    expect(listed.body.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    const got = await callAction(surface, p1, "workflows.getVersion", { id: "reads", version: 1 });
    expect(got).toMatchObject({
      ok: true,
      body: {
        workflowId: "reads",
        version: 1,
        sendsEmail: false,
        definition: notSending.definition,
      },
    });
  });

  it("answers not_found for an unknown workflow or version", async () => {
    const notFound = { ok: false, body: { error: { code: "not_found" } } };
    for (const [name, input] of [
      ["workflows.get", { id: "unknown" }],
      ["workflows.listVersions", { id: "unknown" }],
      ["workflows.getVersion", { id: "reads", version: 3 }],
    ] as const) {
      expect(await callAction(surface, p1, name, input), name).toMatchObject(notFound);
    }
  });

  it("accepts a limit of 100", async () => {
    for (const [name, input] of [
      ["workflows.list", { limit: 100 }],
      ["workflows.listVersions", { id: "reads", limit: 100 }],
    ] as const) {
      expect((await callAction(surface, p1, name, input)).ok, name).toBe(true);
    }
  });

  it("refuses a limit or version out of range with validation_error", async () => {
    for (const [name, input, path] of [
      ["workflows.list", { limit: 0 }, "limit"],
      ["workflows.list", { limit: 101 }, "limit"],
      ["workflows.listVersions", { id: "reads", limit: 0 }, "limit"],
      ["workflows.listVersions", { id: "reads", limit: 101 }, "limit"],
      ["workflows.getVersion", { id: "reads", version: 0 }, "version"],
    ] as const) {
      expect(await callAction(surface, p1, name, input), name).toMatchObject({
        ok: false,
        body: { error: { code: "validation_error", issues: [{ path }] } },
      });
    }
  });
});

describe("workflow reads over REST paths", () => {
  it("reads the version and limit from the path and query", async () => {
    const { p1 } = await seedIsolationFixture();
    await api(p1, "PUT", "/api/workflows/paths", notSending);
    expect(await api(p1, "GET", "/api/workflows/paths/versions/1")).toMatchObject({
      status: 200,
      body: { workflowId: "paths", version: 1 },
    });
    expect((await api(p1, "GET", "/api/workflows/paths/versions?limit=1")).status).toBe(200);
    expect((await api(p1, "GET", "/api/workflows?limit=1")).body.workflows).toHaveLength(1);
    expect(await api(p1, "GET", "/api/workflows/paths/versions/one")).toMatchObject({
      status: 400,
      body: { error: { code: "validation_error" } },
    });
  });
});
