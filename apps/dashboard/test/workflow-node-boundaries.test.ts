// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
/// <reference types="node" />
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The dependency rules of the workflow node types and the diagram's layers (ADR 0065), run by
// dependency-cruiser with the repository's own configuration over a small tree that copies the
// dashboard's paths: a node type that imports another node type, the registry, the canvas, a
// view or an npm package fails `pnpm depcruise`, as do a graph that imports more than the
// definition and the contract and a canvas that imports a node type; parts that keep to their
// layer pass.

const repository = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const require = createRequire(import.meta.url);
const config = require(join(repository, ".dependency-cruiser.cjs")) as {
  forbidden: unknown[];
  options: Record<string, unknown>;
};

const WORKFLOWS = "apps/dashboard/src/workflows";

/** The files of the tree, by path, each as the imports it makes. */
const TREE: Record<string, string[]> = {
  [`${WORKFLOWS}/definition.ts`]: [],
  [`${WORKFLOWS}/fields.tsx`]: [],
  [`${WORKFLOWS}/nodes/contract.ts`]: ["../definition"],
  [`${WORKFLOWS}/nodes/registry.tsx`]: ["./delay", "./condition", "./webhook"],
  // A view: the registry is its way to the node types; importing a node type breaks a rule.
  [`${WORKFLOWS}/chain.tsx`]: ["./nodes/registry", "./nodes/condition"],
  "apps/dashboard/src/ui/Button.tsx": [],
  [`${WORKFLOWS}/nodes/condition/index.tsx`]: [
    "../contract",
    "../../definition",
    "../../fields",
    "../../../ui/Button",
    "./words",
  ],
  [`${WORKFLOWS}/nodes/condition/words.ts`]: [],
  // Each import of this node type breaks a rule.
  [`${WORKFLOWS}/nodes/delay/index.tsx`]: [
    "../contract",
    "../condition",
    "../registry",
    "../../chain",
    "../../canvas/Canvas",
    "some-canvas-library",
  ],
  [`${WORKFLOWS}/nodes/webhook/index.tsx`]: ["../contract"],
  // A file beside the registry is no way around it: importing a node type breaks a rule.
  [`${WORKFLOWS}/nodes/helpers.ts`]: ["./condition"],
  // A building block below the node types: importing the registry breaks a rule.
  [`${WORKFLOWS}/InLive.tsx`]: ["./nodes/registry"],
  // The graph is pure: the definition and the contract only.
  [`${WORKFLOWS}/graph/graph.ts`]: ["../definition", "../nodes/contract"],
  // Each import but the first breaks a rule.
  [`${WORKFLOWS}/graph/layout.ts`]: ["./graph", "../nodes/registry", "some-canvas-library"],
  // The canvas draws the graph with nodes it is handed: each import but the first breaks a rule.
  [`${WORKFLOWS}/canvas/Canvas.tsx`]: ["../graph/graph", "../nodes/delay", "../definition"],
};

let root: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "workflow-node-boundaries-")));
  for (const [path, imports] of Object.entries(TREE)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(
      join(root, path),
      imports.map((from, index) => `import * as m${index} from "${from}";\n`).join("") +
        `export const used = ${imports.length};\n`,
    );
  }
  mkdirSync(join(root, "node_modules/some-canvas-library"), { recursive: true });
  writeFileSync(join(root, "node_modules/some-canvas-library/index.js"), "export {};\n");
  writeFileSync(
    join(root, "node_modules/some-canvas-library/package.json"),
    JSON.stringify({ name: "some-canvas-library", main: "index.js" }),
  );
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

interface Violation {
  from: string;
  to: string;
  rule: { name: string };
}

async function violations(): Promise<Violation[]> {
  const { cruise } = (await import("dependency-cruiser")) as {
    cruise: (
      files: string[],
      options: Record<string, unknown>,
    ) => Promise<{ output: { summary: { violations: Violation[] } } }>;
  };
  const result = await cruise(["apps"], {
    ...config.options,
    baseDir: root,
    validate: true,
    ruleSet: { forbidden: config.forbidden },
  });
  return result.output.summary.violations.filter((violation) =>
    violation.rule.name.startsWith("workflow-"),
  );
}

describe("the dependency rules of workflow node types", () => {
  it("refuse a node type that imports another node type, the registry, a view or a library", async () => {
    const found = await violations();
    const from = `${WORKFLOWS}/nodes/delay/index.tsx`;
    expect(
      found
        .filter((violation) => violation.from === from)
        .map((violation) => [violation.rule.name, violation.to])
        .sort(),
    ).toEqual(
      [
        ["workflow-node-self-contained", `${WORKFLOWS}/canvas/Canvas.tsx`],
        ["workflow-node-self-contained", `${WORKFLOWS}/chain.tsx`],
        ["workflow-node-self-contained", `${WORKFLOWS}/nodes/condition/index.tsx`],
        ["workflow-node-self-contained", `${WORKFLOWS}/nodes/registry.tsx`],
        ["workflow-node-self-contained", "node_modules/some-canvas-library/index.js"],
      ].sort(),
    );
  }, 30_000);

  it("refuse a building block below the node types that imports the registry", async () => {
    const found = await violations();
    expect(
      found
        .filter((violation) => violation.from === `${WORKFLOWS}/InLive.tsx`)
        .map((violation) => [violation.rule.name, violation.to]),
    ).toEqual([["workflow-node-contract-below-nodes", `${WORKFLOWS}/nodes/registry.tsx`]]);
  }, 30_000);

  it("refuse a file beside the registry that imports a node type", async () => {
    const found = await violations();
    expect(
      found
        .filter((violation) => violation.from === `${WORKFLOWS}/nodes/helpers.ts`)
        .map((violation) => [violation.rule.name, violation.to]),
    ).toEqual([["workflow-nodes-through-registry", `${WORKFLOWS}/nodes/condition/index.tsx`]]);
  }, 30_000);

  it("refuse a view that imports a node type instead of going through the registry", async () => {
    const found = await violations();
    expect(
      found
        .filter((violation) => violation.from === `${WORKFLOWS}/chain.tsx`)
        .map((violation) => [violation.rule.name, violation.to]),
    ).toEqual([["workflow-nodes-through-registry", `${WORKFLOWS}/nodes/condition/index.tsx`]]);
  }, 30_000);

  it("refuse a graph that imports more than the definition and the contract", async () => {
    const found = await violations();
    expect(
      found
        .filter((violation) => violation.from === `${WORKFLOWS}/graph/layout.ts`)
        .map((violation) => [violation.rule.name, violation.to])
        .sort(),
    ).toEqual(
      [
        ["workflow-graph-pure", `${WORKFLOWS}/nodes/registry.tsx`],
        ["workflow-graph-pure", "node_modules/some-canvas-library/index.js"],
      ].sort(),
    );
  }, 30_000);

  it("refuse a canvas that imports a node type or the definition", async () => {
    const found = await violations();
    expect(
      found
        .filter((violation) => violation.from === `${WORKFLOWS}/canvas/Canvas.tsx`)
        .map((violation) => [violation.rule.name, violation.to])
        .sort(),
    ).toEqual(
      [
        ["workflow-canvas-knows-no-nodes", `${WORKFLOWS}/definition.ts`],
        ["workflow-canvas-knows-no-nodes", `${WORKFLOWS}/nodes/delay/index.tsx`],
        ["workflow-nodes-through-registry", `${WORKFLOWS}/nodes/delay/index.tsx`],
      ].sort(),
    );
  }, 30_000);

  it("let each part use what its layer allows", async () => {
    const found = await violations();
    const broken = [
      `${WORKFLOWS}/nodes/delay/index.tsx`,
      `${WORKFLOWS}/InLive.tsx`,
      `${WORKFLOWS}/graph/layout.ts`,
      `${WORKFLOWS}/canvas/Canvas.tsx`,
      `${WORKFLOWS}/chain.tsx`,
      `${WORKFLOWS}/nodes/helpers.ts`,
    ];
    expect(found.filter((violation) => !broken.includes(violation.from))).toEqual([]);
  }, 30_000);
});
