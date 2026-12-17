// SPDX-License-Identifier: AGPL-3.0-only
// Test worker for the ProjectExecutor contract on Durable Objects. Tests share
// this isolate, so they control the clock and read delivered jobs directly.
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import type {
  AlertOccurrence,
  DeliveryJob,
  ProjectRef,
  WebhookBatchJob,
} from "@customer-lite/core";
import { ManualClock } from "@customer-lite/core/testing";
import {
  contractCommands,
  contractDeliveryQueue,
  contractOperatorAlerts,
  contractWakeHandler,
  contractWebhookQueue,
} from "@customer-lite/testing-contracts";
import { DurableObject } from "cloudflare:workers";
import { createProjectDurableObject, createWorkspaceBudgetDurableObject } from "../src/index";

export const clock = new ManualClock(Date.now());
export const deliveredJobs: DeliveryJob[] = [];
export const raisedAlerts: AlertOccurrence[] = [];
export const webhookSends: WebhookBatchJob[][] = [];

export const ContractProjectDO = createProjectDurableObject({
  commands: contractCommands,
  onWake: contractWakeHandler,
  deps: () => ({
    clock,
    ids: randomIdGenerator,
    deliveryQueue: contractDeliveryQueue(deliveredJobs),
    operatorAlerts: contractOperatorAlerts(raisedAlerts),
    webhookQueue: contractWebhookQueue(webhookSends),
  }),
});

/**
 * The WorkspaceBudget contract's clock, wakes, and wake faults and actions. The faults and actions
 * are kept by workspace, so another organization's alarm cannot take them.
 */
export const budgetClock = new ManualClock(Date.now());
export const budgetWakes: ProjectRef[] = [];
export const budgetWakeFaults = new Map<string, number>();
export const budgetDuringNextWake = new Map<string, () => Promise<void>>();
// Not the defaults, so a store that ignored its lease terms would fail the contract.
export const budgetLeaseTerms = { leaseUnits: 15, leaseTtlMs: 90 * 60 * 1000 };

export const ContractWorkspaceBudgetDO = createWorkspaceBudgetDurableObject({
  leaseTerms: budgetLeaseTerms,
  deps: () => ({
    clock: budgetClock,
    ids: randomIdGenerator,
    wakeWaitingProject: async (project) => {
      const failures = budgetWakeFaults.get(project.workspaceId) ?? 0;
      if (failures > 0) {
        budgetWakeFaults.set(project.workspaceId, failures - 1);
        throw new Error("project store unreachable");
      }
      const action = budgetDuringNextWake.get(project.workspaceId);
      budgetDuringNextWake.delete(project.workspaceId);
      if (action !== undefined) await action();
      budgetWakes.push(project);
    },
  }),
  reportError: () => {},
});

/** A bare SQLite Durable Object: its store is migrated only as far as a test asks. */
export class SqlStoreDO extends DurableObject {}

export default {
  fetch: () => new Response("contract test worker"),
};
