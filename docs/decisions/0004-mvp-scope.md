# 0004. MVP scope

- Status: Superseded by 0015
- Date: 2026-11-07

## Decision

In scope:

- Customer and event APIs.
- Inbound webhooks from external services: a per-source endpoint, signature verification, and a JSON-to-event/customer mapping that the user's AI assistant drafts from a sample payload.
- Workflow steps: trigger, delay, condition, send email, send outbound webhook, exit.
- Workflow goals: a workflow-level exit condition, rechecked before each send; a run whose goal is met exits with the reason `exited:goal_met`.
- Outbound webhooks with HMAC signing, retries, idempotency keys, timeouts, SSRF protection, and secrets kept out of logs.
- Templates, unsubscribe, suppression, and an eligibility recheck immediately before each send.
- Test runs that skip delays and are marked as tests. Their side-effect rules are proposed in docs/architecture.md.
- Per-step logs that explain why a message was or was not sent.
- Click tracking: redirects with signed identifiers, destination validation, handling of scanner and bot clicks, and aggregate click metrics.
- MCP for creating, inspecting, and operating everything above.

Customer.lite does not configure external services, such as registering a Stripe webhook. The AI assistant gives the user instructions instead.

Deferred: open tracking, in-product AI agent, AI steps in workflows, SMS and push, external setup on users' behalf, complex visual editor.

Every MVP feature follows the core invariants in [ADR 0007](0007-core-invariants.md).

## Consequences

- Open: first email provider.
