# @customer-lite/adapter-email-ses

The Amazon SES implementation of core's `EmailProvider` port ([ADR 0034](../../docs/decisions/0034-ses-adapter-and-event-ingestion.md)). It calls SESv2 `SendEmail` with `fetch`, signed with SigV4 by [aws4fetch](https://github.com/mhart/aws4fetch) through WebCrypto, so it runs on Cloudflare Workers and on Node. It uses no AWS SDK.

## Sending

`send(email, tags, context)` makes exactly one request with a 10-second timeout and never retries it. The request carries:

- the email as `Content.Simple`,
- the tags `project_id`, `message_id`, and `attempt_id` as `EmailTags`,
- the configuration set of the context's `stream`,
- the context's `providerTenant` as `TenantName`, if there is one.

It goes to the SES endpoint of the context's `providerRegion`, or of the default Region when the context has none ([ADR 0037](../../docs/decisions/0037-provider-region-per-workspace.md)). The adapter keeps one signer per Region. A Region outside the allowlist sends nothing and returns `unavailable` with `provider_configuration`.

The response is classified as exactly one outcome, following the table in ADR 0034. The adapter's code goes in `providerReason`.

| Outcome | `providerReason` |
| --- | --- |
| `accepted` | none |
| `rejected`, retryable | `throttled` |
| `rejected`, permanent | `message_rejected` or `bad_request` |
| `unavailable` | `sending_paused`, `provider_tenant_paused`, `daily_quota_exceeded`, `mail_from_not_verified`, `provider_auth`, or `provider_configuration` |
| `unknown` | `provider_5xx`, `timeout`, `network`, or `unparseable_response` |

No credential, address, or provider message text ever appears in an outcome or an error.

## Events

SES events reach `/provider-events/ses` from an EventBridge API destination, one event per request ([ADR 0034](../../docs/decisions/0034-ses-adapter-and-event-ingestion.md)).

`verifyWebhook` first compares the header `x-ses-events-secret` with `SES_EVENTS_SECRET` in constant time, before the body is parsed. Then it checks that the event's `source` is `aws.ses` and, when `SES_ACCOUNT_ID` is set, that its `account` matches. A failed check is 401, which EventBridge retries for 24 hours, so events refused while the secret is rotated arrive again.

`normalizeEvents` reads the EventBridge event ID (the provider event ID, kept across EventBridge retries), the SES message ID, the send-time tags, and the type. It reads no address or provider text, and never the event's `region`: core matches a message event by its tags and provider message ID, whatever the Region ([ADR 0037](../../docs/decisions/0037-provider-region-per-workspace.md)).

| EventBridge detail-type | Normalized type |
| --- | --- |
| `Email Sent` | `send` |
| `Email Delivered` | `delivered` |
| `Email Delivery Delayed` | `delayed` |
| `Email Bounced`, `Permanent` | `hard_bounce`; with `suppressionList` `tenant`, `account`, or `global` for the subtypes `OnTenantSuppressionList`, `OnAccountSuppressionList`, and `Suppressed` |
| `Email Bounced`, any other type | `soft_bounce` |
| `Email Complaint Received` | `complaint`; with the subtype `OnAccountSuppressionList`, `hard_bounce` with `suppressionList` `account`, because SES dropped the send and nobody complained |
| `Email Rejected` | `reject` |
| `Email Rendering Failed` | `rendering_failure` |

These normalize to nothing, so the endpoint answers them 200: EventBridge dead-letters a 4xx other than 401 without retrying.

- SES tenant status events (`Sending Status Enabled`, `Sending Status Disabled`), until the auto-pause applies them.
- Any other detail-type.
- A message event without the tags `project_id`, `message_id`, and `attempt_id`, which no stored message can match.

A message event of a type above that cannot be read, and a body with the right secret that is not a JSON object, are a 400, which EventBridge dead-letters for replay.

The tests use the EventBridge events in `src/testing/fixtures`, exported for tests as `@customer-lite/adapter-email-ses/testing`. They are written from the AWS documentation's examples and anonymized, not recorded; [their README](src/testing/fixtures/README.md) says how to replace them with recorded ones.

## Configuration

The Worker wires this adapter when `EMAIL_PROVIDER` is `ses`; `fake` is the default. [Setting up Amazon SES](../../docs/operations/amazon-ses-setup.md) covers the AWS side (IAM, configuration sets and their suppression, tenants, EventBridge) and the Worker's settings, and [Turning on real mail](../../docs/operations/amazon-ses-go-live.md) the checks before real mail.

`sesSendConfigFromEnv` reads these environment variables or platform secrets:

| Variable | Meaning |
| --- | --- |
| `SES_REGION` | The default AWS Region, for example `eu-west-1` |
| `SES_REGIONS` | Optional: the comma-separated Regions a workspace may be assigned; `SES_REGION` alone when unset, and must include it |
| `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY` | Credentials that allow only `ses:SendEmail` |
| `SES_CONFIGURATION_SET_TRANSACTIONAL`, `SES_CONFIGURATION_SET_MARKETING` | The configuration set of each stream; `{region}` in a name stands for the send's Region, for example `cl-{region}-marketing`, and must contain it when `SES_REGIONS` lists more than one Region |

`sesEventsConfigFromEnv` reads these:

| Variable | Meaning |
| --- | --- |
| `SES_EVENTS_SECRET` | The value the EventBridge connection sends in `x-ses-events-secret` |
| `SES_ACCOUNT_ID` | Optional: the 12-digit AWS account whose events are accepted; any account when unset |

`sesProvisioningConfigFromEnv` reads these, for provisioning (below):

| Variable | Meaning |
| --- | --- |
| `SES_REGION`, `SES_REGIONS` | As for sending: the Regions it may provision in; China Regions are refused (SES is not offered there) |
| `SES_PROVISIONING_ACCESS_KEY_ID`, `SES_PROVISIONING_SECRET_ACCESS_KEY` | The provisioning credential, never the sending one: a key equal to `SES_ACCESS_KEY_ID` is refused |
| `SES_ACCOUNT_ID` | Required here: the 12-digit AWS account, from which the adapter builds the ARNs that associations name |
| `SES_CONFIGURATION_SET_TRANSACTIONAL`, `SES_CONFIGURATION_SET_MARKETING` | As for sending; a stream's association names its set for the Region |

A missing or malformed value throws `SesConfigurationError`. Its message names the variable, never its value.

## Provisioning

`createSesProviderProvisioning` implements `ProviderProvisioning` ([ADR 0039](../../docs/decisions/0039-runtime-sending-domain-provisioning.md)): `CreateTenant` (with its own suppression list for bounces and complaints), `GetTenant`, `CreateTenantResourceAssociation`, `DeleteTenantResourceAssociation`, `ListResourceTenants` (one page; `more` when SES returns a `NextToken`), `CreateEmailIdentity` (Easy DKIM, 2048-bit, with tags), `GetEmailIdentity` (with the MAIL FROM domain, its status, and whether it rejects on MX failure), `PutEmailIdentityMailFromAttributes` (the MAIL FROM domain the caller names, always with `BehaviorOnMxFailure` `REJECT_MESSAGE`; the provisioning policy needs this action), and `DeleteEmailIdentity`. Each call is one SESv2 request signed with the provisioning credential, with no retry and a 10-second timeout that covers the response body, by one signer per allowed Region; the send path makes its requests the same way (`src/sesv2.ts`). A Region outside `SES_REGIONS` gets no request.

Associations name a resource by ARN. The adapter builds it from the Region, its partition, and `SES_ACCOUNT_ID`, so no operator value is in code and no extra call is needed; no ARN, account ID, or SES message leaves the adapter, only codes. SES answers map to outcomes as ADR 0039 says: `TooManyRequestsException` or 429 is `throttled`; credentials, permissions, settings, and `LimitExceededException` are `unavailable`; other refusals are `rejected`; a timeout, a lost connection, a 5xx, `ConcurrentModificationException` whatever its status, a 404 without `NotFoundException`, and a response it cannot read are `unknown`. Codes decide before statuses. A tenant whose ARN names another account than `SES_ACCOUNT_ID` is `unavailable`, so a wrong account ID shows up on the first tenant call. `AccessDeniedException` on `GetEmailIdentity` is `access_denied`, apart from `not_found`; on every other call it is `unavailable`. The adapter is not wired into a Worker yet.

## Tests

CI never calls AWS. The tests use a stubbed `fetch` with SES responses written from the API reference (`test/ses-fetch-stub.ts`). The `EmailProvider` contract suite in `testing/contracts` runs against this adapter and the fake one. Event verification and normalization are tested with those fixtures (`test/ses-events.test.ts`). Provisioning runs the `ProviderProvisioning` contract against an in-memory SESv2 (`test/ses-provisioning-stub.ts`), with responses from `test/fixtures/provisioning`, written from the API reference and not yet recorded ([their README](test/fixtures/provisioning/README.md)).

### Manual smoke test against the mailbox simulator

`test/mailbox-simulator.smoke.test.ts` sends real requests to an SES sandbox account and is skipped unless `SES_SMOKE_TEST=1`. It sends only to the [SES mailbox simulator](https://docs.aws.amazon.com/ses/latest/dg/send-an-email-from-console.html#send-email-simulator), so no real recipient gets mail.

Prerequisites, in an AWS account used only for testing:

1. A sending identity verified in SES in the chosen Region.
2. Two configuration sets, one per stream.
3. An IAM user whose policy allows only `ses:SendEmail`, with an access key.
4. Optionally, an SES tenant associated with the identity and the configuration sets.

Run it from the repository root, with your own values in place of the placeholders:

```sh
SES_SMOKE_TEST=1 \
SES_REGION=<region> \
SES_ACCESS_KEY_ID=<access-key-id> \
SES_SECRET_ACCESS_KEY=<secret-access-key> \
SES_CONFIGURATION_SET_TRANSACTIONAL=<transactional-configuration-set> \
SES_CONFIGURATION_SET_MARKETING=<marketing-configuration-set> \
SES_SMOKE_FROM=<address-on-the-verified-identity> \
SES_SMOKE_TENANT=<tenant-name-or-empty> \
pnpm exec vitest run --project adapters-email-ses test/mailbox-simulator.smoke.test.ts
```

Each case checks the classification against a real response: acceptance, a permanent rejection (unverified sender), a missing configuration set, and a wrong secret key.

Two questions the AWS documentation does not answer are left for this test. Check them by hand and record the responses:

- Which code SES returns for a `TenantName` that does not exist, is paused, or is not associated with the identity or configuration set (set `SES_SMOKE_TENANT` accordingly). The adapter classifies 404 `NotFoundException` as `provider_configuration`, 400 `MessageRejected` "Sending disabled for <tenant ARN>" as `provider_tenant_paused`, and 400 `AccessDeniedException` as `provider_auth`. Run it again after a change to the classification.
- Whether an exhausted daily quota comes back as `ThrottlingException` or `TooManyRequestsException`, with the message "Daily message quota exceeded". The adapter accepts either code. A sandbox account's quota of 200 messages a day makes this observable. The test prints every raw response (status, `x-amzn-ErrorType`, and body). To keep one as a fixture, replace account IDs, message IDs, addresses, and domains with placeholders, then use it in place of the hand-written response in `test/ses-fetch-stub.ts`. Never commit credentials or account-specific values.
