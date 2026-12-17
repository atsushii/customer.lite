// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const command = "vitest run --config vitest.postgres.config.ts";

// The real-Postgres tier fails, never skips, without a database (ADR 0079, decision 26):
// a contributor or CI job that forgets TEST_DATABASE_URL must not see a green run.
describe("pnpm test:postgres", () => {
  it("is the real-Postgres vitest config", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["test:postgres"]).toBe(command);
  });

  it("fails without TEST_DATABASE_URL", () => {
    const vitest = join(
      dirname(createRequire(import.meta.url).resolve("vitest/package.json")),
      "vitest.mjs",
    );
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.TEST_DATABASE_URL;
    delete env.VITEST;
    delete env.VITEST_WORKER_ID;
    delete env.VITEST_POOL_ID;
    delete env.NODE_ENV;
    const result = spawnSync(process.execPath, [vitest, ...command.split(" ").slice(1)], {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(result.status).not.toBe(0);
    expect(result.status).not.toBeNull();
    expect(`${result.stdout}${result.stderr}`).toContain("TEST_DATABASE_URL is not set");
  }, 70_000);
});
