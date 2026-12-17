---
name: check-tenant-safety
description: Review a change for tenant isolation, idempotency, secret handling, and send safety before opening a pull request. Use on any change that touches data access, API or MCP handlers, jobs, workflow steps, webhooks, email sending, tracking links, usage metering, or logging.
---

# Check tenant isolation, idempotency, and secrets

Review the diff against `origin/main` with each question below. The questions check the invariants in [ADR 0007](../../../docs/decisions/0007-core-invariants.md) and [ADR 0032](../../../docs/decisions/0032-no-personal-data-or-secrets-in-logs.md) and the mechanisms proposed in `docs/architecture.md`. Report each failure with file and line, and fix it before opening the pull request.

## Tenant isolation

- Does every query, job payload, workflow run, webhook endpoint, and tracking token carry and enforce the project?
- Can any input record ID reach data without a project check? Cross-project access must not reveal whether the record exists (proposed: not found).
- Do API keys and OAuth grants enforce their scope and the user's role (scope ∩ role, per request)? Can a publishable key (`cl_pk_`) create customers, change emails, or trigger sends without the workflow opting in?
- Do caches, queues, and logs key data by project?

## Idempotency and retries

- What happens if this event, request, job, or webhook arrives twice, out of order, or after a retry?
- Are idempotency keys derived from stable identifiers, not timestamps or random values generated at retry time?
- Is usage metered exactly once?
- Is a timeout treated as an unknown outcome rather than a failure that triggers a resend? Are HTTP client automatic retries disabled for sends?
- Is the project store the only owner of retries, with `attempt_id` persisted before the send?

## Sending

- Is eligibility rechecked immediately before sending: unsubscribe, suppression, and the workflow goal (met goal exits with `exited:goal_met`)?
- Does a running workflow keep its pinned definition version?
- Do click-tracking redirects verify the signed identifier and redirect only to the destination recorded at send time?
- Are bot and scanner clicks excluded from metrics, and repeated clicks counted once?
- Do outbound HTTP calls require HTTPS, validate the URL before each fetch, use `redirect: "manual"` and re-validate every hop with a hop limit, block the service's own hostnames, and time out?
- Do provider webhooks and click redirects resolve the project from send-time metadata or the signed token and verify it against the stored message before any write?

## Secrets and public safety

- Are credentials, signing secrets, and API keys absent from logs, errors, step logs, and API/MCP responses?
- Do server logs carry no personal data or secrets ([ADR 0032](../../../docs/decisions/0032-no-personal-data-or-secrets-in-logs.md))? Every log line goes through `logError`, or `logWarning` for an expected, handled condition (never `console`, which lint refuses), names records by ID and kind, and never passes a raw error, payload, or record.
- Does a new credential type add its prefix to `CREDENTIAL_PREFIXES`, so log redaction masks it?
- Are there no secrets or operator-specific values (account IDs, domains, emails) in code, tests, fixtures, or docs?
- Does any public module import from `cloud/`? None may; the cloud composition root lives in `cloud/`.

## Tests

- Are there tests for cross-project access, duplicate delivery, and retries of the changed path?
