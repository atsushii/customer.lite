---
description: "Find out why a customer did not get an email: no message at all, a message that was not sent, one sent but not received, and refused calls."
---

# Troubleshooting

Most questions come down to one: why did this customer not get the email? Customer.lite records the answer. Ask your assistant to look it up with `messages_list` and `messages_get`, or work through the checks below.

## No message at all

`messages.list` for the customer shows no message from the workflow: the run never started, or has not reached its send step. Use [runs.list](api/reference.md#runslist) with the workflow or the customer ID to see whether a run is waiting, has exited, or has failed. Then check the following:

- **The workflow is not live.** `workflows.upsert` returns `status: "draft"` or `liveVersion: null`, or, in a workspace with send approval on, its approval is still `pending`, `expired`, or `superseded` (`sendApprovals.get`). Activate it, and with approval on have an approver approve it ([Sending](concepts/sending.md#send-approval)).
- **The event name does not match.** The trigger's `event` and the `name` passed to `events.track` differ. Names are compared exactly. Use the same name in both.
- **The event came before the workflow went live.** A run starts only for events recorded while a version is live. Record a new event. Earlier events do not start runs.
- **The customer already had an active run.** An event that arrives during a customer's run of the same workflow starts no second run. Let the earlier run end first.
- **The customer did not exist.** `events.track` answered `not_found`. Call `customers.upsert` first.
- **The run ended at a condition.** A condition that did not hold ends the run before the send. Check the attribute the condition reads (`customers.get`).
- **The run is still waiting.** A delay before the send step holds the run; the message appears once the delay is over.

## A message that was not sent

The message exists, and its `state` says why.

| State and reason | Meaning |
| --- | --- |
| `skipped`, `no_address` | The customer has no email address. |
| `skipped`, `unsubscribed` | The customer unsubscribed, by link or through `customers.unsubscribe`. |
| `skipped`, `suppressed` | An earlier bounce or complaint suppressed the address. |
| `skipped`, `customer_missing` | The customer no longer exists. No action deletes customers yet, so this does not happen today. |
| `skipped`, `sender_not_verified` | The `from` domain stopped being a verified sending domain. |
| `skipped`, `content_too_large` | The text or HTML body would be longer than 500,000 characters with this customer's variables filled in. To send later emails to this customer, shorten the values or use fewer variables. |
| `skipped`, `workflow_stopped` | The run's workflow was no longer active when the send came due. No action stops workflows yet, so this does not happen today. |
| `waiting`, `paused` | Sending was paused for the workflow or project. See [Sending](concepts/sending.md#pause-and-resume-sending). |
| `queued` | Waiting to be sent. With `unavailable`, sending could not take it for now, and it is tried again automatically: `nextAttemptAt` is the earliest time of the next attempt, and `retryUntil` about when its last attempt starts, usually from about an hour to just over a day after its first attempt. You need not resend it. |
| `unknown`, `unconfirmed` | The send got no clear answer, so it may have been sent. It is not resent; it resolves from delivery events, or fails as `outcome_unknown` after 72 hours. |
| `failed`, `rejected` | It was refused, and not sent. |
| `failed`, `unavailable` or `retries_exhausted` | Sending could not take it for a day, or it was tried again until no tries were left; it was not sent. |

## Sent, but not received

The message is `accepted`: the provider took it. Its `deliveryStatus` tells what happened next.

- `delivered`: the recipient's mail server accepted it. Look in the spam folder, and check that the sending domain has DKIM and DMARC in place ([Sending](concepts/sending.md#verified-sending-domains)).
- `bounced` or `complained`: the address is usually suppressed now, and later sends to it are skipped.
- `soft_bounced` or `delayed`: the recipient's server deferred it; the provider keeps trying.
- `null`: no delivery event has arrived yet.

## Calls that are refused

See [Errors and limits](errors-and-limits.md) for each error code and what to do about it. Two come up often while setting up:

- `forbidden` on `apiKeys_create` or `projects_create` from an assistant: these take a signed-in dashboard session, never an API key.
- `sender_not_verified` on `workflows_activate`: a `from` domain is not verified yet.
