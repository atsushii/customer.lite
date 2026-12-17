// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import type { ApiAction } from "./define";
import { errorBodySchema } from "./error-body";

/** A JSON Schema (draft 2020-12) of an object, as REST (OpenAPI) and MCP publish it. */
export interface ObjectJsonSchema {
  type: "object";
  properties?: Record<string, Record<string, unknown>>;
  required?: string[];
  [keyword: string]: unknown;
}

/**
 * Removes every `additionalProperties: false`. MCP clients cache the tool list
 * and validate `structuredContent` against the output schema, so a closed
 * schema would turn each new response field into a breaking change for them.
 * Parsing with the zod schema still drops undeclared fields at runtime.
 */
function openObjects(json: unknown): unknown {
  if (Array.isArray(json)) return json.map(openObjects);
  if (typeof json !== "object" || json === null) return json;
  return Object.fromEntries(
    Object.entries(json)
      .filter(([keyword, value]) => !(keyword === "additionalProperties" && value === false))
      .map(([keyword, value]) => [keyword, openObjects(value)]),
  );
}

function toObjectJsonSchema(schema: z.ZodType, io: "input" | "output"): ObjectJsonSchema {
  // The `$schema` keyword is dropped so the result can be embedded in other documents.
  const { $schema: _dialect, ...json } = z.toJSONSchema(schema, { io, target: "draft-2020-12" });
  if (json.type !== "object") throw new Error("action input and output schemas must be objects");
  return (io === "output" ? openObjects(json) : json) as ObjectJsonSchema;
}

/**
 * The JSON Schema of what an action accepts. Every surface publishes this one
 * conversion, so REST and MCP describe the same input (ADR 0005).
 */
export function inputJsonSchema(action: ApiAction): ObjectJsonSchema {
  return toObjectJsonSchema(action.input, "input");
}

/** The JSON Schema of what an action returns on success; open, so new fields can be added. */
export function outputJsonSchema(action: ApiAction): ObjectJsonSchema {
  return toObjectJsonSchema(action.output, "output");
}

/** The JSON Schema of the error body every surface returns; open, like output schemas. */
export function errorBodyJsonSchema(): ObjectJsonSchema {
  return toObjectJsonSchema(errorBodySchema, "output");
}
