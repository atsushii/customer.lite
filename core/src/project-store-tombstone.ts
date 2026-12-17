// SPDX-License-Identifier: AGPL-3.0-only
import type { ProjectCommands } from "./commands";
import type { replaceSenderReplica } from "./commands/sender-replica";
import type { CommandOutput } from "./ports";

// How a project store behaves once purged (ADR 0064), shared by every executor adapter: it keeps
// only its tombstone, takes a sender replica as applied, and refuses everything else.

/** What a purged project store answers every command with but a sender replica (ADR 0064). */
export const PROJECT_STORE_PURGED = "project store purged";

const REPLICA_COMMAND = "replaceSenderReplica" satisfies keyof ProjectCommands;

/**
 * What a purged project store answers `command` with, without running it: a sender replica is
 * applied, so the operator's clearing of the domains and the tenant is not refused; null for every
 * other command, which the store refuses with `PROJECT_STORE_PURGED`.
 */
export function purgedStoreAnswer(command: string): { output: unknown } | null {
  if (command !== REPLICA_COMMAND) return null;
  const applied: CommandOutput<typeof replaceSenderReplica> = { applied: true };
  return { output: applied };
}
