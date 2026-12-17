# 0075. Scheduled email uses the existing send budget

- Status: Accepted
- Date: 2026-12-05
- Amends: [ADR 0016](0016-time-based-triggers.md) for scheduled email and the references to its recipient cap in subsequent decisions.

## Context

A one-time send can select more customers than a workspace can currently email. The send budget already accounts for messages across workflows and projects. The available balance can change between activation, audience selection and delivery. A separate headcount limit caused an entire scheduled send to be skipped when the plan could cover it.

## Decision

Each scheduled occurrence may select every eligible member of its saved audience. The current implementation supports one-time email. Each email uses the usual budget check when it is claimed for delivery. Where metering is enabled, exhaustion holds the affected messages under the existing plan-limit rules in [ADR 0013](0013-workspace-budget-and-plan-limits.md). Activation and selection reserve no units.

The project store persists the selected recipients in bounded batches and finishes selection before it starts runs. Retries resume from durable progress. The normal unsubscribe, suppression, cancellation and duplicate-delivery checks continue to apply.

## Consequences

The activation preview describes the schedule and the audience. It promises no particular number of deliveries. Earlier occurrences recorded as skipped for exceeding the former recipient cap retain that historical outcome. Limits on explicit customer IDs in one API request and on workflow definition size continue to apply to those inputs.
