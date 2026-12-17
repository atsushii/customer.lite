// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { apiActions, invokeApiAction, type ActionDeps, unrestrictedApiAccess } from "../src/index";
import { scopeForTest } from "../src/testing";

// A refused call's issues are what an AI assistant reads to correct itself, so each
// names the field and says what it takes, not only what zod expected.

const caller = {
  principal: "project_key",
  credential: "api_key",
  keyId: "key_test",
  scope: scopeForTest("wsp_1", "prj_1"),
  apiScopes: ["read", "write", "send"],
} as const;
// Validation refuses these calls before the handler touches any dependency.
const deps = { apiAccess: unrestrictedApiAccess, clock: { now: () => 0 } } as ActionDeps;

async function issuesOf(name: string, input: Record<string, unknown>) {
  const action = apiActions.find((a) => a.name === name);
  if (action === undefined) throw new Error(`no action ${name}`);
  try {
    await invokeApiAction(action, caller, deps, input);
  } catch (error) {
    expect(error).toMatchObject({ code: "validation_error", message: "invalid input" });
    return (error as { issues: { path: string; message: string }[] }).issues;
  }
  throw new Error(`${name} accepted ${JSON.stringify(input)}`);
}

const MS_HINT = /milliseconds since the Unix epoch.*Date\.now\(\)/;

describe("unknown fields", () => {
  it("refuses a customer field outside attributes, naming it and where it goes", async () => {
    expect(await issuesOf("customers.upsert", { id: "ada", firstName: "Ada" })).toEqual([
      {
        path: "firstName",
        message:
          "is not a field of customers.upsert: put the customer's data in attributes, such as attributes.firstName",
      },
    ]);
  });

  it("refuses an event field outside properties, one issue per field", async () => {
    const issues = await issuesOf("events.track", {
      customerId: "ada",
      name: "signup",
      timestamp: 1,
      email: "ada@example.com",
    });
    expect(issues).toEqual([
      { path: "timestamp", message: expect.stringMatching(/properties/) },
      { path: "email", message: expect.stringMatching(/properties/) },
    ]);
  });

  it("names the field an unknown field misspells", async () => {
    expect(
      await issuesOf("events.track", { customerId: "ada", name: "x", idempotency_key: "k" }),
    ).toEqual([
      {
        path: "idempotency_key",
        message: "is not a field of events.track; did you mean idempotencyKey?",
      },
    ]);
    expect(await issuesOf("customers.upsert", { id: "ada", Email: "ada@example.com" })).toEqual([
      { path: "Email", message: "is not a field of customers.upsert; did you mean email?" },
    ]);
  });

  it("says a customer is unsubscribed with customers.unsubscribe, and read fields are left out", async () => {
    expect(
      await issuesOf("customers.upsert", { id: "ada", unsubscribed: true, createdAt: 1 }),
    ).toEqual([
      {
        path: "unsubscribed",
        message:
          "is not a field of customers.upsert: unsubscribe a customer with customers.unsubscribe",
      },
      {
        path: "createdAt",
        message: "is not a field of customers.upsert: it is set by Customer.lite; leave it out",
      },
    ]);
    expect(await issuesOf("events.track", { customerId: "ada", name: "x", receivedAt: 1 })).toEqual(
      [
        {
          path: "receivedAt",
          message: "is not a field of events.track: it is set by Customer.lite; leave it out",
        },
      ],
    );
  });

  it("matches read and unsubscribe fields however they are spelled, and only the view's own", async () => {
    expect(
      await issuesOf("customers.upsert", {
        id: "ada",
        unsubscribed_at: 1,
        created_at: 1,
        constructor: 1,
      }),
    ).toEqual([
      {
        path: "unsubscribed_at",
        message:
          "is not a field of customers.upsert: unsubscribe a customer with customers.unsubscribe",
      },
      {
        path: "created_at",
        message: "is not a field of customers.upsert: it is set by Customer.lite; leave it out",
      },
      {
        path: "constructor",
        message:
          "is not a field of customers.upsert: put the customer's data in attributes, such as attributes.firstName",
      },
    ]);
  });

  it("names an unknown field of any strict input", async () => {
    const issues = await issuesOf("workflows.upsert", {
      id: "welcome",
      name: "Welcome",
      definition: {
        trigger: { type: "event", event: "signup" },
        steps: [{ id: "end", type: "exit" }],
      },
      status: "active",
    });
    expect(issues).toEqual([{ path: "status", message: "is not a field of workflows.upsert" }]);
  });

  it("names an unknown field of a nested strict object without blaming the action", async () => {
    const issues = await issuesOf("workflows.upsert", {
      id: "welcome",
      name: "Welcome",
      definition: {
        trigger: { type: "event", event: "signup" },
        steps: [
          {
            id: "hello",
            type: "send_email",
            from: "team@example.com",
            subject: "Hello",
            body: "Hello",
            tracking: { opens: false, links: false },
          },
        ],
      },
    });
    expect(issues).toEqual([
      { path: "definition.steps.0.tracking.links", message: "is not a field of this object" },
    ]);
  });
});

describe("attribute and property values", () => {
  it("says a value is a string, number, boolean, or null, not an object or array", async () => {
    for (const [name, input, path] of [
      [
        "customers.upsert",
        { id: "ada", attributes: { profile: { age: 3 } } },
        "attributes.profile",
      ],
      [
        "events.track",
        { customerId: "ada", name: "x", properties: { tags: ["a"] } },
        "properties.tags",
      ],
    ] as const) {
      expect(await issuesOf(name, input)).toEqual([
        { path, message: "must be a string, a number, a boolean, or null, not an object or array" },
      ]);
    }
  });

  it("still says a string value is too long", async () => {
    const issues = await issuesOf("customers.upsert", {
      id: "ada",
      attributes: { bio: "x".repeat(10_001) },
    });
    expect(issues).toEqual([{ path: "attributes.bio", message: expect.stringMatching(/10000/) }]);
  });
});

describe("report period bounds", () => {
  it("says a bound is milliseconds since the Unix epoch, for a date string or a missing bound", async () => {
    expect(await issuesOf("metrics.get", { from: "2026-11-01", to: "2026-11-24" })).toEqual([
      { path: "from", message: expect.stringMatching(MS_HINT) },
      { path: "to", message: expect.stringMatching(MS_HINT) },
    ]);
    expect(await issuesOf("metrics.workflow", { id: "welcome" })).toEqual([
      {
        path: "from",
        message: expect.stringMatching(/must be given as milliseconds/),
      },
      { path: "to", message: expect.stringMatching(/must be given as milliseconds/) },
    ]);
    expect(
      await issuesOf("messages.list", { from: "2026-11-01T00:00:00Z", to: 1_790_000_000_000 }),
    ).toEqual([{ path: "from", message: expect.stringMatching(MS_HINT) }]);
  });

  it("refuses a bound that looks like seconds since the Unix epoch", async () => {
    const from = 1_790_000_000;
    expect(await issuesOf("metrics.get", { from, to: from + 86_400 })).toEqual([
      { path: "from", message: expect.stringMatching(/seconds.*multiply by 1000/) },
      { path: "to", message: expect.stringMatching(/seconds.*multiply by 1000/) },
    ]);
  });
});

describe("the seconds range", () => {
  it("refuses bounds from 1e9 up to 1e11 only", async () => {
    const ms = 1_790_000_000_000;
    for (const from of [1_000_000_000, 99_999_999_999]) {
      expect(await issuesOf("metrics.get", { from, to: ms }), String(from)).toEqual([
        { path: "from", message: expect.stringMatching(/looks like seconds/) },
      ]);
    }
    for (const to of [999_999_999, 100_000_000_000]) {
      // Accepted bounds: only the period refinement (to after from) is refused.
      expect(await issuesOf("metrics.get", { from: ms, to }), String(to)).toEqual([
        { path: "to", message: "must be after from" },
      ]);
    }
  });
});

describe("bounds out of range", () => {
  it("say what a bound is, for a negative or fractional value", async () => {
    for (const from of [-1, 1_790_000_000_000.5]) {
      expect(await issuesOf("metrics.get", { from, to: 1_800_000_000_000 }), String(from)).toEqual([
        { path: "from", message: expect.stringMatching(MS_HINT) },
      ]);
    }
  });
});

describe("seconds with a fraction", () => {
  it("gets the seconds hint, as time.time() gives them", async () => {
    expect(await issuesOf("metrics.get", { from: 1_500_000_000.5, to: 1_790_000_000_000 })).toEqual(
      [{ path: "from", message: expect.stringMatching(/looks like seconds/) }],
    );
  });
});

describe("numbers given as text", () => {
  it("says a limit or version is a whole number", async () => {
    for (const limit of ["ten", 0, 101, 1.5]) {
      expect(await issuesOf("customers.list", { limit }), String(limit)).toEqual([
        { path: "limit", message: "must be a whole number from 1 to 100" },
      ]);
    }
    for (const version of ["latest", 0, 1.5]) {
      expect(await issuesOf("workflows.getVersion", { id: "welcome", version })).toEqual([
        { path: "version", message: "must be a version number: a whole number from 1" },
      ]);
    }
  });
});

describe("workflow IDs", () => {
  it("says what a workflow ID is made of", async () => {
    const issues = await issuesOf("workflows.upsert", {
      id: "Welcome Flow",
      name: "Welcome",
      definition: {
        trigger: { type: "event", event: "signup" },
        steps: [{ id: "end", type: "exit" }],
      },
    });
    expect(issues).toEqual([
      {
        path: "id",
        message:
          "must be 1 to 64 lowercase letters, digits, '_' or '-', starting with a letter or digit",
      },
    ]);
  });
});
