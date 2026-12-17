// SPDX-License-Identifier: AGPL-3.0-only
import {
  callerRequirements,
  errorBodyJsonSchema,
  SESSION_COOKIE_NAME,
  errorStatus,
  inputJsonSchema,
  isApiAction,
  mcpToolName,
  outputJsonSchema,
  type Action,
  type ApiAction,
} from "@customer-lite/core";

// The OpenAPI 3.1 document of the REST API, generated from the action registry
// (ADR 0019) with the same JSON Schemas the MCP tools publish. `endpoint`
// actions are HTTP-only machine endpoints and are not part of it.

export const OPENAPI_PATH = "/api/openapi.json";

type JsonObject = Record<string, unknown>;

/** `/api/customers/:id` → `/api/customers/{id}`. */
export function openApiPath(path: string): string {
  return path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

function pathParams(path: string): string[] {
  return [...path.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => m[1]!);
}

function operation(action: ApiAction): JsonObject {
  const input = inputJsonSchema(action);
  const properties = input.properties ?? {};
  const required = new Set(input.required ?? []);
  const inPath = pathParams(action.path);
  const rest = Object.keys(properties).filter((name) => !inPath.includes(name));

  const parameters: JsonObject[] = inPath.map((name) => ({
    name,
    in: "path",
    required: true,
    schema: properties[name],
  }));
  const requirements = callerRequirements(action);
  const { selection } = requirements;
  if (selection !== null) {
    const acted = `The ${selection.noun} a signed-in user acts on, ${selection.reach}.`;
    parameters.push({
      name: selection.header,
      in: "header",
      required: !selection.keysIgnoreIt,
      description: selection.keysIgnoreIt
        ? `${acted} Required with a session; a project API key ignores it.`
        : acted,
      schema: { type: "string" },
    });
  }
  let requestBody: JsonObject | undefined;
  if (action.method === "GET") {
    for (const name of rest) {
      parameters.push({
        name,
        in: "query",
        required: required.has(name),
        schema: properties[name],
      });
    }
  } else if (rest.length > 0) {
    const bodyRequired = rest.filter((name) => required.has(name));
    const schema: JsonObject = {
      ...input,
      properties: Object.fromEntries(rest.map((name) => [name, properties[name]])),
    };
    if (bodyRequired.length > 0) schema.required = bodyRequired;
    else delete schema.required;
    requestBody = {
      required: bodyRequired.length > 0,
      content: { "application/json": { schema } },
    };
  }

  const responses: JsonObject = {
    "200": {
      description: "Success",
      content: { "application/json": { schema: outputJsonSchema(action) } },
    },
  };
  const errorContent = { "application/json": { schema: { $ref: "#/components/schemas/Error" } } };
  // Codes that share a status share its response, which lists each of them in `x-error-codes`.
  for (const code of action.errors) {
    const status = String(errorStatus[code]);
    const codes = [
      ...((responses[status] as { "x-error-codes"?: string[] })?.["x-error-codes"] ?? []),
      code,
    ];
    responses[status] = {
      description: codes.join(" or "),
      "x-error-codes": codes,
      content: errorContent,
    };
  }
  responses.default = {
    description:
      "internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable " +
      "(503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. " +
      "A call that had already written when its store stayed busy answers internal_error.",
    content: errorContent,
  };

  return {
    operationId: action.name,
    summary: action.description,
    tags: [action.name.split(".")[0]],
    // REST is not an OAuth protected resource: a grant authenticates only on /mcp (ADR 0051).
    security: requirements.credentials.flatMap((credential) =>
      credential === "oauth_grant"
        ? []
        : [credential === "session" ? { session: [] } : { apiKey: [] }],
    ),
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(requestBody === undefined ? {} : { requestBody }),
    responses,
    "x-mcp-tool": mcpToolName(action),
  };
}

export function buildOpenApiDocument(actions: readonly Action[]): JsonObject {
  const paths: Record<string, JsonObject> = {};
  for (const action of actions.filter(isApiAction)) {
    const path = openApiPath(action.path);
    paths[path] = { ...paths[path], [action.method.toLowerCase()]: operation(action) };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Customer.lite API",
      version: "0.0.0",
      description:
        "Every operation is also an MCP tool at /mcp, named in x-mcp-tool, with the same input, validation, and errors.",
    },
    paths,
    components: {
      securitySchemes: {
        apiKey: { type: "http", scheme: "bearer", description: "A project API key (cl_sk_…)." },
        session: {
          type: "apiKey",
          in: "cookie",
          name: SESSION_COOKIE_NAME,
          description:
            "A signed-in user's session, from /api/auth/*. Writes must be same-origin with a JSON body.",
        },
      },
      schemas: { Error: errorBodyJsonSchema() },
    },
  };
}
