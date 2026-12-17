// SPDX-License-Identifier: AGPL-3.0-only
import { ConfigurationError } from "@customer-lite/composition";
import { logError, type Clock } from "@customer-lite/core";
import { applyMigrations } from "./database";
import { readEnvironment, type Environment } from "./environment";
import { exitOnUncaughtErrors } from "./fatal";
import { nodeSettingsOf, refuseUnsupportedSettings } from "./node-settings";
import { SERVICES_OF, startServices } from "./services";

// The image's entrypoints (ADR 0079, decision 17): `apps/node <command>`.

const systemClock: Clock = { now: () => Date.now() };

/** How long a service lets work in flight finish once asked to stop (decision 17). */
export const SHUTDOWN_GRACE_MS = 25_000;

/** Every command: the services', and `migrate`. */
const COMMANDS = [...Object.keys(SERVICES_OF), "migrate"];

/** The process as shutdown sees it. */
export interface ShutdownProcess {
  once(signal: "SIGTERM" | "SIGINT", listener: () => void): unknown;
  exit(code: number): void;
}

/**
 * On `SIGTERM` or `SIGINT`: `close` (stop claiming and listening, let work in flight finish), then
 * exit; after `graceMs`, exit anyway. A send cut off is `unknown` by its lease, as on Cloudflare.
 */
export function exitOnShutdownSignals(
  proc: ShutdownProcess,
  close: () => Promise<void>,
  graceMs: number = SHUTDOWN_GRACE_MS,
): void {
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => proc.exit(0), graceMs);
    deadline.unref?.();
    void close()
      .catch((error: unknown) => logError("stopping the services failed", error))
      .then(() => proc.exit(0));
  };
  proc.once("SIGTERM", stop);
  proc.once("SIGINT", stop);
}

/** Runs `command` with `env`; resolves once a one-off command is done, or its services have started. */
export async function run(command: string | undefined, env: Environment): Promise<void> {
  if (command === "migrate") {
    refuseUnsupportedSettings(env);
    await applyMigrations(nodeSettingsOf(env), systemClock);
    return;
  }
  const services =
    command !== undefined && Object.hasOwn(SERVICES_OF, command) ? SERVICES_OF[command] : undefined;
  if (services === undefined) {
    throw new ConfigurationError(
      "command",
      `must be one of ${COMMANDS.join(", ")} (usage: apps/node <${COMMANDS.join("|")}>)`,
    );
  }
  const running = await startServices(env, services, { clock: systemClock });
  exitOnShutdownSignals(process, running.close);
}

/** The process: its environment, its command, and an exit that names a refusal's variable. */
export async function main(): Promise<void> {
  exitOnUncaughtErrors(process);
  const command = process.argv[2];
  try {
    await run(command, readEnvironment(process.env));
  } catch (error) {
    if (error instanceof ConfigurationError) logError(`refusing to start: ${error.message}`);
    else logError("could not start", error);
    process.exit(1);
  }
  if (command === "migrate") process.exit(0);
}
