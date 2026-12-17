// SPDX-License-Identifier: AGPL-3.0-only
import { beforeAll, describe, expect, it } from "vitest";
import { api, callAction, seedIsolationFixture, type Surface, type TestProject } from "./fixture";

// workflows.upsert with `expectedLatestVersion` on what the Worker serves: the
// same `conflict` with the latest version on REST (409) and MCP. The contract
// suite runs its behaviour, the race included, on every executor.

const definition = (event: string) => ({
  trigger: { type: "event", event },
  steps: [{ id: "end", type: "exit" }],
});

describe.each<Surface>(["rest", "mcp"])("a save precondition over %s", (surface) => {
  let p1: TestProject;

  beforeAll(async () => {
    ({ p1 } = await seedIsolationFixture());
  });

  it("saves on the expected version and refuses another with conflict and the latest version", async () => {
    const save = (event: string, expectedLatestVersion: number) =>
      callAction(surface, p1, "workflows.upsert", {
        id: `pre-${surface}`,
        name: "Precondition",
        definition: definition(event),
        expectedLatestVersion,
      });
    expect(await save("a", 0)).toMatchObject({ ok: true, body: { latestVersion: 1 } });
    expect(await save("b", 1)).toMatchObject({ ok: true, body: { latestVersion: 2 } });
    expect(await save("c", 1)).toMatchObject({
      ok: false,
      body: { error: { code: "conflict", latestVersion: 2 } },
    });
  });
});

describe("a save precondition over REST", () => {
  it("answers a refused save with 409", async () => {
    const { p1 } = await seedIsolationFixture();
    const refused = await api(p1, "PUT", "/api/workflows/pre-status", {
      name: "Precondition",
      definition: definition("a"),
      expectedLatestVersion: 3,
    });
    expect(refused).toMatchObject({
      status: 409,
      body: { error: { code: "conflict", latestVersion: 0 } },
    });
    expect((await api(p1, "GET", "/api/workflows/pre-status")).status).toBe(404);
  });
});
