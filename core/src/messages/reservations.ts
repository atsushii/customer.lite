// SPDX-License-Identifier: AGPL-3.0-only
import type {
  CommandEnv,
  ProjectTx,
  ReservationChange,
  ReservationSettlement,
  ReservationState,
  SendAttemptRef,
} from "../ports";
import type { MessageState } from "../records";

// A send attempt's reservation of one unit of the workspace's send budget (ADR 0013, as amended
// by ADR 0062 and ADR 0063). It is made last in `claimSend` and settles once, with billing
// (ADR 0012), so the allowance and the bill count the same messages:
//
// - held: from the claim while the outcome is open (`sending`, `unknown`, `accepted` without its
//   Send event);
// - consumed: by a billed Send event;
// - released: when the attempt ends unsent (a retryable requeue, a failure before acceptance,
//   `failed:outcome_unknown`), when an accepted message's Send event does not arrive in 72 hours,
//   or when the provider drops or refuses it before its Send event;
// - returned: a consumed unit given back by the provider's drop for a suppression list or its
//   reject, once per message (ADR 0063).
//
// Core decides each settlement; the store only reads and writes the reservation.

/**
 * Where a settlement takes a reservation in `state`, and how much it changes its lease's
 * `reserved` and `consumed` counts; null when it does not apply, so settling twice is a no-op.
 * `return` gives back a consumed unit, and releases a held one, so a Send event after it consumes
 * nothing.
 */
export function nextReservationState(
  state: ReservationState,
  settlement: ReservationSettlement,
): ReservationChange | null {
  if (state === "held") {
    if (settlement === "consume") return { state: "consumed", reserved: 0, consumed: 1 };
    return { state: "released", reserved: -1, consumed: 0 };
  }
  if (state === "consumed" && settlement === "return") {
    return { state: "returned", reserved: -1, consumed: -1 };
  }
  return null;
}

/**
 * The settlement a message's move from `from` to `to` makes of its attempt's reservation: an
 * attempt that ends unsent releases it (ADR 0013), whether requeued after a retryable or
 * unavailable answer, failed before acceptance, or `failed:outcome_unknown`. Null for any other
 * move: a reservation is held through `unknown` and `accepted` until its Send event or its 72
 * hours, which settle it outside a transition.
 */
export function settlementOfTransition(
  from: MessageState,
  to: MessageState,
): ReservationSettlement | null {
  return (from === "sending" || from === "unknown") && (to === "queued" || to === "failed")
    ? "release"
    : null;
}

/**
 * Starts a release of the store's `waiting:plan_limit` messages, if any wait, because units are
 * there again (ADR 0013): the budget woke the store, a lease was installed, or a unit came back to
 * an unexpired lease. The store's wake releases them a batch at a time; each claim of them checks
 * the budget again.
 */
export async function startPlanLimitedRelease(tx: ProjectTx, env: CommandEnv): Promise<void> {
  if ((await tx.messages.listPlanLimitedToRelease(1)).length === 0) return;
  await tx.sendBudget.updateState({ planLimitedRelease: "pending" });
  await tx.wakeAt(env.clock.now());
}

/**
 * Settles the attempt's reservation, if it has one that the settlement applies to. A unit that
 * comes back to an expired lease arms a wake now, so the store reports the lower count; one that
 * comes back to an unexpired lease can serve a message waiting at the plan limit, unless the
 * attempt's own message is requeued to claim it again (`requeued`). Should that retry not claim
 * it (the message is skipped or paused), the unit comes back when the lease's report does.
 */
export async function settleReservation(
  tx: ProjectTx,
  env: CommandEnv,
  attempt: SendAttemptRef,
  settlement: ReservationSettlement,
  options: { requeued?: boolean } = {},
): Promise<void> {
  const reservation = await tx.sendBudget.reservation(attempt);
  if (reservation === null) return;
  const change = nextReservationState(reservation.state, settlement);
  if (change === null) return;
  await tx.sendBudget.applySettlement(attempt, change);
  if (change.reserved === 0) return;
  const now = env.clock.now();
  if (reservation.leaseExpiresAt <= now) await tx.wakeAt(now);
  else if (options.requeued !== true) await startPlanLimitedRelease(tx, env);
}
