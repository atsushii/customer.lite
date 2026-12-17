---
description: "Send a project's message events, such as sent, delivered, bounced, opened and clicked, to your own HTTPS endpoints, signed and in batches."
---

# Webhooks

A project can send its message events (sent, delivered, bounced, opened, clicked, and more) to your own HTTPS endpoints, signed, in batches. This page is for whoever writes the receiver. [ADR 0059](../decisions/0059-message-event-webhooks.md) has the reasons behind each rule.

Events reach an endpoint a few seconds after they happen: a project collects them for about 5 seconds and sends them in batches.

## Endpoints

An admin manages a project's endpoints with the `webhookEndpoints.*` actions ([API reference](../api/reference.md)), on REST and MCP alike. A project has at most 10. Each endpoint has:

- a `name`, and an `https:` `url` on port 443, with no user name, password, or IP address, and not on the installation's own hosts;
- its `eventTypes`, all of them by default, and its `frequency`: `every` event (the default), or only the `first` of each type for a message;
- `enabled`: a disabled endpoint receives nothing, and events while it is disabled are not kept;
- its signing secret, `cl_whsec_…`, shown once, in the response that creates or rotates it.

`webhookEndpoints.test` sends the endpoint one signed batch now, with a single `webhook.test` event, to a disabled endpoint too, so you can check your receiver before you enable it. It answers the receiver's HTTP status, or the class of error that stopped the request (`timeout`, `network`, `url_refused`, `secret_unavailable`). A project sends at most one test every 10 seconds; the next answers `rate_limited`.

### Is the endpoint working?

Every action that answers an endpoint (`webhookEndpoints.list`, `get`, `create`, `update`, and `rotateSecret`) gives it a `status`, derived from its deliveries when you read it:

| `status` | When | What to do |
| --- | --- | --- |
| `failing` | `lastFailure` is set: a batch failed, and none has succeeded since. | Read `lastFailure`, call `webhookEndpoints.test`, and fix what its HTTP status or error class says (below). Once the test answers 2xx, `failing` clears with the next delivered batch: a retry of the failed batch, or the next event. A disabled endpoint gets no batch. Do not delete and recreate the endpoint to clear it: that drops its pending batches and gives it a new secret. |
| `active` | No failure, and a batch reached the endpoint (it answered 2xx) in the last 7 days. | Nothing. |
| `no_recent_events` | No failure, and no batch in the last 7 days, or ever. | Nothing by itself: there may have been no events. If you expected some, check `enabled` and `eventTypes`, and send a test. |

`lastDeliveredAt` is when a batch last reached the endpoint. It is recorded at most once every 5 minutes, so the latest delivery may be up to 5 minutes later. A test does not set it, and does not change `status`: only batches of message events do. `status` does not say whether the endpoint is enabled; `enabled` does. `lastGivenUpAt` stays after a recovery, so events lost in an outage still show, and it does not change `status`.

What a test's answer, or `lastFailure`, means:

- **2xx**: it works.
- **3xx**: the URL redirects, and redirects are not followed. Set `url` to the URL it should be.
- **401 or 403**: the receiver refused the request. Check that it verifies with this endpoint's signing secret, and needs no other credential. Rotating the secret does not fix this until your receiver deploys the new one: rotate only if the secret was lost or leaked.
- **404 or 405**: the path is wrong, or does not take `POST`.
- **413**: accept bodies of 96,000 bytes (below).
- **429 or 5xx**: the receiver was busy or failed. Look at its logs.
- **`timeout`**: it did not answer within 10 seconds. Answer 2xx first, and process afterwards.
- **`network`**: the request failed on the network: DNS, the TLS certificate, or the connection. It may have reached the receiver. Check that the host is public, its server or tunnel is up, and it serves a valid certificate. On the Cloudflare (Workers) target, a host that does not resolve is `network` too, not Cloudflare's HTTP 530.
- **`url_refused`**: the URL rules refuse the URL now. Update it.
- **`secret_unavailable`**: the installation cannot decrypt the signing secret. Its operator must restore the encryption key.

Your endpoint receives personal data: each event carries the address the message was sent to, and your customer IDs. Where it points is your choice and your responsibility.

## Event types

| Type | When | `data` beyond the message's fields |
| --- | --- | --- |
| `message.sent` | the provider reports it sent the message, even late | |
| `message.delivered` | the provider reports it delivered | |
| `message.delayed` | the provider reports a delay | |
| `message.soft_bounced` | a soft bounce | |
| `message.bounced` | a hard bounce | |
| `message.complained` | a complaint | |
| `message.content_rejected` | the provider refused the content after accepting the message | |
| `message.opened` | an open is recorded | `engagement` |
| `message.clicked` | a click is recorded | `engagement`, `link` |
| `message.unsubscribed` | the message's one-click unsubscribe link unsubscribes its customer | |
| `message.failed` | the message fails | `reason` |

- **Every open and click is sent, machines' included,** with its classification in `engagement`: `{ class, reason, classifierVersion }`, exactly as it was recorded, and never revised. `class` is `machine`, `proxied`, or `direct`. For a person's clicks only, keep those whose `class` is not `machine`.
- **`link`** is `{ index, url }`: the link's position in the HTML part, and its origin and path. `url` never has the link's query or fragment, and it is null when the link cannot be found, its origin is a variable, its URL as written holds an email address (a variable's `default` included), or it is longer than 2,048 characters. A variable in the path shows as its percent-encoded tag.
- **`reason`** of `message.failed` is `rejected`, `unavailable`, `retries_exhausted`, or `outcome_unknown`, as `messages.get` shows it.
- **`outcome_unknown` is not final.** We could not tell whether the provider sent the message, and we never send it again. A `message.sent` may follow it, if the provider's late report arrives. **Never resend the mail yourself on `outcome_unknown`:** the customer may already have it.

## The request

Each request is a `POST` with `content-type: application/json` and `user-agent: Customer.lite-Webhooks`. Its body is an object whose `events` list holds one or more events of one endpoint:

```json
{
  "events": [
    {
      "id": "mev_…",
      "type": "message.clicked",
      "timestamp": 1764000000000,
      "projectId": "prj_…",
      "data": {
        "messageId": "msg_…",
        "customerId": "user-42",
        "email": "ada@example.com",
        "workflowId": "welcome",
        "workflowVersion": 3,
        "stepId": "welcome",
        "engagement": { "class": "direct", "reason": null, "classifierVersion": "2026-11-24" },
        "link": { "index": 0, "url": "https://example.com/pricing" }
      }
    }
  ]
}
```

- `timestamp` is when we recorded the event, in milliseconds since the Unix epoch: a click's or open's time, or when we applied the provider's report.
- `email` is the address the message was sent to, even if the customer has changed theirs since; null when it has none. `workflowId` and `workflowVersion` are null when the message's workflow is unknown.
- A `webhook.test` event's `data` is `{ "endpointId": "whk_…" }`.

### Accept bodies of 96,000 bytes

A body is at most 96,000 bytes, below the 100 KB most frameworks accept by default, so you need not raise your limit. A batch of up to 100 events is usually one request; when its events do not fit, it comes as a few, one after another. A receiver that answers 413 fails the batch like any other non-2xx answer.

### Answer 2xx

Answer any 2xx, within 10 seconds, once you have kept the whole batch. We never read the body of your answer. Any other outcome fails the batch, and the whole batch comes again: a timeout, a network error, any non-2xx status, and a redirect, which is never followed. There is no partial success: if you kept some events and then failed, answer non-2xx, and skip the ones you kept when they come again.

A failed batch is retried after 1 minute, 5 minutes, 30 minutes, 2 hours, 5 hours, 10 hours, and 10 hours: at most 8 attempts over about 28 hours. Then it is given up. An event that cannot be handed to delivery within 28 hours of happening, for example while the installation's queue is down, is dropped and counts as given up too. `webhookEndpoints.get` shows the endpoint's `lastFailure` (when, the status or error class, and whether it was given up), cleared by the next success, and `lastGivenUpAt`, when a batch was last given up, which a success does not clear. Its `status` sums these up: see [Is the endpoint working?](#is-the-endpoint-working).

## Verify the signature

Requests follow [Standard Webhooks](https://www.standardwebhooks.com/). The headers are:

- `webhook-id`: the request's ID, `whr_…`;
- `webhook-timestamp`: the attempt's time, in Unix seconds;
- `webhook-signature`: `v1,` and the base64 HMAC-SHA256 of `{webhook-id}.{webhook-timestamp}.{body}`. During a secret rotation it holds up to three signatures, separated by spaces; any one that verifies will do.

Verify with a Standard Webhooks library, over the raw body as received. The library takes the secret in its `whsec_…` form, which is yours without the leading `cl_`:

```ts
import { Webhook } from "standardwebhooks";

const secret = process.env.CUSTOMER_LITE_WEBHOOK_SECRET!; // cl_whsec_…
const webhook = new Webhook(secret.slice("cl_".length));

// rawBody is the request body as a string, before any JSON parsing.
const { events } = webhook.verify(rawBody, headers) as { events: Array<{ id: string; type: string }> };
```

The library also refuses a timestamp more than about five minutes away from your clock, so a recorded request cannot be replayed later.

`webhookEndpoints.rotateSecret` gives the endpoint a new secret. Each earlier secret keeps signing beside it for 24 hours from when it was replaced, so a request carries up to three signatures, and a receiver keeps verifying while you deploy the new secret. Deploy it within those 24 hours.

## Deduplicate by event `id`

Delivery is at least once: a request that timed out may have reached you, and its retry sends the same events. Deduplicate events by their `id`, which is the same in every attempt and in every endpoint's batch. Never deduplicate by `webhook-id`: it identifies one request, and a retry that sends fewer events (some were dropped) has another.

Do not rely on order, within a batch or across batches. Providers report late and out of order, so `timestamp` does not order a message's events reliably either.

## Values may grow

Fields are only ever added. Ignore fields, event types, and values you do not know: a new `class` or `reason` in `engagement`, or a new failure `reason`, may appear. A change that would break a receiver comes as a new event type.
