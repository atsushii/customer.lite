# 0032. No personal data or secrets in server logs, enforced by one redacting logger

- Status: Accepted
- Date: 2026-11-11

## Context

[ADR 0007](0007-core-invariants.md) keeps secrets out of logs, but says nothing about personal data. Error messages can quote customer emails and IP addresses as well as credentials, and server logs sit outside the project store: they are not covered by customer deletion ([ADR 0023](0023-customer-deletion-and-replay.md)) or by retention, so personal data in them is hard to find and erase under the GDPR. Before this ADR, the HTTP and MCP surfaces redacted credentials, but the Worker's wake and delivery logs and the ProjectDO's alarm log printed raw error objects, and the secret prefixes were listed in two places.

The maintainer decided on 2026-11-11 that logs must not contain personal data, and that email addresses are masked like secrets.

## Decision

- Server logs contain no secrets and no personal data. This extends invariant 6 of [ADR 0007](0007-core-invariants.md) from secrets to personal data, for logs.
- Every server-side log line goes through `logError` in `core/src/log.ts`. It logs a message and, at most, the error's name and message, both passed through `redactForLog`. Raw error objects, payloads, and records are never logged.
- `redactForLog` masks:
  - credentials: every prefix in `CREDENTIAL_PREFIXES` (`core/src/auth`, the one list of `cl_sk_`, `cl_rk_`, `cl_pk_`, `cl_whsec_`, and, amended for [ADR 0033](0033-send-approval-by-a-human.md), the approval link secret `cl_apsec_`, and, amended for [ADR 0036](0036-one-click-unsubscribe-links.md), the unsubscribe token `cl_unsub_`) and Bearer values;
  - email addresses, including non-ASCII ones, as `[email]`;
  - IPv4 addresses, and IPv6 addresses in full form or compressed with at least two groups before `::`, as `[ip]`.
- Log messages identify things by the IDs we generate (`prj_`, `msg_`) and by kinds (`wake item message failed`), never by customer external IDs, which are often email addresses, or by customer attributes.
- Credentials in logs show only their prefix (`cl_sk_[redacted]`), stricter than the prefix and last four characters that [ADR 0026](0026-api-keys-roles-and-mcp-scopes.md) allows.
- This covers the log lines our code writes. What the platform records itself (uncaught exceptions, request metadata in Workers Logs or Logpush) is set by deployment configuration and is tracked in `docs/architecture.md` open items.
- The ESLint rules `no-console` and `no-restricted-properties` (`globalThis.console`) fail on any `console` use outside `core/src/log.ts` and tests; `core/test/lint-bans.test.ts` checks them. Lint sees direct use only: an alias (`const c = console`) or a local `declare const console` gets past it, so review still applies.

## Consequences

- Masking is by pattern, so it is a safety net, not a guarantee: names, free-text attributes, and other personal data that has no fixed shape are not caught. Messages must not include them in the first place.
- Stacks and causes are not logged; a failure is investigated from its IDs and error name. This costs some debuggability.
- The patterns can over-mask text shaped like an address (a four-part version number such as `1.2.3.4`); logs lose that detail.
- `core/src/log.ts` declares `console` itself, since core has no platform types ([ADR 0018](0018-module-boundaries-and-enforcement.md)); `console` exists in every runtime we target.
- A structured logger or a log sink port, if needed later, replaces the bodies of `logError` and, since the amendment below, `logWarning`; call sites and the lint rule stay.
- The `check-tenant-safety` skill checks log lines against this ADR.

Amendment (2026-12-06, decided on the maintainer's behalf): `core/src/log.ts` also has `logWarning(message)`, for an expected condition the server handled and that needs no action, so that it is not logged as an error. It takes no error and passes its message through `redactForLog`, as `logError` does; every rule above for `logError`'s lines applies to it. The first use is a payment processor event about a subscription that names an organization this installation does not have, which is acknowledged ([ADR 0068](0068-organization-billing-and-plan-changes.md), amendment of 2026-11-29) and is expected after a reset of this installation, such as on staging, or when another installation shares the processor account. Every server-side log line goes through `logError` or `logWarning`. Better Auth's `warn` level still goes to `logError` as `better_auth_warn` ([ADR 0040](0040-sign-in-and-sessions-with-better-auth.md)); moving it changes what sign-in logs at error level, so it is left to its own change.
