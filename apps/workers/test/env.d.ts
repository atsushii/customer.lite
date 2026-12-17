// SPDX-License-Identifier: AGPL-3.0-only
import type { D1Migration } from "cloudflare:test";
import type { TrackingJob } from "@customer-lite/core";
import type { WorkerEnv } from "../src/env";

declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {
      TEST_MIGRATIONS: D1Migration[];
      DEV_SEED_SQL: string;
      BOOTSTRAP_CONTROL_DB: D1Database;
      /** The `tracker` Worker's queue binding, for the tests that run it in this isolate. */
      TRACKING: Queue<TrackingJob>;
      /** The send budget's namespace, wired only while `budgetBound.current` is set. */
      TEST_WORKSPACE_BUDGET: DurableObjectNamespace;
      /** The cron triggers and compatibility flags of ../wrangler.jsonc and ./wrangler.jsonc, read by vitest.config.ts. */
      WRANGLER_RUNTIME: Record<"api" | "test", { crons: string[]; flags: string[] }>;
    }
  }
}
