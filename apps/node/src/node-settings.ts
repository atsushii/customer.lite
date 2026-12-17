// SPDX-License-Identifier: AGPL-3.0-only
import { postgresClientConfig } from "@customer-lite/adapter-postgres";
import {
  ConfigurationError,
  isCloudMode,
  positiveIntegerSetting,
} from "@customer-lite/composition";
import { trustedProxiesOf, type Forwarding } from "./client-address";
import type { Environment } from "./environment";

// What only the Node root reads (ADR 0079, decision 23): the database, the ports, the client
// address header and the proxies trusted to write it; and what it refuses at start, each by its
// variable's name, never its value.

/** The `api` service's port when `PORT` is unset. */
export const DEFAULT_PORT = 3000;
/** The `tracker` service's port when `TRACKER_PORT` is unset (decision 17). */
export const DEFAULT_TRACKER_PORT = 3001;

export interface NodeSettings {
  /** `DATABASE_URL`: the app role's connection, which every service uses. */
  databaseUrl: string;
  /** `DATABASE_URL`'s role, which migrations grant the data to. */
  appRole: string;
  /** `MIGRATION_DATABASE_URL`: the owner role's direct connection; null, none are applied. */
  migrationDatabaseUrl: string | null;
  /** `PORT`: where `api` listens. */
  port: number;
  /** `TRACKER_PORT`: where `tracker` listens, for the separate tracking domain (ADR 0020). */
  trackerPort: number;
  /** `CLIENT_IP_HEADER` and `TRUSTED_PROXIES`: who names the client, and where; null, none do. */
  forwarding: Forwarding | null;
}

/** A header name as HTTP writes one (RFC 9110's token). */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** `variable` as a TCP port, `fallback` when unset. */
function portSetting(variable: string, value: string | undefined, fallback: number): number {
  const port = positiveIntegerSetting(variable, value, fallback);
  if (port > 65_535) throw new ConfigurationError(variable, "must be a port number, 1 to 65535");
  return port;
}

/** The problem of a Postgres URL, as `postgresClientConfig` names it, without the variable. */
function checkedDatabaseUrl(variable: string, url: string | undefined): string {
  if (url === undefined || url === "") throw new ConfigurationError(variable, "is not set");
  try {
    postgresClientConfig(variable, url, "read committed");
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const problem = message.startsWith(`${variable} `)
      ? message.slice(variable.length + 1)
      : "is not a usable Postgres URL";
    throw new ConfigurationError(variable, problem);
  }
  return url;
}

/**
 * Refuses, at start, what the Node root does not run, each named by its variable: cloud mode
 * (decision 16), a provisioning runner, which waits for its own row (Deferred), and a process that
 * is not production's.
 */
export function refuseUnsupportedSettings(env: Environment): void {
  if (isCloudMode(env)) {
    throw new ConfigurationError(
      "CUSTOMER_LITE_CLOUD",
      "is set: the managed service runs on Cloudflare only, and the Node root never runs cloud mode",
    );
  }
  const provisioning = env.PROVIDER_PROVISIONING ?? "";
  if (provisioning === "ses" || provisioning === "fake") throw provisioningRefusal();
  // Better Auth reads both from the process: under a test or development NODE_ENV, or TEST, its
  // getIP answers one localhost address for every request without a client address.
  if (!["", "production"].includes(env.NODE_ENV ?? "")) {
    throw new ConfigurationError("NODE_ENV", "must be production or unset");
  }
  if ((env.TEST ?? "") !== "") throw new ConfigurationError("TEST", "must be unset");
}

/** The refusal of a provisioning runner, which does not run on Postgres until row G1. */
export const provisioningRefusal = () =>
  new ConfigurationError(
    "PROVIDER_PROVISIONING",
    "must be manual on Node: the provisioning runner does not run on Postgres yet",
  );

/** The Node root's own settings; a missing or malformed one throws a `ConfigurationError` naming it. */
export function nodeSettingsOf(env: Environment): NodeSettings {
  const databaseUrl = checkedDatabaseUrl("DATABASE_URL", env.DATABASE_URL);
  const appRole = decodeURIComponent(new URL(databaseUrl).username);
  const migration = env.MIGRATION_DATABASE_URL ?? "";
  const migrationDatabaseUrl =
    migration === "" ? null : checkedDatabaseUrl("MIGRATION_DATABASE_URL", migration);
  if (migrationDatabaseUrl !== null && appRole === "") {
    throw new ConfigurationError(
      "DATABASE_URL",
      "names no user: migrations grant the data to DATABASE_URL's role, so it must name one",
    );
  }
  const port = portSetting("PORT", env.PORT, DEFAULT_PORT);
  const trackerPort = portSetting("TRACKER_PORT", env.TRACKER_PORT, DEFAULT_TRACKER_PORT);
  return {
    databaseUrl,
    appRole,
    migrationDatabaseUrl,
    port,
    trackerPort,
    forwarding: forwardingOf(env),
  };
}

/**
 * `CLIENT_IP_HEADER` with `TRUSTED_PROXIES`, both or neither: a header read from any connection
 * could be written by anything that reaches the port, and a list without a header trusts nothing.
 */
function forwardingOf(env: Environment): Forwarding | null {
  const header = env.CLIENT_IP_HEADER ?? "";
  const trusted = env.TRUSTED_PROXIES ?? "";
  if (header === "" && trusted === "") return null;
  if (header === "") {
    throw new ConfigurationError(
      "CLIENT_IP_HEADER",
      "is not set, but TRUSTED_PROXIES is: name the header those proxies write the client's address in",
    );
  }
  if (!HEADER_NAME.test(header)) {
    throw new ConfigurationError("CLIENT_IP_HEADER", "must be a header name");
  }
  if (trusted === "") {
    throw new ConfigurationError(
      "TRUSTED_PROXIES",
      "is not set, but CLIENT_IP_HEADER is: list the addresses of the proxies allowed to write it " +
        '(docs/self-hosting-docker.md, "Trusting the client\'s address")',
    );
  }
  return { header: header.toLowerCase(), trustedProxies: trustedProxiesOf(trusted) };
}
