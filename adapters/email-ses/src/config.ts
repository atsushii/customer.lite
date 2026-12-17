// SPDX-License-Identifier: AGPL-3.0-only
import type { ProviderRegions, SendStream } from "@customer-lite/core";

/** What the SES adapter needs to send (ADR 0034, ADR 0037). The credentials need only `ses:SendEmail`. */
export interface SesSendConfig {
  /** The Regions it may send through, and the one a send without a Region uses. */
  regions: ProviderRegions;
  accessKeyId: string;
  secretAccessKey: string;
  /**
   * One configuration set name per stream (ADR 0024). `{region}` in a name
   * stands for the Region of the send, so each Region can have its own sets.
   */
  configurationSets: Record<SendStream, string>;
}

/** A missing or malformed SES setting. The message names the variable, never its value. */
export class SesConfigurationError extends Error {
  override readonly name = "SesConfigurationError";
  constructor(
    readonly variable: string,
    /** What is wrong with it, without its value. */
    readonly problem: string,
  ) {
    super(`${variable} ${problem}`);
  }
}

const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d$/;

/** Refuses anything but an AWS Region name, which becomes part of the endpoint's host name. */
export function assertAwsRegion(region: string, variable = "SES_REGION"): void {
  if (!REGION.test(region)) {
    throw new SesConfigurationError(variable, "is not an AWS Region name");
  }
}

/** Refuses Regions that are not AWS Region names, and a default that is not allowed. */
export function assertSesRegions(regions: ProviderRegions): void {
  assertAwsRegion(regions.defaultRegion);
  for (const region of regions.allowedRegions) assertAwsRegion(region, "SES_REGIONS");
  if (!regions.allowedRegions.includes(regions.defaultRegion)) {
    throw new SesConfigurationError("SES_REGIONS", "does not include SES_REGION");
  }
}

const CONFIGURATION_SET_VARIABLES: Record<SendStream, string> = {
  transactional: "SES_CONFIGURATION_SET_TRANSACTIONAL",
  marketing: "SES_CONFIGURATION_SET_MARKETING",
};

/**
 * Refuses the Regions (`assertSesRegions`), and a configuration set name
 * without `{region}` when more than one Region is allowed: configuration sets
 * exist per Region, so one fixed name would point every other Region at a
 * set that may not exist there (ADR 0037).
 */
export function assertSesSendConfig(config: SesSendConfig): void {
  assertSesRegions(config.regions);
  assertConfigurationSetsPerRegion(config.regions, config.configurationSets);
}

/** Refuses a configuration set name without `{region}` when more than one Region is allowed. */
function assertConfigurationSetsPerRegion(
  regions: ProviderRegions,
  configurationSets: Record<SendStream, string>,
): void {
  if (regions.allowedRegions.length < 2) return;
  for (const stream of Object.keys(CONFIGURATION_SET_VARIABLES) as SendStream[]) {
    if (!configurationSets[stream].includes("{region}")) {
      throw new SesConfigurationError(
        CONFIGURATION_SET_VARIABLES[stream],
        "must contain {region} when SES_REGIONS lists more than one Region",
      );
    }
  }
}

/** The configuration set of `stream` for a send through `region`. */
export function configurationSetName(
  configurationSets: Record<SendStream, string>,
  stream: SendStream,
  region: string,
): string {
  return configurationSets[stream].replaceAll("{region}", region);
}

/**
 * The Regions from `SES_REGION`, the default, and `SES_REGIONS`, the
 * comma-separated allowlist, which is `SES_REGION` alone when unset and must
 * include it (ADR 0037).
 */
export function sesRegionsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): ProviderRegions {
  const defaultRegion = env.SES_REGION ?? "";
  if (defaultRegion === "") throw new SesConfigurationError("SES_REGION", "is not set");
  const list = env.SES_REGIONS ?? "";
  const allowedRegions =
    list.trim() === "" ? [defaultRegion] : [...new Set(list.split(",").map((r) => r.trim()))];
  const regions = { defaultRegion, allowedRegions };
  assertSesRegions(regions);
  return regions;
}

/** Reads the send configuration from environment variables or platform secrets. */
export function sesSendConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): SesSendConfig {
  const required = requiredFrom(env);
  const config = {
    regions: sesRegionsFromEnv(env),
    accessKeyId: required("SES_ACCESS_KEY_ID"),
    secretAccessKey: required("SES_SECRET_ACCESS_KEY"),
    configurationSets: configurationSetsFromEnv(env),
  };
  assertSesSendConfig(config);
  return config;
}

/** Reads variables that must be set, throwing an error that names a missing one. */
function requiredFrom(
  env: Readonly<Record<string, string | undefined>>,
): (variable: string) => string {
  return (variable) => {
    const value = env[variable];
    if (value === undefined || value === "")
      throw new SesConfigurationError(variable, "is not set");
    return value;
  };
}

/** The streams' configuration sets from `SES_CONFIGURATION_SET_*`, read the same way for sending and provisioning. */
function configurationSetsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): Record<SendStream, string> {
  const required = requiredFrom(env);
  return {
    transactional: required(CONFIGURATION_SET_VARIABLES.transactional),
    marketing: required(CONFIGURATION_SET_VARIABLES.marketing),
  };
}

const AWS_ACCOUNT_ID = /^\d{12}$/;

/** Refuses anything but a 12-digit AWS account ID. */
export function assertAwsAccountId(accountId: string): void {
  if (!AWS_ACCOUNT_ID.test(accountId)) {
    throw new SesConfigurationError("SES_ACCOUNT_ID", "is not a 12-digit AWS account ID");
  }
}

/**
 * What the SES adapter needs to provision tenants and domains (ADR 0039). The
 * credential is the provisioning user's, never the sending one: it may create,
 * read, associate, and delete the installation's tenants and identities, and
 * cannot send.
 */
export interface SesProvisioningConfig {
  /** The Regions it may provision in, the same allowlist as sending (ADR 0037). */
  regions: ProviderRegions;
  accessKeyId: string;
  secretAccessKey: string;
  /**
   * The AWS account, from `SES_ACCOUNT_ID`: associations name their resource by
   * ARN, which the adapter builds from it. Never returned.
   */
  accountId: string;
  /** The streams' configuration sets, named as the send path names them. */
  configurationSets: Record<SendStream, string>;
}

/**
 * Refuses Regions, configuration set names, and an account ID that cannot work, and
 * Regions outside the `aws` and `aws-us-gov` partitions.
 */
export function assertSesProvisioningConfig(config: SesProvisioningConfig): void {
  assertSesRegions(config.regions);
  // Only the commercial and GovCloud partitions: SES is not offered in the China Regions, and
  // the others (ISO) have their own endpoints and ARNs.
  if (
    config.regions.allowedRegions.some(
      (region) => region.startsWith("cn-") || region.includes("-iso"),
    )
  ) {
    throw new SesConfigurationError(
      "SES_REGIONS",
      "lists a Region outside the aws and aws-us-gov partitions",
    );
  }
  assertConfigurationSetsPerRegion(config.regions, config.configurationSets);
  assertAwsAccountId(config.accountId);
}

/** Reads the provisioning configuration from environment variables or platform secrets. */
export function sesProvisioningConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): SesProvisioningConfig {
  const required = requiredFrom(env);
  const config = {
    regions: sesRegionsFromEnv(env),
    accessKeyId: required("SES_PROVISIONING_ACCESS_KEY_ID"),
    secretAccessKey: required("SES_PROVISIONING_SECRET_ACCESS_KEY"),
    accountId: required("SES_ACCOUNT_ID"),
    configurationSets: configurationSetsFromEnv(env),
  };
  // Its own IAM user, never the sending one, which must not manage identities (ADR 0039).
  if (config.accessKeyId === env.SES_ACCESS_KEY_ID) {
    throw new SesConfigurationError(
      "SES_PROVISIONING_ACCESS_KEY_ID",
      "is the sending credential's key; provisioning needs its own IAM user",
    );
  }
  assertSesProvisioningConfig(config);
  return config;
}
