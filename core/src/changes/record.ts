// SPDX-License-Identifier: AGPL-3.0-only
import type { CommandEnv, ProjectTx } from "../ports";
import type { ChangeDetail, PrincipalRef } from "../records";

/**
 * Appends a change (ADR 0057) in the transaction of the command that makes it, so an aborted
 * command records none. Call it only when the command changed state, with the time the command
 * wrote that state at, so the change's time is the change's own.
 */
export async function recordChange(
  tx: ProjectTx,
  env: CommandEnv,
  at: number,
  by: PrincipalRef,
  detail: ChangeDetail,
): Promise<void> {
  await tx.changes.insert({ ...detail, id: env.ids.next("chg"), createdAt: at, by });
}
