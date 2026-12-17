---
name: add-email-adapter
description: (Draft until first real use.) Add or change an email provider adapter (Amazon SES, the fake test adapter, or a new provider) behind the shared email adapter interface. Use when integrating a new email provider, changing how a provider sends, classifies errors, verifies webhooks, or normalizes delivery events.
---

# Add an email provider adapter

Read "Email delivery", "Unknown outcomes and metering", and "Pre-send eligibility" in `docs/architecture.md`, and [ADR 0012](../../../docs/decisions/0012-unknown-outcomes-and-metering.md) and [ADR 0024](../../../docs/decisions/0024-ses-and-sender-protection.md), first. Adapters live in `adapters/email-<provider>/` and implement the `EmailProvider` port from `core`. They run on both targets, so they use only `fetch` and WebCrypto (see the `check-dependencies` skill).

## Implement the contract

- **send(message, tags)** makes exactly one attempt. Disable the HTTP client's automatic retries (for SES through aws4fetch, `retries: 0`). It returns exactly one of:
  - `accepted` with the provider message ID,
  - `rejected` with a reason classified as permanent or retryable, only for a definite error response from the provider,
  - `unknown` when the outcome cannot be known (timeout, connection reset after the request was sent, unparseable response).
- **Tags**: attach `project_id`, `message_id`, and `attempt_id` to every send so events can be correlated. The store persists `attempt_id` before calling `send`.
- **Unknown outcomes** are resolved by the store, not the adapter: from provider events (SES), or by idempotency key or status lookup if the provider declares them. Never resend an `unknown` message.
- **verifyWebhook** checks the provider's signature before any parsing. Reject unverified requests.
- **normalizeEvents** maps provider events to the shared types (send, delivered, delayed, hard bounce, soft bounce, complaint, reject, rendering failure) and returns the provider event ID for deduplication and the send-time tags. For SES, the Send event is acceptance and the billing point.
- **capabilities** declares idempotency-key support, status lookup, and rate limits.

## Checklist

- [ ] Credentials come from environment variables or secrets, are configured per installation (self-hosted) or by the operator (cloud), and never appear in logs, errors, step logs, or API/MCP responses.
- [ ] The adapter never retries; the store schedules retries of retryable errors through `DeliveryRateLimiter`. Permanent errors do not retry.
- [ ] A contract test covers "accepted, then the connection reset": the result is `unknown`, and nothing is resent.
- [ ] Hard bounces and complaints update suppression; soft bounces do not.
- [ ] Duplicate, late, and out-of-order events do not double-count or regress state; late events still update suppression.
- [ ] Tests use recorded, anonymized provider payloads. No real addresses, domains, or keys.
- [ ] The adapter works without other providers' accounts; self-hosting must not require AWS.
- [ ] Setup docs list the provider credentials, sending-domain DNS records, and webhook URL the user must configure.
- [ ] Run the `check-tenant-safety` skill on the diff.
