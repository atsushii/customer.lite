// SPDX-License-Identifier: AGPL-3.0-only
import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "adapters-node-sqlite", include: ["test/**/*.test.ts"], environment: "node" },
});
