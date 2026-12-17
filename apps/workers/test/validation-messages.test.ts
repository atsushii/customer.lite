// SPDX-License-Identifier: AGPL-3.0-only
import { beforeAll, describe, expect, it } from "vitest";
import {
  api,
  callAction,
  mcp,
  seedIsolationFixture,
  type Surface,
  type TestProject,
} from "./fixture";

// The messages a refused call answers with, on what the Worker serves: an AI
// assistant reads them to correct its call, so REST and MCP give the same ones.
// core/test/validation-messages.test.ts covers each message.

describe.each<Surface>(["rest", "mcp"])("actionable validation errors over %s", (surface) => {
  let p1: TestProject;

  beforeAll(async () => {
    ({ p1 } = await seedIsolationFixture());
  });

  it("refuses a customer field outside attributes and stores nothing", async () => {
    const answer = await callAction(surface, p1, "customers.upsert", {
      id: "refused",
      email: "ada@example.com",
      firstName: "Ada",
    });
    expect(answer).toMatchObject({
      ok: false,
      body: {
        error: {
          code: "validation_error",
          issues: [{ path: "firstName", message: expect.stringMatching(/in attributes/) }],
        },
      },
    });
    expect(await callAction(surface, p1, "customers.get", { id: "refused" })).toMatchObject({
      ok: false,
      body: { error: { code: "not_found" } },
    });
  });

  it("still takes a customer with its attributes", async () => {
    const answer = await callAction(surface, p1, "customers.upsert", {
      id: "ada",
      attributes: { firstName: "Ada" },
    });
    expect(answer).toMatchObject({
      ok: true,
      body: { id: "ada", attributes: { firstName: "Ada" } },
    });
  });

  it("refuses an event field outside properties and a nested property value", async () => {
    expect(
      await callAction(surface, p1, "events.track", {
        customerId: "ada",
        name: "signup",
        timestamp: 1_790_000_000_000,
      }),
    ).toMatchObject({
      ok: false,
      body: {
        error: { issues: [{ path: "timestamp", message: expect.stringMatching(/in properties/) }] },
      },
    });
    expect(
      await callAction(surface, p1, "events.track", {
        customerId: "ada",
        name: "signup",
        properties: { plan: { name: "pro" } },
      }),
    ).toMatchObject({
      ok: false,
      body: {
        error: {
          issues: [
            {
              path: "properties.plan",
              message: "must be a string, a number, a boolean, or null, not an object or array",
            },
          ],
        },
      },
    });
  });

  it("says a report bound is milliseconds, not a date string or seconds", async () => {
    expect(
      await callAction(surface, p1, "metrics.get", { from: "2026-11-01", to: 1_790_000_000_000 }),
    ).toMatchObject({
      ok: false,
      body: {
        error: {
          issues: [
            { path: "from", message: expect.stringMatching(/milliseconds since the Unix epoch/) },
          ],
        },
      },
    });
    expect(
      await callAction(surface, p1, "metrics.get", { from: 1_790_000_000, to: 1_790_086_400 }),
    ).toMatchObject({
      ok: false,
      body: {
        error: {
          issues: [
            { path: "from", message: expect.stringMatching(/looks like seconds/) },
            { path: "to", message: expect.stringMatching(/looks like seconds/) },
          ],
        },
      },
    });
  });
});

describe("customers.upsert over REST", () => {
  it("takes the ID from the path and refuses an unknown body field", async () => {
    const { p1 } = await seedIsolationFixture();
    expect(await api(p1, "PUT", "/api/customers/ada", { firstName: "Ada" })).toMatchObject({
      status: 400,
      body: { error: { code: "validation_error", issues: [{ path: "firstName" }] } },
    });
    expect(
      await api(p1, "PUT", "/api/customers/ada", { attributes: { firstName: "Ada" } }),
    ).toMatchObject({ status: 200, body: { id: "ada", attributes: { firstName: "Ada" } } });
  });
});

describe("MCP tools called by their action's name", () => {
  it("names the tool of the action", async () => {
    const { p1 } = await seedIsolationFixture();
    const answer = await mcp(p1, "tools/call", { name: "workflows.upsert", arguments: {} });
    expect(answer.body.error).toMatchObject({
      code: -32602,
      message: expect.stringContaining("did you mean workflows_upsert?"),
    });
  });
});
