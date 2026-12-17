---
description: "What stands between a workflow and an inbox: a verified sender, a preview the caller confirms, optional send approval, and a check before every send."
---

# Sending

Customer.lite lets an AI assistant build and run your email, but not decide on its own to send it. Two things stand between a workflow and a customer's inbox: a verified sender and a preview the caller confirms. A workspace can add a third, a person who approves each sending version. Then every single send is checked again just before it goes out.

## Verified sending domains

Every `from` address of a workflow must be at a verified sending domain of the workspace. Activating a workflow whose `from` domain is not verified answers `sender_not_verified`, and a send whose domain stops being verified is skipped with the same reason.

A domain is verified once the email provider has checked its DNS records: three DKIM records, and an MX and an SPF record at the domain's bounce (MAIL FROM) subdomain, which aligns SPF with your domain. Publish a DMARC record for the domain as well; it is not required, but large mailbox providers expect one from anyone who sends in bulk. A subdomain such as `mail.example.com` is a domain of its own: verifying its parent domain does not verify it, and the other way round.

### Adding a domain

A workspace admin adds the workspace's own domains, with the `sendingDomains.*` actions ([ADR 0039](../decisions/0039-runtime-sending-domain-provisioning.md)), through a session or an assistant connected with `admin`. Any member, and the API key of any project in the workspace, can list them and read their records.

1. **Add it.** `sendingDomains.add` with the domain. An address (`jane@example.com`) or a URL (`https://example.com/pricing`) is read as its domain. The domain starts in `pending_ownership` with one TXT record, `_customer-lite.<domain>`, that proves the workspace controls it.
2. **Publish the TXT record** at your DNS host. Each record has its full `name` and its `host`, the name relative to the domain, which is what most DNS hosts ask for (`@` is the domain itself). If your DNS host manages a parent of the domain (you added mail.example.com and it manages example.com), add the subdomain to each host (bounce.mail, and mail for `@`), or enter the full `name`. On Cloudflare, set every record to **DNS only (grey cloud), never Proxied (orange cloud)**; on any other DNS host that can proxy, turn proxying off. A proxied record is hidden behind the host's addresses and never verifies.
3. **Wait for the check**, about every 15 minutes, or ask for one now with `sendingDomains.verify`. Its answer is the domain as it was when you called, with `check` saying in its `outcome` what the call did: `queued` (the check runs within seconds; read `sendingDomains.get` a few seconds later and look for a newer `lastCheckedAt` or a new status: once the TXT record is seen, the domain moves to `provisioning`, where `lastCheckedAt` is null until its new records are checked), `checked_recently` (checked less than a minute ago, so the answer is that check's result; a call after its `nextAllowedAt` queues one), or `on_schedule` (there is no check to bring forward, as once every record is seen and the provider's own checks keep their schedule). A record's `state` is always what the last check saw, never the result of the call itself. Once the TXT record is seen, the domain is claimed for the workspace and set up at the email provider (`provisioning`), and then waits for its other records (`pending_dns`). The TXT record must be seen within 72 hours, or the domain expires; adding it again starts over with a new record.
4. **Publish the records `sendingDomains.get` now shows**: the DKIM CNAMEs, the MX and SPF of the bounce subdomain, and DMARC. Each has a `state` from our last check (`present`, `missing`, `mismatch`, `proxied`, or `unchecked`) and `advice` saying what to change. `lastCheckedAt` is when our check last looked at these records: compare it with when you published them, since a record published after that check still shows `missing` until the next one. It is null, and the records `unchecked`, from the claim until their first check. The domain is `verified` once the provider has seen them, and workflows can send from it.

A domain another workspace holds is never named: the add succeeds, and the domain shows `failed` with `domain_in_use` once its TXT record is seen. Once verified, the records are checked about once a day, and a change that would stop the domain verifying, such as a removed DKIM record, shows on the domain as a DNS warning and is mailed to the workspace's admins.

Our DNS check looks the records up through a public DNS-over-HTTPS resolver (Cloudflare's by default, or the one the installation sets), so the resolver sees the domain names checked.

On an installation that sets up sending domains by hand, `add`, `verify`, and `remove` answer `provisioning_unavailable`, and its operator adds them through operator endpoints that are not part of the API ([Setting up Amazon SES](../operations/amazon-ses-setup.md) shows them for a self-hosted installation). A domain the operator set up is listed too, with `managedBy` `operator` and no records to publish; only the operator removes it.

### Removing a domain

`sendingDomains.remove` deletes a domain not yet claimed at once (`outcome` `deleted`), and starts removing a claimed one (`removing`): it stops being verified at once, so its mail is skipped from the moment each project's store takes the change, within minutes, and it is gone once the provider has removed it. For a verified domain, it refuses with `domain_in_use_by_sends` while the domain is still used to send: an active workflow that is not paused sends from it in its live version, or messages from it are still to be sent. Pause those workflows or the project's sending, or move their send steps to another verified domain and activate the new version, then remove it again. Messages a pause holds, and runs that reach a send step from the domain later, are skipped as `sender_not_verified` once it is gone.

## Send confirmation: preview, then confirm

`workflows.activate` is the action that can start sending. It never sends on the first call:

1. **Preview.** Called without `confirmation`, it changes nothing and answers:

   ```json
   {
     "status": "confirmation_required",
     "preview": {
       "action": "workflows.activate",
       "workflow": { "id": "welcome", "name": "Welcome", "version": 2, "liveVersion": 1 },
       "recipients": { "exact": false, "triggerEvent": "user.signed_up", "customersWithTriggerEventLast30Days": 120 },
       "sends": [{ "stepId": "welcome", "from": "hello@yourdomain.example", "subject": "Welcome aboard", "body": "…", "html": "…", "warnings": [] }],
       "approvalRequired": false,
       "warnings": []
     },
     "confirmation": { "token": "cl_conf_…", "expiresAt": 1767225600000 }
   }
   ```

   An assistant shows this preview to you and waits for your answer. `warnings` lists `sender_not_verified`, which refuses the confirmed call until the domain is verified, and each send step's own warnings, `body_looks_like_html`, `tracking_needs_html`, and `template_syntax_sent_as_written` ([Workflows](workflows.md#steps)), which do not.
2. **Confirm.** Only if you agree, it calls again with the same input and `"confirmation": "<token>"`. The answer is `{ "status": "done", "result": … }`. With send approval off, the version is live from this call; with it on, the result holds a pending approval ([Send approval](#send-approval)).

The token is bound to the caller, the action, the exact input, and the preview's `approvalRequired`, so a token issued before an admin changes send approval is refused after it. It works once, and expires after 15 minutes by default. A token that does not match answers `confirmation_invalid` (409) with a fresh preview and token. A network retry never commits twice: with send approval on, a retry of a confirmed call returns the first result; with it off, the retry finds the version live and answers with the workflow as it is now, or with `confirmation_invalid` if a newer version was saved since. Activating a version with no `send_email` step starts no sends, and runs at once with `done`.

The server enforces this for every client, so it holds even for a client that ignores MCP tool hints.

## Send approval

A preview proves that the caller saw what would be sent, not that a person decided: whoever holds the key can confirm. A workspace that wants a person to decide turns on send approval. Then a workflow version that sends email also needs a human approval, through a channel the caller never sees.

Send approval is off by default ([ADR 0060](../decisions/0060-send-approval-off-by-default-now.md)). An admin turns it on or off on the dashboard's Sending safety page, which calls `workspaces.setSendApproval`. Only an admin's signed-in session can change it: an API key or MCP connection answers `forbidden`, so an assistant working through one cannot turn off the check that holds it back. Anyone signed in as an admin can, so keep your dashboard session to yourself. `workspaces.get` reports it as `sendApprovalRequired`, and each change is listed in the workspace's recent changes.

With send approval on:

- The confirmed `workflows.activate` call does not make the version live. Its result holds a pending `sendApproval`, and each approver gets an email with their own approval link. The link is not in any API or MCP response, unless a self-hosted installation sets `SEND_APPROVAL_DELIVERY=response` ([Self-hosting](../self-hosting.md#settings-that-differ-from-the-managed-service)). That setting hands the link to the caller, so approval is then no longer a person's decision the assistant cannot make.
- The approver opens the link, sees the version, and approves or declines it. A link stops working when its approver is no longer one. Approving makes that version live; declining leaves the workflow as it was.
- An approval binds one exact version. It expires after 24 hours, and it is superseded when a newer version is saved. Calling `workflows.activate` again for the same version mails new links and invalidates the earlier ones.
- `sendApprovals.get` shows its status: `pending`, `approved`, `declined`, `cancelled`, `expired`, or `superseded`.

The approvers are the workspace's admins whose address is verified and may sign in. On a self-hosted installation that sets `ADMIN_EMAILS`, they are the addresses listed there instead. A workspace with approval on and no approvers answers `no_approvers`. If a link could not be mailed to every approver, the call answers `approval_delivery_failed`; previewing and confirming again mails new links to those who did not get one.

With send approval off, the confirmed call makes the version live, no approver is read or mailed, and `sendApproval` is null. Turning approval off cancels nothing: an approval already pending can still be approved or declined through its link, until the workflow's latest version is activated, which cancels it. Turning approval on leaves live versions live; the next sending version needs an approval. Activate a corrected version to change what new runs use. To hold pending mail while you investigate, pause sending.

## Pause and resume sending

Use [workflows.pause](../api/reference.md#workflowspause) to hold mail from one workflow, or [sending.pause](../api/reference.md#sendingpause) for the whole project. Runs keep advancing, and mail that has not been handed off for sending waits. Messages held for 72 hours are skipped. To resume, use the matching resume action and confirm the preview when there is held mail. Each released message is checked again before sending.

## Bounce and complaint limits

Pausing a workspace's sending automatically when its bounce or complaint rate passes a threshold is planned. Until then, watch `metrics.get`, and see the next section for what Customer.lite already does with each bounce and complaint.

## Unsubscribe and suppression

- **One-click unsubscribe.** Every workflow email carries `List-Unsubscribe` and `List-Unsubscribe-Post` headers with a link of its own, so mail clients can offer an unsubscribe button that works in one click. A person who opens the link in a browser gets a page with an Unsubscribe button.
- **From your application.** `customers.unsubscribe` unsubscribes a customer, for example from your own settings page. Sends already waiting are rechecked and skipped.
- **Suppression.** A complaint, or a hard bounce, adds the address to the project's suppression list. Customer.lite does not send to it again.

## Open and click tracking

Each project has two tracking settings, `opens` and `clicks`, both on until an admin changes them with `projects.setTracking`. `projects.getTracking` reads them, and `projects.list`, `projects.create`, and `workspaces.create` show them.

- **Clicks:** links in the HTML part are rewritten to redirect through the tracking host, which sends the reader on to the link's own URL. This happens only when the installation has a tracking host (a self-hosted installation needs [the tracker](../self-hosting.md#click-tracking)). The tracker then records the click: it never keeps the reader's address or browser, and it takes a click for a machine's (`class` `machine`) when it comes from a scanner it recognises, sooner than a minute after the provider accepted the message, on a second link within two seconds of another, or on a bounced message. Reports count `clicks` and `humanClicks`, the latter without the machines', among the sent messages whose links were rewritten. `humanClicks` is an estimate: the list of scanners holds no user agents yet, so a link scanner that sends a browser's user agent, as some mail security services do, counts as a person. A message whose send outcome was never recorded joins the denominator only when it is clicked, which raises the human click rate a little.
- **Opens:** an invisible image at the end of the HTML part, served by the tracking host, so opens too are recorded only where the installation has one. Fetching it records an open, again without the reader's address or browser. Reports count `opens` and `humanOpens` among the sent messages that went out with the image (`openTracked`), and `machineOpenShare`, the opened messages only a machine opened. Every report carries the caveat `opens_unreliable`, because opens are estimates:
  - Apple Mail's privacy protections (Protect Mail Activity, Hide IP Address) load the image through Apple's relays, often whether or not the email is read. Such an open cannot be told from Apple's proxy, so it counts as a machine's (`apple_mpp`), and `humanOpens` leaves most Apple Mail readers out. Compare open rates over time or between versions, not with other tools' figures.
  - A mail app that blocks images records no open, and an image proxy such as Gmail's is counted as `proxied`, a person.
  - Gmail clips messages over about 102 KB, which drops the image at the end, so opens on such messages go unrecorded.
  - An open sooner than a minute after the provider accepted the message, or of a bounced message, is a machine's.

### Which links are tracked

Only the `href` of an `<a>` element in the HTML part, when it is an absolute `http:` or `https:` URL. These are left as you wrote them:

- the text part, and the `List-Unsubscribe` headers and unsubscribe links;
- `mailto:`, `tel:`, relative, and fragment links, and any link that cannot be read with certainty, such as one with a user name (`user@host`) or a backslash;
- a link whose `<a>` has the attribute `data-cl-no-track`;
- a link whose whole visible text is itself a URL or a domain name, such as `shop.example.com`, so a link never shows one address and opens another;
- a link whose URL contains something shaped like an email address;
- a URL longer than 2,000 characters, and every link after the first 100 tracked ones in a message.

A tracked link carries its URL whole, readable inside the link, as it is in the mail itself. Mark sign-in, password-reset, and other links that hold a secret with `data-cl-no-track`. A message counts as tracked for clicks only when at least one of its links was rewritten.


A message may be tracked only when all of these allow it, and each can only turn tracking off:

- the project's setting;
- the workflow's setting, changed with `workflows.setTracking`, where `false` turns opens or clicks off for every message of the workflow ([Workflows](workflows.md#tracking));
- the send step's `tracking`, which accepts only `{ "opens": false }`, `{ "clicks": false }`, or both ([Workflows](workflows.md));
- the customer's reserved attribute `trackingOptOut`: when it is `true`, the customer's mail is never tracked ([Customers and events](customers-and-events.md)). A value stored before the attribute was reserved, such as `"yes"` or `1`, also counts as opting out.

Text-only mail, which has no HTML part, is never tracked. The decision is made just before each send, so a changed project or workflow setting, or an opt-out, applies to messages already queued. The send step's `tracking` is read from the version the run started on.

You are the controller of your recipients' data, and Customer.lite processes it for you. Where the law asks for a recipient's consent to tracking (the EU's ePrivacy rules, for example), obtaining it is yours; setting `trackingOptOut` to `true` is how you honour its absence, or turn a project's tracking off.

## The check before every send

Just before each send, Customer.lite checks again that the customer still exists, has an address, has not unsubscribed, is not suppressed, that the run has not been stopped, that the `from` domain is still verified, and that the email with its variables filled in is not too large. A send that fails a check is `skipped`, with the reason, and the step log records it.

## Message states

Each `send_email` step produces one message per run. `messages.get` returns its `state`, with a `reason` where one explains it, and its `deliveryStatus`.

| State | Meaning |
| --- | --- |
| `queued` | Waiting to be sent, or to be retried after a temporary provider error (reason `unavailable`). |
| `waiting` | Held while sending is paused, or, on the managed service, at the plan's email limit. |
| `sending` | Being handed to the email provider. |
| `accepted` | The provider accepted it. This is when it counts as a billable email. |
| `unknown` | The provider's answer was lost (a timeout, for example). It is never resent blindly: an unknown outcome is resolved from the provider's delivery events, or becomes `failed` after 72 hours. |
| `failed` | The provider refused it, retries ran out, or its outcome stayed unknown. |
| `skipped` | Not sent, with the reason: `customer_missing`, `no_address`, `unsubscribed`, `suppressed`, `workflow_stopped`, `sender_not_verified`, or `content_too_large` (a part would be longer than 500,000 characters with its variables filled in). |

A `queued` message that sending could not take is tried again automatically, with a wait after each refused attempt that starts at 30 seconds and doubles, up to an hour. Its `nextAttemptAt` is the earliest time of its next attempt, and its `retryUntil` about when its last attempt starts if every attempt is refused the same way; a refusal of that attempt fails it. For most refusals the last attempt is the first to start 24 hours or more after the first attempt, and the message then fails as `unavailable`. A refusal that counts toward the message's limit of 8 attempts usually ends sooner, with the 8th attempt that counts, and the message then fails as `retries_exhausted`. Attempts start when they are picked up after their time, so the end comes no earlier than about one wait before `retryUntil`, and later when attempts are picked up late or sending is paused. Both times stay in the past while nothing can send the message, such as in a closed workspace. Both are null for any other message.

`deliveryStatus` is what the provider reported afterwards: `delayed`, `soft_bounced`, `delivered`, `content_rejected`, `bounced`, or `complained`.

Each message also has its `facts`: when it was first accepted, and when we first applied each kind of provider event to it (`sentAt`, `deliveredAt`, `bouncedAt`, and so on), `unsubscribedAt` when its own one-click link unsubscribed the customer, and `firstClickAt` and `firstHumanClickAt` when one of its tracked links was first clicked, and `firstOpenAt` and `firstHumanOpenAt` when it was first opened. A fact is written once and never moved, while `deliveryStatus` moves to the latest-ranking result. `messages.list` lists the project's messages newest first, filtered by customer, workflow, version, step, `state`, `reason`, or `engagement` (`bounced`, `complained`, `unsubscribed`, `clicked`, `human_clicked`, `opened`, or `human_opened`, from the facts; an unsubscribe before the facts were recorded is not one), and by the period metrics.get counts a message in, a page at a time ([reference](../api/reference.md#messageslist)). `messages.get` adds the message's recorded clicks and opens. Conversions are not recorded yet.

`metrics.get` counts the project's billable emails and, from each message's first-time facts rather than its `deliveryStatus`, its deliveries, bounces, and complaints, so a message delivered and later complained about counts in both. With `from` and `to` it reports a period instead: the messages placed by their first send attempt (or their creation, when never attempted), how many were `sent`, delivery, bounce, and complaint rates over `sent` with their denominators, one delivery outcome per sent message, skips and failures by reason, clicks with the human click rate over the sent messages whose links were rewritten (`clickTracked`), and opens with the human open rate over those sent with the open image (`openTracked`) and the caveat `opens_unreliable`, by day or week in an IANA `timezone` and by workflow, version, or step ([reference](../api/reference.md#metricsget)).
