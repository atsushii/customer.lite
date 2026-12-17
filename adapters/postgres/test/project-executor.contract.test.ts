// SPDX-License-Identifier: AGPL-3.0-only
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import { postgresProjectMigrations } from "@customer-lite/adapter-sql/postgres";
import type { AlertOccurrence, DeliveryJob, WebhookBatchJob } from "@customer-lite/core";
import { ManualClock, scopeForTest } from "@customer-lite/core/testing";
import {
  contractCommands,
  contractDeliveryQueue,
  contractOperatorAlerts,
  contractWakeHandler,
  contractWebhookQueue,
  describeProjectExecutor,
  describeProjectStorePurger,
  type ProjectExecutorHarness,
} from "@customer-lite/testing-contracts";
import { afterAll } from "vitest";
import {
  createPostgresProjectExecutor,
  migratePostgres,
  postgresRuntimeMigrations,
} from "../src/index";
import { APP_ROLE, openPgliteDatabase, singleSessionPool } from "./pglite";
import { storedText } from "./stored-text";

// The ProjectExecutor and ProjectStorePurger contracts on the PGlite tier (ADR 0079, decision 26):
// every project in one shared database, run as the app role, so row-level security applies.

const database = await openPgliteDatabase();
await database.asOwner(() =>
  migratePostgres(
    database.db,
    [
      { schema: "runtime", migrations: postgresRuntimeMigrations },
      { schema: "project", migrations: postgresProjectMigrations },
    ],
    1,
    APP_ROLE,
  ),
);
const pool = singleSessionPool(database);
afterAll(() => database.close());

let projects = 0;

function harness(): ProjectExecutorHarness & {
  executor: ReturnType<typeof createPostgresProjectExecutor<typeof contractCommands>>;
} {
  const clock = new ManualClock(Date.UTC(2026, 0, 1));
  const delivered: DeliveryJob[] = [];
  const alerts: AlertOccurrence[] = [];
  const webhookSends: WebhookBatchJob[][] = [];
  const executor = createPostgresProjectExecutor({
    pool,
    commands: contractCommands,
    clock,
    ids: randomIdGenerator,
    deliveryQueue: contractDeliveryQueue(delivered),
    operatorAlerts: contractOperatorAlerts(alerts),
    webhookQueue: contractWebhookQueue(webhookSends),
    onWake: contractWakeHandler,
  });
  return {
    executor,
    clock,
    ids: randomIdGenerator,
    newProject: () => scopeForTest("wsp_contract", `prj_pg_${++projects}`),
    deliveredJobs: async () => delivered,
    raisedAlerts: async () => alerts,
    webhookSends: async () => webhookSends,
    fireWake: (scope) => executor.runDueWakes(scope).catch(() => {}),
    storedText: (scope) => storedText(pool, scope.projectId),
  };
}

describeProjectExecutor("postgres (PGlite)", harness);
describeProjectStorePurger("postgres (PGlite)", () => {
  const h = harness();
  return { ...h, purger: h.executor };
});
