// SPDX-License-Identifier: AGPL-3.0-only
import { actions } from "@customer-lite/core";
import { buildOpenApiDocument } from "@customer-lite/surface-http";
import openapiTS, { astToString, type OpenAPI3 } from "openapi-typescript";
import { describe, expect, it } from "vitest";

// The committed client types and route table are generated from the OpenAPI
// document the Worker serves; a stale copy fails here. `pnpm docs:generate`
// rewrites it.

interface Operation {
  operationId?: string;
  parameters?: Array<{ name: string; in: string }>;
}

async function renderClientModule(document: OpenAPI3): Promise<string> {
  const types = astToString(await openapiTS(document));
  const routes = Object.entries(document.paths ?? {}).flatMap(([path, item]) =>
    // Path-item keys other than HTTP methods (`parameters`, `summary`) have no operationId.
    Object.entries(item as Record<string, Operation>).flatMap(([method, op]) => {
      if (op.operationId === undefined) return [];
      const query = (op.parameters ?? []).filter((p) => p.in === "query").map((p) => p.name);
      const route = `{ method: "${method.toUpperCase()}", path: ${JSON.stringify(path)}, query: ${JSON.stringify(query)} }`;
      return [`  ${JSON.stringify(op.operationId)}: ${route},`];
    }),
  );
  return [
    "// SPDX-License-Identifier: AGPL-3.0-only",
    "// Generated from the OpenAPI document by surfaces/api-client/test/generated.test.ts",
    "// (`pnpm docs:generate`). Do not edit.",
    "",
    types,
    "/** Each operation's HTTP method, path template, and query parameters, by operationId. */",
    "export const operationRoutes = {",
    ...routes,
    "} as const;",
    "",
  ].join("\n");
}

describe("generated client", () => {
  it("src/generated/openapi.ts matches the OpenAPI document", async () => {
    const document = buildOpenApiDocument(actions) as unknown as OpenAPI3;
    await expect(await renderClientModule(document)).toMatchFileSnapshot(
      "../src/generated/openapi.ts",
    );
  });
});
