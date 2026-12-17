// SPDX-License-Identifier: AGPL-3.0-only
import {
  createD1BudgetSourceStore,
  createD1ControlStore,
  createD1CreditCheckoutStore,
  createD1NoWorkspaceMailStore,
  createD1OrganizationBillingStore,
  createD1ProvisioningStore,
  createD1SenderSetupStore,
  createDurableObjectProjectExecutor,
  createProvisioningRunnerDurableObject,
  wakeProvisioningRunner,
} from "@customer-lite/adapter-cloudflare";
import {
  ConfigurationError,
  provisioningRunnerDepsOf,
  resolveExtension,
  type ProvisioningRunners,
} from "@customer-lite/composition";
import {
  noOperatorAlerts,
  type Clock,
  type OperatorAlerts,
  type ProjectCommands,
} from "@customer-lite/core";
import { deferredSystemMailerFromEnv } from "./config";
import type { WorkerEnv } from "./env";

// The provisioning runner's host on Workers (ADR 0039): the `ProvisioningRunner` Durable Object
// that holds one runner per Region, which `composition` wires (ADR 0079, decision 1), and the
// wake of a Region's object through the `PROVISIONING_RUNNERS` binding.

/**
 * The runners of the `PROVISIONING_RUNNERS` binding, one Durable Object per Region; unbound, a
 * `ConfigurationError` naming it.
 */
export function provisioningRunnersOf(env: WorkerEnv): ProvisioningRunners {
  const runners = env.PROVISIONING_RUNNERS;
  if (runners === undefined) {
    throw new ConfigurationError(
      "PROVISIONING_RUNNERS",
      "must be bound to the ProvisioningRunner Durable Object",
    );
  }
  return {
    wake: async (region) => {
      await wakeProvisioningRunner(runners, region);
    },
  };
}

/** What the runner object reads of the Worker's options. */
export interface ProvisioningRunnerOptions<E extends WorkerEnv> {
  clock: Clock;
  /** Where the runner's alerts go (ADR 0038); `noOperatorAlerts` when unset. */
  operatorAlerts?: (env: E) => OperatorAlerts;
  /** The `fetch` of the DoH resolver; the platform's when unset, a stub in tests. */
  dohFetch?: typeof fetch;
  /** The `fetch` of the SES provisioning adapter; the platform's when unset, a stub in tests. */
  sesProvisioningFetch?: typeof fetch;
}

/**
 * The `ProvisioningRunner` Durable Object class (ADR 0039): one object per Region, which builds
 * that Region's runner from the environment once. Where nothing is provisioned it does nothing.
 */
export function createProvisioningRunnerDO<E extends WorkerEnv>(
  options: ProvisioningRunnerOptions<E>,
) {
  return createProvisioningRunnerDurableObject<E>({
    clock: options.clock,
    runnerDeps: (env, region, pacing) => {
      const db = env.CONTROL_DB;
      return provisioningRunnerDepsOf(
        {
          settings: env,
          clock: options.clock,
          stores: {
            control: createD1ControlStore(db),
            provisioning: createD1ProvisioningStore(db),
            senderSetup: createD1SenderSetupStore(db),
          },
          executor: createDurableObjectProjectExecutor<ProjectCommands>(env.PROJECTS),
          deferredSystemMailer: deferredSystemMailerFromEnv(env),
          provisioningRunners: () => provisioningRunnersOf(env),
          extensions: {
            operatorAlerts: resolveExtension(
              () => options.operatorAlerts?.(env) ?? noOperatorAlerts,
            ),
            cloudStores: {
              budgetSources: createD1BudgetSourceStore(db),
              creditCheckouts: createD1CreditCheckoutStore(db),
              organizationBilling: createD1OrganizationBillingStore(db),
              noWorkspaceMail: createD1NoWorkspaceMailStore(db),
            },
          },
          dohFetch: options.dohFetch,
          sesProvisioningFetch: options.sesProvisioningFetch,
        },
        region,
        pacing,
      );
    },
  });
}
