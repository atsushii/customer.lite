// SPDX-License-Identifier: AGPL-3.0-only
import { defineProject } from "vitest/config";

// The PGlite tier (ADR 0079, decision 26). Tests that need a real Postgres end in
// `.postgres.test.ts` and run through `pnpm test:postgres` instead.
export default defineProject({
  test: {
    name: "adapters-postgres",
    include: ["test/**/*.test.ts"],
    exclude: ["test/**/*.postgres.test.ts"],
    environment: "node",
    globalSetup: ["./test/pglite-template.ts"],
    // PGlite runs Postgres in WebAssembly on the test's own thread, so its cases are CPU-bound:
    // project-executor.contract's slowest take 3 to 3.5 s with other projects running beside
    // them, and more than 5 s while two other full checks share the machine. The same budget as
    // adapters/auth-better-auth's PGlite project. The hooks run every control or project
    // migration on PGlite, which timed out at 10 s under the same load.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
