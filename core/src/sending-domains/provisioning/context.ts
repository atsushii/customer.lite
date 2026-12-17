// SPDX-License-Identifier: AGPL-3.0-only
import {
  provisioningAlertOccurrence,
  type OperatorAlerts,
  type ProvisioningAlertCondition,
  type ProvisioningAlertOccurrence,
} from "../../extensions/operator-alerts";
import type {
  ClaimedProvisioningJob,
  Clock,
  ControlStore,
  DnsRecordCheck,
  IdGenerator,
  ProviderFacts,
  ProviderProvisioning,
  ProvisioningCallLimit,
  ProvisioningFailure,
  ProvisioningOperation,
  ProvisioningPacing,
  ProvisioningPacingStore,
  ProvisioningRetry,
  ProvisioningStepCommit,
  ProvisioningStore,
  SystemMailer,
} from "../../ports";
import { PROVISIONING_JOB_ID_PREFIX } from "../../records";
import type { SendingDomainLimits } from "../limits";
import type { SenderReplicationDeps } from "../sender-setup";
import { intervalAfter, nextCallAt, pacingWithCall } from "./pacing";
import {
  MAX_ATTEMPTS,
  RETRYING_ALERT_EVERY_MS,
  THROTTLED_RETRY_MS,
  UNAVAILABLE_FOR_MS,
  UNAVAILABLE_RETRY_MS,
  backoffMs,
} from "./schedule";

/** The installation's provisioning settings (ADR 0039), read from its configuration by the composition root. */
export interface ProvisioningSettings {
  /** `PROVISIONING_INTERVAL_MS`: the least time between two provider calls of the Region. */
  intervalMs: number;
  /** `TENANT_PREFIX`; null when unset. */
  tenantPrefix: string | null;
  /** The value of the environment tag on every tenant and identity the runner creates, and adopts. */
  environment: string;
  /** Caps on calls within windows, under the alarms on the credential's calls; none by default. */
  callLimits: readonly ProvisioningCallLimit[];
  /**
   * By Region, the domain identity the installation owns there, named by its configuration and never
   * taken from a workspace's data (it may be the operator workspace's recorded domain), which the
   * credential reads: the probe after a refused identity read reads it (ADR 0039, amendment "An
   * installation-owned probe identity"). A Region without one probes with the workspace's tenant.
   */
  probeDomains: ReadonlyMap<string, string>;
  /** The limits on a workspace's sending domains, which the claim step applies as `add` does. */
  limits: SendingDomainLimits;
}

/** What a Region's runner works with (ADR 0039). The composition root builds one per Region. */
export interface ProvisioningRunnerDeps {
  /** The provider Region this runner is the only caller for. */
  region: string;
  store: ProvisioningStore;
  provider: ProviderProvisioning;
  checkDns: DnsRecordCheck;
  /** The replication of a workspace's sender setup, which `replicate` runs. */
  replication: SenderReplicationDeps;
  alerts: OperatorAlerts;
  pacing: ProvisioningPacingStore;
  clock: Clock;
  ids: IdGenerator;
  settings: ProvisioningSettings;
  /**
   * In cloud mode, whether the workspace's organization has a budget source (the plan check of
   * ADR 0039's amendment, `workspaceHasBudgetSource`); null outside cloud mode, where there is none.
   */
  hasPlan: ((workspaceId: string, at: number) => Promise<boolean>) | null;
  /** Mails a workspace's admins about a DNS warning; null where the installation sends no system mail. */
  adminMail: {
    controlStore: Pick<ControlStore, "adminAddressesOf">;
    mailer: SystemMailer;
  } | null;
}

/** A step's commit, as a step writes it: the context sets the time, the IDs, and the alerts' occurrences. */
export type StepCommit = Omit<ProvisioningStepCommit, "at" | "alerts" | "versioned"> & {
  versioned?: true;
  alerts?: readonly AlertOf[];
};

/** An alert a step raises: its condition and the provider's code, if any. */
export interface AlertOf {
  condition: ProvisioningAlertCondition;
  providerReason?: string | null;
}

/** What a failed job does in its step's terms; `facts` are the last outcome's, for its commit. */
export type OnFail = (failure: { providerReason: string; facts?: ProviderFacts }) => Promise<void>;

/**
 * One job's run within a tick: its claimed row, the time, and the calls it may make. A step makes
 * at most one provider call, through `call`, and records its outcome through `commit` or `retry`.
 */
export interface StepContext {
  readonly deps: ProvisioningRunnerDeps;
  readonly job: ClaimedProvisioningJob;
  readonly now: number;
  /**
   * Makes the provider call if the Region's pacing allows it now, recording its start durably
   * first; otherwise releases the job until it does and answers null, and the step stops.
   */
  call<O extends { status: string }>(
    operation: ProvisioningOperation,
    invoke: () => Promise<O>,
  ): Promise<O | null>;
  commit(commit: StepCommit): Promise<boolean>;
  /** Whether a tenant call of this runner answered `ok` since it started (`confirmAccountFirst`). */
  accountConfirmed(): boolean;
  /** The occurrence of `alert` for this job, for a write that is not a commit. */
  occurrence(alert: AlertOf): ProvisioningAlertOccurrence;
  /** Keeps alerts another write stored, to raise after it. */
  wrote(ids: readonly number[], occurrences: readonly ProvisioningAlertOccurrence[]): void;
  /** Runs the job again later, its attempts as given. */
  retry(retry: Omit<ProvisioningRetry, "alerts"> & { alerts?: readonly AlertOf[] }): Promise<void>;
  /** Runs the job again at `nextAt`, at `step`, without counting an attempt. */
  defer(step: string | null, nextAt: number): Promise<void>;
  /**
   * Retries or fails the job after a failure, as ADR 0039 decides per outcome; `neverFails` keeps
   * retrying with backoff capped at an hour, alerting once a day (`remove_domain`).
   */
  failure(
    failure: ProvisioningFailure,
    onFail: OnFail,
    options?: {
      neverFails?: { retryingAlert: ProvisioningAlertCondition };
      facts?: ProviderFacts;
      /** The step a retry runs, when not the job's own (a probe retries the read it followed). */
      step?: string | null;
    },
  ): Promise<void>;
}

/** What a tick learns from a job's run. */
export interface StepRun {
  context: StepContext;
  /** Whether the step started a provider call, or was deferred for one: the tick then stops. */
  stopsTick(): boolean;
  /** The alerts it wrote, to raise after the commit. */
  written(): { id: number; occurrence: ProvisioningAlertOccurrence }[];
}

/** The pacing of the tick, read once and written before each call. */
export interface TickPacing {
  current: ProvisioningPacing;
}

/**
 * What a runner learnt about the provider's account since it started: whether a tenant call
 * answered `ok` (`confirmAccountFirst`). It lives as long as the runner, so the composition root
 * keeps one runner across ticks (as it must for the outbox drain's state).
 */
export interface AccountCheck {
  confirmed: boolean;
}

/** The calls whose answer shows the provider's account is the configured one. */
const TENANT_CALLS = new Set<ProvisioningOperation>(["getTenant", "createTenant"]);

/** The calls that name a resource by an ARN the provider builds from its configured account. */
export const ARN_NAMED_CALLS: ReadonlySet<ProvisioningOperation> = new Set<ProvisioningOperation>([
  "associate",
  "disassociate",
  "listTenantsOf",
]);

export function createStepContext(
  deps: ProvisioningRunnerDeps,
  job: ClaimedProvisioningJob,
  pacing: TickPacing,
  account: AccountCheck,
): StepRun {
  const now = deps.clock.now();
  let stops = false;
  const written: { id: number; occurrence: ProvisioningAlertOccurrence }[] = [];
  const occurrence = (alert: AlertOf): ProvisioningAlertOccurrence =>
    provisioningAlertOccurrence({
      provider: deps.provider.name,
      condition: alert.condition,
      providerReason: alert.providerReason ?? null,
      workspaceId: job.workspaceId,
      domainId: job.domainId,
      at: now,
    });
  const keep = (ids: readonly number[], occurrences: readonly ProvisioningAlertOccurrence[]) => {
    ids.forEach((id, i) => written.push({ id, occurrence: occurrences[i]! }));
  };

  const retry: StepContext["retry"] = async ({ alerts = [], ...rest }) => {
    const occurrences = alerts.map(occurrence);
    const result = await deps.store.retryJob(job, { ...rest, alerts: occurrences });
    keep(result.alertIds, occurrences);
  };

  const defer: StepContext["defer"] = (step, nextAt) =>
    retry({
      nextAt,
      attempts: job.attempts,
      firstAttemptedAt: job.firstAttemptedAt,
      providerReason: null,
      step,
    });

  const context: StepContext = {
    deps,
    job,
    now,

    async call(operation, invoke) {
      // Tenant calls first: a step that forgot `confirmAccountFirst` throws (`runner:error`).
      if (ARN_NAMED_CALLS.has(operation) && !account.confirmed) {
        throw new Error(`${operation} before a tenant call confirmed the account`);
      }
      const { callLimits } = deps.settings;
      const openAt = nextCallAt(pacing.current, operation, callLimits, now);
      stops = true;
      if (openAt > now) {
        // Not an attempt: the job waits for the Region's pacing.
        // Waiting for the pacing settles nothing: the unsettled count carries over.
        await retry({
          nextAt: openAt,
          attempts: job.attempts,
          unsettledAttempts: job.unsettledAttempts,
          firstAttemptedAt: job.firstAttemptedAt,
          providerReason: null,
          step: job.step,
        });
        return null;
      }
      pacing.current = pacingWithCall(pacing.current, operation, callLimits, now);
      await deps.pacing.write(pacing.current);
      const outcome = await invoke();
      // Here, so every tenant answer counts: the probe's, the tenant job's, and the check's own.
      if (TENANT_CALLS.has(operation) && outcome.status === "ok") account.confirmed = true;
      const intervalMs = intervalAfter(pacing.current, outcome.status, deps.settings.intervalMs);
      if (intervalMs !== pacing.current.intervalMs) {
        pacing.current = { ...pacing.current, intervalMs };
        // Best effort: the call's outcome must still be recorded. A lost write only leaves the
        // stored interval as it was, and the next throttled answer doubles it again.
        await deps.pacing.write(pacing.current).catch(() => undefined);
      }
      return outcome;
    },

    async commit({ alerts = [], versioned, ...rest }) {
      const occurrences = alerts.map(occurrence);
      const result = await deps.store.commitStep(job, {
        ...rest,
        at: now,
        alerts: occurrences,
        ...(versioned === true
          ? { versioned: { replicateJobId: deps.ids.next(PROVISIONING_JOB_ID_PREFIX) } }
          : {}),
      });
      keep(result.alertIds, occurrences);
      return result.outcome === "committed";
    },

    accountConfirmed: () => account.confirmed,
    occurrence,
    wrote: keep,
    retry,
    defer,

    async failure(failure, onFail, options = {}) {
      const firstAttemptedAt = job.firstAttemptedAt ?? now;
      const { providerReason } = failure;
      const facts = options.facts;
      const neverFails = options.neverFails;
      const step = options.step === undefined ? {} : { step: options.step };
      // `remove_domain` retries for as long as it takes, alerting once a day while it does.
      const retryingAlerts =
        neverFails !== undefined &&
        now - (job.alertedAt ?? firstAttemptedAt) >= RETRYING_ALERT_EVERY_MS
          ? { alerts: [{ condition: neverFails.retryingAlert, providerReason }], alertedAt: now }
          : {};
      const again = (nextAt: number, attempts: number) =>
        retry({
          nextAt,
          attempts,
          firstAttemptedAt,
          providerReason,
          ...(facts === undefined ? {} : { facts }),
          ...step,
          ...retryingAlerts,
        });
      switch (failure.status) {
        case "throttled":
          return again(now + THROTTLED_RETRY_MS, job.attempts);
        case "unavailable":
          if (neverFails === undefined && now - firstAttemptedAt >= UNAVAILABLE_FOR_MS) {
            return onFail({ providerReason });
          }
          return again(now + UNAVAILABLE_RETRY_MS, job.attempts);
        case "rejected":
          if (neverFails === undefined) return onFail({ providerReason });
          return again(now + backoffMs(job.attempts + 1), job.attempts + 1);
        case "unknown": {
          const attempts = job.attempts + 1;
          if (neverFails === undefined && attempts >= MAX_ATTEMPTS) {
            return onFail({ providerReason, ...(facts === undefined ? {} : { facts }) });
          }
          return again(now + backoffMs(attempts), attempts);
        }
      }
    },
  };

  return { context, stopsTick: () => stops, written: () => written };
}
