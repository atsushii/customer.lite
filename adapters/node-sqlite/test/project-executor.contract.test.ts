// SPDX-License-Identifier: AGPL-3.0-only
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import type { AlertOccurrence, DeliveryJob, WebhookBatchJob } from "@customer-lite/core";
import { ManualClock, scopeForTest } from "@customer-lite/core/testing";
import {
  contractCommands,
  type ContractCommands,
  contractDeliveryQueue,
  contractOperatorAlerts,
  contractWakeHandler,
  contractWebhookQueue,
  describeProjectExecutor,
  describeProjectStorePurger,
  type ProjectExecutorHarness,
} from "@customer-lite/testing-contracts";
import { DatabaseSync } from "node:sqlite";
import { createNodeSqliteExecutor, type NodeSqliteExecutor } from "../src/index";

let projects = 0;

function harness(): ProjectExecutorHarness & { executor: NodeSqliteExecutor<ContractCommands> } {
  const clock = new ManualClock(Date.UTC(2026, 0, 1));
  const delivered: DeliveryJob[] = [];
  const alerts: AlertOccurrence[] = [];
  const webhookSends: WebhookBatchJob[][] = [];
  const databases = new Map<string, DatabaseSync>();
  const executor = createNodeSqliteExecutor({
    commands: contractCommands,
    clock,
    ids: randomIdGenerator,
    deliveryQueue: contractDeliveryQueue(delivered),
    operatorAlerts: contractOperatorAlerts(alerts),
    webhookQueue: contractWebhookQueue(webhookSends),
    onWake: contractWakeHandler,
    openDatabase: (projectId) => {
      const database = new DatabaseSync(":memory:");
      databases.set(projectId, database);
      return database;
    },
  });
  return {
    executor,
    clock,
    ids: randomIdGenerator,
    newProject: () => scopeForTest("wsp_contract", `prj_node_${++projects}`),
    deliveredJobs: async () => delivered,
    raisedAlerts: async () => alerts,
    webhookSends: async () => webhookSends,
    fireWake: (scope) => executor.runDueWakes(scope).catch(() => {}),
    storedText: async (scope) => {
      const database = databases.get(scope.projectId)!;
      const tables = database
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      return JSON.stringify(
        tables.map(({ name }) => database.prepare(`SELECT * FROM "${name}"`).all()),
      );
    },
  };
}

describeProjectExecutor("node-sqlite", harness);
describeProjectStorePurger("node-sqlite", () => {
  const h = harness();
  return { ...h, purger: h.executor };
});
