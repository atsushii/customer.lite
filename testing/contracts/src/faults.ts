// SPDX-License-Identifier: AGPL-3.0-only
// Faults the contract suites inject into the executors' wake handler and delivery queue, and the
// check that each contract send carries one project, apart from the suites so each can import them
// without importing another.
import { expect } from "vitest";

// The faults and actions are kept per project: a target's platform can run another project's wake
// at any time (a Durable Object's alarm), and that wake, or the sends it makes, must not take them.

/** By project: makes that many of the project's next wakes throw before doing any work. */
export const contractWakeFaults = new Map<string, number>();

/** By project: makes that many of the next sends of the project's delivery jobs throw. */
export const contractQueueFaults = new Map<string, number>();

/**
 * An action the contract handler runs once, during the project's next wake, after the wake has
 * read its due wakes and before it settles them: where an API command can commit on a target that
 * does not serialize a wake with commands (ADR 0079, decision 11).
 */
export const contractDuringNextWake = new Map<string, () => Promise<unknown>>();

/**
 * The project IDs of every contract send that mixed projects, until a suite checks them. The send
 * throws too, but an executor takes that for a queue failure and retries, so only the check fails
 * the test.
 */
export const contractMixedSends: string[][] = [];

/**
 * The one project a send's jobs, batches, or occurrences belong to. A send that mixes projects is
 * recorded in `contractMixedSends` and throws.
 */
export function projectOfSend(items: readonly { projectId: string }[]): string | undefined {
  const projects = [...new Set(items.map((item) => item.projectId))];
  if (projects.length > 1) {
    contractMixedSends.push(projects);
    throw new Error("contract: a send mixed projects");
  }
  return projects[0];
}

/** Fails if a contract send mixed projects since the last check, and forgets those sends. */
export function expectNoMixedSends(): void {
  expect(contractMixedSends.splice(0), "contract sends that mixed projects").toEqual([]);
}

/** Takes one of the project's faults: true if the project had one left. */
export function takeContractFault(faults: Map<string, number>, projectId: string): boolean {
  const left = faults.get(projectId) ?? 0;
  if (left === 0) return false;
  faults.set(projectId, left - 1);
  return true;
}
