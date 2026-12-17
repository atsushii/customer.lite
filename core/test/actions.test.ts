// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ActionError,
  actions,
  apiActions,
  inputJsonSchema,
  invokeApiAction,
  mcpToolName,
  outputJsonSchema,
  callerRecipients,
  responseApprovalDelivery,
  workflowDefinitionSchema,
  workflowStepSchema,
  type ActionDeps,
  type ApiAction,
  type ApiScope,
  unrestrictedApiAccess,
} from "../src/index";
import {
  probeApiAction,
  scopeForTest,
  workflowGraphExample,
  workflowStepExamples,
} from "../src/testing";

const scope = scopeForTest("wsp_1", "prj_1");
// The dispatch refusals happen before the handler touches any dependency.
const deps = { apiAccess: unrestrictedApiAccess, clock: { now: () => 0 } } as ActionDeps;

function probe(required: ApiScope, result: unknown = { ok: true }) {
  return probeApiAction({ scope: required, result: () => result });
}

describe("invokeApiAction", () => {
  it("refuses a caller whose key lacks the action's scope, before running it", async () => {
    const { action, calls } = probe("write");
    const call = invokeApiAction(
      action,
      {
        principal: "project_key",
        credential: "api_key",
        keyId: "key_test",
        scope,
        apiScopes: ["read"],
      },
      deps,
      { n: 1 },
    );
    await expect(call).rejects.toThrow(ActionError);
    await expect(call).rejects.toMatchObject({ code: "forbidden" });
    expect(calls).toEqual([]);
  });

  it("runs the action for a caller granted its scope, with validated input", async () => {
    const { action, calls } = probe("write");
    await invokeApiAction(
      action,
      {
        principal: "project_key",
        credential: "api_key",
        keyId: "key_test",
        scope,
        apiScopes: ["read", "write"],
      },
      deps,
      { n: 1 },
    );
    expect(calls).toEqual([{ n: 1 }]);
    await expect(
      invokeApiAction(
        action,
        {
          principal: "project_key",
          credential: "api_key",
          keyId: "key_test",
          scope,
          apiScopes: ["write"],
        },
        deps,
        {
          n: "x",
        },
      ),
    ).rejects.toMatchObject({ code: "validation_error", issues: [{ path: "n" }] });
  });
});

describe("invokeApiAction output", () => {
  const caller = {
    principal: "project_key" as const,
    credential: "api_key" as const,
    keyId: "key_test",
    scope,
    apiScopes: ["write"] as const,
  };

  it("returns only the fields the output schema declares", async () => {
    const { action } = probe("write", { ok: true, internal: "not for callers" });
    await expect(invokeApiAction(action, caller, deps, { n: 1 })).resolves.toEqual({ ok: true });
  });

  it("refuses to return a result that does not match the output schema", async () => {
    const { action } = probe("write", { ok: "secret-value" });
    const call = invokeApiAction(action, caller, deps, { n: 1 });
    await expect(call).rejects.not.toBeInstanceOf(ActionError);
    await expect(call).rejects.toThrow(
      "probes.run returned output that does not match its schema at ok",
    );
    await expect(call).rejects.not.toThrow("secret-value");
  });
});

/** The JSON paths of every `additionalProperties: false` in a JSON Schema. */
function closedObjects(json: unknown, path = "$"): string[] {
  if (typeof json !== "object" || json === null) return [];
  return Object.entries(json).flatMap(([key, value]) => [
    ...(key === "additionalProperties" && value === false ? [path] : []),
    ...closedObjects(value, `${path}.${key}`),
  ]);
}

describe("outputJsonSchema", () => {
  it("allows new fields in nested objects too", () => {
    const { action } = probe("write");
    const nested = { ...action, output: z.object({ outer: z.object({ inner: z.string() }) }) };
    expect(closedObjects(outputJsonSchema(nested))).toEqual([]);
  });
});

// Fitness checks on the registry REST, MCP, and OpenAPI are generated from (ADR 0019).
describe("action registry", () => {
  it("has unique names", () => {
    const names = actions.map((a) => a.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("names actions resource.verb in camelCase, so MCP tool names map one-to-one", () => {
    for (const action of actions) expect(action.name).toMatch(/^[a-z][A-Za-z]*\.[a-z][A-Za-z]*$/);
    expect(mcpToolName({ name: "customers.upsert" })).toBe("customers_upsert");
  });

  it.each(apiActions.map((a) => [a.name, a] as const))(
    "%s has object input and output JSON Schemas",
    (_name, action) => {
      expect(inputJsonSchema(action)).toMatchObject({ type: "object" });
      expect(outputJsonSchema(action)).toMatchObject({ type: "object" });
    },
  );

  it.each(apiActions.map((a) => [a.name, a] as const))(
    "%s publishes an output schema that allows new fields, at every level",
    (_name, action) => {
      expect(closedObjects(outputJsonSchema(action))).toEqual([]);
    },
  );

  it("has unique routes", () => {
    const routes = actions.map((a) => `${a.method} ${a.path}`);
    expect(new Set(routes).size).toBe(routes.length);
  });

  // A GET action's fields travel in the query string as text. Only strings and
  // coerced numbers survive that: `z.coerce.boolean()` reads "false" as true, and
  // objects and arrays have no query form. Such fields need a POST action instead.
  it("gives GET actions only string and number fields", () => {
    const refused = apiActions
      .filter((a) => a.method === "GET")
      .flatMap((a) =>
        Object.entries(inputJsonSchema(a).properties ?? {}).flatMap(([field, schema]) => {
          const { type } = schema as { type?: unknown };
          return ["string", "number", "integer"].includes(type as string)
            ? []
            : [`${a.name}.${field}: ${JSON.stringify(type ?? schema)}`];
        }),
      );
    expect(refused).toEqual([]);
  });

  it.each(apiActions.map((a) => [a.name, a] as const))(
    "%s declares the errors the dispatch path can return",
    (_name, action) => {
      expect(action.errors).toEqual(expect.arrayContaining(["unauthorized", "forbidden"]));
      const takesInput =
        action.input instanceof z.ZodObject && Object.keys(action.input.shape).length > 0;
      if (takesInput) expect(action.errors).toContain("validation_error");
    },
  );
});

describe("workflow reads", () => {
  it("return an example of every step type the input accepts, unchanged", async () => {
    const examples = Object.values(workflowStepExamples);
    // The examples' type already requires every step type; this also fails if the union and the type diverge at runtime.
    expect(examples.map((step) => step.type).sort()).toEqual(
      workflowStepSchema.options.map((s) => s.shape.type.value).sort(),
    );
    const input = {
      id: "every-step",
      name: "Every step",
      definition: workflowGraphExample,
    };
    // The executor stores what it is given; the view must read all of it back.
    const saveDeps = {
      apiAccess: unrestrictedApiAccess,
      clock: { now: () => 0 },
      executor: {
        execute: async (_scope: unknown, _command: string, saved: typeof input) => ({
          status: "saved",
          workflow: {
            id: saved.id,
            name: saved.name,
            status: "draft",
            latestVersion: 1,
            liveVersion: null,
            activationEpoch: 0,
            reentryPolicy: "no-while-active",
            tracking: { opens: true, clicks: true },
            paused: null,
            definition: saved.definition,
            createdAt: 1,
            updatedAt: 1,
          },
          warnings: [],
        }),
      },
    } as unknown as ActionDeps;
    const upsert = actions.find((a) => a.name === "workflows.upsert") as ApiAction;
    const view = await invokeApiAction(
      upsert,
      {
        principal: "project_key",
        credential: "api_key",
        keyId: "key_test",
        scope,
        apiScopes: ["write"],
      },
      saveDeps,
      input,
    );
    expect(view).toMatchObject({ id: "every-step" });
    expect((view as { definition: unknown }).definition).toEqual(input.definition);
  });

  it("return a saved definition that today's input validation would refuse", async () => {
    // Saved under looser rules: every field breaks a current limit or refinement.
    const definition = {
      trigger: { type: "event", event: `${"e".repeat(500)}\n` },
      steps: [
        { id: "Wait", type: "delay", seconds: 0.5 },
        { id: "Wait", type: "condition", attribute: "plan", operator: "equals" },
        { id: "mail", type: "send_email", from: "not an email", subject: "", body: "" },
      ],
    };
    expect(workflowDefinitionSchema.safeParse(definition).success).toBe(false);
    const workflow = {
      id: "old",
      name: "Old\nname",
      status: "active",
      latestVersion: 1,
      liveVersion: 1,
      activationEpoch: 1,
      reentryPolicy: "no-while-active",
      tracking: { opens: true, clicks: true },
      paused: null,
      definition,
      createdAt: 1,
      updatedAt: 1,
    };
    const readDeps = {
      apiAccess: unrestrictedApiAccess,
      clock: { now: () => 0 },
      executor: {
        // Already live, so the activation starts no sends and runs at once (ADR 0050).
        execute: async (_scope: unknown, command: string) =>
          command === "sendConfirmationAvailable"
            ? true
            : command === "previewWorkflowActivation"
              ? null
              : { status: "live", workflow },
      },
      controlStore: { sendApprovalRequired: async () => true },
      sendConfirmation: { ttlMs: 1, issuedPerHour: 1 },
      ids: { next: () => "id_1", secret: () => "s".repeat(43) },
      sendApproval: {
        recipients: callerRecipients,
        delivery: responseApprovalDelivery("https://app.test"),
        dailyLinkCap: 1,
      },
    } as unknown as ActionDeps;
    const activate = actions.find((a) => a.name === "workflows.activate") as ApiAction;
    await expect(
      invokeApiAction(
        activate,
        {
          principal: "project_key",
          credential: "api_key",
          keyId: "key_test",
          scope,
          apiScopes: ["admin"],
        },
        readDeps,
        { id: "old" },
      ),
    ).resolves.toMatchObject({ status: "done", result: { id: "old", definition } });
  });
});
