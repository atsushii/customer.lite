// SPDX-License-Identifier: AGPL-3.0-only
import { readdirSync, readFileSync } from "node:fs";

// The image's HEALTHCHECK (ADR 0079, decision 24): `node healthcheck.js` in the container finds
// the command the image runs (`cli.js <command>`) and asks `/healthz` of each HTTP service that
// command serves. A command without one (`delivery`, `scheduler`) is healthy while it runs. It
// loads none of the root's code, so a check every few seconds costs little.

/** The HTTP services, each with the variable that names its port and the port when it is unset. */
const HTTP_SERVICES = {
  api: { variable: "PORT", port: 3000 },
  tracker: { variable: "TRACKER_PORT", port: 3001 },
} as const;

export type HttpService = keyof typeof HTTP_SERVICES;

/** The HTTP services of each command, as `SERVICES_OF` lists them (a test holds the two together). */
export const HTTP_SERVICES_OF: Readonly<Record<string, readonly HttpService[]>> = {
  api: ["api"],
  tracker: ["tracker"],
  delivery: [],
  scheduler: [],
  all: ["api", "tracker"],
};

/** The command of the process that runs `cli.js`, from each process's arguments; null, none. */
export function commandOf(processes: readonly (readonly string[])[]): string | null {
  for (const argv of processes) {
    const cli = argv.findIndex((arg) => arg === "cli.js" || arg.endsWith("/cli.js"));
    if (cli !== -1 && argv[cli + 1] !== undefined) return argv[cli + 1]!;
  }
  return null;
}

/** The ports to ask `/healthz` of for `command`; null, a command the image does not run. */
export function healthPortsOf(
  command: string,
  env: Readonly<Record<string, string | undefined>>,
): number[] | null {
  if (!Object.hasOwn(HTTP_SERVICES_OF, command)) return null;
  return HTTP_SERVICES_OF[command]!.map((service) => {
    const { variable, port } = HTTP_SERVICES[service];
    const value = env[variable] ?? "";
    return value === "" ? port : Number(value);
  });
}

/** Every process's arguments in this container, from /proc: the container's own PID namespace. */
function processes(): string[][] {
  const found: string[][] = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      found.push(readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0").filter(Boolean));
    } catch {
      // Gone since the listing.
    }
  }
  return found;
}

/** Whether every HTTP service of the command this container runs answers `/healthz`. */
export async function healthy(): Promise<boolean> {
  const command = commandOf(processes());
  const ports = command === null ? null : healthPortsOf(command, process.env);
  if (ports === null) return false;
  for (const port of ports) {
    try {
      const response = await fetch(`http://127.0.0.1:${String(port)}/healthz`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) return false;
    } catch {
      return false;
    }
  }
  return true;
}
