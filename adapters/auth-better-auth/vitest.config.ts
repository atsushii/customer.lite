// SPDX-License-Identifier: AGPL-3.0-only
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { fileURLToPath } from "node:url";
import { defineProject } from "vitest/config";

// The adapter runs here as it does in production: in workerd, on the control
// plane's D1 database, through adapters/cloudflare's Kysely dialect.
const migrations = await readD1Migrations(
  fileURLToPath(new URL("../cloudflare/migrations/control", import.meta.url)),
);

export default defineProject({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./test/wrangler.jsonc" },
      miniflare: { bindings: { TEST_MIGRATIONS: migrations } },
    }),
  ],
  test: {
    name: "adapters-auth-better-auth",
    include: ["test/**/*.test.ts"],
    exclude: ["test/postgres/**"],
    setupFiles: ["./test/d1/setup.ts"],
  },
});
