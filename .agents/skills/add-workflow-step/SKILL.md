---
name: add-workflow-step
description: (Draft until first real use.) Add or change a workflow step type (trigger, delay, condition, send email, send outbound webhook, exit, or a new one). Use when changing how a workflow step validates, executes, retries, logs, or behaves in test runs.
---

# Add or change a workflow step type

Read "Workflow execution" and "Outbound webhooks" in `docs/architecture.md` first. Step types live in `core/engine/steps/`. MVP step types are fixed by [ADR 0015](../../../docs/decisions/0015-mvp-scope.md); a new step type outside that list needs an ADR first (use `write-adr`). Time-based triggers follow [ADR 0016](../../../docs/decisions/0016-time-based-triggers.md).

## Define the step

- **Definition schema**: the step's configuration, validated when a workflow version is saved, not at run time.
  - Define it once in `core/src/engine/definition.ts` and add it to `workflowStepSchema`.
  - Do not edit the API's read schema: `workflowDefinitionViewSchema` is derived from it by `structuralSchema`, and a field type `structuralSchema` does not support throws at load until it learns that type.
  - Tightening limits and refinements is safe for saved versions. Removing a step type, literal, or enum value, or making an optional field required, also narrows the view and breaks reading older versions, so it needs a migration.
  - Add the step to `workflowStepExamples` in `core/src/testing.ts` (it fails to compile until you do), with every top-level optional field set; the tests then read it back through the API and storage.
  - Update the published contract snapshot with `pnpm vitest run core/test/workflow-contract.test.ts -u` and review its diff: it is what clients see.
- **Dashboard node**: add `apps/dashboard/src/workflows/nodes/<type>/` meeting `nodes/contract.ts` (its label, fields, reading and making a step, its node line, its panel in view and edit mode) and register it in `nodes/registry.tsx`; the dashboard does not typecheck until it is registered. Change no other node type and no view, with one exception: "In short" (`InShort.tsx`) tells a run in sentences about its conditions, exit and sends, so a new type that sends email or ends the run needs a line there too ([ADR 0065](../../../docs/decisions/0065-workflow-diagram-with-node-modules.md)).
- **Execution**: what the step reads (always the current customer state, through `ProjectTx`) and what it writes. A step runs inside a `ProjectExecutor` command, so it performs no external I/O; sends and HTTP calls go through the outbox and the delivery consumer ([ADR 0011](../../../docs/decisions/0011-run-scheduling-and-delivery.md)).
- **Side effects**: any send or HTTP call uses an idempotency key derived from `(project, run, step)`.
- **Retries**: which failures retry, with what backoff, and what counts as an unknown outcome.
- **Test-run behaviour**: delays are skipped; side effects follow "Test runs" in `docs/architecture.md` (proposed: emails only to the given test recipient, outbound webhooks only on opt-in with a test marker header, no metering).
- **Stable step ID**: run state refers to the definition's stable step ID, never to array positions or display names. Time and IDs come from `Clock` and `IdGenerator`. Changing the meaning of an existing step type is a new step type or a migration.
- **Step log**: the outcome and a machine-readable reason for every path, including skips, for example `skipped:suppressed` or `exited:goal_met`.

## Checklist

- [ ] Running workflows keep the definition version they started with, and new code reads existing run rows correctly.
- [ ] Replaying the same step does not repeat side effects.
- [ ] Sends recheck eligibility in `claimSend` immediately before sending: unsubscribe, workspace suppression, the workflow goal (a met goal exits the run with `exited:goal_met`), workflow still active in the run's activation epoch, run not exited, and kill switches.
- [ ] Send email steps rewrite links into signed click-tracking redirects to destinations fixed at send time (see "Click tracking" in `docs/architecture.md`).
- [ ] Outbound HTTP follows the outbound webhook rules: HMAC signing, idempotency key, timeout, retries, SSRF protection, secrets never logged.
- [ ] Every path writes a step log entry that answers "why was this (not) sent?".
- [ ] The step can be created and inspected through the API and MCP (use `add-api-action` if the schema surface changes).
- [ ] Tests cover normal execution, retries, replays, test runs, re-entry policies, plan limits (`waiting:plan_limit`), and cancellation (customer deleted or workflow stopped while waiting).
- [ ] Run the `check-tenant-safety` skill on the diff.
