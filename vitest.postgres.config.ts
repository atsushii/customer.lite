// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from "vitest/config";

// `pnpm test:postgres`: the tests that need a real Postgres (ADR 0079, decision 26): those named
// `*.postgres.test.ts`, and the auth adapter's whole suite (decision 22). Without a database the
// run fails, never skips.
if (!process.env.TEST_DATABASE_URL) {
  throw new Error(
    "TEST_DATABASE_URL is not set: pnpm test:postgres needs a real Postgres (see docker-compose.test.yml).",
  );
}

// The tests share one server and create cluster-wide roles: one file at a time. Each test creates
// roles and databases; CI's shared runners are slower than a laptop.
const shared = { environment: "node", fileParallelism: false, testTimeout: 30_000 } as const;

export default defineConfig({
  test: {
    fileParallelism: false,
    globalSetup: ["adapters/postgres/test/require-password-authentication.ts"],
    projects: [
      {
        test: {
          ...shared,
          name: "postgres-real",
          include: [
            "adapters/postgres/test/**/*.postgres.test.ts",
            "apps/node/test/**/*.postgres.test.ts",
          ],
        },
      },
      {
        test: {
          ...shared,
          name: "adapters-auth-better-auth-postgres",
          root: "adapters/auth-better-auth",
          include: ["test/**/*.test.ts"],
          // D1's own files, and the column check that compares two PGlite databases.
          exclude: ["test/d1/**", "test/postgres/auth-schema.test.ts"],
          setupFiles: ["./test/postgres/real-postgres-setup.ts"],
        },
      },
    ],
  },
});
