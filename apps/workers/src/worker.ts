// SPDX-License-Identifier: AGPL-3.0-only
import {
  createProjectDurableObject,
  createQueueDeliveryQueue,
  createQueueWebhookQueue,
} from "@customer-lite/adapter-cloudflare";
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import { consumeQueueMessages, handleRequest, runScheduledTask } from "@customer-lite/composition";
import {
  logError,
  noOperatorAlerts,
  projectCommands,
  runWakeWithBudget,
  type Clock,
  type DeliveryJob,
  type ProjectCommands,
  type WakeItemFailure,
} from "@customer-lite/core";
import type { WorkerEnv } from "./env";
import { budgetNamespaceOf, sendBudgetOf } from "./send-budget";
import { workerPortsFor, type WorkerOptions } from "./ports";

export type { WorkerOptions } from "./ports";

// The Cloudflare composition root (ADR 0008): wires core to the Cloudflare adapters, and hands
// `composition`'s request side a ports record of them (ADR 0079, decision 1). The cloud root in
// cloud/ wraps these factories; nothing here imports it.

export const systemClock: Clock = { now: () => Date.now() };

/** Logs a failed wake item: its kind and the redacted error summary, never the item's data. */
export function logWakeItemFailure({ item, error, quarantined }: WakeItemFailure): void {
  logError(`wake item ${item.kind} failed${quarantined ? " and was quarantined" : ""}`, error);
}

/** The ProjectDO class: one per project, running core's commands and wake. */
export function createProjectDO<E extends WorkerEnv = WorkerEnv>(options: WorkerOptions<E>) {
  return createProjectDurableObject<ProjectCommands, E>({
    commands: projectCommands,
    onWake: (execute, { scope, env }) =>
      runWakeWithBudget(
        execute,
        scope,
        sendBudgetOf(env, budgetNamespaceOf(env, options.budgetNamespace)),
        logWakeItemFailure,
      ),
    deps: (env) => ({
      clock: options.clock,
      ids: randomIdGenerator,
      deliveryQueue: createQueueDeliveryQueue(env.DELIVERIES),
      operatorAlerts: options.operatorAlerts?.(env) ?? noOperatorAlerts,
      webhookQueue: createQueueWebhookQueue(env.WEBHOOKS),
    }),
  });
}

// The crons the Worker's `scheduled` handler runs composition's tasks on.
export { BUDGET_PUSH_CRON, SIGN_IN_CLEANUP_CRON } from "@customer-lite/composition";

/** The `api` Worker's fetch, queue, and scheduled handlers. */
export function createWorker<E extends WorkerEnv = WorkerEnv>(
  options: WorkerOptions<E>,
): ExportedHandler<E, DeliveryJob> {
  const portsOf = workerPortsFor(options);
  return {
    async fetch(request, env, ctx) {
      return handleRequest(request, portsOf(env, ctx));
    },

    // Cloudflare's messages are `QueueMessage`s as they are, and Queues keeps its rules: a message
    // neither acknowledged nor retried is acknowledged, and a throw retries the whole batch.
    async queue(batch, env, ctx) {
      await consumeQueueMessages(batch.messages, portsOf(env, ctx));
    },

    async scheduled(controller, env, ctx) {
      await runScheduledTask(controller.cron, portsOf(env, ctx));
    },
  };
}
