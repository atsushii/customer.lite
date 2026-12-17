// SPDX-License-Identifier: AGPL-3.0-only
// The provisioning runner's platform-neutral wiring (ADR 0039; ADR 0079, decision 1): which
// provider it provisions with, its DNS check, its settings, the runner's dependencies a root's host
// builds it from (the Durable Object on Cloudflare, the scheduler on Node), and the wakes of the
// cron backstop and of the requests that write a job. The root hosts the runners and wakes them.
import {
  createDohDnsResolver,
  dnsConfigFromEnv,
  DnsConfigurationError,
  fakeDnsRecordCheck,
  type DnsConfig,
} from "@customer-lite/adapter-dns";
import { createFakeProviderProvisioning } from "@customer-lite/adapter-email-fake";
import {
  createSesProviderProvisioning,
  SES_PROVIDER_NAME,
  SesConfigurationError,
  sesProvisioningConfigFromEnv,
  type SesProvisioningConfig,
} from "@customer-lite/adapter-email-ses";
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import {
  checkDnsRecordsWith,
  DEFAULT_PROVISIONING_INTERVAL_MS,
  logError,
  normalizeSendingDomain,
  workspaceHasBudgetSource,
  type DnsRecordCheck,
  type ProviderRegions,
  type ProvisioningCallLimit,
  type ProvisioningOperation,
  type ProvisioningPacingStore,
  type ProvisioningRunnerDeps,
  type ProvisioningSettings,
} from "@customer-lite/core";
import { emailProviderConfigFromEnv, isCloudMode, sendingDomainLimitsFromEnv } from "./config";
import {
  cloudModeStoresOf,
  extensionValue,
  type ControlStores,
  type Extensions,
  type Ports,
  type ProvisioningRunners,
} from "./ports";
import { ConfigurationError, positiveIntegerSetting, type Settings } from "./settings";

/**
 * The cron of the runner's backstop: it wakes every allowed Region's runner, so a lost alarm
 * delays a job by minutes, not forever. Only a configuration whose root hosts the runner lists it.
 */
export const PROVISIONING_BACKSTOP_CRON = "*/5 * * * *";

/** The environment tag's value where `TENANT_PREFIX` is unset (ADR 0039). */
export const DEFAULT_ENVIRONMENT_TAG = "customer-lite";

/**
 * How the installation provisions sending domains (ADR 0039): `manual`, where the operator
 * endpoints are the only writer and no runner runs, or a runner for each allowed Region.
 */
export type ProvisioningConfig =
  | { mode: "manual" }
  | (RunnerConfig & { mode: "fake" })
  | (RunnerConfig & { mode: "ses"; ses: SesProvisioningConfig });

/** What every runner is configured with, whichever provider it provisions with. */
interface RunnerConfig {
  runners: ProvisioningRunners;
  regions: ProviderRegions;
  settings: ProvisioningSettings;
  dns: DnsConfig;
}

/** Every operation of `ProviderProvisioning`, which a call limit may name; a new one fails to compile here. */
const allOperations: Record<ProvisioningOperation, true> = {
  createTenant: true,
  getTenant: true,
  associate: true,
  disassociate: true,
  listTenantsOf: true,
  createDomain: true,
  getDomain: true,
  setMailFrom: true,
  deleteDomain: true,
};

/**
 * Reads `PROVIDER_PROVISIONING` and, unless it is `manual`, the runner's settings (ADR 0039):
 *
 * - `manual` (the default) provisions nothing; `fake` provisions in memory, and is `manual` in
 *   cloud mode, so the managed service never claims a domain it cannot provision; `ses` provisions
 *   through SES with its own credential (`SES_PROVISIONING_ACCESS_KEY_ID` and
 *   `SES_PROVISIONING_SECRET_ACCESS_KEY`), and needs `EMAIL_PROVIDER=ses`.
 * - `DNS_RESOLVER=fake` is refused unless the provisioning fake is in effect.
 * - A runner needs the installation's Regions (`SES_REGION`), the root's runners, which `runnersOf`
 *   answers or refuses with a `ConfigurationError` (on Workers, the `PROVISIONING_RUNNERS`
 *   binding), and in cloud mode `TENANT_PREFIX`; with `ses` in cloud mode, also
 *   `PROVISIONING_PROBE_DOMAIN`.
 *
 * A refused value is a `ConfigurationError` naming the variable, never its value.
 */
export function provisioningConfigFromEnv(
  env: Settings,
  regions: ProviderRegions | null,
  runnersOf: () => ProvisioningRunners,
): ProvisioningConfig {
  const value = env.PROVIDER_PROVISIONING ?? "";
  if (!["", "manual", "fake", "ses"].includes(value)) {
    throw new ConfigurationError("PROVIDER_PROVISIONING", "must be manual, fake, or ses");
  }
  const fake = value === "fake" && !isCloudMode(env);
  let dns: DnsConfig;
  try {
    dns = dnsConfigFromEnv(env, {
      provisioningFake: fake,
    });
  } catch (error) {
    throw asConfigurationError(error);
  }
  if (value !== "ses" && !fake) return { mode: "manual" };
  const runners = runnersOf();
  if (regions === null) {
    throw new ConfigurationError("SES_REGION", "must be set for the provisioning runner's Regions");
  }
  const settings = provisioningSettingsFromEnv(env, regions);
  if (value === "ses") {
    if (env.EMAIL_PROVIDER !== SES_PROVIDER_NAME) {
      throw new ConfigurationError("EMAIL_PROVIDER", "must be ses with PROVIDER_PROVISIONING=ses");
    }
    let ses: SesProvisioningConfig;
    try {
      ses = sesProvisioningConfigFromEnv(env);
    } catch (error) {
      throw asConfigurationError(error);
    }
    // The send path's Regions, parsed from the same settings by the same rule.
    return { mode: "ses", ses, runners, regions, settings, dns };
  }
  return { mode: "fake", runners, regions, settings, dns };
}

/** `provisioningConfigFromEnv` with the Regions of the installation's email provider settings. */
export function provisioningConfigOf(
  ports: Pick<Ports, "settings" | "provisioningRunners">,
): ProvisioningConfig {
  return provisioningConfigFromEnv(
    ports.settings,
    emailProviderConfigFromEnv(ports.settings).regions,
    ports.provisioningRunners,
  );
}

/** An adapter's refusal of a setting as composition's, naming the same variable; others as they are. */
function asConfigurationError(error: unknown): unknown {
  if (error instanceof DnsConfigurationError || error instanceof SesConfigurationError) {
    return new ConfigurationError(error.variable, error.problem);
  }
  return error;
}

/** The longest `PROVISIONING_INTERVAL_MS`: well under a Durable Object's idle eviction. */
const MAX_PROVISIONING_INTERVAL_MS = 30_000;

/** `TENANT_PREFIX`'s rule (ADR 0039): it and a workspace ID fit SES's 64-character tenant name. */
const TENANT_PREFIX = /^[A-Za-z0-9-]{1,20}$/;

/** The runner's settings: its interval, tenant prefix, environment tag, call limits, probe domain, and domain limits. */
function provisioningSettingsFromEnv(
  env: Settings,
  regions: ProviderRegions,
): ProvisioningSettings {
  const intervalMs = positiveIntegerSetting(
    "PROVISIONING_INTERVAL_MS",
    env.PROVISIONING_INTERVAL_MS,
    DEFAULT_PROVISIONING_INTERVAL_MS,
  );
  // The runner keeps its tenant answer in memory (ADR 0039, amendment "Tenant calls first, and a
  // refused identity read"): a longer interval could let the Durable Object be evicted between a
  // tenant read and the call it allows, and the call would never be made.
  if (intervalMs > MAX_PROVISIONING_INTERVAL_MS) {
    throw new ConfigurationError(
      "PROVISIONING_INTERVAL_MS",
      `must be at most ${MAX_PROVISIONING_INTERVAL_MS}`,
    );
  }
  const prefix = env.TENANT_PREFIX ?? "";
  if (prefix === "") {
    // The managed service's IAM policies match its tenants by the prefix.
    if (isCloudMode(env))
      throw new ConfigurationError("TENANT_PREFIX", "must be set in cloud mode");
  } else if (!TENANT_PREFIX.test(prefix)) {
    throw new ConfigurationError("TENANT_PREFIX", "must be 1 to 20 letters, digits, and -");
  }
  return {
    intervalMs,
    tenantPrefix: prefix === "" ? null : prefix,
    // On the managed service both are the environment's name, which its IAM policies match.
    environment: prefix === "" ? DEFAULT_ENVIRONMENT_TAG : prefix,
    callLimits: callLimitsFromEnv(env.PROVISIONING_CALL_LIMITS),
    probeDomains: probeDomainsFromEnv(env, regions),
    limits: sendingDomainLimitsFromEnv(env),
  };
}

/**
 * `PROVISIONING_PROBE_DOMAIN`: the installation's own domain identity in the default Region, which
 * the probe after a refused identity read reads (ADR 0039, amendment "An installation-owned probe
 * identity"); none when unset, and the workspace's tenant read stands in. Required in cloud mode
 * with SES, so the managed service's default Region never falls back to the weaker tenant read.
 */
function probeDomainsFromEnv(env: Settings, regions: ProviderRegions): ReadonlyMap<string, string> {
  const value = env.PROVISIONING_PROBE_DOMAIN ?? "";
  if (value === "") {
    if (isCloudMode(env) && env.PROVIDER_PROVISIONING === "ses") {
      throw new ConfigurationError("PROVISIONING_PROBE_DOMAIN", "must be set in cloud mode");
    }
    return new Map();
  }
  const domain = normalizeSendingDomain(value);
  if (domain === null) {
    throw new ConfigurationError("PROVISIONING_PROBE_DOMAIN", "must be a domain name");
  }
  return new Map([[regions.defaultRegion, domain]]);
}

/** `PROVISIONING_CALL_LIMITS`: a JSON list of `{ operations, windowMs, max }`; none when unset. */
function callLimitsFromEnv(value: string | undefined): ProvisioningCallLimit[] {
  if (value === undefined || value === "") return [];
  const refused = () =>
    new ConfigurationError(
      "PROVISIONING_CALL_LIMITS",
      "must be a JSON list of { operations, windowMs, max }, each operation one of ProviderProvisioning's, windowMs and max positive integers",
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw refused();
  }
  if (!Array.isArray(parsed)) throw refused();
  const positive = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;
  return parsed.map((limit: unknown) => {
    if (typeof limit !== "object" || limit === null) throw refused();
    const { operations, windowMs, max, ...rest } = limit as Record<string, unknown>;
    if (
      Object.keys(rest).length > 0 ||
      !Array.isArray(operations) ||
      operations.length === 0 ||
      !operations.every((o) => typeof o === "string" && Object.hasOwn(allOperations, o)) ||
      !positive(windowMs) ||
      !positive(max)
    ) {
      throw refused();
    }
    return { operations: operations as ProvisioningOperation[], windowMs, max };
  });
}

/** The DNS record check of `dns`: over DoH at its URL through `fetch`, or the development fake. */
export function dnsRecordCheckOf(dns: DnsConfig, fetch?: typeof globalThis.fetch): DnsRecordCheck {
  if (dns.resolver === "fake") return fakeDnsRecordCheck;
  return checkDnsRecordsWith(createDohDnsResolver({ url: dns.dohUrl, fetch }));
}

/** What a root's host of the runners hands the wiring of a Region's runner. */
export type ProvisioningRunnerPorts = Pick<
  Ports,
  "settings" | "clock" | "executor" | "deferredSystemMailer" | "provisioningRunners"
> & {
  stores: Pick<ControlStores, "control" | "provisioning" | "senderSetup">;
  extensions: Pick<Extensions, "operatorAlerts" | "cloudStores">;
  /** The `fetch` of the DoH resolver; the platform's when unset, a stub in tests. */
  dohFetch: typeof fetch | undefined;
  /** The `fetch` of the SES provisioning adapter; the platform's when unset, a stub in tests. */
  sesProvisioningFetch: typeof fetch | undefined;
};

/**
 * The dependencies of `region`'s runner, its pacing kept in `pacing`; null where nothing is
 * provisioned, or where `region` is no longer allowed. A refused setting throws a
 * `ConfigurationError` naming it.
 */
export function provisioningRunnerDepsOf(
  ports: ProvisioningRunnerPorts,
  region: string,
  pacing: ProvisioningPacingStore,
): ProvisioningRunnerDeps | null {
  const config = provisioningConfigOf(ports);
  if (config.mode === "manual") return null;
  if (!config.regions.allowedRegions.includes(region)) {
    // A Region taken out of SES_REGIONS: its runner stops, logged once per runner its host builds,
    // rather than retrying a minute later forever. Its removals wait (docs/self-hosting.md).
    logError("the provisioning runner of a Region that is not allowed does not run");
    return null;
  }
  const env = ports.settings;
  const budgetSources = isCloudMode(env) ? cloudModeStoresOf(ports.extensions).budgetSources : null;
  return {
    region,
    store: ports.stores.provisioning,
    provider:
      config.mode === "ses"
        ? createSesProviderProvisioning({ config: config.ses, fetch: ports.sesProvisioningFetch })
        : // In memory, per Region's runner: `pnpm dev` walks a domain to verified without DNS.
          createFakeProviderProvisioning({
            clock: ports.clock,
            allowedRegions: config.regions.allowedRegions,
            verifyOnRead: true,
          }),
    checkDns: dnsRecordCheckOf(config.dns, ports.dohFetch),
    replication: {
      senderSetup: ports.stores.senderSetup,
      executor: ports.executor,
      providerRegions: config.regions,
    },
    alerts: extensionValue(ports.extensions.operatorAlerts),
    pacing,
    clock: ports.clock,
    ids: randomIdGenerator,
    settings: config.settings,
    // The plan check of a claim, in cloud mode only (ADR 0039's amendment).
    hasPlan:
      budgetSources === null
        ? null
        : (workspaceId, at) => workspaceHasBudgetSource(budgetSources, workspaceId, at),
    adminMail: {
      controlStore: ports.stores.control,
      mailer: ports.deferredSystemMailer,
    },
  };
}

/**
 * The wake of the Region's runner after a request wrote a job, or null where no runner
 * provisions. It hands the wake to `waitUntil`, so the response does not wait for the tick; a
 * failed wake is logged, and the cron backstop wakes the runner within minutes. A refused setting
 * throws a `ConfigurationError` naming it.
 */
export function provisioningWakeOf(
  ports: Pick<Ports, "settings" | "provisioningRunners" | "waitUntil">,
  regions: ProviderRegions | null,
): ((region: string) => Promise<void>) | null {
  const config = provisioningConfigFromEnv(ports.settings, regions, ports.provisioningRunners);
  if (config.mode === "manual") return null;
  return async (region) => {
    ports.waitUntil(
      config.runners.wake(region).then(
        () => undefined,
        (error: unknown) => logError("the provisioning runner was not woken", error),
      ),
    );
  };
}

/** The cron backstop: wakes the runner of every allowed Region; resolves either way. */
export async function wakeEveryProvisioningRunner(
  ports: Pick<Ports, "settings" | "provisioningRunners">,
): Promise<void> {
  let config: ProvisioningConfig;
  try {
    config = provisioningConfigOf(ports);
  } catch (error) {
    // A refused setting is logged by its name; the next run tries again.
    logError("the provisioning backstop did not run", error);
    return;
  }
  if (config.mode === "manual") return;
  const { runners } = config;
  const results = await Promise.allSettled(
    config.regions.allowedRegions.map((region) => runners.wake(region)),
  );
  for (const result of results) {
    if (result.status === "rejected") {
      logError("a provisioning runner was not woken by the backstop", result.reason);
    }
  }
}
