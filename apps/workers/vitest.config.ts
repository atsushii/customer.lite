// SPDX-License-Identifier: AGPL-3.0-only
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { defineProject } from "vitest/config";

const migrations = await readD1Migrations(
  fileURLToPath(new URL("../../adapters/cloudflare/migrations/control", import.meta.url)),
);

/** A wrangler configuration's cron triggers and compatibility flags, which the workerd tests cannot read from disk. */
function runtimeOf(path: string): { crons: string[]; flags: string[] } {
  const file = fileURLToPath(new URL(path, import.meta.url));
  const parsed = ts.parseConfigFileTextToJson(file, readFileSync(file, "utf8"));
  if (parsed.error) throw new Error(`cannot parse ${file}`);
  const config = parsed.config as {
    triggers?: { crons?: string[] };
    compatibility_flags?: string[];
  };
  return { crons: config.triggers?.crons ?? [], flags: config.compatibility_flags ?? [] };
}

export default defineProject({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./test/wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          // The development seed, so a test runs the development setup's steps.
          DEV_SEED_SQL: readFileSync(new URL("./dev/seed.sql", import.meta.url), "utf8"),
          WRANGLER_RUNTIME: {
            api: runtimeOf("./wrangler.jsonc"),
            test: runtimeOf("./test/wrangler.jsonc"),
          },
        },
      },
    }),
  ],
  test: {
    name: "apps-workers",
    // workerd runs a file's cases one at a time against Durable Objects and D1. With one other
    // check beside this one the 99th percentile case takes 1.8 s and the slowest contract cases 3
    // to 4.3 s; with two other full checks on the machine they pass 5 s.
    testTimeout: 15_000,
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/apply-migrations.ts", "./test/reset-env-overrides.ts"],
  },
});
