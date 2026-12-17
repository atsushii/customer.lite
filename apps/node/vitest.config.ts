// SPDX-License-Identifier: AGPL-3.0-only
import { defineProject } from "vitest/config";

// The Node root's tests without a database. Those that need a real Postgres end in
// `.postgres.test.ts` and run through `pnpm test:postgres`; the image's smoke scenario ends in
// `.smoke.test.ts` and runs through `pnpm test:smoke` (ADR 0079, decision 26).
export default defineProject({
  test: {
    name: "apps-node",
    include: ["test/**/*.test.ts"],
    exclude: ["test/**/*.postgres.test.ts", "test/**/*.smoke.test.ts"],
    environment: "node",
  },
});
