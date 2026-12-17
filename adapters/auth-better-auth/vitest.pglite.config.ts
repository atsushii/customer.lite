// SPDX-License-Identifier: AGPL-3.0-only
import { defineProject } from "vitest/config";

// The adapter's suite on Postgres in Node (ADR 0079, decision 22; ADR 0040's Node and Postgres
// check), on PGlite. The same files as the workerd project's, but the D1-only ones; the real
// Postgres run is in the root's vitest.postgres.config.ts.
export default defineProject({
  test: {
    name: "adapters-auth-better-auth-pglite",
    include: ["test/**/*.test.ts"],
    exclude: ["test/d1/**", "test/**/*.postgres.test.ts"],
    globalSetup: ["./test/postgres/pglite-template.ts"],
    setupFiles: ["./test/postgres/pglite-setup.ts"],
    environment: "node",
    // PGlite runs Postgres in WebAssembly on the test's own thread: under the whole suite's load a
    // single case takes seconds.
    testTimeout: 30_000,
    // After every other project: its two dozen PGlite databases would otherwise compete with
    // adapters/postgres's own for the CPU, and their setup hooks time out under the load.
    sequence: { groupOrder: 1 },
  },
});
