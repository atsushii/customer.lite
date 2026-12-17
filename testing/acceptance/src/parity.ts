// SPDX-License-Identifier: AGPL-3.0-only
import {
  actions,
  apiActions,
  errorBodySchema,
  errorStatus,
  mcpToolName,
  type ErrorCode,
} from "@customer-lite/core";
import { describe, expect } from "vitest";
import { checkRegistrar, type ExpectedFailures } from "./expected-failures";
import { acceptanceFixture, type TestProject } from "./fixture";
import type { AcceptanceHarness } from "./harness";

interface SurfaceEntry {
  name: string;
  input: { type: unknown; properties: Record<string, unknown>; required: string[] };
  output: unknown;
  errors: string[];
}

const codesOfStatus = Map.groupBy(Object.keys(errorStatus) as ErrorCode[], (code) =>
  String(errorStatus[code]),
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** REST operations as OpenAPI describes them, with each operation's input reassembled from its parts. */
function restEntries(doc: Json): Map<string, SurfaceEntry & { method: string; path: string }> {
  const entries = new Map<string, SurfaceEntry & { method: string; path: string }>();
  for (const [path, item] of Object.entries<Json>(doc.paths)) {
    for (const [method, op] of Object.entries<Json>(item)) {
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      // A header parameter selects the tenant of a session (ADR 0041); it is not input.
      for (const p of (op.parameters ?? []).filter((p: Json) => p.in !== "header")) {
        properties[p.name] = p.schema;
        if (p.required) required.push(p.name);
      }
      const body = op.requestBody?.content["application/json"].schema;
      Object.assign(properties, body?.properties);
      required.push(...(body?.required ?? []));
      entries.set(op.operationId, {
        name: op.operationId,
        method: method.toUpperCase(),
        path,
        input: { type: "object", properties, required: required.sort() },
        output: op.responses["200"].content["application/json"].schema,
        // `default` is the internal_error response every operation has; MCP reports it as -32603.
        errors: Object.entries<Json>(op.responses)
          .filter(([status]) => status !== "200" && status !== "default")
          .flatMap(([status, response]) =>
            (response["x-error-codes"] as string[]).map((code) =>
              codesOfStatus.get(status)?.includes(code as ErrorCode)
                ? code
                : `unknown code ${code} at status ${status}`,
            ),
          )
          .sort(),
      });
    }
  }
  return entries;
}

function mcpEntries(tools: Json[]): Map<string, SurfaceEntry & { tool: string }> {
  return new Map(
    tools.map((tool) => [
      tool._meta["customer-lite/action"],
      {
        name: tool._meta["customer-lite/action"],
        tool: tool.name,
        input: {
          type: tool.inputSchema.type,
          properties: tool.inputSchema.properties ?? {},
          required: [...(tool.inputSchema.required ?? [])].sort(),
        },
        output: tool.outputSchema,
        errors: [...tool._meta["customer-lite/errors"]].sort(),
      },
    ]),
  );
}

/** The check's title, by which a root lists it as expected to fail. */
export const CHECK = "REST and MCP parity";

/**
 * REST/MCP parity (ADR 0005, ADR 0019), checked on what the root serves: the OpenAPI
 * document and the routes behind it, and the MCP tool list. Fails when an action is on
 * one surface and not the other, or when their names, input or output schemas, declared
 * errors, or error bodies differ.
 */
export function describeParity(
  harness: AcceptanceHarness,
  expected: ExpectedFailures | null = null,
): void {
  const { beforeAll, it, end } = checkRegistrar(CHECK, expected);
  const { callAction, mcp, seedIsolationFixture } = acceptanceFixture(harness);

  let p1: TestProject;
  let openApi: Json;
  let rest: ReturnType<typeof restEntries>;
  let tools: ReturnType<typeof mcpEntries>;

  describe(CHECK, () => {
    beforeAll(async () => {
      ({ p1 } = await seedIsolationFixture());
      openApi = await (
        await harness.fetch(new Request("https://api.test/api/openapi.json"))
      ).json();
      rest = restEntries(openApi);
      tools = mcpEntries((await mcp(p1, "tools/list")).body.result.tools);
    });

    it("describes every api action, and nothing else, in OpenAPI", () => {
      expect([...rest.keys()].sort()).toEqual(apiActions.map((a) => a.name).sort());
    });

    it("serves every OpenAPI operation as a route", async () => {
      for (const op of rest.values()) {
        // Without a key a mounted route answers 401; an unknown route answers 404.
        const path = op.path.replace(/\{[^}]+\}/g, "x");
        const response = await harness.fetch(
          new Request(`https://api.test${path}`, { method: op.method }),
        );
        expect({ op: op.name, status: response.status }).toEqual({ op: op.name, status: 401 });
      }
    });

    it("offers every REST action as an MCP tool, and no other tool", () => {
      expect([...tools.keys()].sort()).toEqual([...rest.keys()].sort());
    });

    it("names each tool after its action", () => {
      for (const [name, entry] of tools) expect(entry.tool).toBe(mcpToolName({ name }));
    });

    it("gives each action the same input schema, output schema, and errors on both surfaces", () => {
      const contract = ({ name, input, output, errors }: SurfaceEntry) => ({
        name,
        input,
        output,
        errors,
      });
      for (const [name, viaMcp] of tools) {
        const viaRest = rest.get(name);
        expect(viaRest, name).toBeDefined();
        expect(contract(viaMcp)).toEqual(contract(viaRest!));
      }
    });

    it("returns the same error body on both surfaces, with only the documented fields", async () => {
      const refusals: Array<[string, Record<string, unknown>, ErrorCode]> = [
        ["events.track", { customerId: "parity" }, "validation_error"],
        ["customers.get", { id: "nobody" }, "not_found"],
        ["customers.getByEmail", { email: "nobody@example.test" }, "not_found"],
        ["customers.getByEmail", { email: "not an email" }, "validation_error"],
      ];
      for (const [name, input, code] of refusals) {
        const viaRest = await callAction("rest", p1, name, input);
        const viaMcp = await callAction("mcp", p1, name, input);
        expect({ name, ok: viaRest.ok, code: viaRest.body.error?.code }).toEqual({
          name,
          ok: false,
          code,
        });
        expect(viaMcp, name).toEqual(viaRest);
        // Parsing drops undeclared fields, so equality means the body has no others.
        expect(errorBodySchema.parse(viaRest.body), name).toEqual(viaRest.body);
      }
      expect(openApi.components.schemas.Error.properties.error.properties.code.enum).toContain(
        "internal_error",
      );
      for (const item of Object.values<Json>(openApi.paths)) {
        for (const op of Object.values<Json>(item)) {
          expect(op.responses.default, op.operationId).toMatchObject({
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          });
        }
      }
    });

    it("keeps endpoint actions off MCP and OpenAPI, and off user authentication", () => {
      for (const action of actions.filter((a) => a.kind === "endpoint")) {
        expect([
          "provider_signature",
          "payment_signature",
          "approval_link",
          "unsubscribe_link",
        ]).toContain(action.auth);
        expect(tools.has(action.name)).toBe(false);
        expect(rest.has(action.name)).toBe(false);
      }
    });
    end();
  });
}
