// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SELF } from "cloudflare:test";
import { api, callAction, seedIsolationFixture, type Surface, type TestProject } from "./fixture";

// The customer and event list actions on what the Worker serves: the same pages
// on REST (through the generated client) and MCP, with the limit, cursor, and
// customer given as query text on REST and as values on MCP. The contract suite
// runs their behaviour on every executor; the acceptance suite's isolation run runs them across projects.

describe.each<Surface>(["rest", "mcp"])("customer and event lists over %s", (surface) => {
  let p1: TestProject;

  beforeAll(async () => {
    ({ p1 } = await seedIsolationFixture());
    for (const id of ["ann", "bob", "cat"]) {
      await callAction(surface, p1, "customers.upsert", { id, attributes: { plan: "trial" } });
    }
    for (const [customerId, name] of [
      ["ann", "signup"],
      ["bob", "signup"],
      ["ann", "upgrade"],
    ] as const) {
      await callAction(surface, p1, "events.track", {
        customerId,
        name,
        properties: { plan: "pro" },
      });
    }
  });

  it("pages the customers with a cursor", async () => {
    const first = await callAction(surface, p1, "customers.list", { limit: 2 });
    expect(first).toMatchObject({ ok: true, body: { nextCursor: expect.any(String) } });
    const rest = await callAction(surface, p1, "customers.list", {
      limit: 2,
      cursor: first.body.nextCursor,
    });
    expect(rest).toMatchObject({ ok: true, body: { nextCursor: null } });
    const ids = [...first.body.customers, ...rest.body.customers].map((c: { id: string }) => c.id);
    expect(ids.sort()).toEqual(["ann", "bob", "cat"]);
    expect(rest.body.customers[0]).toMatchObject({ attributes: { plan: "trial" } });
  });

  it("pages one customer's events with a cursor", async () => {
    const first = await callAction(surface, p1, "events.list", { customerId: "ann", limit: 1 });
    const rest = await callAction(surface, p1, "events.list", {
      customerId: "ann",
      limit: 1,
      cursor: first.body.nextCursor,
    });
    expect([...first.body.events, ...rest.body.events]).toEqual([
      expect.objectContaining({ customerId: "ann", properties: { plan: "pro" } }),
      expect.objectContaining({ customerId: "ann", propertiesOmitted: false }),
    ]);
    expect(rest.body.nextCursor).toBeNull();
    const all = await callAction(surface, p1, "events.list", { limit: 100 });
    expect(all.body.events).toHaveLength(3);
  });

  it("refuses a limit out of range or a cursor it did not answer with validation_error", async () => {
    for (const [name, input, path] of [
      ["customers.list", { limit: 101 }, "limit"],
      ["customers.list", { cursor: "not-a-cursor" }, "cursor"],
      ["events.list", { customerId: "" }, "customerId"],
    ] as const) {
      expect(await callAction(surface, p1, name, input), name).toMatchObject({
        ok: false,
        body: { error: { code: "validation_error", issues: [{ path }] } },
      });
    }
  });
});

describe("customer and event lists over REST query strings", () => {
  it("reads the limit, cursor, and customer from the query", async () => {
    const { p1 } = await seedIsolationFixture();
    for (const id of ["a b", "c/d"]) {
      await api(p1, "PUT", `/api/customers/${encodeURIComponent(id)}`, {});
      await api(p1, "POST", "/api/events", { customerId: id, name: "seen" });
    }
    const first = await api(p1, "GET", "/api/customers?limit=1");
    expect(first.body.customers).toHaveLength(1);
    const rest = await api(p1, "GET", `/api/customers?limit=1&cursor=${first.body.nextCursor}`);
    expect(rest.body.customers).toHaveLength(1);
    expect(rest.body.customers[0].id).not.toBe(first.body.customers[0].id);
    const events = await api(p1, "GET", `/api/events?customerId=${encodeURIComponent("c/d")}`);
    expect(events.body).toMatchObject({ events: [{ customerId: "c/d" }], nextCursor: null });
    expect(await api(p1, "GET", "/api/events?limit=x")).toMatchObject({
      status: 400,
      body: { error: { code: "validation_error" } },
    });
  });
});

// customers.getByEmail writes no log line for any of its answers (ADR 0032). The contract suite
// runs its matching on every executor, and the acceptance suite's parity run runs its refusals on both surfaces.
describe.each<Surface>(["rest", "mcp"])("customers.getByEmail over %s", (surface) => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs no line for any of its answers: found, unknown, or invalid", async () => {
    const { p1 } = await seedIsolationFixture();
    await callAction(surface, p1, "customers.upsert", { id: "ann", email: "q7-ann@example.test" });
    const logged = (["error", "warn", "log", "info", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    const answers = [
      await callAction(surface, p1, "customers.getByEmail", { email: "Q7-Ann@example.test" }),
      await callAction(surface, p1, "customers.getByEmail", { email: "q7-nobody@example.test" }),
      await callAction(surface, p1, "customers.getByEmail", { email: "q7-not-an-address" }),
    ];
    expect(answers.map((a) => a.body.id ?? a.body.error?.code)).toEqual([
      "ann",
      "not_found",
      "validation_error",
    ]);
    for (const spy of logged) expect(spy).not.toHaveBeenCalled();
  });
});

describe("customers.getByEmail over REST", () => {
  it("takes the email in the body: OpenAPI gives the operation no path or query parameter", async () => {
    const openApi = (await (await SELF.fetch("https://api.test/api/openapi.json")).json()) as {
      paths: Record<string, Record<string, Record<string, unknown>>>;
    };
    const operation = openApi.paths["/api/customers/by-email"]?.post;
    expect(operation).toMatchObject({
      operationId: "customers.getByEmail",
      requestBody: {
        content: { "application/json": { schema: { required: ["email"] } } },
      },
    });
    const parameters = (operation?.parameters ?? []) as Array<{ in: string }>;
    expect(parameters.filter((p) => p.in === "path" || p.in === "query")).toEqual([]);
  });
});
