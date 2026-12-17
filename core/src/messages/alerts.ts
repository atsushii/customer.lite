// SPDX-License-Identifier: AGPL-3.0-only
import {
  ALERT_CONDITIONS,
  alertProviderReason,
  alertWindowStart,
  type AlertCondition,
} from "../extensions/operator-alerts";
import type { CommandEnv, ProjectTx } from "../ports";
import type { MessageRecord } from "../records";
import { messageOutcome } from "./states";

// Which message outcomes alert the operator (ADR 0034, ADR 0038), and how an
// occurrence is written: to the outbox, in the transaction that records the
// outcome, so a rolled-back outcome raises nothing.

/** ADR 0034's code for a request the provider refused as malformed: a fault of ours, not of the message. */
const BAD_REQUEST = "bad_request";

const conditions: ReadonlySet<string> = new Set(ALERT_CONDITIONS);

/** The condition a message's current status raises, or null if it raises none. */
export function alertConditionOf(message: MessageRecord): AlertCondition | null {
  const outcome = messageOutcome(message);
  if (outcome === "failed:provider_rejected" && message.providerReason !== BAD_REQUEST) return null;
  return conditions.has(outcome) ? (outcome as AlertCondition) : null;
}

/** Writes one occurrence of `condition` for the message to the outbox, atomically with the transaction. */
export async function outboxAlert(
  tx: ProjectTx,
  env: CommandEnv,
  message: MessageRecord,
  condition: AlertCondition,
): Promise<void> {
  const at = env.clock.now();
  await tx.outbox({
    v: 1,
    kind: "alert",
    incident: {
      provider: message.provider,
      condition,
      providerReason: alertProviderReason(message.providerReason),
      windowStart: alertWindowStart(at),
    },
    workspaceId: env.scope.workspaceId,
    projectId: env.scope.projectId,
    messageId: message.id,
    at,
  });
}
