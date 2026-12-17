// SPDX-License-Identifier: AGPL-3.0-only
import { actions, inputJsonSchema, type ActionDeps, type ApiAction } from "@customer-lite/core";
import { probeApiAction } from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";
import { buildOpenApiDocument, createHttpApp, OPENAPI_PATH } from "../src/index";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const doc = buildOpenApiDocument(actions) as any;
const action = (name: string) => actions.find((a) => a.name === name) as ApiAction;

describe("OpenAPI document", () => {
  it("splits a PUT action's input into path parameters and a JSON body", () => {
    const op = doc.paths["/api/customers/{id}"].put;
    const input = inputJsonSchema(action("customers.upsert"));
    expect(op.operationId).toBe("customers.upsert");
    expect(op["x-mcp-tool"]).toBe("customers_upsert");
    expect(op.parameters).toEqual([
      { name: "id", in: "path", required: true, schema: input.properties!.id },
      expect.objectContaining({ name: "Customer-Lite-Project", in: "header", required: false }),
    ]);
    const body = op.requestBody.content["application/json"].schema;
    expect(Object.keys(body.properties)).toEqual(["email", "attributes"]);
    expect(op.requestBody.required).toBe(false);
    // 404: a session's project header naming a project it is not a member of (ADR 0041).
    // 415: the CSRF refusal every write declares (ADR 0040).
    // 402: a key's or grant's organization in no paid period, where one is required (ADR 0076).
    expect(Object.keys(op.responses).sort()).toEqual([
      "200",
      "400",
      "401",
      "402",
      "403",
      "404",
      "415",
      "default",
    ]);
  });

  it("puts a GET action's input in the query string", () => {
    const op = doc.paths["/api/messages"].get;
    expect(op.parameters.map((p: { name: string; in: string }) => `${p.in}:${p.name}`)).toEqual([
      "header:Customer-Lite-Project",
      "query:customerId",
      "query:workflowId",
      "query:version",
      "query:stepId",
      "query:state",
      "query:reason",
      "query:engagement",
      "query:from",
      "query:to",
      "query:limit",
      "query:cursor",
    ]);
    expect(op.requestBody).toBeUndefined();
  });

  it("accepts a project action with a key or a session, and documents the session's project header", () => {
    const op = doc.paths["/api/customers/{id}"].get;
    expect(op.security).toEqual([{ apiKey: [] }, { session: [] }]);
    expect(op.parameters).toContainEqual({
      name: "Customer-Lite-Project",
      in: "header",
      required: false,
      description:
        "The project a signed-in user acts on, one of a workspace the user is a member of. " +
        "Required with a session; a project API key ignores it.",
      schema: { type: "string" },
    });
  });

  it("requires the workspace header of a session-only workspace action", () => {
    const op = doc.paths["/api/workspace"].get;
    expect(op.security).toEqual([{ session: [] }]);
    expect(op.parameters).toContainEqual(
      expect.objectContaining({ name: "Customer-Lite-Workspace", in: "header", required: true }),
    );
  });

  it("names every error code that shares a status in that status's response", () => {
    const op = doc.paths["/api/workflows/{id}/activate"].post;
    expect(op.responses["422"]["x-error-codes"]).toEqual(["sender_not_verified", "no_approvers"]);
    expect(op.responses["422"].description).toBe("sender_not_verified or no_approvers");
    expect(op.responses["502"]["x-error-codes"]).toEqual(["approval_delivery_failed"]);
  });

  it("leaves endpoint actions out", () => {
    expect(Object.keys(doc.paths)).not.toContain("/provider-events/{provider}");
  });
});

describe("served OpenAPI document", () => {
  it("is built once per action list, not once per app", async () => {
    const { action } = probeApiAction();
    let schemaReads = 0;
    const counted = {
      ...action,
      get input() {
        schemaReads += 1;
        return action.input;
      },
    };
    const actions = [counted];
    for (let i = 0; i < 2; i++) {
      // A composition root creates an app per request.
      const response = await createHttpApp({} as ActionDeps, { actions }).request(OPENAPI_PATH);
      expect(Object.keys((await response.json()).paths)).toEqual(["/api/probes"]);
    }
    // Building the schemas reads each action's input once; a second read means a second build.
    expect(schemaReads).toBe(1);
  });
});
