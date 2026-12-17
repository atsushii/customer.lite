# 0059. A project sends its message events, opens and clicks with their class included, to its own HTTPS endpoints as signed webhooks

- Status: Proposed. The maintainer decided on 2026-11-24, and this is Accepted and not reopened: a project can send its message events (at least opens and clicks, and the delivery events that make sense) to the user's own HTTPS endpoint as webhooks. Every open and click is sent with its classification, and the receiver decides what to keep, for example only people's clicks. Customer.io's reporting webhooks are the main reference, and the request is designed by comparison with other email services. Also decided by the maintainer on 2026-11-24, Accepted: events are sent in batches, not one per request; each event carries the recipient's address; and the dashboard gets an Integrations section with a Webhooks page, after Customer.io's screens, with an endpoint `name`, an enabled toggle, and event types chosen in groups. Everything else is Proposed, `frequency` included.
- Date: 2026-11-24
- Amended by [ADR 0077](0077-provider-neutral-views-for-users.md) (Accepted): users see a provider-neutral `message.failed` `reason`
- Amends: [ADR 0047](0047-analytics-facts-and-reports.md) (Proposed). Its "opens and clicks are not events" still holds for the event cap and billing. A message event sent by webhook is not an event in the sense of `events.track`. See the amendment there. It also reads "message event" in [ADR 0034](0034-ses-adapter-and-event-ingestion.md) and [ADR 0037](0037-provider-region-per-workspace.md) as provider events (see Terms), and changes no Accepted decision: webhook rows are not ADR 0038's outbox entries, and the key rotation of ADR 0021 applies to their secrets.

## Context

The maintainer asked on 2026-11-24 to send "only people's clicks" to an external webhook. They then widened the request to clicks, opens and the other message events, with Customer.io as the reference. They wanted the receiver to do the filtering, and the request shape designed by comparing other mail services.

Facts at `72296319`:

- Clicks and opens are recorded by the `api` Worker when it consumes the `tracking` queue (`recordEngagements`, [ADR 0046](0046-open-tracking-and-machine-open-classification.md)). Each is applied once per event ID and classified once, with what the store holds then.
  - Its class is `machine`, `proxied`, or `direct`. Its reason is the tracker's (`decoy`, `scanner`, `apple_mpp`, or a proxy's name) or the store's (`prefetch`, `burst`, `bounced`). The record also carries the classifier lists' version.
  - The class is never revised. `burst` depends on order: when two clicks on different links land within the burst window, the click recorded first keeps its class.
  - The tracker drops repeats within its dedupe window. A message keeps at most `ENGAGEMENT_MAX_COUNT_PER_MESSAGE` clicks, and as many opens. Past that limit, a click or open is stored only if it writes a first-time fact.
- Provider events are applied by `applyProviderEvents`, once per provider event ID: `send`, `delivered`, `delayed`, `soft_bounce`, `hard_bounce`, `complaint`, and `reject` ([ADR 0034](0034-ses-adapter-and-event-ingestion.md)). A one-click unsubscribe records the message's `unsubscribed_at` (`unsubscribeByLink`). Message state changes go through one writer, `core/src/messages/transitions.ts`, which also writes alert occurrences to the outbox in the same transaction ([ADR 0038](0038-operator-alerts-through-the-outbox.md)).
- The outbox commits with the command's writes. Delivery jobs drain to the `deliveries` queue right after the command, and alert occurrences drain from the wake. Queue payloads carry IDs and codes, never an address or a URL (ADR 0011, ADR 0046).
- The outbound webhook *step* is decided but not built ([architecture](../architecture.md#outbound-webhooks)). Its requirements:
  - HMAC-SHA256 over the timestamp and body, with a per-destination `cl_whsec_` secret.
  - An idempotency key that retries reuse.
  - Retries on network errors, timeouts, 429 and 5xx, and no retry on other 4xx.
  - A short timeout.
  - SSRF rules: HTTPS only, no IP-literal hosts in private, loopback, link-local, or metadata ranges, none of our own hosts, and redirects re-checked. This ADR is stricter for endpoints: no IP literal at all, and no redirect followed.
  - The secret is shown only when it is created or rotated.
- The ports `OutboundHttp`, `SecretCipher`, `SecretProvider`, and `Signer` are decided ([ADR 0009](0009-ports-and-contract-tests.md), [ADR 0021](0021-secrets-at-rest.md)) but not built. Stored secrets are AES-256-GCM, keyed by `SECRET_KEK_<kid>`, with additional data `(project_id, purpose, record_id)`.
- The CIMD fetch of [ADR 0051](0051-mcp-oauth-in-the-first-release.md) applies the SSRF rules and refuses every redirect (`adapters/auth-better-auth/src/client-metadata-fetch.ts`).

How other services deliver message events, from their public documentation as read on 2026-11-24:

| | Customer.io reporting webhooks | SendGrid Event Webhook | Postmark | Resend | Mailgun | Amazon SES | Loops |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Names | `object_type` + `metric` (`email` + `clicked`) | `open`, `click`, `bounce` | `Open`, `Click`, `Bounce` | `email.opened`, `email.clicked` | `opened`, `clicked` | `Open`, `Click` | `email.opened` |
| Per request | one event (inferred from its examples) | a JSON array | one | one | one | one | one |
| Signature | HMAC-SHA256 of `v0:<ts>:<body>`, hex, per webhook | ECDSA over timestamp and body | none (basic auth) | Standard Webhooks (via Svix) | HMAC of timestamp and token, body not signed | SNS certificate | Standard Webhooks |
| Retries | non-2xx for 7 days, 4 s timeout | up to 24 h | about 51 min; other 4xx dropped | 0, 5 s, 5 m, 30 m, 2 h, 5 h, 10 h, 10 h (about 27 h) | about 8 h | SNS policy, or EventBridge for 24 h | 8 attempts over about 28 h, 15 s timeout |
| Machine flag | `prefetched`, `proxied`, `machine` | `sg_machine_open` | none | none | `client-info.bot` | `isBotEvent` | none |
| Dedupe key | `event_id` | `sg_event_id` | trace ID header | `svix-id` | `event-data.id` | SNS `MessageId` | `webhook-id` |

None of them promises ordering, and all of them deliver at least once. Every one lets an endpoint choose its event types. Where a service flags machine opens or clicks, it sends the event with the flag rather than dropping it. All of them include the recipient's email address, and most add the IP address and user agent.

The [Standard Webhooks](https://www.standardwebhooks.com/) specification sets these conventions:

- Headers `webhook-id`, `webhook-timestamp`, and `webhook-signature: v1,<base64 HMAC-SHA256 of "id.timestamp.body">`.
- Several space-separated signatures during a secret rotation.
- A replay tolerance of about five minutes.
- A body of `type`, `timestamp`, and `data`.

Verifier libraries exist for most languages. Sources:

- [Customer.io](https://docs.customer.io/journeys/webhooks/)
- SendGrid: [event reference](https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/event), [security features](https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/getting-started-event-webhook-security-features), [Apple MPP](https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/understanding-apple-mail-privacy-protection-and-open-events)
- Postmark: [overview](https://postmarkapp.com/developer/webhooks/webhooks-overview), [click webhook](https://postmarkapp.com/developer/webhooks/click-webhook)
- Resend: [event types](https://resend.com/docs/webhooks/event-types), [verifying requests](https://resend.com/docs/webhooks/verify-webhooks-requests), [retries and replays](https://resend.com/docs/webhooks/retries-and-replays)
- Mailgun: [payloads](https://documentation.mailgun.com/docs/mailgun/user-manual/webhooks/webhook-payloads), [securing webhooks](https://documentation.mailgun.com/docs/mailgun/user-manual/webhooks/securing-webhooks), [bot detection](https://documentation.mailgun.com/docs/mailgun/user-manual/tracking-messages/open-click-bot-detect)
- Amazon SES: [SNS contents](https://docs.aws.amazon.com/ses/latest/dg/event-publishing-retrieving-sns-contents.html), [EventBridge API destinations](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-api-destinations.html)
- [Loops](https://loops.so/docs/webhooks)
- [Svix retries](https://docs.svix.com/retries)
- [the Standard Webhooks specification](https://raw.githubusercontent.com/standard-webhooks/standard-webhooks/main/spec/standard-webhooks.md)


## Decision

### Terms

- A **message event** is something that happened to a message this project sent: it was sent, delivered, delayed, bounced, complained of, rejected, opened, clicked, unsubscribed from, or it failed. It is not an event in the sense of `events.track`. It starts no workflow run, does not count toward the event cap, and is not billed. A provider's own report about a message (an SES Send or Bounce) is a **provider event**, which may produce a message event. ADR 0034 and ADR 0037 say "message event" for provider events; read them as provider events.
- A **webhook endpoint** is an HTTPS destination that a project's message events are sent to. It holds a name, a URL, the event types it takes, how often it takes them, whether it is enabled, and its signing secret. It is its own entity. The architecture's outbound destination of the [webhook step](../architecture.md#outbound-webhooks) is not built. Whether the step targets webhook endpoints is decided when it is built.
- An endpoint's **event types** are message event types, in a field named `eventTypes`, never `events`, so they are not confused with `events.track`.
- A **batch** is the message events of one endpoint of one project in one queue message. It is retried as a whole.
- A **request** is one `POST` of a batch's events. A batch is usually one request. When its events do not fit in one body, it is several, sent one after another.

### Event types

| Type | Produced when | `data` beyond the message's fields |
| --- | --- | --- |
| `message.sent` | a provider `send` event is applied, a late one included | |
| `message.delivered` | `delivered` is applied | |
| `message.delayed` | `delayed` is applied | |
| `message.soft_bounced` | `soft_bounce` is applied | |
| `message.bounced` | `hard_bounce` is applied | |
| `message.complained` | `complaint` is applied | |
| `message.content_rejected` | `reject` is applied: the provider refused the content after accepting the message (delivery status `content_rejected`, not the failed reason `provider_rejected`) | |
| `message.opened` | an open is recorded | `engagement` |
| `message.clicked` | a click is recorded | `engagement`, `link` |
| `message.unsubscribed` | the message's one-click unsubscribe link unsubscribes its customer | |
| `message.failed` | the message enters `failed` | `reason`: `rejected`, `unavailable`, `retries_exhausted`, or `outcome_unknown`, as messages show it ([ADR 0077](0077-provider-neutral-views-for-users.md); before it, `provider_rejected` and `provider_unavailable`) |

- **One producer.** `core/src/messages/events.ts` produces every message event. It sits beside `outboxAlert`, and it is called in the transaction that records what the event reports, and only then:
  - `applyProviderEvents` calls it for each provider event it applies, a Send event after 72 hours included ([ADR 0012](0012-unknown-outcomes-and-metering.md));
  - `recordEngagements` calls it for each click or open it records;
  - `unsubscribeByLink` calls it when it records the message's unsubscribe;
  - the message writer (`transitions.ts`) calls it when a message enters `failed`.

  A duplicate produces nothing. `rendering_failure` and a `skipped` message produce nothing yet. Both are follow-ups if receivers ask.
- **Which opens and clicks are sent.** A click or open is sent if and only if it is recorded. The tracker's dedupe window and the per-message limit apply first. Untracked mail records none, so it sends none: the project's or the workflow's setting, or an installation without a tracker. An unsubscribe through the API names no message, so it produces no message event.
- **`outcome_unknown` is not final.** A `message.failed` with `outcome_unknown` may be followed by `message.sent` if the provider's late Send event arrives. The docs tell receivers never to resend mail on it ([ADR 0007](0007-core-invariants.md)).
- **`engagement`** is `{ class, reason, classifierVersion }`, exactly as the click or open was recorded. That is the class at recording time, which is never revised.
  - A click reported `direct` stays `direct` even if a later click on another link makes the pair a burst. Only the later click is reported `machine` with `burst`.
  - Every click and open is sent, machines' included. The receiver keeps what it wants, for example `class !== "machine"` for a person's clicks.
- **`link`** is `{ index, url }`.
  - `index` is the link's position in the HTML part, as [ADR 0055](0055-links-rewritten-for-click-tracking.md) numbers links.
  - `url` is the link's origin and path, as the message's version holds the link. It never has a query or a fragment, where authors put tokens, personal values, and campaign parameters. A path can still carry what its author put there.
  - `url` is null when the version cannot say which link was sent, and when it is longer than 2,048 characters, so every event stays small. Links are not rendered per recipient today, so the version's link is the one that was sent. If templates render links later, the version may not say.
  - The URL is never logged ([ADR 0032](0032-no-personal-data-or-secrets-in-logs.md)).
  - The consumer finds the link by its index, with the link rules of the code that runs then. If a deploy changes those rules while a batch waits, an index could name another link. Recording each tracked link's origin and path per version, when the version is rewritten, would close that. It is a follow-up.

### The request

Each request is a `POST` with `content-type: application/json`. Its body is an object whose `events` list holds one or more message events of one batch, so of one endpoint of one project. The body is not the single-event `type`, `timestamp`, `data` shape of Standard Webhooks; each event in the list has that shape.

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
        "workflowId": "wf_…",
        "workflowVersion": 3,
        "stepId": "welcome",
        "engagement": { "class": "direct", "reason": null, "classifierVersion": "2026-11-24" },
        "link": { "index": 0, "url": "https://example.com/pricing" }
      }
    }
  ]
}
```

- **The body is an object with `events`.** Among the services compared, only SendGrid batches, and it posts a top-level JSON array. Mailgun sends one event per request, and so does Customer.io, as far as its examples show. An object leaves room for batch-level fields without breaking receivers.
- **Each event has its own `id`.** It is the same in every attempt and in every endpoint's batch. Receivers deduplicate events by it.
- **Order.** Receivers must not rely on order, within a batch or across batches.
- **`timestamp`** is when we recorded the event, never when it was delivered. It is in milliseconds since the Unix epoch, as everywhere else in the API, not the ISO 8601 string Standard Webhooks shows.
  - A click or open carries the tracker's time.
  - A provider event or a state change carries the time we applied it. Providers report late and out of order, so `timestamp` does not order a message's events reliably.
- `workflowId` and `workflowVersion` are both null for a message whose workflow is unknown. The store keeps `''` and `0` for it ([ADR 0047](0047-analytics-facts-and-reports.md)).
- **Personal data.** Each event carries `email`, the address the message was sent to, beside `customerId`. Every service compared sends the address, and the maintainer decided on 2026-11-24 to include it: 「メールアドレス 含めるでいい」.
  - It is the message's `to_address`: the address of its last send attempt, which the send sets at each attempt. It is not the customer's current address. A bounce or complaint is about the mailed address, and that is the address a receiver needs, even after the customer changes theirs.
  - `email` is null when the message has no address.
  - Nothing else personal is sent: no subject, body, IP address, or user agent.
  - A `customerId` may itself be personal data, because users choose their IDs. It is logged nowhere.
  - So an endpoint receives personal data. Where it points is the user's choice and responsibility; the docs and the dashboard say so. Endpoints must be `https:`.
- **Headers** follow Standard Webhooks:
  - `webhook-id` identifies the request: `whr_` followed by a hash of the endpoint's ID and the sorted IDs of the events in that request's body. A retry that sends the same events sends the same `webhook-id`. The requests of one batch have different `webhook-id`s, and a retry that sends fewer events (some were dropped) has a new one. So receivers deduplicate events by their `id`, never by `webhook-id`.
  - `webhook-timestamp` is the attempt's time, in Unix seconds.
  - `webhook-signature` is `v1,<base64 HMAC-SHA256 of "{webhook-id}.{webhook-timestamp}.{body}">`, so it covers the whole body. During a rotation it carries up to three, separated by spaces (see `rotateSecret`).
  - `user-agent` is `Customer.lite-Webhooks`.

  This is the architecture's "HMAC-SHA256 over timestamp and body, sent in a signature header" made concrete. Nothing signs outbound requests yet, because the outbound webhook step is not built. When it is built, it signs with this same scheme, so a receiver verifies everything we send one way.
- **The secret** is `cl_whsec_` followed by the standard base64 of 32 random bytes from `IdGenerator`, and the key is those bytes. Core encodes them in standard base64, the form Standard Webhooks libraries expect, not the base64url of IDs. A Standard Webhooks library takes it in its `whsec_…` form, which is the same secret without the leading `cl_`. The docs say so.
- **Versioning.** Fields are only added, and receivers ignore fields, types, and enumerated values they do not know: a new `engagement.reason`, `engagement.class`, or failure `reason` may appear. A change that would break a receiver comes as a new type name.

### Delivery

```mermaid
sequenceDiagram
  participant C as Command (project store)
  participant O as Outbox (webhook rows)
  participant Q as webhooks queue
  participant W as api Worker consumer
  participant R as Receiver
  C->>O: one row per endpoint that takes the event (same transaction)
  C->>C: wake at now + WEBHOOK_BATCH_WAIT
  O->>Q: at the wake, one queue message per endpoint batch (IDs and codes)
  Q->>W: queue message
  W->>C: one store read: endpoint, message fields, addresses, link URLs
  W->>R: POST {"events":[...]}, signed
  R-->>W: 2xx, or retry on the ladder
```

- **Fan-out at production.** The producer writes one webhook row per enabled endpoint that takes the event, in the same transaction. Webhook rows are a transactional outbox of their own: a `webhook_outbox` table in the project store, indexed by endpoint and sequence, not rows of the `outbox` table. So a webhook backlog never slows the drain of delivery jobs that runs after every command, and ADR 0038's rules for outbox entries do not apply to them. An endpoint takes an event when the event's type is one of its `eventTypes` and the event passes its `frequency`.
  - `every` (the default): every event passes.
  - `first`: an event passes when it writes one of the message's first-time facts for its type ([ADR 0047](0047-analytics-facts-and-reports.md)). For an open or a click there are two: the first of any class (`firstOpenAt`, `firstClickAt`) and the first that is not `machine` (`firstHumanOpenAt`, `firstHumanClickAt`). So at most two opens and two clicks pass per message, and a person's first open still passes after Apple's proxy opened the message first. For the other types, the first of each type passes, and `message.failed` happens once. The producer knows which facts it writes, so this costs nothing. It is checked when the event is produced, so a change to `frequency` applies to events produced after it.
- **Batches are assembled in the store.** A row carries the endpoint's ID and the event's IDs and codes only:
  - its ID, type, and timestamp;
  - the message's ID;
  - an engagement's class, reason, and classifier version;
  - a click's link index;
  - a failure's reason.

  A webhook row registers a wake `WEBHOOK_BATCH_WAIT` later (default 5 seconds), unless one is already due by then, so a burst of events registers one wake. At that wake, the drain groups the pending rows by endpoint, oldest first. It hands each group to the `webhooks` queue (`WebhookQueue` port) as queue messages of at most `WEBHOOK_BATCH_MAX_EVENTS` events (default 100).
  - A queue message is `{ v: 1, kind: "webhook_batch", workspaceId, projectId, endpointId, events }`, versioned like every queue payload. The consumer checks that the control plane puts the project in that workspace, as for a delivery job, and drops a message that does not match, logging its kind. One queue message is one batch, so a batch never mixes projects or endpoints. A burst of clicks to one endpoint is one batch.
  - Little traffic still arrives within seconds.
  - A queue message stays below Cloudflare's 128 KB message limit, because it holds IDs and codes only: 100 events are about 15 to 25 KB.
- **The drain.**
  - Only the wake drains webhook rows. A command does not, so no command waits for them, and two drains of one store never run at once.
  - One wake reads at most 1,000 rows. It packs their queue messages into sends of at most 100 messages and at most 240,000 bytes of message bodies, under Cloudflare's `sendBatch` limits of 100 messages and 256 KB in total, where 1 KB is 1,000 bytes and each message adds about 100 bytes of metadata. A send that fails leaves its rows, marks them not to be sent for 60 seconds, and the wake stops there.
  - The drain reports whether rows are left. Rows left because the wake's 1,000 were used wake the store again at once. Rows left by a failed send wait 60 seconds, as alert occurrences do, and a wake that new events register before then skips them. So a missing binding or a queue outage does not send every store's backlog every few seconds.
  - Each kind is drained apart (`Promise.allSettled`), and delivery jobs still drain after every command, so a webhooks failure never holds back mail.
  - The wake's workflow handler (`onWake`) failing does not skip the outbox drain: `ProjectDO.alarm` drains the outbox and the webhook rows whether the handler succeeds or throws, and so does `adapters/node-sqlite`'s wake runner. Today a throwing handler skips it in both, and this changes in both, under the shared contract suite.
  - A row more than 28 hours old, counted from when it was written, is dropped at the drain, with a count logged.
- **Its own queue.** It never goes on `deliveries`, because a slow receiver must never delay mail.
- **The consumer** is the `api` Worker. Its queue handler routes `webhook_batch` messages to the webhook consumer before it builds anything else, so the shared paths that retry a whole consumer batch (a refused configuration, a newer payload version) never touch them. For each queue message, it:
  1. resolves the project through the control plane, as for a click or open, and drops a message whose project no longer exists;
  2. makes one store call in that project's scope, which reads the endpoint and, for each event's message, the customer ID, the address, the workflow and step, and the link's URL;
  3. drops the events the endpoint no longer takes (it is gone, disabled, or no longer has the type) and the events whose message is gone;
  4. decrypts the secret (`SecretCipher`), signs (`Signer`), and posts through `OutboundHttp`.

  Reading at delivery gives the message's fields as they are once it is sent. A message's address and workflow do not change after its send, so they are what was true when the event happened. Addresses and URLs never reach the queue, its retention, or a dead letter.
- **Body size.** The consumer packs a batch's events, in order, into requests whose body is at most `WEBHOOK_BATCH_MAX_BYTES` (default 96,000 bytes, the whole body counted). That is below the 100 KB that common frameworks accept by default (Express's `json()` for one), so a receiver need not raise its limit. A typical event is about 500 bytes, so a typical batch of 100 is one request.
  - Every event fits, because its fields are bounded: a customer ID of at most 256 characters, an address of at most 320, a link URL of at most 2,048, and IDs and codes. So an event is at most about 4 KB, even with JSON escaping, and a batch of 100 is at most five requests (about 5 KB and six requests: see the amendment).
  - They are sent one after another, and the batch succeeds only when every request does.
  - A 413 is a failed attempt, like any other non-2xx. `lastFailure` shows it, and the dashboard says that the receiver must accept bodies of 96,000 bytes.
- **Concurrency.** The `webhooks` consumer takes at most 5 queue messages per invocation (`max_batch_size`), one below Cloudflare's limit of 6 simultaneous outbound connections per invocation, which leaves one for the store and control-plane calls. A message's requests go one after another, so no request waits for a connection, and a slow receiver holds only its own slot. An attempt stops at its first failed request, so one slow receiver costs one 10-second timeout per attempt. Throughput comes from concurrent consumer invocations. Each queue message is acknowledged or retried by its own outcome.
- **Each attempt.**
  - Timeout: 10 seconds.
  - Success is any 2xx, and it acknowledges every event in the batch. The response body is never read: it is cancelled.
  - **No partial result.** The receiver answers for the batch as a whole. If it processed some events and then failed, it answers non-2xx, the whole batch comes again, and it deduplicates the events it already processed by their `id`.
- **What is retried.** Any other outcome is retried on the ladder: a network error, a timeout, any non-2xx, or a redirect, which is never followed. A `Retry-After` header is ignored: the ladder sets the delay.
  - Retrying every non-2xx departs from the step's rule of no retry on 4xx other than 429. The reasons:
    - a batch carries up to 100 events;
    - receivers return 401, 403, or 404 during their own deploys;
    - every service compared that publishes its policy retries far more than it drops.
  - Not following a redirect departs from the step's re-check of each hop. An admin set the URL, so a redirect means it is wrong, and the dashboard shows the 3xx.
- **The ladder.** Retries come from the queue, per batch. A failed batch is retried with the delay its attempt number (the queue's `attempts`) picks: 1 min, 5 min, 30 min, 2 h, 5 h, 10 h, and 10 h. That is at most 8 attempts over about 28 hours, like Resend's and Loops'. After the last attempt, the batch is given up. A message that arrives with `attempts` above 8 is given up before any request, so a 9th request never happens.
  - Every retry the consumer makes, whatever its cause, uses up an attempt and takes the ladder's delay for it.
  - Two retries are not the consumer's: a crash mid-attempt is redelivered after the queue's `retry_delay`, and a Worker rolled back to before this consumer retries the message with its own fixed delay, which can use up the 8 attempts in under an hour. So the consumer ships before or with the producer, and a rollback past it is a known loss.
- **Every failure is one outcome.** A store, control-plane, or decryption failure is caught and retried on the ladder like a failed attempt, and so is a refused configuration or a payload version the code does not know. The consumer never throws.
  - The queue's `max_retries` sits above the ladder, with a `retry_delay` and a `webhooks-dlq` dead-letter queue only as a backstop. A long `retry_delay` (an hour) keeps a crash loop from using up the ladder in minutes.
  - A missing key (`SECRET_KEK_<kid>` removed while ciphertext still names it) is the failure `secret_unavailable`.
- **Platform limits.** The ladder fits Cloudflare Queues' limits as documented on 2026-11-24 ([limits](https://developers.cloudflare.com/queues/platform/limits/)):
  - a delay may be up to 24 hours, and ours is at most 10;
  - a message may be retried up to 100 times;
  - retention is configurable up to 14 days, and the queue's is set above 28 hours;
  - the Workers Free plan's fixed 24-hour retention would cut the ladder short.
- **What the user sees.** The endpoint keeps `lastFailure`: when, and the status or error class (`timeout`, `network`, `url_refused`, `secret_unavailable`) of the last batch that failed, and whether it was given up. The consumer writes it with one store call when a batch fails, and clears it with one store call on the first success after it. It also keeps `lastGivenUpAt`, when a batch was last given up or a row dropped at 28 hours, which a success does not clear, so events lost during an outage still show after the receiver recovers. A healthy endpoint costs no write (one per 5 minutes since the amendment of 2026-11-25, for `lastDeliveredAt`). `webhookEndpoints.get` and the dashboard show both.
- **At least once.** A timeout may have reached the receiver, and its retry sends the same events. ADR 0007's rule against resending after an unknown outcome is about email, which a receiver cannot deduplicate. A webhook receiver can.
- **Changed and disabled endpoints.**
  - A disabled or deleted endpoint gets nothing more. Events produced while it is disabled are not kept.
  - A batch pending when the URL changes goes to the new URL: the endpoint is the subscription, and its URL is where it is now.
- **Logs.** A failure logs the endpoint's ID, the number of events, and the status or error class. `OutboundHttp` turns every error into one of those classes, and only the class is logged, never the error's text. No log carries the URL, a body, an address, a customer ID, or the secret ([ADR 0032](0032-no-personal-data-or-secrets-in-logs.md)).

### Endpoints and their actions

- Endpoints live in the project's store. A project has at most 10. That is not a plan value: it is the same on every plan.
- Each endpoint holds:
  - its ID (`whk_…`) and a `name` (1 to 100 characters);
  - its URL;
  - `eventTypes`, at least one;
  - `frequency`, `every` or `first`;
  - `enabled`;
  - its secret, and up to two earlier ones until they expire;
  - `lastFailure` and `lastGivenUpAt`, and `lastDeliveredAt` (see the amendment of 2026-11-25);
  - `createdAt` and `updatedAt`.
- **URL rules.** One core function checks them. `create` and `update` call it, so an update cannot set a URL that `create` would refuse. `OutboundHttp` calls it again before every attempt, `test` included.
  - The URL must be `https:` on the default port, with no user information.
  - The host is normalised first: lower-cased, and one trailing dot removed, as the CIMD check does.
  - The host must not be `localhost`, a host under `localhost`, or an IP literal.
  - The host must not be one of the installation's own: the hosts of `APP_ORIGIN`, `API_ORIGIN`, `MCP_ORIGIN`, and `TRACKING_ORIGIN`, after the same normalisation. This keeps a project from posting into its own installation's API. A developer's own receiver on another subdomain of the same apex, or on `workers.dev`, is allowed.
  - A refused URL is a `validation_error` on `url`.
  - The CIMD check refuses fewer of our hosts: only the exact hosts of `APP_ORIGIN`, `API_ORIGIN`, and the MCP origins, not the tracking host. Moving it onto this function is a follow-up, so the two cannot drift.
  - A host routed to the installation that none of those origins names can still be reached. With the egress below, it is then an ordinary public request to our own inbound paths, which authenticate every caller.
- **Egress on Workers.** The `api` Worker sets the `global_fetch_strictly_public` compatibility flag. Without it, a `fetch` to a host on the Worker's own zone goes straight to the zone's origin or Workers. With it, every global `fetch` goes out as a public request, through the zone's WAF and access rules. The flag does not filter private addresses: a Worker cannot reach private networks by a public name anyway. `apps/node` adds a resolver-pinned check ([ADR 0009](0009-ports-and-contract-tests.md)).
  - The flag applies to every global `fetch` the `api` Worker makes. At `72296319` none of them changes: the SES adapter calls AWS's public endpoints; Better Auth's Google sign-in calls Google's public token endpoints; and the CIMD fetch refuses the app, API, and MCP hosts already. The system mailer sends through a binding, not a global `fetch`; the fake provider calls the app directly; and the outbound webhook step is not built. A binding's `fetch` is not affected.
- **Secrets at rest.** Secrets are encrypted with AES-256-GCM through `SecretCipher`, with additional data `(project_id, "webhook_signing_secret", endpoint_id)` ([ADR 0021](0021-secrets-at-rest.md)).
  - `SECRET_KEK_ID` names the key that encrypts.
  - Every `SECRET_KEK_<kid>` still set can decrypt: the ciphertext names its kid.
  - The action handler generates and encrypts the secret, and the consumer decrypts it. The store holds only ciphertext.
  - ADR 0021's background re-encryption on key rotation covers these secrets once it is built. Until then, an operator keeps an old `SECRET_KEK_<kid>` set until no ciphertext names it. The runbook says so.
- **Shown once.** The secret is in the response that creates or rotates it, and redacted to the prefix and last four characters everywhere else. Customer.io shows its signing key again on the edit page; this is deliberately different ([ADR 0026](0026-api-keys-roles-and-mcp-scopes.md)). The secret's standard base64 holds `+`, `/`, and `=`, so log redaction (`core/src/log.ts`) must cover them, with a test. The secret is never logged anyway. The MCP tools that return it tell the AI to give it to the user and repeat it nowhere else.
- **Signing** goes through the `Signer` port, a keyed HMAC-SHA256 that takes the key bytes. Its contract suite checks it against the Standard Webhooks specification's test vectors.
- **Availability.** An installation without `SECRET_KEK_ID` or without a `WebhookQueue` answers `webhooks_unavailable` (503) to `create`, `rotateSecret`, and `test`.
- **Actions**, on REST and MCP alike ([ADR 0005](0005-api-and-mcp-parity.md)):

  | Action | Effect | Errors beyond auth and `not_found` |
  | --- | --- | --- |
  | `webhookEndpoints.create` | `name`, `url`, optional `eventTypes` (default: every type in the catalog at the time, stored as a list), optional `frequency` (default `every`), optional `enabled` (default true), optional `idempotencyKey`. Returns the secret once. A replay of the key answers `conflict` naming the endpoint it created, as `apiKeys.create` does; `rotateSecret` recovers a lost secret. | `validation_error`, `conflict`, `endpoint_limit_reached` (422) at the 11th, `webhooks_unavailable` (503) |
  | `webhookEndpoints.list`, `webhookEndpoints.get` | The endpoints, with the secret redacted, `lastFailure`, `lastGivenUpAt`, `lastDeliveredAt`, and a derived `status` (see the amendment of 2026-11-25). | |
  | `webhookEndpoints.update` | `name`, `url`, `eventTypes`, `frequency`, `enabled`. | `validation_error` |
  | `webhookEndpoints.delete` | Deletes the endpoint. Its pending batches are dropped when the consumer reads them. | |
  | `webhookEndpoints.rotateSecret` | Returns a new secret. Each earlier secret keeps signing beside it for 24 hours from when it was replaced, each with its own expiry, so a request carries at most three signatures. A rotation while two earlier secrets are still signing drops the older of them. So a receiver keeps working through up to two rotations within 24 hours, whichever secret it deployed; a third may lock out one that still has the first. | `webhooks_unavailable` |
  | `webhookEndpoints.test` | Sends a signed batch holding one `webhook.test` event, outside the queue, to a disabled endpoint too, so it can be checked before it is enabled. Its `data` holds the endpoint's ID only. Answers with the status, or the error class `timeout`, `network`, or `url_refused`. It sends nothing else. A project sends at most one test every 10 seconds, whatever the endpoint; the store keeps the time. | `rate_limited`, `webhooks_unavailable` |

- **Who may call them.** The `admin` role and the `admin` scope ([ADR 0026](0026-api-keys-roles-and-mcp-scopes.md), [ADR 0041](0041-users-memberships-and-the-user-principal.md)), through a secret key, a grant, or a session. Restricted and publishable keys may not. Listing is admin-only too, because a URL can be a credential.
- **Change records.** Creating, updating, deleting, and rotating are recorded as changes ([ADR 0057](0057-a-change-record-for-recent-changes.md)), by endpoint ID and the names of the fields changed, `url` included, never their values: ADR 0057 keeps no name the user chose, and a URL is one. So a new or repointed endpoint, made by an admin or an admin's AI through MCP, shows in the recent changes, and the Webhooks page shows where it points. Telling every admin by email is a follow-up.
- **Another project's endpoint.** Every action answers `not_found` for an endpoint ID of another project, and the consumer drops a queue message whose endpoint is not in its project.
- **The dashboard.** It gets an **Integrations** section, as Customer.io has (Data & Integrations › Reporting Webhooks), in the dashboard's own design and settings patterns.
  - The **Integrations** page lists what the project is connected to, with no directory or marketplace:
    - email sending, with the sending domain's status (a channel);
    - webhook endpoints (data out);
    - API keys and MCP (data in), linking to their pages.

    A row a member's role cannot open is not shown to them.
  - The **Webhooks** page:
    - lists each endpoint's name, URL, event types, whether it is enabled, and its last failure;
    - creates, edits, enables, disables, and deletes endpoints, deleting after a confirmation;
    - its enabled toggle says that a disabled endpoint is kept and sent nothing, and that events pending for it are dropped;
    - chooses event types in groups, each with a group checkbox and one per type:
      - delivery: sent, delivered, delayed, content rejected, failed;
      - problems: bounced, soft bounced, complained;
      - engagement: opened, clicked;
      - subscription: unsubscribed;
    - rotates the secret, showing the new one once and the 24-hour overlap;
    - sends a test event and shows its status or error class;
    - explains the batched body, how to verify it with a Standard Webhooks library, and deduplicating by event `id`, says that endpoints receive addresses, and links to the docs.
  - Only admins see and use it, as the actions allow.
  - The user's AI can do all of it through MCP ([ADR 0031](0031-mcp-surface.md)).

### Plan limits and cost

Webhook deliveries are not billed and do not count toward any allowance or the event cap ([ADR 0013](0013-workspace-budget-and-plan-limits.md)). Their number is bounded by the mail sent and by the endpoint limit.

- **Rows per email.** One message can produce at most about 207 events: 100 clicks, 100 opens (the per-message limit), and a few provider events. With 10 endpoints, that is at most about 2,070 rows.
- **Queue messages.** A message's events rarely come together: its opens and clicks are spread over days. So most rows are batched with other messages' events of the same moment. A broadcast's `message.sent` and `message.delivered` events come together, and batch well. The worst case is a row per queue message, about 2,070 for one email.
- **A dead endpoint** costs at most 8 attempts per batch, each holding one consumer slot for at most one 10-second timeout.
- **One tenant's stalled endpoints** share the `webhooks` queue's consumers with everyone. A project with 10 endpoints that all time out, during a large send, can hold many of them at once, and other projects' batches wait longer. It cannot hold back mail, which has its own queue. Today only the project's admins can disable an endpoint. An operator action to disable one, and automatic disabling or a per-endpoint backoff after repeated timeouts, are follow-ups, to be built before the first heavy user.

Nothing new goes into plan configuration.

## Rejected alternatives

- **Send only people's clicks, or filter by class on the server.** This is the first wording of the request. The receiver would lose the reason, and could not change its mind without us. Every service compared that flags machines sends the event with the flag. The maintainer chose to let the receiver handle it.
- **One event per request**, as Postmark, Resend, Mailgun, and Loops do. This was the first draft. The maintainer rejected it on 2026-11-24 because a request for every event is too much at volume: 「毎回1件送信は厳しい」. They asked for events that arrive together to be sent together, with limits, because too many in one request makes the request large. Batching costs a receiver its per-event retry, because one failure retries the whole batch. Deduplicating by event `id` covers that.
- **A top-level array (SendGrid's form).** It leaves no room for batch-level fields.
- **Batches assembled by the queue consumer.** The consumer could group a consumer batch by endpoint. But a consumer batch mixes every tenant's messages, and several consumers run at once. Each endpoint would then get about its share of the queue per request, which falls toward one event per request as tenants grow. The store sees one project's events alone, so it can batch them.
- **Customer.io's or our own signature format.** It would work, but no library would verify it. Standard Webhooks has libraries, and it fits the architecture's rule.
- **Delivering from the project's Durable Object, or on the `deliveries` queue.** The first puts slow third-party HTTP inside the store that serializes the project. The second puts it beside mail delivery. A queue of its own keeps both apart.
- **No recipient address, IDs only.** This was the first draft: a receiver would read the address with `customers.get`. The maintainer rejected it, because every other service sends the address and a receiver should not need a second call for it.
- **The address or URL in the webhook row and queue message.** That would put personal data into queue payloads, their retention, and dead letters. The consumer reads the store once per batch anyway.
- **The customer's current address.** It may differ from the one mailed, and a bounce or complaint is about the mailed address.
- **No retry on other 4xx, as for the step.** It would drop up to 100 events at once on a receiver's passing 401 or 404.
- **Automatic disabling, a delivery log, an endpoint's last activity, and replay.** They are useful once endpoints are in use. Except for `lastFailure`, which is written only on failure, they need a store write per delivered batch or stored payloads. They are follow-ups, and they need no change to this design. The amendment of 2026-11-25 builds an endpoint's last delivery, at most one write per 5 minutes.
- **The message's body and headers in events, Customer.io's option.** It would carry every message's content to a third party. A receiver that needs it reads `messages.get`.
- **A URL unique per project, to make a retried create safe.** It loses the first call's secret. An idempotency key, as for API keys, keeps both.
- **Splitting a batch in halves, again on a 413.** A receiver that always answers 413 would turn one batch into up to 199 requests per attempt, sent at once, holding the consumer past its connection limit. Bounding every event's size lets the consumer pack a batch into at most five requests (six: see the amendment), sent in turn, stopping at the first failure.
- **Deduplicating by `webhook-id`.** Standard Webhooks receivers often do. But one batch may be several requests, and a retry may send fewer events, so the events' own `id` is the key.

## Consequences

- **Ports.** `WebhookQueue` is new, and `ProjectTx` gains a method that writes webhook rows. The others are decided in ADR 0009 and ADR 0021 and first built here. Each gets a contract suite:
  - `SecretCipher` with `SecretProvider`;
  - `Signer` (keyed HMAC);
  - `OutboundHttp`;
  - `WebhookQueue`.
- **Where each runs:**
  - `SecretCipher` and `Signer` are WebCrypto (`adapters/webcrypto`), the same code on Workers and Node, with keys from the environment.
  - `WebhookQueue` is a sink that the webhook drain hands batches to, like `DeliveryQueue`. On Cloudflare it is Cloudflare Queues. `adapters/node-sqlite` drains to an injected sink and runs the same contract suite.
  - `OutboundHttp` is `fetch` on Workers.
  - `apps/node` is not built ([ADR 0008](0008-architecture-style-and-composition-roots.md)). When it is, it wires a jobs-table `WebhookQueue` and a resolver-pinned `OutboundHttp`, as ADR 0009 says for its other ports. Until then, a self-hosted installation runs the Cloudflare target.
  - `pnpm check:oss` covers all of it, since none of it is under `cloud/`.
- **The drain changes.** `adapters/sql/src/store-queue.ts`, `ProjectDO.alarm`, and `adapters/node-sqlite`'s wake runner change in these ways, each with its own test:
  - webhook rows drain only from the wake, grouped by endpoint, at most 1,000 rows per wake;
  - sends are bounded by count and by bytes;
  - the drain reports rows left, which wake again at once, or after 60 seconds when a send failed, and rows a failed send left are skipped until then;
  - webhook rows live in a `webhook_outbox` table with its own index, and the drain after every command never reads it;
  - a webhook row registers its wake `WEBHOOK_BATCH_WAIT` later, and only when none is due by then;
  - rows expire 28 hours after they were written;
  - a throwing `onWake` no longer skips the outbox drain, in both executors.
- **The managed service needs** these, as code in the repository. Applying them is the operator's step:
  - a `webhooks` queue and a `webhooks-dlq` dead-letter queue;
  - the `WEBHOOKS` producer binding and the consumer on the `api` Worker (`max_batch_size` 5, `max_retries` above 8, a `retry_delay`, retention above 28 hours);
  - the `global_fetch_strictly_public` flag;
  - `SECRET_KEK_ID` and `SECRET_KEK_<kid>` as Worker secrets.
- **Customer deletion** ([ADR 0023](0023-customer-deletion-and-replay.md), not built yet), once built, stops the events still pending for the deleted customer, because their messages are gone when their batch is read. Events already delivered are the receiver's to delete.
- **Build order**, each step test first:
  1. the ports with their contract suites;
  2. endpoints and their actions, with the URL rules and change records;
  3. production, the drain, and delivery, starting from `message.clicked` and verified with a Standard Webhooks library; then the other types, `test`, and `lastFailure`;
  4. the dashboard's Integrations section;
  5. the managed service's infrastructure.
- **Tests for the invariants:**
  - a duplicate provider event, click, or open writes no row;
  - one fact produces exactly one event;
  - no queue body holds an address, a URL, or a secret, and no log does either;
  - the consumer's store read is scoped to the job's project, and a batch never mixes projects or endpoints;
  - only `create` and `rotateSecret` return the secret;
  - `update` and every attempt refuse what `create` refuses;
  - a redirect is not followed;
  - a message arriving with `attempts` above 8 makes no request, and a refused configuration or an unknown payload version takes the ladder's delay;
  - a deleted message drops its event, and so do a deleted or disabled endpoint, a removed type, and a gone project;
  - a rotation sequence A to B (deployed) to C keeps B valid;
  - a backlog of 10,000 rows drains in sends within 100 messages and 240,000 bytes;
  - a webhooks sink failure still drains delivery jobs, and a throwing `onWake` still drains webhook rows;
  - a rolled-back command writes no webhook row;
  - `frequency: first` passes the first open and the first non-machine open, and nothing else;
  - a batch of 100 maximal events, with worst-case JSON escaping, goes out in at most six requests (see the amendment) of at most 96,000 bytes, each with its own `webhook-id`, and a retry of the same events repeats them;
  - a second `test` within 10 seconds answers `rate_limited`;
  - another project's endpoint ID answers `not_found` on every action;
  - non-admin members, restricted keys, and publishable keys are refused on every action, `list` included;
  - a `create` replay answers `conflict` and makes no second endpoint or secret;
  - log redaction masks a `cl_whsec_` value holding `+`, `/`, and `=`;
  - a trailing-dot host, a host under `localhost`, and each kind of own host are refused on `create`, `update`, and each attempt;
  - in one invocation, four messages whose receivers time out do not delay the acknowledgement of a fifth whose receiver answers 2xx;
  - a batch given up keeps `lastGivenUpAt` after a later success.
- **Open:**
  - automatic disabling or a per-endpoint backoff for a failing endpoint, and an operator action to disable one;
  - a delivery log, replay, and a count of dropped events on the endpoint;
  - the message's delivery status beside each event, since a `delayed` can arrive after `delivered`;
  - `rendering_failure` and `skipped` as message events;
  - whether the outbound webhook step targets webhook endpoints.

## Amendment (2026-11-24): six requests, and `test` answers `secret_unavailable`

Proposed, found while building the consumer.

- **A batch of 100 maximal events is at most six requests, not five.** A customer ID of 256 characters that JSON escapes as `\u00XX` each takes 1,536 bytes, so a maximal event is about 5 KB, not 4 KB, and 100 of them pack into six bodies of at most 96,000 bytes. Nothing else changes: the bound still comes from the fields' own bounds, requests are still sent in turn and stop at the first failure, and the consequence above reads "at most six requests".
- **`webhookEndpoints.test` also answers the error class `secret_unavailable`,** when the endpoint's secret cannot be decrypted, as a batch's attempt does.

## Amendment (2026-11-24): the rows a failed send leaves

Proposed, found while building the producer.

- **A failed drain holds back every row not yet sent, not only the failed send's.** The wake stops at the failed send, as decided; every other pending row, those of the sends after it and those past the 1,000 the wake read, is marked not to be sent for 60 seconds too, with one statement. Otherwise they would be rows left over, which wake the store again at once, and a queue outage would turn into a wake after a wake through the backlog. Any other failure of the drain (a read, a delete) holds them back the same way.
- **The 28-hour expiry drops at most 1,000 rows a wake,** the oldest first, so a long outage's backlog is dropped over a few wakes, not in one.
- **Disabling or deleting an endpoint deletes its rows,** since it would receive nothing from them.
- **A row is due at the later of the time it may be sent again and 5 seconds after it was written.** A new row has no hold, so it waits for the batch wait only.

## Amendment (2026-11-25): `lastDeliveredAt` and a derived `status`

Proposed. The maintainer asked on 2026-11-24 that a person and their AI can tell whether an endpoint works. `lastFailure` says only that something failed; it cannot tell a working endpoint from one that never received anything.

- **`lastDeliveredAt`.** Each endpoint keeps when a batch last reached it: every request of the batch answered 2xx. A `webhookEndpoints.test` does not set it, since a test is not a delivery and changes nothing on the endpoint. It is one nullable column, `last_delivered_at`, added by a store migration. An endpoint made before it reads null until its next delivery.
- **At most one write per 5 minutes per endpoint.** The consumer already reads the endpoint for each batch, so it knows the recorded time. A success writes only when that time is 5 minutes old or null, or when it clears a `lastFailure`, where the one write it already makes carries the time too. The store keeps the later of the recorded and the given time, so batches recorded out of order never move it back. 5 minutes is the interval of an API key's and a grant's last use (`API_KEY_USE_INTERVAL_MS`, `GRANT_USE_RESOLUTION_MS`), so "last used" and "last delivered" are equally coarse across the product. It bounds a busy endpoint to 288 writes a day, 2,880 for a project's 10, instead of one per batch, which a burst sends every few seconds. 5 minutes is far finer than the 7 days `status` looks at.
- This replaces part of the rejected alternative "an endpoint's last activity": it needed a write per delivered batch, and this needs at most one per 5 minutes. A delivery log stays a follow-up.
- **`status`**, derived whenever an action answers an endpoint (list, get, create, update, rotateSecret), and stored nowhere. At the time `now` of the call:
  1. `failing` when `lastFailure` is not null: a batch failed, and none has succeeded since. A batch given up keeps it until the next success.
  2. Otherwise `active` when `lastDeliveredAt` is not null and `now − lastDeliveredAt` is below 7 days.
  3. Otherwise `no_recent_events`.

  `enabled`, `lastGivenUpAt`, and tests do not change it. A disabled endpoint keeps the status its last batches gave it, and `enabled` says that it is disabled. `lastGivenUpAt` reports events lost in an outage, so it stays separate: folding it in would show an endpoint that has recovered as failing. 7 days, not 24 hours, because a small project's mail is often weekly, and a quiet week is not a fault. `no_recent_events` is information, not a fault.
- **Descriptions tell an AI what to do.** For `failing`: read `lastFailure`, call `webhookEndpoints.test`, and act on the HTTP status or error class it answers. A 2xx test means the receiver works, but `failing` stays until the next batch is delivered, which a disabled endpoint never gets; the descriptions say so, and say never to delete and recreate an endpoint to clear it. A 401 or 403 asks the user to check the receiver's secret, and rotating it is only for a lost or leaked secret, since rotating does not help until the receiver deploys the new one. The descriptions of `lastFailure` and `test` give, in the same words, what each answer means: 3xx (redirects are not followed), 401 or 403 (signature or credential), 404 or 405, 413 (96,000-byte bodies), 429 or 5xx, `timeout` (answer within 10 seconds), `network` (DNS, TLS, or connection), `url_refused`, and `secret_unavailable` (the operator restores the key).
- **Tests:** a success sets `lastDeliveredAt`, and another within 5 minutes writes nothing to the store; the status is `active` until 7 days after it and `no_recent_events` from then on; a failure makes it `failing` until the next success, which also sets the time; a test changes neither; a batch given up is `failing`, and `lastGivenUpAt` alone is not; disabling an endpoint does not change its status. The status rule also has a table-driven unit test. They run in the contract suite on both executors, and on the Workers target through REST.
- **Open:** batches of one endpoint run at once, and the outcome recorded last wins, as before: on an endpoint that is already failing, a success can clear a failure that a concurrent batch recorded just before it, and `status` then reads `active` until that batch's retry fails again. Ordering outcomes by attempt needs both a failure's and a success's attempt times compared in the store, and is a follow-up.
- The dashboard's Webhooks page shows the status and the last delivery after this. That is its own change.

## Amendment (2026-11-25): Cloudflare's 530 is a network failure

Proposed, found on staging: a `webhookEndpoints.test` to a host that does not resolve answered HTTP 530, which the dashboard read as "the receiver was busy or failed".

- **On the Workers target, a 530 answer is the error class `network`, not a status.** On staging, with `global_fetch_strictly_public`, the platform's fetch did not throw for a host that does not resolve: it answered HTTP 530. Cloudflare's documentation gives 530 as its answer when it cannot resolve the origin's host, with a 1xxx error code in the body, such as 1016 (origin DNS error); its 1xxx table also maps 1033 to 530. A batch's attempt and a test both record `{status: null, errorClass: "network"}`. The adapter tells it by its status alone, as it reads every answer, and still cancels the body unread.
- **Why the status alone.** No header tells Cloudflare's answer apart: `cf-ray` and `server: cloudflare` come with every answer from a receiver behind Cloudflare too. Its body would, but reading it breaks the rule that a receiver's answer is its status. 530 is no registered HTTP status, and Cloudflare gives it when it cannot reach an origin, so a receiver that answers it itself is rare enough that reading it as `network` is the safe reading. Other 5xx, Cloudflare's 52x included, stay the receiver's status: a receiver behind Cloudflare answers them for its own origin, and some (520, 524) may follow a request the receiver got.
- **Delivery does not change.** `network` is retried on the ladder as the 530 was, and at least once still holds. A 530 almost always means the events did not reach the receiver, but a receiver can pass on a 530 from its own upstream, so nothing relies on it.
- **Only Workers.** Node's fetch throws when a host does not resolve, which is `network` already, so the Node target's adapter, when it is built, needs no such rule.
- **What reached the receiver.** A test that answered a status reached it; `url_refused` and `secret_unavailable` sent nothing; a `timeout` or `network` may have reached it, since a connection can fail after the request was sent. `network` does not say whether the failure came before the request, so the dashboard says "may have" for a 530 too: it gives up the certainty a 530 would allow rather than add an error class for it. The descriptions of `network` in the API say the same.
- **A `lastFailure` recorded before this** with `status: 530` keeps reading as the receiver's status until the endpoint's next failed or delivered batch replaces it. No migration.
- **Tests:** on workerd, the adapter answers a 530 as `network`, cancels its body, and answers every other 5xx as it came; through the Worker, a batch that gets a 530 is retried on the ladder with `lastFailure` `network`, and a test answers `network`; the dashboard says which classes may have reached the receiver.
