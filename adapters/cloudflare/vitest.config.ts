// SPDX-License-Identifier: AGPL-3.0-only
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { fileURLToPath } from "node:url";
import { defineProject } from "vitest/config";

const migrations = await readD1Migrations(
  fileURLToPath(new URL("./migrations/control", import.meta.url)),
);

export default defineProject({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./test/wrangler.jsonc" },
      miniflare: { bindings: { TEST_MIGRATIONS: migrations } },
    }),
  ],
  test: {
    name: "adapters-cloudflare",
    // workerd runs a file's cases one at a time against Durable Objects and D1. With one other
    // check beside this one the 99th percentile case takes 1.8 s and the slowest contract cases 3
    // to 4.3 s; with two other full checks on the machine they pass 5 s.
    testTimeout: 15_000,
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/apply-migrations.ts"],
  },
});
