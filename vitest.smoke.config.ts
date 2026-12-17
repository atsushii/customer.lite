// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from "vitest/config";

// `pnpm test:smoke`: the image's smoke scenario (ADR 0079, decision 26), run from outside a
// fresh stack that docker-compose.yml started. It reads the stack's own .env (APP_ORIGIN,
// BOOTSTRAP_TOKEN, OPERATOR_TOKEN), the address `api` publishes, and an address ALLOWED_EMAILS
// names. Without them the run fails, never skips.
const required = [
  "SMOKE_API_URL",
  "SMOKE_TRACKER_URL",
  "SMOKE_EMAIL",
  "APP_ORIGIN",
  "BOOTSTRAP_TOKEN",
  "OPERATOR_TOKEN",
];
const missing = required.filter((name) => (process.env[name] ?? "") === "");
if (missing.length > 0) {
  throw new Error(
    `${missing.join(", ")} not set: pnpm test:smoke runs against a stack docker-compose.yml started (see apps/node/test/image.smoke.test.ts).`,
  );
}

export default defineConfig({
  test: {
    name: "smoke",
    include: ["apps/node/test/**/*.smoke.test.ts"],
    environment: "node",
    // One scenario, in order: each step uses what the one before made.
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 30_000,
  },
});
