// SPDX-License-Identifier: AGPL-3.0-only
import { actions, apiActions } from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { renderApiReference, renderLlmsTxt } from "../src/index";

// Every doc in docs/, by its path there.
const docs = new Set(
  Object.keys(
    import.meta.glob<string>("../../../docs/**/*.md", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
  ).map((path) => path.replace("../../../docs/", "")),
);

// The committed docs are generated from the registry; a stale copy fails here.
// `pnpm docs:generate` rewrites them.
describe("generated docs", () => {
  it("docs/api/reference.md matches the registry", async () => {
    await expect(renderApiReference(actions)).toMatchFileSnapshot("../../../docs/api/reference.md");
  });

  it("docs/llms.txt matches the registry", async () => {
    await expect(renderLlmsTxt(actions)).toMatchFileSnapshot("../../../docs/llms.txt");
  });

  // REST and MCP may each have a host of their own (ADR 0053), so the reference names
  // them by the placeholders the quickstart defines, not by paths on the app origin.
  it("names REST and MCP by their placeholders in the reference", () => {
    const reference = renderApiReference(actions);
    expect(reference).toContain("`<api-origin>/api/openapi.json`");
    expect(reference).toContain("Streamable HTTP at `<mcp-url>`");
  });

  it("shows an action's example as a REST request and an MCP call, and every example is valid input", () => {
    const reference = renderApiReference(actions);
    expect(reference).toContain(
      'Example:\n\n- REST: `GET /api/runs?workflowId=welcome&status=waiting`\n- MCP: `runs_list` with `{"workflowId":"welcome","status":"waiting"}`',
    );
    const examples = apiActions.filter((action) => action.example !== undefined);
    expect(examples.length).toBeGreaterThan(0);
    for (const action of examples) {
      expect(action.input.safeParse(action.example).success, action.name).toBe(true);
      // A GET example goes in a query string, so each value is a scalar.
      if (action.method === "GET") {
        for (const value of Object.values(action.example as Record<string, unknown>)) {
          expect(["string", "number", "boolean"], action.name).toContain(typeof value);
        }
      }
    }
  });

  // An assistant helping someone run their own installation finds every self-hosting guide
  // from llms.txt, and each link resolves in docs/, where llms.txt lives.
  it("links every self-hosting guide, and only docs that exist", () => {
    const llms = renderLlmsTxt(actions);
    const links = [...llms.matchAll(/\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g)].map(([, target]) => target!);
    for (const target of new Set(links)) {
      expect(docs.has(target), target).toBe(true);
    }
    const guides = [...docs].filter((path) => /^self-hosting[^/]*\.md$/.test(path));
    expect(guides.length).toBeGreaterThan(0);
    for (const guide of guides) expect(links).toContain(guide);
  });

  it("lists every api action and no endpoint action", () => {
    const llms = renderLlmsTxt(actions);
    for (const action of actions) {
      if (action.kind === "api") expect(llms).toContain(`[${action.name}]`);
      else expect(llms).not.toContain(action.name);
    }
  });
});
