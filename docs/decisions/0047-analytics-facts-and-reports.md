# 0047. Analytics from message facts: idempotent first-time facts, reports by grouping in the project store, and conversions in a run's conversion window

- Status: Proposed. That members see recipient-level engagement within the retained window, report days in the project's timezone, and a conversion window of 7 days by default and 30 at most are the maintainer's decisions of 2026-11-19; the first release's goal subset, in the goal-subset amendment under Conversions, is the maintainer's decision of 2026-11-22; a fact retention of 90 days in the first release and releasing re-entry during the conversion window are the maintainer's decisions of 2026-11-20. The points listed as Accepted in the [sending-figures amendment of 2026-11-22](#amendment-of-2026-11-22-sending-figures) are the maintainer's decisions of 2026-11-22. Those are Accepted and not reopened.
- Date: 2026-11-19
- Amends: [ADR 0023](0023-customer-deletion-and-replay.md) (deletion also removes engagement records and experiment assignments), [ADR 0017](0017-workflow-re-entry-and-stop.md) (a run in its conversion window does not hold the re-entry index)

## Context

The maintainer decided on 2026-11-19 that analytics must work properly: "how many of this email went to whom today", and whether a drip of audience-filtered sends worked, must be answerable from Claude Code and later the dashboard. No ADR covers analytics.

Facts:

- Built at `6ea2d7a`: `metrics.get` returns project-wide totals (billable emails, delivered, bounced, complained), and `messages.list` lists one customer's messages. Provider events advance a message's delivery status in a fixed order and never regress ([ADR 0034](0034-ses-adapter-and-event-ingestion.md)). Duplicate provider webhooks must not inflate metrics (check 4 of the [first validation milestone](../architecture.md#first-validation-milestone)).
- SES sends its Send event after acceptance, sometimes late; a Send event after 72 hours is not billed ([ADR 0012](0012-unknown-outcomes-and-metering.md)). Our own `claimSend` and the provider response are always recorded first.
- Analytics Engine is sampled and operational only; D1 holds exact cross-project roll-ups; the project store holds everything per project ([ADR 0010](0010-project-data-store.md)). A DO holds at most 10 GB, with an alert at 70%.
- Goals are rechecked before each send; evaluating them when an event arrives is Proposed ([Goal](../architecture.md#goal)).
- Engagement records come from [ADR 0046](0046-open-tracking-and-machine-open-classification.md); experiment measurement is [ADR 0048](0048-ab-experiments-in-send-steps.md).

## Decision

### Message facts

The message row (one per `(run, step)`, already unique) carries:

- **Dimensions:** `workflow_id`, `workflow_version`, `step_id`, `variant_id` ([ADR 0048](0048-ab-experiments-in-send-steps.md)), `template_id` once templates are their own resources, `post_conclusion` (created after its experiment was concluded, [ADR 0048](0048-ab-experiments-in-send-steps.md)), and the saved audience IDs of the run's trigger ([ADR 0045](0045-saved-audiences-and-the-condition-language.md)). A broadcast is a workflow, so its ID is the `workflow_id` ([ADR 0049](0049-broadcasts-as-generated-workflows.md)).
- **Cohort time:** the message stores `claimed_at` once, at its first `claimSend` (a later claim does not change it; it is the `first_attempted_at` the message row already has, see the [sending-figures amendment of 2026-11-22](#amendment-of-2026-11-22-sending-figures)), and `cohort_at = COALESCE(claimed_at, created_at)`, so a message never claimed (skipped or waiting before any claim) falls in the period it was created. Reports put a message in the period of its `cohort_at`, so every rate has its denominator in the same set. The provider's Send event does not move it.
- **First-time facts:** nullable timestamps `accepted_at` (our provider response), `sent_at` (the first Send event, billed or not; see the [sending-figures amendment of 2026-11-22](#amendment-of-2026-11-22-sending-figures)), `delivered_at`, `delayed_at`, `soft_bounced_at`, `bounced_at`, `complained_at`, `rejected_at`, `first_open_at`, `first_human_open_at`, `first_click_at`, `first_human_click_at`, `unsubscribed_at` (through this message's link, [ADR 0036](0036-one-click-unsubscribe-links.md)), and `converted_at`; plus `open_count` and `click_count`, capped at `ENGAGEMENT_MAX_COUNT_PER_MESSAGE`; plus the final state and reason (`skipped:suppressed`, `failed:outcome_unknown`, and so on) and `tracked_opens` and `tracked_clicks` ([ADR 0046](0046-open-tracking-and-machine-open-classification.md)).
- **Idempotence.** A fact is written only when its column goes from null to a value, in the transaction of the event that causes it, and an engagement record is applied once per event ID. Nothing is ever taken back: a duplicate provider event, a redelivered queue message, or a repeated open changes no count, because counts are derived from the facts.
- Per run: entries, skips by reason (re-entry, audience), and exits by reason, from the run and entry rows that exist.

### Reports by grouping, no counters yet

- Every report is a `GROUP BY` over message rows, filtered by `cohort_at` range and dimensions, counting non-null facts and states, with an index on `(workflow_id, cohort_at)` and one on `(cohort_at)`. Rates are computed from those counts: delivery, bounce, complaint, human open and human click (over tracked messages only), unsubscribe, conversion.
- Hourly or daily counters and their rollups are deferred until the load test shows grouping is too slow at the largest tier.
- **Days** are built in the report's `timezone` (the project's by default; maintainer's decision) from `cohort_at`, which is an exact instant, so any zone, including half-hour offsets, is exact. Until a project has a time zone setting, the default is UTC ([sending-figures amendment of 2026-11-22](#amendment-of-2026-11-22-sending-figures)).
- **Activity view** ("how many clicks today", whatever the send date) groups engagement records by their own time, within their retention.
- No workspace-wide report: reports are per project. A workspace view is a later decision.

### Conversions

- A conversion is the run's goal being met. The goal is evaluated when an event or customer update for that customer arrives (the Proposed rule of [Goal](../architecture.md#goal) becomes part of this decision), as well as before each send.
- **Conversion window.** A workflow with a goal has a `conversionWindow` (ISO 8601 duration, default `P7D`, at most `P30D`; maintainer's decision). After its last send step (a message sent, or `skipped:holdout` from [ADR 0048](0048-ab-experiments-in-send-steps.md)), the run does not end: it waits in the state `waiting:conversion_window` until the window ends (`completed`) or the goal is met (`exited:goal_met`). This is an ordinary wait of the engine, with no separate watch index.
- While a run waits in its conversion window, its `workflow_entries` row is no longer `active`, so re-entry policies ([ADR 0017](0017-workflow-re-entry-and-stop.md)) treat the run as ended (the maintainer's decision of 2026-11-20); stop and rollback end it like any waiting run.
- **Message attribution is last touch:** the conversion sets `converted_at` on the run's last message with `accepted_at` before the conversion. A goal met before any message was accepted is counted on the run as `convertedBeforeSend`. **One event credits at most one run per workflow:** when one event meets the goal of several runs of the same workflow (a run in its conversion window and a newer run of the same customer, or runs under `always`), only the run that started latest is credited with the conversion and its message fact; the others exit `exited:goal_met` without a conversion, so a workflow's conversions are not counted twice. Experiments measure differently, by intent to treat from assignment ([ADR 0048](0048-ab-experiments-in-send-steps.md)); the two answer different questions and reports label which one they show.

- **Amendment (2026-11-22; the maintainer's decision of that day): the first release builds a subset of goals,** a match on the event's name since the run started, with no property filter; a user who needs one sends a distinct event name, and filters can be added later. A goal is `{ event, operator: "performed", since: "run_start" }`, one predicate of [ADR 0045](0045-saved-audiences-and-the-condition-language.md)'s grammar, with no property filter; any other goal is a validation error until the condition language is built.
  - It is decided when the event is ingested, in that transaction, and before the event starts new runs: every run of the customer that is running or waiting, its conversion window included, that is not stopped, as `isRunStopped` decides ([ADR 0017](0017-workflow-re-entry-and-stop.md), [ADR 0044](0044-optional-send-approval-with-pause-and-rollback.md)), and whose pinned version has that goal event, exits `exited:goal_met`. A stopped run never sends again and is neither exited nor credited; a quarantined run is exited like any other, so releasing it later cannot send to a customer who met the goal. Which run and message get the conversion follows the rules above, with at most one run credited per workflow. An event therefore never converts a run it starts.
  - A run exists from its start, so every later goal event is seen at ingest. The subset needs no `customer_event_stats` and is never unknown. Its pre-send check is that the run has not exited: a message queued before the goal event and claimed after it is skipped with `skipped:goal_met`, while a message already being sent goes out. "Since the run started" means received after it: the event's own timestamp is not used, and a replayed event changes nothing because ingest returns on a duplicate before any other work.
  - The pull requests that build goals and conversions no longer depend on the condition language. `customer_event_stats`, its name cap, and its backfill come with the first `within` predicate. The grammar is unchanged, and goals that take any condition come with the condition language.
  - A run row carries its version's goal event from its start, with an index by customer and goal event, so ingest finds the runs to exit with one read of runs and one of their workflow rows, and loads no definitions.

### Per-link click counts

Amendment (2026-11-22): `metrics.workflow` gives, for each send step of a version, its links with their index, URL (none when the `href` is not a link URL), whether the current rules rewrite it (and if not, which rule of ADR 0055 leaves it), unique messages with a human click among the messages of the runs started in the period, and total human clicks; machine clicks are in neither. A link with recorded clicks always shows them; a link the rules leave as written with no recorded click shows no counts instead of zeros. The links and their indexes are listed from the step's HTML in the pinned version ([ADR 0055](0055-links-rewritten-for-click-tracking.md), Proposed) and joined to engagement records by `link_index`. No action is added, and nothing is stored per link. Link counts come from engagement records and so cover only their retention, which is shorter than the facts'; the response says from when they are complete. This settles "per-link click reports", which was listed as open under Consequences.

### Retention and storage

- **Message fact rows** are kept for `MESSAGE_FACT_RETENTION` after `cohort_at` (90 days in the first release, the maintainer's decision of 2026-11-20: the longest conversion window plus a 60-day engagement tail; configuration). After it, the row is archived ([ADR 0010](0010-project-data-store.md)) and leaves the store; engagement for it is dropped and counted (`engagement_dropped_expired`). Reports cover about the last 90 days. The 13 months of [Data placement](../architecture.md#data-placement-and-retention) for messages is pending the load test, and so is any longer report history.
- **Engagement records** are kept for the hot window (`ENGAGEMENT_RECORD_RETENTION`), then archived with raw clicks.
- Storage budget at the largest tier (1M emails and about 8M events per month, [ADR 0014](0014-pricing-and-positioning.md)). Estimates of 2026-11-19, not measured; the load test replaces them:

  | Data | Rows | Bytes per row with indexes (estimate) | Size |
  | --- | --- | --- | --- |
  | Message rows with facts, 90 days | 3M | 550 | 1.7 GB |
  | Engagement records, 30-day hot window, about 1.5 per email | 1.5M | 180 | 0.3 GB |
  | Experiment assignments ([ADR 0048](0048-ab-experiments-in-send-steps.md)): one per customer and experiment, kept until the experiment is concluded or ended plus `EXPERIMENT_ASSIGNMENT_RETENTION` (proposed 30 days), then archived; worst case every send in experiments that run 90 days | 4M | 150 | 0.6 GB |
  | `customer_event_stats` ([ADR 0045](0045-saved-audiences-and-the-condition-language.md)): one row per (customer, summarised name) actually performed, at most 200 names. Typical: 1M customers × 5 names; heavy: × 20 names | 5M to 20M | 70 | 0.4 to 1.4 GB |
  | Send confirmations ([ADR 0050](0050-preview-then-confirm-for-sending-actions.md)), swept after expiry | under 10k | 300 | under 0.01 GB |
  | Existing: customers (1M) and a 14-day raw event window | | | about 3 GB |
  | Total | | | about 6 GB typical, about 7 GB heavy: at the 7 GB (70%) alert |

  The heavy case reaches the alert, so the load test must measure it. The levers, in order: the event hot window, `MESSAGE_FACT_RETENTION`, `EXPERIMENT_ASSIGNMENT_RETENTION`, and the event-name cap. Every value is configuration, not code.

### Actions

`api` actions with full parity ([ADR 0005](0005-api-and-mcp-parity.md)), read-only, scope `read`, role `member`, `target: "project"`, `principal: "any"` ([ADR 0041](0041-users-memberships-and-the-user-principal.md)):

| Action | Answers |
| --- | --- |
| `metrics.get` (extended; today's totals stay the default) | Counts and rates over `from`/`to` with `interval` (`day`, `week`, `none`), `timezone`, `groupBy` (`workflow`, `version`, `step`, `variant`, `audience`), and the same dimensions as filters; each rate with its count, its denominator, and the denominator's name; skipped and failed counts by reason; `caveats` (`opens_unreliable`; `audience_groups_not_additive`, because a message can come from several saved audiences) |
| `metrics.workflow` | One workflow's funnel by version, over the runs started in the period: each version's first run, entries, skips by reason, exits by reason, conversions, and per-step and per-variant counts |
| `messages.list` (extended) | Recipient-level rows: `customerId` becomes optional, and the filters above plus `state`, `reason`, `engagement` (`opened`, `human_opened`, `clicked`, `human_clicked`, `converted`, `unsubscribed`, `bounced`, `complained`), and a cursor are added. Each row has the customer's external ID, the dimensions, the state and reason, and the facts |
| `messages.get` (extended) | Adds the facts and the message's engagement records (time, kind, class, reason, link index) |

Members see recipient-level engagement within the retained window (maintainer's decision). The user's AI answers "how did yesterday's send do?" with `metrics.get` for that workflow and day, and "who got it?" with `messages.list`.

### What the dashboard can rely on

Only the actions above ([ADR 0028](0028-frontend-and-hosting.md)): a project overview with a sentence, one chart of message counts by day, a table of its workflows, and its human opens and clicks (replaced on 2026-11-24, see Definitions: it was "a project overview with a sentence and a table of its workflows, and no chart"); per workflow and per broadcast, a Delivery section with one chart of message counts per period and the skipped and failed reasons, the funnel as per-step counts beside the steps, and the per-version and per-variant tables ([sending-figures amendment of 2026-11-22](#amendment-of-2026-11-22-sending-figures); the rules are in the dashboard's `DESIGN.md`); experiment status ([ADR 0048](0048-ab-experiments-in-send-steps.md)); drill-down to recipients and a message's timeline; the opens caveat always shown beside human opens, which are estimates (replaced on 2026-11-24: it was "opens always shown as estimates beside human opens").

### Privacy and pricing

- Customer deletion ([ADR 0023](0023-customer-deletion-and-replay.md)) deletes the customer's messages with their facts, their engagement records, and their experiment assignments. Reports are computed from what remains, so a report over a past period can change after a deletion; the API docs say so.
- Unsubscribing does not stop recording engagement on mail already sent.
- Opens and clicks are not events: they do not count toward the event cap ([ADR 0013](0013-workspace-budget-and-plan-limits.md)) and are not billed. Analytics adds no plan feature or price ([ADR 0014](0014-pricing-and-positioning.md)). Retention values are configuration.

## Amendment of 2026-11-22: sending figures

The maintainer asked on 2026-11-22 for sending figures that are easier to analyse, by a person in the dashboard and by their AI through the same actions, and accepted the points under "Accepted" the same day. Only those points are decided by this amendment. The points under "Definitions the first slices build to" are Proposed, as is everything else in this ADR that is not named as Accepted. Where this section and the text above differ, this section holds. It changes none of the decisions accepted on 2026-11-19 and 2026-11-20. It defers one: the project's time zone as the default waits for a project time zone setting, which does not exist yet. That setting, and the record of live changes that "went live" waits for, are open.

Facts at `0689c01`: the message row has `first_attempted_at`, set at the first claim and not changed by a later one (for rows older than store migration 3, the latest attempt known then), but no workflow, version, or fact timestamp; those are read through the run. `provider_events` keeps one row per applied provider event with its message, type, and the time we received it, including a Send event that arrived too late to be billed. The step log keeps each state a message entered. An unsubscribe is recorded on the customer only. No project has a time zone setting. When a version went live is not recorded ([ADR 0044](0044-optional-send-approval-with-pause-and-rollback.md)'s live changes are not built).

### Accepted

- **`sent`, not billable.** A period report names its count `sent`, never billable. `billableEmails` stays the ledger's total and the only billing figure.
- **Rates state their denominator.** Every rate in `metrics.get` and `metrics.workflow` is an object with its count, its denominator, the denominator's name, and the value.
- **`delivered` by the fact.** `metrics.get`'s `delivered` counts the first-time fact `delivered_at`, not the final delivery status, and the action's description says so.
- **Intervals.** `interval` is `none`, `day`, or `week`, a week starting on Monday in the report's time zone.
- **Time zone.** `timezone` is an explicit input, an IANA name, UTC by default, and every answer repeats the zone it used. The project's zone becomes the default when projects get a time zone setting, as decided on 2026-11-19. Until then the dashboard sends the browser's zone and shows it.
- **`firstRunAt` for "went live".** `metrics.workflow` gives each version's `firstRunAt`. Until live changes are recorded, "since v3 went live" is read as "since v3's first run".
- **Dashboard principles.** The Workflow page has tabs, and its Delivery section is on a Metrics tab. (Replaced on 2026-11-24, the maintainer's decision of that day, after Customer.io's automation page as a reference only: it was "The Workflow page gets a Delivery section, with no tabs yet." A pending approval stays in view above the tabs; the tabs, their order and their addresses are the dashboard's design, in its `DESIGN.md`.) One chart type is allowed: stacked columns of message counts per interval. A mark on a workflow with a high bounce share is a hint only: it pauses nothing, and [ADR 0024](0024-ses-and-sender-protection.md)'s warning level stays defined per stream. The sizes, thresholds, and colours are the dashboard's `DESIGN.md`'s to set and change.

### Definitions the first slices build to (Proposed)

These make the accepted points exact. G3a to G3c of the plan build to them; each can change before its pull request merges without a new ADR, and is decided when the maintainer accepts it.

- **Cohort time.** `claimed_at` is the existing `first_attempted_at`; no second column is added. `cohort_at` is `COALESCE(first_attempted_at, created_at)`.
- **A fact's time is ours.** A first-time fact holds the time we applied its event, not the provider's event time, so a fact written as events arrive and one backfilled from `provider_events` mean the same. A rule that needs the provider's own time of an event ([ADR 0046](0046-open-tracking-and-machine-open-classification.md)'s prefetch rule uses the provider's delivery time) stores that time itself; `delivered_at` is not it.
- **`accepted_at`** is when the message first became `accepted`: by the provider's response, or by a Send event within 72 hours that resolved an unknown outcome. Its backfill reads the first `accepted` in the step log, which holds both.
- **`sent_at`** is set by the first Send event applied to the message, in time to be billed or not, and `sent` is the messages with `sent_at`. It differs from `billableEmails` in three ways: a report places a message by its `cohort_at` and the ledger by the time of the Send event; a Send event after 72 hours is sent and not billed; a reversal is sent and not billed ([ADR 0012](0012-unknown-outcomes-and-metering.md)).
- **Rates.** A rate's value is null when its denominator is 0. Delivery, bounce, and complaint rates are over `sent`, and a rate's count is taken among the sent messages, so it never exceeds its denominator. A count that is not measured yet (opens, clicks, conversions, until they are built) is absent, never 0.
- **Totals.** The `delivered`, `bounced`, and `complained` totals count every retained message with the fact, sent or not, so each can differ from the count of its rate. Moved from the final delivery status to the facts, a total can only rise: a message delivered and later complained about was in one and is in both.
- **Facts overlap; the delivery outcome does not.** Fact counts can add up to more than `sent`. Beside them a report gives each sent message exactly one delivery outcome, the first that applies of: `problem` (bounced, complained, or rejected), `delivered_ok` (delivered, with none of those), and `pending` (delayed, soft-bounced, or nothing reported yet). The three add up to `sent`. `delivered_ok` is never more than `delivered`, and the two are named apart wherever both are shown.
- **Period.** A period is the range from `from` (included) to `to` (excluded), two instants. An interval the period cuts short is marked partial. A period of more than 92 intervals, or an unknown time zone, is refused with `validation_failed` naming the field.
- **Versions.** `version` is a `groupBy` value and a filter of `metrics.get`.
- **Two cohorts.** `metrics.get` counts messages by their `cohort_at`. `metrics.workflow` takes `workflowId`, `from`, and `to`, and counts the runs started in the period and those runs' messages, so every step of a version has the same denominator; with a delay step the two sets differ, and each answer names its cohort. It has no intervals, so it takes no time zone. `firstRunAt` is the start of the version's earliest retained run, which a rollback to an earlier version does not move. Versions run at different times, so the answer carries the caveat `versions_not_concurrent`: a difference between two versions is not evidence that the change caused it.
- **Unsubscribes** are attributed to the message whose one-click link unsubscribed the customer ([ADR 0036](0036-one-click-unsubscribe-links.md)), as the fact `unsubscribed_at`. A link used when the customer is already unsubscribed records nothing. Unsubscribes from before the fact exists are not attributed.
- **Dashboard.** Every share is shown with its denominator. The chart's segments are the delivery outcomes, or, for an opens or clicks series, the tracked sent messages a person engaged with and the rest (amended on 2026-11-24, with the maintainer's direction for the Workflow page's Metrics tab: one stacked chart, one series at a time). The Overview shows a sentence, the one chart for the whole project by day, a table of workflows, and the project's human opens and clicks, each of the sent messages that could record one, the opens with the `opens_unreliable` caveat in words. (Replaced on 2026-11-24: it was "The Overview shows a sentence and a table of workflows, without a chart." The maintainer asked that day for the Overview as a home, with a 30-day chart, after Customer.io's Home as a reference only; the chart, the figures and their place on the page are the dashboard's design, in its `DESIGN.md`.)

### Plan, not a decision

G3 of the [plan](../architecture.md#plan-audiences-broadcasts-analytics-and-experiments) is split into G3a (dimensions and first-time facts on the message row, with their backfill, and no API change; an index is added with the query that reads it), G3b (`metrics.get` by period), G3c (`metrics.workflow`), G3d (`messages.list` and `messages.get` extended), and G3e (fact retention). The split can change without a new ADR.

## Consequences

- Counts are exact and idempotent by construction, from one store, with no second copy to reconcile.
- Grouping over rows costs CPU per report; it is acceptable at the sizes above and is the first thing the load test measures.
- Runs of workflows with goals live longer by the conversion window, and the step log shows `waiting:conversion_window`.
- Open: counters and rollups for history beyond the fact retention; recipient exports beyond the window; a workspace-wide view.

Amendment (2026-11-23, [ADR 0057](0057-a-change-record-for-recent-changes.md), Proposed): live changes are recorded as `activated` and `published` changes. For a version that goes live after that record exists, "since v3 went live" can read the time of the latest `activated`, `published`, or `rolled_back` change that made it live (a pause and resume does not); earlier versions, and versions whose change retention has removed, keep `firstRunAt`, and the report says which.

Amendment (2026-11-24, [ADR 0059](0059-message-event-webhooks.md), Proposed; sending them is the maintainer's decision, Accepted): opens, clicks, and the delivery events can be sent to a project's own webhook endpoints as message events. A message event is not an event in the sense of `events.track`: "opens and clicks are not events" still holds for the event cap and billing, and webhook deliveries are neither counted nor billed. Each recorded click or open is sent with the class, reason, and classifier version it was recorded with, which are never revised.
