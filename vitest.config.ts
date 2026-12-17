// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      "core",
      "composition",
      "adapters/email-fake",
      "adapters/email-ses",
      "adapters/dns",
      "adapters/node-http",
      "adapters/webcrypto",
      "adapters/node-sqlite",
      "adapters/postgres",
      "adapters/smtp",
      "adapters/cloudflare",
      "adapters/auth-better-auth",
      // The same suite on Postgres in Node (ADR 0079, decision 22).
      "adapters/auth-better-auth/vitest.pglite.config.ts",
      "surfaces/http",
      "surfaces/mcp",
      "surfaces/api-client",
      "apps/workers",
      "apps/node",
      "apps/dashboard",
      // Private (ADR 0002): absent from the public repository, where the glob matches nothing.
      "cloud/*/vitest.config.ts",
    ],
  },
});
