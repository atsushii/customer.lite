# 0062. Sender protection holds a workspace's mail while SES pauses its tenant or its bounce or complaint rate is too high, and only the operator lifts a rate hold

- Status: Proposed. Accepted on 2026-11-26, decided for the maintainer under the autonomy the maintainer delegated for the launch gate, and not reopened: rates are computed in the project store; a 7-day window with a minimum sample of 500 sent for the bounce rate and 2,500 for the complaint rate, all values configuration; ADR 0024's auto-pause holds messages as `waiting:sender_protection` and skips them 72 hours after they first waited; the operator's kill switches skip; only the operator lifts an auto-pause, and a tenant hold lifts itself when SES re-enables the tenant; the order of the checks in `claimSend`; and ADR 0044's pause and rollback design is adopted, with the two changes named in its section below. Proposed: the mechanisms that carry these out (the counters, the replica fields, the endpoints, the records, and the plan rows).
- Date: 2026-11-26
- Amended by [ADR 0072](0072-template-variables-and-a-rendered-email-preview.md) (Proposed): after step 3, a message too large as filled in is `skipped:content_too_large`
- Amends: [ADR 0024](0024-ses-and-sender-protection.md) (resolves its open minimum sample size, and decides how its auto-pause, tenant status events, and kill switches work), [ADR 0011](0011-run-scheduling-and-delivery.md) (the order of the checks in `claimSend`, and the reasons `waiting:sender_protection`, `skipped:sender_protection`, and `skipped:kill_switch`), [ADR 0013](0013-workspace-budget-and-plan-limits.md) (the 72-hour window is shared by every `waiting` reason), [ADR 0034](0034-ses-adapter-and-event-ingestion.md) (tenant status events are applied, no longer dropped), [ADR 0035](0035-sender-replication-and-operator-endpoints.md) (the replica gains the tenant hold and the kill switch, and the provider-events route writes the tenant status), [ADR 0038](0038-operator-alerts-through-the-outbox.md) (the incident key of a sender-protection alert holds its workspace), [ADR 0044](0044-optional-send-approval-with-pause-and-rollback.md) (its "Pause and resume" and "Rollback" sections become Accepted), [ADR 0057](0057-a-change-record-for-recent-changes.md) (the kinds `sending_held`, `sending_hold_lifted`, and `kill_switch_changed`)

## Context

[ADR 0024](0024-ses-and-sender-protection.md) decides that we pause a workspace's stream before SES pauses its tenant: warn at 2% bounce rate or 0.05% complaint rate, pause at 4% or 0.08%, per stream and only above a minimum sample size. It also decides that a tenant pause by SES is reflected in the workspace at once, and that global and per-workspace kill switches are checked in `claimSend`. It leaves open the minimum sample size, and says nothing about where the rates are computed, what happens to the mail of a paused stream, or who lifts the pause.

On the managed service, no workspace with send approval off sends real mail until pause and rollback, the plan-limit budget, and this protection are built (B4's deploy gate, [ADR 0044](0044-optional-send-approval-with-pause-and-rollback.md)). Since [ADR 0060](0060-send-approval-off-by-default-now.md), approval is off by default, so the gate covers almost every workspace. With approval off, a leaked `admin` key can send any content to any address from the workspace's verified domains, and the plan limit and this protection are what bound it before anyone reacts.

Facts about the code at `6b83fa4e`:

- `claimSend` checks, in order: the run is not stopped (`isRunStopped`), the customer is eligible, and the sender is verified. Each failure is a final `skipped`. There is no pause, hold, kill switch, or budget check. `waiting` has the one reason `plan_limit`, which nothing writes.
- Every workflow message is sent on the `marketing` stream (`WORKFLOW_STREAM`); a message records no stream. A transactional stream does not exist yet (an Open decision in [docs/architecture.md](../architecture.md#open-decisions)).
- A workspace has one project: `projects.create` answers `conflict` for a second. Suppression is kept per project for the same reason, a known limitation of the architecture.
- The project store records the first time of each delivery fact on the message (`sent_at`, `bounced_at` for a permanent bounce, `complained_at`, `rejected_at`), at the time the event is applied. A permanent bounce normalized with `suppressionList` `tenant` or `account` is SES dropping a send to an address on that list; it, a `global` one, and a reject write a `reversal` row in the usage ledger ([ADR 0034](0034-ses-adapter-and-event-ingestion.md)).
- The SES adapter recognises the tenant status events `Sending Status Disabled` and `Sending Status Enabled` and drops them. The EventBridge rule already routes them to `/provider-events/ses`, and the managed infrastructure has a separate alarm on a tenant pause. A send to a paused tenant is classified `unavailable` with `provider_tenant_paused`, and its message waits as `queued:provider_unavailable`.
- The control plane replicates each workspace's provider tenant and verified domains into its project stores as a versioned sender replica, so `claimSend` checks them without a control-plane read ([ADR 0035](0035-sender-replication-and-operator-endpoints.md)). Only operator endpoints write that setup today.
- A workspace's provider tenant and sending domains are provisioned by the operator; a workspace a user creates cannot send until the operator sets them up ([ADR 0034](0034-ses-adapter-and-event-ingestion.md), [ADR 0035](0035-sender-replication-and-operator-endpoints.md)).
- The dashboard marks a workflow's bounces "High" at 2% of at least 100 sent. That is a hint and holds nothing.

As [ADR 0034](0034-ses-adapter-and-event-ingestion.md) records (facts checked 2026-11-11), SES publishes a tenant's status changes to the EventBridge default bus; [ADR 0037](0037-provider-region-per-workspace.md) keys them by the tenant and the event's Region.

## Decision

### Terms

- A **sender-protection hold** stops a workspace's mail for the sake of the shared provider account. There are two: the **tenant hold**, while SES has paused the workspace's tenant, and the **rate hold**, ADR 0024's auto-pause, while our own check finds a stream's bounce or complaint rate too high. Both hold messages as `waiting:sender_protection`, and the user can lift neither.
- A **pause** is only the user's control of [ADR 0044](0044-optional-send-approval-with-pause-and-rollback.md) (`waiting:paused`).
- A **kill switch** is the operator's emergency stop. It skips.

### The order of the checks in `claimSend`

`claimSend` checks a `queued` message in this order. Each check runs only when the ones before it passed. Final skips come first, so a held message is one that would otherwise be sent, and nothing is reserved from the budget for a message that is then skipped or held.

| # | Check | Outcome on failure | Built by |
| --- | --- | --- | --- |
| 1 | The run is not stopped (the workflow is active in the run's activation epoch, the run has not exited), and its version is not withdrawn | `skipped:workflow_stopped` or `skipped:version_withdrawn` | built (stopped); ADR 0044 row P4 (withdrawn) |
| 2 | The customer is eligible: exists, has an address, not unsubscribed, not suppressed, and has not reached the workflow's goal | `skipped:<reason>` | built; the goal when [ADR 0045](0045-saved-audiences-and-the-condition-language.md)'s goals are built |
| 3 | The `from` address is on a verified sending domain of the replica | `skipped:sender_not_verified` | built |
| 4 | Neither the operator's global kill switch nor the workspace's kill switch is on | `skipped:kill_switch` | row SP6 below |
| 5 | No sender-protection hold applies to the message's stream: no tenant hold, and no rate hold | `waiting:sender_protection` | rows SP1 (tenant hold) and SP3 (rate hold) |
| 6 | Neither the workflow nor the project is paused by the user | `waiting:paused` | ADR 0044 row P3 |
| 7 | A unit of the workspace budget is reserved from an unexpired local lease of the current period. Each lease grant draws from exactly one source, the period's allowance or one credit grant, so the reservation records that source | lease empty: return `budget_needed` without claiming, and the caller asks `WorkspaceBudget` for a lease outside the transaction; when `WorkspaceBudget` refuses because the workspace has neither allowance nor unexpired credits left: `waiting:plan_limit` | [ADR 0013](0013-workspace-budget-and-plan-limits.md), with [ADR 0063](0063-budget-before-billing-and-credits.md)'s sources |
| 8 | Claim: the attempt ID, the lease, and `sending` | | built |

- This replaces ADR 0011's order, which reserved the budget first. A reservation made before a check that fails would have to be released in the same transaction; reserving last means it never has to be. A released reservation, and a lease's unused units when the lease settles, return to the one source its lease grant drew from, and lapse if that credit grant has expired or that period has ended ([ADR 0063](0063-budget-before-billing-and-credits.md)).
- A slice that builds one of these checks inserts only its own step, at its place in this table. It adds a test that a message failing both its step and an earlier built step gets the earlier step's outcome, and a test that a message failing both its step and a later built step gets its own. When the later step is not built yet, that slice's test is written by the slice that builds it.
- The kill switch skips rather than holds ([ADR 0044](0044-optional-send-approval-with-pause-and-rollback.md)): it is the operator's emergency stop, and mail it stops must not go out later when it is turned off.
- A sender-protection hold comes before the user's pause, so a message both would hold records the cause the user cannot lift. When either is lifted, its released messages pass every check again, and a message still held by the other waits again under its reason.
- Every `waiting` reason shares ADR 0044's `first_waiting_at`, set once when a message first enters `waiting` and never reset. 72 hours after it, a message still waiting becomes `skipped:` with the reason it waits for (`skipped:paused`, `skipped:sender_protection`, `skipped:plan_limit`), so old mail is not released days later. ADR 0044 row P3 builds that move, and these holds reuse it.
- A message in `sending`, `unknown`, or `accepted` is never touched by a hold, a pause, or a kill switch, so none of them can cause a resend ([ADR 0007](0007-core-invariants.md)).

### The two holds

| | Tenant hold | Rate hold |
| --- | --- | --- |
| Set by | SES pausing the workspace's tenant (`Sending Status Disabled`) | our rate check, when a stream's bounce or complaint rate reaches the pause threshold |
| Scope | every stream of the workspace | one stream of the project |
| Stored in | the control plane, replicated to each project store in the sender replica | the project store |
| Lifted by | SES re-enabling the tenant (`Sending Status Enabled`) | the operator only |
| Recorded as | workspace changes by `system` | a project change by `system`; its lift by `operator` |

### The tenant hold

- The SES adapter normalizes `Sending Status Disabled` and `Sending Status Enabled` to a provider-neutral tenant status event: the tenant, the event's Region, the status (`paused` or `enabled`), and the event's time as precisely as the event gives it. It is a second kind of output of `normalizeEvents`, beside message events. Core never names SES.
- The provider-events route finds the workspace by its provider tenant and Region in the control plane. This is a lookup across workspaces by a provider key, like matching a message event by its tags: the request is authenticated by the events secret, and the event names only the tenant. An event for a tenant no workspace has is answered 200 and ignored, as an unusable message event is.
- The control plane stores the tenant's status on the workspace: when it was paused (null when it is not) and the time of the status event last applied. The write is one conditional statement that applies an event only if its time is later than the stored one, or equal to it with the status `paused`, so retries, replays, and out-of-order delivery cannot bring back a pause SES has lifted or lift one it has not, and a tie holds.
- A change of the status increments the workspace's sender version and replicates the whole sender setup, now with the tenant hold, to every project store of the workspace. This makes the provider-events route the second writer of the sender setup, beside ADR 0035's operator endpoints, through the same port and its version rule. An event whose status is already stored replicates again without changing it, so a retry repairs a store that failed. If a store fails, the route answers 503, which EventBridge retries for up to 24 hours.
- In a project store, `claimSend` holds every message of the workspace while the replica says the tenant is paused. No SES call is made, so a known tenant pause no longer turns every send into `queued:provider_unavailable`; that classification stays for a pause we have not heard of yet.
- If a status event is lost beyond its retries, the operator replays it from the dead-letter queue. If it is gone from there too, the operator posts the tenant's current status, read from SES, to the same route as a status event timed when it was read. There is no separate operator endpoint for the status.
- The operator is alerted by the existing tenant-pause alarm of the managed infrastructure, which reads the same event at EventBridge. Core raises no alert for it.

### The rate hold

**What is counted.** The project store keeps, per stream, counters in buckets that start on each hour and at each lift of a rate hold. A message is counted in the bucket that holds its Send event's own time, as the provider reports it (not the time the event was applied, so a replayed event lands in its true hour):

- `sent`: messages with a Send event, except those the provider then dropped from a tenant or account suppression list and those it rejected, which it never attempted;
- `bounced`: of those, messages with a permanent bounce. A bounce from SES's global suppression list (`suppressionList` `global`) counts, since SES may count it too; a bounce from the tenant or account list does not, and takes its message out of `sent`;
- `complained`: of those, messages with a complaint.

Which bounces are excluded is read from the event's normalized `suppressionList`, never from the `reversal` row, which a reject and a `global` bounce write too. A message is counted once its Send event is recorded; a bounce or complaint recorded before its Send event is counted with it. A repeated event changes no counter, since each fact is written only the first time. Soft bounces and delivery delays are not counted. Buckets older than the window are pruned. The buckets keep the check to one row per hour of the window, because it runs on every Send event: a count over the messages would read the whole week's sends each time.

**The window.** The rates are taken over the buckets of the last 7 days, or over the buckets since the last lift of a rate hold of that stream if that is later. A bounce that arrives days after its send still counts against the week it was sent in, and a lift starts the count afresh in a bucket of its own instead of tripping again on the bounces that caused the hold.

**The check.** It is a pure core function of the counters and the configuration, run in every transaction of `applyProviderEvents` that changes a counter of a stream not already held:

- The bounce rate (`bounced / sent`) is judged only when the window has at least 500 sent, and the complaint rate (`complained / sent`) only when it has at least 2,500, as ADR 0024's "only above a minimum sample size" says. At 2,500 sent, 0.08% is 2 complaints, so a single complaint never holds a stream. Because the check runs on every counter change, bounces counted while `sent` was below the minimum are judged by the Send event that brings it to the minimum.
- A rate at or above its warning threshold (2% bounces, 0.05% complaints) raises an operator alert `sender_protection:warning`, at most once per stream every 24 hours (the store keeps when it last warned). At the minimum sample, 2 complaints both warn and hold, so a complaint warning alone needs more than 2,500 sent.
- A rate at or above its pause threshold (4% bounces, 0.08% complaints) sets the rate hold on the stream: its time and its cause (`bounce_rate` or `complaint_rate`), with a project change `sending_held` by `{ kind: "system" }` and an operator alert `sender_protection:held`.

**Configuration.** The thresholds, the window, the minimum samples, and the 24-hour warning interval are configuration, read by the composition root and given to the command, with the values above as defaults. Staging lowers the minimum samples to test with a handful of simulator bounces. Thresholds are configured in basis points (400 and 200 for bounces, 8 and 5 for complaints) and compared in whole numbers (for example `bounced × 10,000 ≥ sent × 400`), so a rate exactly at a threshold reaches it.

**Who lifts it.** Only the operator, through `POST /operator/workspaces/:workspaceId/rate-hold/lift` with `{ "since": <the hold's time>, "held": "release" | "skip" }`:

- It lifts, in each project store of the workspace, only a rate hold set at `since`, the one the operator reviewed; a hold set later is left in place. A repeat after a 503 lifts nothing more.
- `held` is required and says what happens to the messages waiting under it: `release` returns them to `queued`; `skip` makes them `skipped:sender_protection`. The store records the choice with the lift, and its wake applies it in the bounded batches below. The held mail was made for the list that caused the hold, and a leaked key's held mail is the attacker's, so the operator decides it, not a default.
- It records a project change `sending_hold_lifted` by `{ kind: "operator" }`, starts the stream's next bucket, and answers like ADR 0035's endpoints (200, or 503 with the projects that failed). It does not touch the tenant hold.

`sending.resume` and `workflows.resume` lift only the user's pause, and no action of the API lifts a sender-protection hold:

- the rates protect the reputation of a provider account every workspace shares, so the workspace whose list caused them is not the one to decide they are fine;
- the user's own AI holds the API credential, and an AI that caused the bounces must not be able to resume them.

**Workspace or project.** ADR 0024 counts per workspace stream, because one workspace is one SES tenant. This ADR counts in the project store, where the facts are recorded in the same transaction, and holds the project's stream. While a workspace has one project the two are the same. The change that lets a workspace have a second project must move the count to a workspace aggregate: each project store reports its buckets to one workspace-level owner, which runs the same pure check, decides the hold, and replicates it to every project store in the sender replica, as the tenant hold is. This is listed with the suppression limitation in [docs/architecture.md](../architecture.md).

**Per stream.** Rates and holds are per stream. Every workflow message is `marketing` today, so a rate hold holds every workflow message of the project. How holds apply to a transactional stream (which [ADR 0013](0013-workspace-budget-and-plan-limits.md) refuses synchronously at the plan limit rather than holding) is decided by the ADR that adds it, which also gives messages their stream.

**Self-hosted installations.** The rate hold runs there too, with the same defaults, because a self-hoster's SES account can be paused just the same. The self-hoster is the operator: operator alerts are a no-op there unless they wire them, so they see a hold in the dashboard and `sending.get`, and they lift it with the same endpoint, which needs `OPERATOR_TOKEN` set. Without it, held mail is skipped after 72 hours. They may change the values by configuration. The tenant hold applies only where workspaces have SES tenants; there, core raises no alert for it, so a self-hoster wires the tenant status event to their own alarm.

### Releasing held messages

- Release is driven by the store's own state, not by the lift: while no sender-protection hold applies to a stream and it has `waiting:sender_protection` messages within their 72 hours, the store's wake moves them back to `queued` (or, after a rate lift with `skip`, those that were waiting at the lift to `skipped:sender_protection`) in bounded batches, oldest first, over ADR 0044's index on messages by `(state, reason, workflow)`. Each batch checks the holds again first, so a hold set between batches stops the rest. Each released message passes every check of `claimSend` again, so an address suppressed by the bounces meanwhile is skipped.
- Every write that can clear a hold (a replica applied to the store, an operator lift) registers a wake for now in its own transaction, as every state with a deadline does ([ADR 0011](0011-run-scheduling-and-delivery.md)), so the next wake is not the 72-hour deadline.
- A store whose replica still holds after the control plane lifted the tenant hold keeps holding until a replication or resync reaches it; then its wake releases.
- Held runs keep advancing (ADR 0044), so one customer can have several messages released together, oldest first. This is accepted as for the user's pause.

### The kill switches

- The operator has a global kill switch, a deployment configuration value, and a per-workspace kill switch, set by `PUT /operator/workspaces/:workspaceId/kill-switch` with `{ "on": boolean }`, stored on the workspace in the control plane and replicated in the sender replica. Either one makes `claimSend` skip the message as `skipped:kill_switch` (step 4).
- The per-workspace switch is the fast tool. The global one takes a deploy or a restart to change; it is for an account-wide emergency, and while it is on, every message claimed is skipped.
- They are separate from the user's pause and from the holds. The per-workspace switch replaces the interim emergency stop of deleting a workspace's sending domains.
- A change of the per-workspace switch is a workspace change by `operator` (`kill_switch_changed`, with the value after).

### What the user and their AI see

- `sending.get` (ADR 0044) gains `holds`: a list of `{ cause, since }`, where `cause` is `provider_tenant`, `bounce_rate`, or `complaint_rate`, empty when nothing holds the project's sending; and `killSwitch`: true when either kill switch stops it. They tell the user why mail waits or was skipped and that the user cannot lift it. They hold no rate, count, address, or provider text. Any caller with `read` sees them, including members, who do not see workspace changes.
- The reasons `waiting:sender_protection`, `skipped:sender_protection`, and `skipped:kill_switch` appear in messages and step logs like the others.
- Workspace admins are mailed at a warning and at a hold once the admin notifications of [ADR 0013](0013-workspace-budget-and-plan-limits.md) (80% and 100% of the allowance) are built, through the same path. Until then, the dashboard shows the hold, and on the managed service the operator, who is alerted, contacts the workspace.

### Records and alerts

- [ADR 0057](0057-a-change-record-for-recent-changes.md)'s changes gain `sending_held` and `sending_hold_lifted`, with the cause and the stream (null for the tenant hold, which holds every stream), and `kill_switch_changed`. A rate hold and its lift are project changes in `changes`. A tenant hold and its lift are workspace changes in `workspace_changes` by `{ kind: "system" }`, whether SES's event or the operator's replay of SES's status made them. `kill_switch_changed` is a workspace change by `{ kind: "operator" }`. `changes.list` lists them all; workspace changes stay admin-only, as ADR 0057 decides.
- [ADR 0038](0038-operator-alerts-through-the-outbox.md)'s alert conditions gain `sender_protection:warning` and `sender_protection:held`. Their incident key is the provider, the condition, a null `providerReason`, the window, and the workspace's ID: each is about one workspace and the operator acts on each, unlike the provider conditions, whose key holds no workspace so that one provider outage is one alert. The occurrence names the message whose event changed the counter.

### What this does not protect against

- It is reactive. Mail claimed before the bounces and complaints arrive goes out, and the deliveries queue paces sends per provider account, not per workspace, so one workspace can use the account's whole rate until a hold is set.
- A stream below the minimum sample is not judged: a workspace that sends fewer than 500 a week is never held on its bounces, nor one under 2,500 on its complaints. Taking each rate over at least its minimum sample (`bounced / max(sent, 500)`) would hold such a stream at 20 bounces; that changes ADR 0024's "only above a minimum sample size" and is left to the maintainer.
- The rate is per workspace. Many small workspaces each under the thresholds can still raise the account's rates together; only SES's own account review sees that.
- A pause of the whole SES account, not one tenant, has no hold: its sends fail as `unavailable` as today, and the global kill switch is the tool.
- A user who creates another workspace starts with empty counters and no hold. Today that workspace cannot send until the operator provisions its tenant and domains, so the operator does not provision it for a user whose workspace is held. The ADR that lets users set up sending themselves must carry a user's holds to their other workspaces.

### ADR 0044's pause and rollback design

The sections "Pause and resume" and "Rollback" of [ADR 0044](0044-optional-send-approval-with-pause-and-rollback.md), with its amendments of 2026-11-19 ([ADR 0050](0050-preview-then-confirm-for-sending-actions.md)), 2026-11-23 ([ADR 0057](0057-a-change-record-for-recent-changes.md)), and 2026-11-24 ([ADR 0060](0060-send-approval-off-by-default-now.md)), are adopted and become Accepted, with two changes this ADR makes: where "Pause and resume" puts the pause check last in `claimSend`, it is step 6 of the order above (the kill switches and the holds come before it, the budget after); and the kill switches it calls still open are decided here.

## Implementation plan

Nothing is built by this ADR. Each row starts with its failing tests and leaves `main` working. Migration numbers are assigned when each row merges. B4's deploy gate needs rows SP1 to SP4; SP5 shows the holds; SP6 replaces the interim emergency stop. SP1 and SP3 need ADR 0044's P3 first (`first_waiting_at`, the 72-hour move, the release batches, and `sending.get`); SP2 needs SP1, SP4 needs SP3, and SP6 needs nothing and can go first.

| Row | Builds | Failing tests first |
| --- | --- | --- |
| SP1 `feat: hold a workspace's sending while its replica says the tenant is paused` | the tenant hold in the control plane and the sender replica; step 5 in `claimSend` for it; release by state; `waiting:sender_protection` and `skipped:sender_protection`; `holds` in `sending.get` | a replica with the tenant hold holds the next message of the project as `waiting:sender_protection` without a provider call; a replica without it releases the messages oldest first and each sends once after the recheck; a held message of an unsubscribed customer or an unverified sender is skipped with that reason; a message both held and paused waits as `sender_protection`, and a user resume does not release it; 72 hours after first waiting, `skipped:sender_protection`; a hold set between two release batches stops the rest; a message in `sending` or `unknown` is untouched; `sending.get` shows the hold with no provider text |
| SP2 `feat: apply SES tenant status events to the workspace` | the tenant status event from the SES adapter; the route's lookup by tenant and Region; the conditional write of the status and its time; replication; the workspace changes | a `Disabled` event holds the next message of every project of the workspace and an `Enabled` event releases it; an older event after a newer one changes nothing, and an equal time holds; a repeated event replicates again and a failed store answers 503; an event for an unknown tenant or another Region is ignored; the changes are by `system`; isolation: an event for workspace A's tenant holds nothing in workspace B |
| SP3 `feat: hold a project's stream on its bounce and complaint rates` | the buckets per stream; the pure check, run on every counter change; the configuration and its defaults; the rate hold; the operator's `rate-hold` endpoint with `since` and `held`; the project changes | 19 bounces of 500 sent do not hold and 20 do; 2 complaints of 2,500 sent hold and 1 does not; 30 bounces of 400 sent do not hold; 25 bounces among 499 sent hold on the 500th Send event; a bounce recorded before its Send event holds when the Send event arrives; a tenant- or account-list bounce and a reject count in neither `sent` nor `bounced`, and a `global` bounce counts; a soft bounce does not count; a duplicate bounce event changes no counter; a bounce of a message sent 8 days before, by the event's own time, does not count; the hold commits in the transaction of the event that crosses the threshold, so the next claim is held; `sending.resume` and `workflows.resume` leave it held; the lift with `release` releases the messages, with `skip` skips them, and with another `since` lifts nothing; after a lift, bounces of messages sent before the hold do not count; an `Enabled` tenant event during a rate hold releases nothing, and a rate lift leaves a tenant hold in place; a call without the operator token is refused; a failed store answers 503 and a repeat is safe; the configured values replace the defaults; isolation: a rate hold in workspace A holds nothing in B, and a lift for A leaves B held |
| SP4 `feat: warn and alert on bounce and complaint rates` | the alert conditions with the workspace in their key; the 24-hour warning interval and its stored time | 10 bounces of 500 sent warn and 9 do not; 3 complaints of 5,000 sent warn without holding; a second warning within 24 hours is not raised; a hold raises `sender_protection:held`; holds in two workspaces in one window raise two incidents; an alert carries IDs and codes only |
| SP5 `feat(dashboard): show a sending hold and why` | a banner on Overview and Sending safety from `sending.get`; the copy for the new reasons; DESIGN.md | the banner names the cause and says the user cannot lift it; the reasons have labels |
| SP6 `feat: the operator's kill switches` | the global switch in configuration; the per-workspace switch in the control plane and the replica; step 4 in `claimSend`; `killSwitch` in `sending.get`; the runbook replaces the interim emergency stop | either switch skips the next message as `skipped:kill_switch` with no provider call and no reservation; a killed message with an unverified sender is skipped as `sender_not_verified`; turning it off releases nothing that was skipped; the change is by `operator`; a call without the operator token is refused; a failed store answers 503; isolation: A's switch does not stop B |

## Consequences

- On the managed service, a workspace whose list bounces or draws complaints stops sending, usually before SES pauses its tenant, and a tenant SES pauses stops sending at once, without a failed provider call per message. Its mail waits up to 72 hours, then is skipped. The limits of this are listed in "What this does not protect against".
- A user cannot lift a rate hold. Their mail waits for the operator, who must be reachable; a hold the operator does not lift within 72 hours skips the held mail. That is the intended trade: the reputation of the shared provider account comes first.
- New state: the tenant status and its event time, and the per-workspace kill switch, in the control plane and the sender replica; the buckets, the rate hold, and the time of the last warning per stream in the project store; the reasons `waiting:sender_protection`, `skipped:sender_protection`, and `skipped:kill_switch`; the change kinds `sending_held`, `sending_hold_lifted`, and `kill_switch_changed`; two alert conditions.
- No new `api` action. `sending.get` gains `holds` and `killSwitch`, with REST, MCP, OpenAPI, and docs parity ([ADR 0005](0005-api-and-mcp-parity.md)). Two operator endpoints are added.
- The minimum sample size, Open in ADR 0024, is resolved.
- The count is per project, which is correct only while a workspace has one project; the change that allows a second project moves it to a workspace aggregate.
- Open: the window and minimum samples are tuned in use, by configuration, without a new ADR, and the thresholds stay ADR 0024's; pacing per workspace, a check across all workspaces of a provider account, and a hold for an account-level pause, each revisited on evidence.

Amendment (2026-11-28, [ADR 0039](0039-runtime-sending-domain-provisioning.md), Accepted): a user's holds are carried by the domain claim. A workspace claims no sending domain while a workspace not yet purged with the same creator, or a workspace of its organization, has a tenant hold or the per-workspace kill switch set, both kept in the control plane. A rate hold stays in the project store and is carried by the operator setting the kill switch.

Amendment (2026-11-30, [ADR 0068](0068-organization-billing-and-plan-changes.md), its amendment of 2026-11-30): for the public launch the maintainer accepted going without the auto-pause (rows SP1 to SP4), which B4's deploy gate needs. The rest of the gate stands.
