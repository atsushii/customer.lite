// SPDX-License-Identifier: AGPL-3.0-only
import type { DueItem, ProjectCommands } from "./commands";
import type { ProjectScope } from "./auth/scope";
import type { CommandInput, CommandOutput, CommandRegistry } from "./ports";

/** Runs one command of a project already bound by the executor. */
export type BoundExecute<R extends CommandRegistry = ProjectCommands> = <
  N extends keyof R & string,
>(
  command: N,
  input: CommandInput<R[N]>,
) => Promise<CommandOutput<R[N]>>;

/** What an executor tells its wake handler besides the bound commands: the store's project. */
export interface WakeContext {
  scope: ProjectScope;
}

/**
 * What an executor calls when a project's wake is due. It resolves to whether
 * due work remains. If it throws, the executor replaces the due wakes with one
 * retry wake, so a wake is cleared only after its work is done. An executor may
 * give a context with more than `WakeContext` (its environment, for example).
 */
export type WakeHandler<
  R extends CommandRegistry = ProjectCommands,
  C extends WakeContext = WakeContext,
> = (execute: BoundExecute<R>, context: C) => Promise<{ more: boolean }>;

export interface WakeItemFailure {
  item: DueItem;
  error: unknown;
  quarantined: boolean;
}

const MAX_ROUNDS = 8;

/**
 * The wake handler of production executors: what ADR 0011 calls `tick`.
 * Each due item is processed in its own transaction, so one failing item
 * cannot roll back or block the others; a failing item is backed off and,
 * after repeated failures, quarantined.
 *
 * It repeats until no due work is left, so work that becomes due during the
 * pass (a deadline already in the past) is handled before the executor clears
 * the due wakes. After MAX_ROUNDS it stops and reports `more`. It also reports `more` when the
 * store is closed (ADR 0064): its due work stays due, so the executor keeps a wake, which waits
 * unarmed until the reopen.
 */
export async function runWake(
  execute: BoundExecute<ProjectCommands>,
  onItemFailure: (failure: WakeItemFailure) => void = () => {},
): Promise<{ more: boolean }> {
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const { items, closed } = await execute("listDueWork", {});
    if (closed) return { more: true };
    if (items.length === 0) return { more: false };
    for (const item of items) {
      try {
        await execute("processDueItem", { item });
      } catch (error) {
        const { quarantined } = await execute("deferDueItem", { item });
        onItemFailure({ item, error, quarantined });
      }
    }
  }
  return { more: true };
}
