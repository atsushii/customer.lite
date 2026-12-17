# SES event fixtures

EventBridge events as an EventBridge API destination posts them to `/provider-events/ses` ([ADR 0034](../../../../../docs/decisions/0034-ses-adapter-and-event-ingestion.md)): one event per request, the SES event record in `detail`. There is one file for each of the nine detail-types the managed service forwards, and one more for each bounce or complaint type and subtype the adapter treats differently.

B4's deploy gate in [docs/architecture.md](../../../../../docs/architecture.md) requires recorded events before SES is enabled. A wrong detail-type string would drop real events silently, because the EventBridge rule and the adapter share the strings, and a wrong subtype string changes suppression and billing.

**Recorded** from a send with a tenant through the SES mailbox simulator (staging smoke test, 2026-11-17), then anonymized: `send`, `delivery`, `bounce-permanent`, `bounce-transient`, `complaint`, `tenant-sending-status-disabled`, and `tenant-sending-status-enabled`. What the recordings showed that the hand-written files had wrong or missing:

- A transient bounce from the simulator's `ooto@` address has the subtype `General`, not `MailboxFull`, and its recipient has no `action`, `status`, or `diagnosticCode`.
- A message event sent with a tenant has `mail.tenant` (`tenantName`, `tenantId`) and the tag `ses:tenant`.
- A tenant status event names the tenant only in the envelope's `resources` (its ARN). Its `detail` is `{ version, data: { origin, record: { status, cause, lastUpdatedTimestamp } } }`, where `origin` is `CUSTOMER_MANAGED` for a pause set through the API, `status` is `ENABLED` or `DISABLED`, and `lastUpdatedTimestamp` is an array of numbers (year, month, day, hour, minute, second, nanosecond), not a string. The adapter ignores these events until the auto-pause applies them.

**Not recorded**, written from the example events in the AWS documentation (SES event publishing records and the EventBridge event envelope): every other file. For them B4 confirms the detail-type and subtype strings against a real event or the EventBridge schema registry. The simulator's `suppressionlist@` address did not produce one of them: it came back as a `Permanent` `General` bounce, the same as `bounce-permanent`.

Recorded or not, the files are anonymized the same way:

- the account is AWS's documentation placeholder `123456789012`, the tenant is `tenant-a` with ID `tn-0000000000000000000000000`, and the configuration set is `cl-marketing` (the Region is kept as recorded, `us-east-1`, or `eu-west-1` in the hand-written files: no Region is operator-specific);
- addresses and domains use `example.test`, and IP addresses come from `192.0.2.0/24` (TEST-NET-1);
- event IDs, SES message IDs, and feedback IDs are made up, and message events share one time so tests can match it;
- the send-time tags are `prj_fixture`, `msg_fixture`, and `att_fixture`, which tests replace with a stored message's tags.

To replace a file with a recorded event, capture it in a test account (for example from the EventBridge dead-letter queue or a rule that targets a log group, after a send to the [SES mailbox simulator](https://docs.aws.amazon.com/ses/latest/dg/send-an-email-from-console.html#send-email-simulator)), then replace the account ID, every address and domain, IP addresses, the configuration set and tenant names, and the IDs with the placeholders above. Never commit credentials or account-specific values.
