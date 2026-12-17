# 0077. Users see provider-neutral messages and sending domains

- Status: Accepted (decided by the maintainer on 2026-12-06: that users cannot read the email provider's infrastructure details through the API, MCP, the dashboard, or outbound webhooks; the reason vocabulary; and that it applies to self-hosted installations too)
- Date: 2026-12-06

## Context

On 2026-12-06 a staging test read a message over MCP (`messages.get`) and got the SES message ID in `providerMessageId`, `providerReason: "provider_auth"`, and the state reason `provider_unavailable`. Together they say that the installation's SES credentials or IAM policy refused the send. The maintainer decided that users must not be able to read the email provider's infrastructure this way.

An audit of every user-facing surface (REST and MCP, which share one action registry under [ADR 0005](0005-api-and-mcp-parity.md); the OpenAPI document and docs generated from it; the dashboard; and the outbound webhooks of [ADR 0059](0059-message-event-webhooks.md)) found these, and nothing else:

| Field | Surfaces | What it shows |
| --- | --- | --- |
| a message's `providerMessageId` | `messages.list`, `messages.get`, dashboard Message page | the provider's own ID of the message (an SES message ID) |
| a message's `providerReason` | `messages.list`, `messages.get`, dashboard Message page | the adapter's code for the provider's answer, such as `provider_auth`, `provider_configuration`, `throttled`, `provider_tenant_missing` |
| a message's state `reason` `provider_retryable`, `provider_unavailable`, `provider_rejected` | `messages.list` (field and filter), `messages.get`, dashboard, `message.failed` webhooks | which part of the installation's sending refused, and whether its credentials, quota, or configuration did |
| a message's state `reason` `lease_expired`, `adapter_error`, `provider` | the same | the internals of a send attempt: a lease, the adapter, the provider |
| step-log outcomes such as `queued:provider_unavailable`, `unknown:adapter_error` | `messages.get` `runLog`, dashboard step log | the same reasons |
| `skipped` and `failed` counts by reason | `metrics.get`, `metrics.workflow`, dashboard Delivery | the same reasons |
| a sending domain's `failureReason` | `sendingDomains.list`, `get`, `add`, `verify`, `remove`, dashboard domain page | for a failed provider call, the adapter's code, such as `provider_auth` or `tenant_name_invalid` |
| the `conflict` message of `sendingDomains.verify` on a failed domain | REST and MCP errors | the same stored `failureReason` |

The audit found no other leak. Bounce diagnostic text, SMTP replies, provider hostnames and IPs, SES tenant and configuration set names, ARNs, account IDs, IAM details, queue and Durable Object names are not stored on records users read, or are not in any view. The SES adapter keeps a bounce's type and subtype only, and no view or webhook has a tenant, a Region, or a configuration set.

Users still need to know that a message is waiting, failed, or may have been sent, and whether they can do something about it. Operators need the details to fix the installation, and keep them in [operator alerts](0038-operator-alerts-through-the-outbox.md) (each with its condition and `providerReason`), the logs, and the store.

## Decision

- **Users see provider-neutral messages.** No user-facing surface shows a message's provider message ID or the provider's or adapter's code. `messages.list` and `messages.get` no longer have `providerMessageId` or `providerReason`; the dashboard no longer shows them. The store keeps both, and so do operator alerts and logs.
- **One vocabulary of reasons for users, mapped in one place.** `core/src/messages/view-reasons.ts` maps each stored reason ([ADR 0011](0011-run-scheduling-and-delivery.md), [ADR 0034](0034-ses-adapter-and-event-ingestion.md)) to the reason users see. Every surface that shows a reason uses it at its boundary: the message view, the `messages.list` filter, the step log in `messages.get`, the counts by reason in the views of `metrics.get` and `metrics.workflow`, and the body of a `message.failed` webhook. The stored reasons, the state machine, the reports' figures, and the operator alert conditions do not change.

  | Stored reason | Users see | Meaning |
  | --- | --- | --- |
  | `provider_retryable`, `provider_unavailable` | `unavailable` | sending could not take the message for now: `queued` is tried again, `failed` was refused for a day |
  | `provider_rejected` | `rejected` | refused; not sent |
  | `lease_expired`, `adapter_error`, `provider` | `unconfirmed` | the attempt got no clear answer, so it may have been sent; never sent again ([ADR 0012](0012-unknown-outcomes-and-metering.md)) |
  | any other | itself | `retries_exhausted`, `outcome_unknown`, `plan_limit`, `paused`, and the skip reasons already name nothing of the installation |

  A message's `reason` is a closed enum in the output schema, so the schema refuses a stored reason that is not mapped. The `messages.list` filter `reason` takes the reasons users see, and selects every stored reason shown as it. Step-log outcomes that are not a message's (`started`, `completed:…`, `exited:…`, a run's `failed:step_missing`) are shown as written.
- **A failed sending domain says why in provider-neutral words.** `failureReason`, and the error that names it, is `domain_in_use` or `revoked`, as before, or `setup_failed` for every other stored reason, such as a provider's code; `core/src/sending-domains/view-reasons.ts` maps it. The stored reason is open, as a provider's codes are, so the map falls back to `setup_failed` instead of listing each one. The operator's provisioning alert carries the code.
- **What stays visible.** The DNS records a user publishes to send from their domain stay as they are, though they name the provider: the DKIM CNAMEs to the provider's signing zone (such as `dkim.amazonses.com`), the MAIL FROM MX to `feedback-smtp.<region>.amazonses.com`, which names the Region, and its SPF `include:amazonses.com`. Sending through SES needs them, and anyone can read them in the domain's DNS once they are published. So do the headers the provider adds to a sent email, which every recipient can read, such as SES's `Message-ID`, `Feedback-ID`, and DKIM signature for `amazonses.com`; the plain word "provider" in docs and descriptions; and delivery outcomes (delivered, bounced, complained, opened, clicked) with their first-time facts.
- Amended on 2026-12-07, at the maintainer's request, after a staging run, that a message waiting on a retry say it "will retry until …": **a message waiting on a retry says when it is tried next and until when, and still not why.** The message view has `nextAttemptAt`, the end of its backoff (the stored `not_before`), and `retryUntil`, about when its last attempt starts if every attempt is refused the same way as the latest, each starting at the end of its backoff; both are null for any message that is not `queued` after a refused attempt. After a stored `provider_unavailable`, the last attempt is the first to start at or after the 24-hour window of [ADR 0034](0034-ses-adapter-and-event-ingestion.md) ends; after a stored `provider_retryable`, it is the last of the 8 counted attempts of [ADR 0030](0030-walking-skeleton-implementation.md). One meaning for both keeps `retryUntil` at or after `nextAttemptAt`; the end of the window alone could fall before the next attempt near the end of the day. It is an estimate: attempts start when the due-work pass picks them up, so the end comes no earlier than about one backoff before it and later when attempts are picked up late or sending is paused, and a later refusal of the other kind changes which limit applies. The time shows which of the two limits applies, mostly about an hour (up to several hours after earlier refusals of the other kind) against a day, and so whether the refusal was one that counts attempts, such as a rate limit, or not, such as a paused sender or refused credentials. That much was visible before, in the reasons a message fails with (`retries_exhausted` against `unavailable`), and a caller cannot say until when a message is retried without it; the provider's code, its name, and which of the installation's settings refused stay hidden. `core/src/messages/retries.ts` holds the backoff, the limits, and the rule that decides whether a refused attempt is retried (`retryAfterRefusal`); the send state machine decides each refusal with it, and the view runs the same rule forward, so the schedule users see is the one the state machine follows. The fields are additive.
- **Self-hosted installations too.** The views are the same everywhere: one OpenAPI document, one MCP surface, no setting. A self-hosted operator, who is often the only user, reads the details where any operator does: the alerts, the logs, and the store. This keeps [ADR 0005](0005-api-and-mcp-parity.md)'s one contract, and an installation whose users are not its operator gets the same protection.

## Consequences

- A breaking change to the response of `messages.list` and `messages.get` (two fields removed, reason values renamed), the reason values of `metrics.get`, `metrics.workflow`, and `message.failed` webhooks, and the `failureReason` values of sending domains. There are no external users yet, so there is no compatibility period.
- This amends what users see of [ADR 0034](0034-ses-adapter-and-event-ingestion.md)'s message fields and reasons, [ADR 0039](0039-runtime-sending-domain-provisioning.md)'s `failureReason`, and [ADR 0059](0059-message-event-webhooks.md)'s list of `message.failed` reasons; what they store does not change.
- There is no operator endpoint that reads a message with its provider details. Operators use the alerts, the logs, and the store; such an endpoint is a separate decision.
- A stored reason added later needs its view reason in `view-reasons.ts`, which fails to compile without one.
