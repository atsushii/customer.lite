# 0013. Workspace send budget and plan-limit behaviour

- Status: Accepted
- Date: 2026-11-08

## Context

A workspace's plan allowance ([ADR 0014](0014-pricing-and-positioning.md)) is shared by all its projects, but each project's sends are decided in its own store. Checking a global counter on every send would serialize all sends of a workspace and add a round trip inside the send path. Analytics Engine is sampled, so it cannot enforce quotas.

## Decision

Budget:

- A `WorkspaceBudget` Durable Object per workspace (a row with `FOR UPDATE` in containers) holds the period's allowance.
- Project stores obtain budget in chunked leases outside their transactions and consume them locally inside `claimSend`. Chunk sizes are bounded so total overshoot of a workspace is at most 100 emails. When `claimSend` finds the local lease empty, it returns without claiming; the caller, outside the transaction, requests a new chunk from `WorkspaceBudget` and claims again. A message moves to `waiting:plan_limit` only when the workspace budget itself is exhausted.
- Transactional sends have a separate small grace pool.

Lease lifecycle:

- A grant from `WorkspaceBudget` carries a grant ID, the billing period, an amount, and an expiry. A lease request carries an idempotency key from the project store, so a retried request returns the same grant instead of a second one.
- `claimSend` reserves one unit from an unexpired lease of the current period. Each reservation settles with billing ([ADR 0012](0012-unknown-outcomes-and-metering.md)), so the allowance and the bill count the same messages:
  - The Send event: consumed. An `accepted` message whose Send event has not arrived keeps its reservation held; if none arrives within 72 hours of the attempt, the reservation is released (the message is not billed) and an alert is raised.
  - `skipped`, `failed` before acceptance (permanent error), `failed:outcome_unknown`, and a retryable error that returns the message to `queued`: released. A requeued message reserves again at its next `claimSend`. Releasing `failed:outcome_unknown` matches the rule that unresolved unknowns are not billed ([ADR 0012](0012-unknown-outcomes-and-metering.md)).
  - `unknown`: held until a Send event consumes it or the message becomes `failed:outcome_unknown`.
  - A message SES drops because the address is on its suppression list: the consumed unit is returned to the lease's allowance when the reversal is written.
- A lease expires. No new reservation is made from an expired lease; reservations already made settle against it. When an expired lease has no unsettled reservations, the project store reports its consumed total to `WorkspaceBudget`, keyed by grant ID so a repeated report is a no-op, and `WorkspaceBudget` reclaims the remainder.
- At period reset, every lease of the old period is void: no reservations are made from it, and reservations already made settle against the old period.
- When a project store moves a message to `waiting:plan_limit`, it registers itself with `WorkspaceBudget` as waiting. After an upgrade or a period reset, `WorkspaceBudget` wakes every registered project; their `tick` returns waiting messages that are within their 72-hour window to `queued`.
- Billing reads the usage ledger ([ADR 0012](0012-unknown-outcomes-and-metering.md)), not the budget. Analytics Engine is never used for quotas.

At the email limit:

- Workflow and marketing sends wait as `waiting:plan_limit`. They resume on upgrade or period reset within 72 hours of first entering `waiting:plan_limit`; at that deadline they become `skipped:plan_limit` ([ADR 0011](0011-run-scheduling-and-delivery.md)).
- Transactional sends count toward the plan. After the grace pool is used, a transactional send request returns a synchronous plan-limit error. (Whether a transactional send API is in the MVP is open; this rule applies whenever one exists.)
- The workspace owner is notified at 80% and 100% of the allowance.

At the event cap (about 8× the plan's emails), counted per workspace through event leases from the same `WorkspaceBudget`:

- Past the cap, events are accepted up to 1.5× the cap and the owner is notified.
- Beyond 1.5×, new events are rejected with a plan-limit error until upgrade or period reset.

Self-hosted installations have no budget and no limits ([ADR 0003](0003-managed-first.md)).

Amendment (2026-11-19, [ADR 0041](0041-users-memberships-and-the-user-principal.md)): there is no `owner` role. The notifications above go to the workspace's `admin` users.

## Consequences

- Plan-limit reasons (`waiting:plan_limit`, `skipped:plan_limit`) appear in step logs so users can see why a message was delayed or not sent.
- Details the plan-limit side of [ADR 0014](0014-pricing-and-positioning.md), which superseded [ADR 0001](0001-positioning-and-pricing.md): there are no overage charges.
- The exact grace pool size and the lease chunk sizes are set during implementation within the 100-email overshoot bound.

Amendment (2026-11-26, [ADR 0062](0062-sender-protection-and-auto-pause.md)): the 72-hour window of `waiting:plan_limit` starts when the message first entered `waiting` for any reason (ADR 0044's `first_waiting_at`), so a message that waited for a pause or a sender-protection hold first does not get a new 72 hours at the plan limit. The reservation is the last check of `claimSend`, after the kill switches, the sender-protection holds, and the user's pause.

Amendment (2026-11-26, pending [ADR 0063](0063-budget-before-billing-and-credits.md), Proposed): until plans are billed, the allowance is a control-plane value the operator sets and the period is the UTC calendar month. Prepaid credits are a second source of budget, used after the allowance; sends at the limit also resume on a credit grant. ADR 0063 states the rules. There are still no overage charges.

Amendment (2026-11-27, pending [ADR 0068](0068-organization-billing-and-plan-changes.md), Proposed): the billing account is the organization, which holds its workspaces and continues with none. Each allowance is pushed with its allowance period's start and end, and the budget lends nothing from that allowance past that end until the next push; usage is counted per allowance period. One `WorkspaceBudget` per organization, named by its ID, holds the allowance, the transactional grace pool, and the credit grants of all its workspaces; the port project stores use is unchanged, and its implementation resolves a workspace to its organization. The 100-email overshoot bound and the waiting registry are per organization. The 80% and 100% notifications go to the organization's admins. Whether the event cap counts per organization or per workspace is decided when its enforcement is built.

Amendment (2026-11-28, building the project side): what the project store's reservation adds to the rules above.

- A store keeps one lease request in flight: every claim that finds no unit gets the same persisted key until a grant for it is installed, so concurrent claims and retries draw one grant. A grant is installed only for the store's own pending key, once. A key the budget answered `exhausted` stays pending; while that answer stands and no release is under way, later claims hold their message at the plan limit without asking the budget again. The store's wake asks the budget on its own every hour while a request is pending or messages wait at the plan limit: it requests the pending key again and installs the grant, so a grant a consumer never installed is installed and later reported, and it registers the project as waiting again, so a lost registration does not leave its mail to be skipped.
- A reservation records its lease grant and so its source, and settles once: released when its attempt leaves `sending` or `unknown` for `queued` or `failed`, or when an `accepted` message's 72 hours pass without its Send event; consumed by the billed Send event. The first reversal of a message in the ledger (a drop from a suppression list or a reject) gives back a consumed unit or releases a held one, so a Send event after it consumes nothing. A Send event the ledger bills after its reservation was already released, possible only at the exact end of the 72 hours, consumes nothing.
- The store reports an expired lease from its own wake, after the due work: at once, with its units consumed or still held, so the budget takes back the unused ones; again, lower, as held ones are released or given back; and again a minute later when the budget's clock says it has not expired, or when the budget cannot be reached, which delays only the reports. A lease the budget answers it never lent is logged and not reported again. A closed workspace's store reports nothing, since its purge closes its leases as consumed ([ADR 0068](0068-organization-billing-and-plan-changes.md)).
- The store releases its `waiting:plan_limit` messages, each still within its 72 hours, once units are there again: the budget's wake, a lease installed (a concurrent request of the same key may have been answered `exhausted`), or a unit released to an unexpired lease. Its wake releases one batch, and the next once a claim reserves a unit, until none is left or a claim finds the budget exhausted again; that claim registers the project as waiting, which brings the next wake. None is released while the project's sending is paused.
- There is no transactional stream yet (every workflow message is marketing), so no grace pool is built. A root without a budget, as every self-hosted installation, reserves nothing and sends as before.
