// SPDX-License-Identifier: AGPL-3.0-only
/// <reference types="node" />
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The dependency rules of `composition` (ADR 0079, decisions 1, 2, and 4), run by
// dependency-cruiser with the repository's own configuration over a small tree that copies the
// packages' paths: `composition` may import core, the surfaces, and the adapters that run on both
// targets, but no platform adapter, no `cloudflare:*`, and no `node:*`; the Workers root may
// import it, but not what moved into it: the surfaces, sign-in's adapter, the DNS check, and the
// email adapters, which the tracker and the provisioning runner are wired with (R5); and a root
// imports composition by its entry points only, not the wiring its consumers and scheduled tasks are
// built on.

const repository = join(dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const config = require(join(repository, ".dependency-cruiser.cjs")) as {
  forbidden: unknown[];
  options: Record<string, unknown>;
};

/** The files of the tree, by path, each as the imports it makes. */
const TREE: Record<string, string[]> = {
  "core/src/index.ts": [],
  "surfaces/http/src/index.ts": [],
  "surfaces/mcp/src/index.ts": [],
  "adapters/auth-better-auth/src/index.ts": [],
  "adapters/email-ses/src/index.ts": [],
  "adapters/email-fake/src/index.ts": [],
  "adapters/dns/src/index.ts": [],
  "adapters/cloudflare/src/index.ts": [],
  "adapters/postgres/src/index.ts": [],
  "adapters/node-http/src/index.ts": [],
  "adapters/smtp/src/index.ts": [],
  "adapters/sql/src/index.ts": [],
  "adapters/webcrypto/src/index.ts": [],
  "adapters/node-sqlite/src/index.ts": [],
  // Each import breaks a rule.
  "composition/src/platform.ts": [
    "cloudflare:workers",
    "node:fs",
    "../../adapters/cloudflare/src/index",
    "../../adapters/postgres/src/index",
    "pg",
  ],
  // What a target-neutral half of both roots may use.
  "composition/src/index.ts": [
    "./platform",
    "../../core/src/index",
    "../../surfaces/http/src/index",
    "../../adapters/email-ses/src/index",
    "../../adapters/email-fake/src/index",
    "../../adapters/dns/src/index",
  ],
  "composition/src/wiring.ts": [],
  "composition/src/settings.ts": [],
  "composition/src/tracker.ts": [],
  "apps/workers/src/index.ts": [
    "../../../composition/src/index",
    "../../../composition/src/settings",
    "../../../composition/src/tracker",
  ],
  // Breaks a rule: a root wiring a consumer or a task of its own from composition's wiring.
  "apps/workers/src/consumers.ts": ["../../../composition/src/wiring"],
  // Each import breaks a rule: the request side, the tracker, and the provisioning runner's
  // provider and DNS check are composition's (ADR 0079, decision 2).
  "apps/workers/src/worker.ts": [
    "../../../surfaces/http/src/index",
    "../../../surfaces/mcp/src/index",
    "../../../adapters/auth-better-auth/src/index",
    "../../../adapters/email-ses/src/index",
    "../../../adapters/email-fake/src/index",
    "../../../adapters/dns/src/index",
  ],
  // Breaks a rule: the tracker serves through composition, not the HTTP surface.
  "apps/workers/src/tracker.ts": ["../../../surfaces/http/src/index"],
  // What the Node root may use (ADR 0079, decision 2): node:* included.
  "apps/node/src/index.ts": [
    "node:fs",
    "../../../core/src/index",
    "../../../composition/src/index",
    "../../../composition/src/settings",
    "../../../adapters/postgres/src/index",
    "../../../adapters/node-http/src/index",
    "../../../adapters/smtp/src/index",
    "../../../adapters/sql/src/index",
    "../../../adapters/webcrypto/src/index",
  ],
  // Each import breaks a rule: no surface, no target-neutral adapter, no other platform's adapter.
  "apps/node/src/wiring.ts": [
    "../../../surfaces/http/src/index",
    "../../../surfaces/mcp/src/index",
    "../../../adapters/auth-better-auth/src/index",
    "../../../adapters/email-ses/src/index",
    "../../../adapters/email-fake/src/index",
    "../../../adapters/dns/src/index",
    "../../../adapters/cloudflare/src/index",
    "../../../adapters/node-sqlite/src/index",
    "../../../composition/src/wiring",
  ],
};

let root: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "composition-boundaries-")));
  for (const [path, imports] of Object.entries(TREE)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(
      join(root, path),
      imports.map((from, index) => `import * as m${index} from "${from}";\n`).join("") +
        `export const used = ${imports.length};\n`,
    );
  }
  // A platform's npm package, which only a root or a platform adapter may import.
  mkdirSync(join(root, "node_modules/pg"), { recursive: true });
  writeFileSync(join(root, "node_modules/pg/index.js"), "export {};\n");
  writeFileSync(
    join(root, "node_modules/pg/package.json"),
    JSON.stringify({ name: "pg", main: "index.js" }),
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
  const result = await cruise(["composition", "apps"], {
    ...config.options,
    baseDir: root,
    validate: true,
    ruleSet: { forbidden: config.forbidden },
  });
  // The tree is not a whole repository: its files are orphans and its packages have no exports.
  return result.output.summary.violations.filter(
    (violation) => !["no-orphans", "no-unresolvable"].includes(violation.rule.name),
  );
}

describe("the dependency rules of composition", () => {
  it("refuse cloudflare:*, node:*, a platform adapter, and an npm package in composition", async () => {
    const found = await violations();
    expect(
      found
        .filter((violation) => violation.from === "composition/src/platform.ts")
        .map((violation) => [violation.rule.name, violation.to])
        .sort(),
    ).toEqual(
      [
        ["cloudflare-modules-only-in-cloudflare-packages", "cloudflare:workers"],
        // dependency-cruiser names a Node built-in without its `node:` prefix.
        ["node-modules-only-in-node-packages", "fs"],
        ["layer-composition", "adapters/cloudflare/src/index.ts"],
        ["layer-composition", "adapters/postgres/src/index.ts"],
        ["composition-npm-allowlist", "node_modules/pg/index.js"],
      ].sort(),
    );
  }, 30_000);

  it("refuse the surfaces and the target-neutral adapters in the Workers root, its tracker included", async () => {
    const found = await violations();
    expect(
      found
        .filter((violation) => violation.from.startsWith("apps/workers/src/"))
        .filter((violation) => violation.from !== "apps/workers/src/consumers.ts")
        .map((violation) => [violation.from, violation.rule.name, violation.to])
        .sort(),
    ).toEqual(
      [
        ["apps/workers/src/worker.ts", "layer-workers", "surfaces/http/src/index.ts"],
        ["apps/workers/src/worker.ts", "layer-workers", "surfaces/mcp/src/index.ts"],
        ["apps/workers/src/worker.ts", "layer-workers", "adapters/auth-better-auth/src/index.ts"],
        ["apps/workers/src/worker.ts", "layer-workers", "adapters/email-ses/src/index.ts"],
        ["apps/workers/src/worker.ts", "layer-workers", "adapters/email-fake/src/index.ts"],
        ["apps/workers/src/worker.ts", "layer-workers", "adapters/dns/src/index.ts"],
        ["apps/workers/src/tracker.ts", "layer-workers", "surfaces/http/src/index.ts"],
      ].sort(),
    );
  }, 30_000);

  it("refuse a root importing composition past its entry points", async () => {
    const found = await violations();
    expect(
      found
        .filter((violation) => violation.from === "apps/workers/src/consumers.ts")
        .map((violation) => [violation.rule.name, violation.to]),
    ).toEqual([["roots-import-composition-entry-points", "composition/src/wiring.ts"]]);
  }, 30_000);

  it("refuse the surfaces, the target-neutral adapters, another platform's adapters, and composition's wiring in the Node root", async () => {
    const found = await violations();
    expect(
      found
        .filter((violation) => violation.from === "apps/node/src/wiring.ts")
        .map((violation) => [violation.rule.name, violation.to])
        .sort(),
    ).toEqual(
      [
        ["layer-node", "surfaces/http/src/index.ts"],
        ["layer-node", "surfaces/mcp/src/index.ts"],
        ["layer-node", "adapters/auth-better-auth/src/index.ts"],
        ["layer-node", "adapters/email-ses/src/index.ts"],
        ["layer-node", "adapters/email-fake/src/index.ts"],
        ["layer-node", "adapters/dns/src/index.ts"],
        ["layer-node", "adapters/cloudflare/src/index.ts"],
        ["layer-node", "adapters/node-sqlite/src/index.ts"],
        ["roots-import-composition-entry-points", "composition/src/wiring.ts"],
      ].sort(),
    );
  }, 30_000);

  it("let composition use core, the surfaces, and a target-neutral adapter, and each root use composition and its platform's adapters", async () => {
    const found = await violations();
    expect(
      found.filter(
        (violation) =>
          violation.from !== "composition/src/platform.ts" &&
          violation.from !== "apps/workers/src/worker.ts" &&
          violation.from !== "apps/workers/src/tracker.ts" &&
          violation.from !== "apps/workers/src/consumers.ts" &&
          violation.from !== "apps/node/src/wiring.ts",
      ),
    ).toEqual([]);
  }, 30_000);
});
