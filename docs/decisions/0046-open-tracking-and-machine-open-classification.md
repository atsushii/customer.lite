# 0046. Open tracking with a pixel, and machine-open classification by one core function

- Status: Proposed. The default of open tracking (on for marketing mail, never for transactional mail) is the maintainer's decision of 2026-11-19, confirmed on 2026-11-22, Accepted and not reopened; so is the reading of the burst rule in a queue that does not keep order, the maintainer's decision of 2026-11-23 in the amendment below. Per-workflow tracking, set on the workflow's page and applied at once without approval, with the project's settings as the default, is the maintainer's decision of 2026-11-23 (the amendment on per-workflow tracking below).
- Date: 2026-11-19
- Amends: [ADR 0015](0015-mvp-scope.md) (open tracking moves from deferred into the first release), [ADR 0020](0020-click-tracking.md) (the tracker serves the pixel, classifies requests with a core function, and enqueues no IP address or user agent), [ADR 0034](0034-ses-adapter-and-event-ingestion.md) (SES Open and Click events stay unpublished), [ADR 0023](0023-customer-deletion-and-replay.md) (deletion also removes engagement records)

## Context

The maintainer decided on 2026-11-19 to track opens, despite the reasons [ADR 0015](0015-mvp-scope.md) and [ADR 0020](0020-click-tracking.md) deferred them, and decided that open tracking is on by default for marketing mail, per project, and never on for transactional mail.

Facts:

- Click tracking is decided ([ADR 0020](0020-click-tracking.md)): signed self-contained `/c/<token>` links on a separate tracking domain, a separately deployed `tracker`, clicks recorded after the redirect through the `tracking` queue, bot and scanner clicks flagged and excluded.
- An open is detected by an invisible image in the HTML body. Its known failures (public documentation and common industry practice, checked 2026-11-19):
  - Apple Mail Privacy Protection (MPP) preloads remote images through Apple's proxy for most messages delivered to Apple Mail with MPP on, whether or not the person reads them; when it does depends on the device's state. Apple publishes no list of these proxies; they are recognised heuristically, by Apple-owned networks and the proxy's generic user agent. (Replaced by the amendment of 2026-11-24: the proxy fetches through Private Relay's egress.)
  - Apple does publish the egress ranges of iCloud Private Relay, which carries real people's traffic from Safari; it must not be mistaken for MPP. (Replaced by the amendment of 2026-11-24: Apple's mail proxy fetches through the same egress, and only its bare user agent tells it apart.)
  - Gmail and Yahoo fetch images through their proxies when the person opens the message and cache them: the first open is real, repeat opens are invisible.
  - Security scanners fetch images and follow links on delivery, often from datacenter networks, often several links within a second. Many people also browse from datacenter networks (VPNs, corporate egress), so the network alone does not identify a scanner.
  - Clients that block remote images never report an open.
- Queues carry IDs and versioned payloads only, never personal data ([Data placement](../architecture.md#data-placement-and-retention)). An IP address and a user agent are personal data.
- Click tokens today carry no type field.

## Decision

### The pixel

- A tracked HTML message ends with a 1×1 transparent GIF, `https://{tracking domain}/o/<token>`. The token has the click token's format and keys with payload `{kid, t: "o", project_id, message_id}`. Click tokens gain `t: "c"`.
- Each route accepts only its own type: `/o` only `t: "o"`, `/c` only `t: "c"`. A token without `t` is refused on both routes (amended 2026-11-22: no tracked link was sent before tokens had a type). A click token used as a pixel, or the reverse, is not recorded.
- The tracker always answers `/o` with the GIF, `Cache-Control: no-store, private`, whether or not the token verifies, so the answer reveals nothing; it never redirects. `HEAD` requests on either route are answered and not recorded.
- Text-only messages have no pixel and record no opens.

### Classification

- **One pure function in core,** `classifyEngagement(signals, lists) → { class, reason }`, used by each target's tracker (the Worker on Cloudflare, the `tracker` service in containers). The network signals come from a second pure core function, `deriveNetworkSignals(ip, asn, lists) → { datacenter, appleOwned, privateRelay }`, so both targets share one implementation. Each tracker passes it the request's IP address and ASN (from `request.cf` on Workers, from its own lookup in containers), then passes `classifyEngagement` the user agent, those network signals, and whether the link is the decoy; it never classifies a `HEAD` request, which is not recorded. Neither function logs, stores, or returns the IP address; it is used in memory for the request only ([ADR 0032](0032-no-personal-data-or-secrets-in-logs.md)), and `classifyEngagement` never sees it.
- Classes and reasons:
  - `machine`: `apple_mpp` (an Apple-owned network that is not a Private Relay egress, with the MPP proxy's user agent; replaced by the amendment of 2026-11-24: an open with that user agent from a Private Relay egress or an Apple-owned network); `scanner` (a user agent on the scanner list, or a datacenter network together with another scanner signal, never the network alone); `decoy` (a click on the hidden decoy link); `prefetch` and `burst` (set by the store, below).
  - `proxied`: an image proxy that fetches on a real open (`gmail_proxy`, `yahoo_proxy`, and the others on the list). A likely human open.
  - `direct`: anything else, Private Relay egress included (amended 2026-11-24: except an open with the proxy's user agent).
- **Lists** (Apple-owned networks, Private Relay egress ranges, proxy and scanner user agents and networks) are data files in the repository, versioned together as `classifier_version` and updated by pull request; Private Relay ranges are regenerated from Apple's published list by a script. Every engagement record keeps the `classifier_version` that classified it.
- **The decoy link.** A project setting, `tracking.decoyLink`, **off by default**. When it is on and click tracking is on, the renderer appends one link hidden from people (`display:none`, no text) whose token carries `decoy: true`. Hidden links are a content pattern some spam filters penalise, so it can cost deliverability; that is why it is off unless a project chooses it. Clicks on it are `machine:decoy`, and clicks on the same message recorded **after** the decoy click and within `ENGAGEMENT_BURST_WINDOW` are `machine:burst`. Clicks recorded before it keep their class.
- **At the store**, when it applies a record, with the facts it holds then (there is no later reclassification):
  - `prefetch`: the open or click is earlier than `ENGAGEMENT_PREFETCH_WINDOW` (configuration, seconds) after the message's `accepted_at` (our provider response time, always known before mail can be read) or, if already recorded, the provider's delivery timestamp from the Delivery event; or the message is not yet `accepted`.
  - `burst`: a click on a different link of the message within `ENGAGEMENT_BURST_WINDOW` after an earlier recorded click, or after a decoy click as above. The earlier click keeps its class; nothing is reclassified retroactively. Amended 2026-11-23: the window looks both ways, and the click applied second is the machine's (below).
  - `bounced`: any open or click on a message whose delivery status is already bounced is `machine`.
  - An open recorded before a later bounce keeps its class; that bounces arrive after a real open is rare, and reports count it as recorded.
- **Bias.** The classifier is imperfect and changes with `classifier_version`. Every A/B arm ([ADR 0048](0048-ab-experiments-in-send-steps.md)) shares the same bias, so a comparison between arms is fairer than any absolute open rate.

### Recording

- The tracker mints an engagement event ID (`IdGenerator`) per recorded request and enqueues `{event_id, project_id, message_id, kind, link_index?, at, class, reason, classifier_version}`, with no IP address, user agent, or URL.
- **Edge deduplication.** The tracker drops a request for the same `(message, kind, link_index, class)` within `TRACKER_DEDUPE_WINDOW` (seconds) through a per-location cache (the Cache API on Workers, an in-process LRU in containers). It is best effort; the store is the authority. Amended 2026-11-22: with the link in the key, clicks on two links of one message are both recorded, as per-link counts and the `burst` rule need.
- **Store deduplication.** The store applies a record once per `event_id`, scoped by the message, which it confirms against the project as ADR 0020 does. The facts and counts it writes are those of [ADR 0047](0047-analytics-facts-and-reports.md).
- Built for clicks (G7b, 2026-11-23). The `tracker` Worker classifies a `GET` it redirects, mints `evt_…`, drops a repeat through the Cache API, and sends `{v, kind: "click", eventId, projectId, messageId, linkIndex, at, class, reason, classifierVersion}` to its `TRACKING` queue after the answer. The `api` Worker consumes it beside deliveries, telling the two apart by the `kind` each names, and applies each project's clicks in one command (`recordClicks`); a project whose store fails is retried alone, and a message of a kind or version it cannot read yet is retried, then moved to the dead-letter queue, which nothing reads, so it lasts as long as the queue keeps messages (four days by default); so deploy the `api` Worker before a tracker that changes the payload. The windows default to `ENGAGEMENT_PREFETCH_WINDOW` 60, `ENGAGEMENT_BURST_WINDOW` 2, and `TRACKER_DEDUPE_WINDOW` 10 seconds; a `TRACKER_DEDUPE_WINDOW` the tracker cannot read turns recording off, and links still redirect. How the rules read a queue that does not keep order: one batch is applied in click time; the burst rule looks both ways, so of two clicks on different links within the window, the one applied second is the machine's whichever came first; and the first-time facts are those of the first click applied, never moved. A click on a message that was never accepted (an outcome never recorded, [ADR 0055](0055-links-rewritten-for-click-tracking.md)) is a prefetch, as above, so it never counts as human. A message keeps at most `ENGAGEMENT_MAX_COUNT_PER_MESSAGE` (100) recorded clicks; past it, only a click that writes a first-time fact not yet written is stored and applied (at most one more row, the first human click's, since a full message already has its first click), so a replayed link cannot grow the store or `messages.get` without bound, scanners that fill the records cannot hide a person's first click, and the records always show the click behind each fact. The cap bounds the records, where ADR 0047 caps `click_count`, which is not kept yet. Differences from the text above, until a later slice: the prefetch window starts at `accepted_at` only, because the provider's delivery time is not stored yet; `open_count` and `click_count` are not kept, since no report reads them; no token carries `decoy` before G14; and the scanner list holds no user agents yet, so a link scanner that sends a browser's user agent counts as a person and `humanClicks` is documented as an estimate. A message whose outcome was never recorded joins `clickTracked` only when it is clicked (ADR 0055), a small upward bias in the human click rate.
- Built for opens (G8, 2026-11-24).
  - **The pixel.** Delivery adds one `<img>` of 1x1 pixels, whose URL is `/o/<token>` on the tracking host, just before the last `</body>` of the HTML part that is markup (never one in a comment or a script), else before whatever runs unclosed to the end, else at its end, after the links are rewritten. It is added only when the claim allows opens and the installation has a tracker. A text-only message gets none. Adding it never fails a send. `tracked_opens` is written with each outcome, as `tracked_clicks` is (store migration 22, with `first_open_at` and `first_human_open_at`). A frozen open token joins the click token's on every runtime.
  - **The tracker** answers every `/o/` request, with any token or none, with the same 43-byte GIF and `Cache-Control: no-store, private`. A pixel still gets its image while the keys are refused, rather than a 503.
  - **Recording.** A `GET` whose token verifies is classified as an `open`, deduplicated by `(message, open, class)`, and sent as `{v, kind: "open", …}`: a click's fields without `linkIndex`. The `api` Worker applies opens and clicks with one command, `recordEngagements`, which replaces `recordClicks`. The bounced and prefetch rules apply to opens; the burst rule stays a rule about clicks. A message keeps at most `ENGAGEMENT_MAX_COUNT_PER_MESSAGE` opens apart from its clicks, under the same cap rule. `messages.get` lists opens with the clicks, an open with a null `linkIndex`.
  - **Reports.** `metrics.get` and `metrics.workflow` give `openTracked`, `opens`, `humanOpens`, the human open rate over `openTracked`, and `machineOpenShare` over `opens`. Every report carries `opens_unreliable`. `messages.list` filters by `opened` and `human_opened`.
  - **Deploy order.** For this release deploy the `tracker` first, then the `api` Worker: the new `api` Worker adds pixels at once, and an older tracker answers `/o/` with 404, a broken image and a lost open. The new tracker sends no `open` job before a pixel exists, so an older `api` Worker meanwhile has none to read. Later payload changes keep the usual order, the `api` Worker first.
  - **Not built yet.** `open_count` is not kept, as `click_count` is not. A message whose outcome was never recorded joins `openTracked` only when it is opened, as for clicks.
- Lists reviewed (2026-11-23), as `classifier_version` 2026-11-23.1. Each network number was checked against its owner's PeeringDB record, and none was removed. The Private Relay ranges are generated from Apple's published egress list by `scripts/update-private-relay-ranges.mjs`, merged into about 14,000 CIDR ranges, with the list's SHA-256 and the day in the generated file; the script refuses a line that is not an egress range, or one wider than /16 (IPv4) or /32 (IPv6), so a damaged download cannot widen the list. On 2026-11-23 none of the egress ranges was in Apple's own networks (they are its partners'), so they changed no classification: they kept a Private Relay egress from being taken for the proxy if that changed. The amendment of 2026-11-24 reverses this: an egress is where the proxy fetches from. A test pins each version to a digest of its data, so the data cannot change without a new version; a change to the rules raises it too, by hand. The `tracker` Worker compiles the lists when it starts, within the startup limit (1 s), so no request's CPU time pays for them, though an isolate's first redirect waits for it; if they cannot be compiled, links still redirect and nothing is recorded.

### What reports say about opens

- Reports give `opens` (unique messages with any open), `humanOpens` (unique messages with at least one open that is not `machine`), and `machineOpenShare`, always together, with the caveat `opens_unreliable`: "Opens are estimates. Apple Mail Privacy Protection opens most messages delivered to Apple Mail, and clients that block images never report an open." (Amended 2026-11-24: the caveat also says that such opens count as a machine's, so `humanOpens` undercounts Apple Mail readers.)
- Conditions, and so goals and audiences ([ADR 0045](0045-saved-audiences-and-the-condition-language.md)), cannot test opens or clicks. An experiment uses `human_opens` only when it declares it, with the caveat ([ADR 0048](0048-ab-experiments-in-send-steps.md)).
- Clicks are classified the same way; click metrics use `humanClicks`.

### Settings and consent

- Each project has `tracking.opens` and `tracking.clicks`, both **on** by default (maintainer's decision), changed by `projects.setTracking` (`principal: "any"`, scope `admin`, role `admin`).
- Transactional-stream mail is **never** tracked: no pixel and no rewritten links. Until it is decided which messages are transactional, every workflow message is marketing.
- A workflow has its own `tracking: { opens, clicks }`, both following the project until changed (amendment of 2026-11-23).
- A send step may set `tracking: { opens: false, clicks: false }`.
  - Amendment (2026-11-22): a step can only turn tracking off. Each field accepts only `false`; `true` is a validation error, so a step never tracks what its project has turned off.
- A customer whose reserved attribute `trackingOptOut` is `true` gets no pixel and no rewritten links.
- When a project is created, the dashboard and the creating action show the tracking choice explicitly, preselected on. The docs state that the user is the controller of their recipients' data and Customer.lite their processor, and that consent for tracking in the EU (ePrivacy) is the user's to obtain; `trackingOptOut` is how they honour its absence. Consent handling remains a [Before launch](../architecture.md#before-launch) item.
- The message records whether it was tracked (`tracked_opens`, `tracked_clicks`), so rates are computed over tracked messages only.
- Built: the settings are kept in the project's own store (`project_settings`; no row means both on), so `claimSend` reads them in its transaction and decides what the message may be tracked for. The delivery that tracks records whether it did (G7a, G8). `projects.getTracking` reads them for any member, key, or grant with `read`. `projects.list`, and the replays of `projects.create` and `workspaces.create`, read each project's store with a scope minted for a project the control plane lists under the caller's confirmed workspace (`scopeForWorkspaceProject`), so one unreachable store fails that list. That is accepted while a workspace has one project, and revisited when it may have several.

### Privacy

- Open and click records are personal data. They hold no IP address or user agent, and neither the tracker nor a consumer logs those ([ADR 0032](0032-no-personal-data-or-secrets-in-logs.md)); what the platform records about tracker requests is the existing open item on platform logs.
- Customer deletion removes the customer's engagement records with their messages ([ADR 0023](0023-customer-deletion-and-replay.md)).

## Consequences

- Opens are available, labelled as estimates, and kept out of decisions unless declared.
- Classification has one implementation for both targets and a version on every record; changing a list is a reviewed pull request.
- ADR 0020's bot heuristics move to the core function (request signals) and the store (timing and bursts); queue payloads stay free of personal data.
- The tracker gets a per-location dedupe cache, and the store an index on engagement event IDs within the hot window.
- Open: whether to classify more proxies as their providers document them; a per-workspace tracking subdomain (ADR 0020's later item).

## Amendment (2026-11-22)

Facts found when the build was planned, and what follows from them.

- **Tracking needs the HTML part.** Mail is text only at `0689c01`. The pixel and rewritten links need [ADR 0054](0054-html-body-on-the-send-step.md) (Proposed); which links are rewritten, and how an installation without a tracker behaves, is [ADR 0055](0055-links-rewritten-for-click-tracking.md) (Proposed). A text-only message is recorded as not tracked.
- **SES's own tracking stays unused.** Since 2026-08-07 Amazon SES adds `isBotEvent` (`Likely` or `Unlikely`) to its Open and Click events, without documenting how it is determined ([AWS announcement](https://aws.amazon.com/about-aws/whats-new/2026/08/amazon-ses-automated-email-interactions/) and documentation, checked 2026-11-22). That does not change the choice of our own tracker: SES's events carry the IP address and user agent through the event path, its custom redirect domain is set per configuration set and needs a CDN in front for HTTPS, a project or a step could not turn it off, and a self-hosted installation without SES would have nothing. SES Open and Click events stay unpublished.
- **Network signals on Workers.** `request.cf.asn` is available on every plan; `request.cf.botManagement` exists only with the paid Bot Management add-on (Cloudflare documentation, checked 2026-11-22). `deriveNetworkSignals` uses the ASN and the versioned lists and never relies on `botManagement`.
- **The default for opens is confirmed** (the maintainer's decision of 2026-11-22): opens stay on by default, and the tracking choice shown when a project is created must be hard to miss, in the dashboard and in the creating action's response. The confirmation was made knowing that the French data protection authority's recommendation on tracking pixels in email is final ([published](https://cnil.fr/fr/recommandation-pixel-suivi-courriels) 2026-04-14, adopted 2026-03-12; checked 2026-11-22) and asks for the recipient's consent in defined cases, with a narrow exemption for measuring deliverability. This is not legal advice; consent stays the user's to obtain, as above.
- **Also changed in place on this date:** a send step can only turn tracking off (Settings and consent); a token without a type is refused on both routes (The pixel); and the edge dedupe key includes the link (Recording).

## Amendment (2026-11-23)

The burst rule, read for a queue that does not keep order (the maintainer's decision of 2026-11-23, made when G7b was built).

- **What changed.** The text above says the burst rule applies to a click *after* an earlier recorded click, and that the earlier click keeps its class. That assumed clicks reach the store in the order they happened. Cloudflare Queues does not keep order, within a batch or across batches, so a later click can be applied first. Read literally, two clicks on different links one second apart would then both stay `direct` when they arrive out of order, and `humanClicks` would rise with nothing to show it.
- **The rule now.** When the store applies a click, it looks for a recorded click on another link of the same message within `ENGAGEMENT_BURST_WINDOW` **before or after** the click's own time. If there is one, the click being applied is `machine:burst`. So of two such clicks, the one applied second is the machine's, whichever happened first, and the one applied first keeps its class. Nothing is reclassified retroactively, as before.
- **Within one batch** the store applies the clicks in the order they happened (by time, then event ID), so the common case, where a scanner's clicks come in one batch, ends as the text above describes: the earlier click keeps its class.
- **What it means for reports.** A message's human click fact is set by whichever of the two clicks is applied first, so a burst still counts at most one human click per message, in either order. Which click is labelled `burst` in `messages.get` can differ from the order they happened.
- **The decoy (G14)** is unchanged: clicks recorded after the decoy click and within the window are `machine:burst`.

## Amendment (2026-11-23): per-workflow tracking

The maintainer asked on 2026-11-23 to set open and click tracking per workflow, on the workflow's page, as other email tools set it per campaign, and decided that the change needs no approval. Decided:

- **A workflow has its own tracking,** `{ opens, clicks }`, kept on the workflow in the project's store, outside its versions. `false` turns that tracking off for every message of the workflow; `true` follows the project's settings, so a workflow never tracks what its project turned off, and the project's settings stay the default. A workflow created, or saved before this amendment (by the store migration that adds it), has both `true`.
- **It applies at once.** `workflows.setTracking { id, opens, clicks }` (`principal: "any"`, scope `admin`, role `admin`, as `projects.setTracking`) changes it; it makes no version and needs no approval ([ADR 0033](0033-send-approval-by-a-human.md) approves what a version sends, and tracking does not change who is sent what). `claimSend` reads it with the workflow in its transaction at each claim, as it reads the project's settings, so it applies to messages already queued. `workflows.get`, and every workflow view, shows it as `tracking`. A change, like any change to the workflow, updates its `updatedAt`, and is recorded as a `tracking_changed` change with the workflow's ID ([ADR 0057](0057-a-change-record-for-recent-changes.md)); setting what it has does neither.
- **The layers**, each of which can only turn tracking off: the project's settings, the workflow's, the send step's `tracking` (of the run's pinned version, unchanged), and the customer's `trackingOptOut`; transactional and text-only mail are never tracked. `allowedTracking` takes all of them.
- **The dashboard** is to put it, in a pull request after the API's, in a Settings section of the workflow's page, for settings that are not versioned, says that a change applies at once and makes no version, and links to the project's setting it can only turn off.
- **Known limitation: a rollout or rollback window.** While an older build, one from before this amendment, serves a store that the migration has already changed, as in a gradual rollout or after a rollback, its claim does not read the workflow's tracking, so a workflow's off setting is ignored and that workflow's messages are tracked as the project's settings allow. The setting itself is kept, so it applies again once a build from this amendment serves the store. The older build also cannot change the setting.
- Not chosen: tracking in the workflow's definition. It would follow the versions, so turning tracking off would wait for a new version's approval and activation, which the maintainer did not want.

## Amendment (2026-11-24): Apple's mail proxy fetches through Private Relay's egress

The maintainer's decision of 2026-11-24. The classification is still Proposed, so this dated amendment replaces the rule above and needs no new ADR.

- **What was wrong.**
  - The Context said Apple's mail proxy (Mail Privacy Protection) is recognised by Apple-owned networks, and that a Private Relay egress must not be mistaken for it. The rule `apple_mpp` therefore needed an Apple network that is not a Private Relay egress.
  - Apple describes Protect Mail Activity as two relays run by different entities, as Private Relay is.
  - First-hand measurements since 2021, and ESP examples up to 2026, show its image fetches coming from Cloudflare, Akamai and Fastly addresses on Apple's published egress list, with the user agent `Mozilla/5.0`. The sources are Word to the Wise, Cordial, Spam Resource and FreshInbox.
  - None shows a fetch from Apple's own networks, and on 2026-11-23 the egress list held none of them. The rule as written would almost never have matched.
- **The rule now.**
  - An **open** whose user agent is exactly `Mozilla/5.0` and whose address is a Private Relay egress, or in an Apple-owned network, is `machine:apple_mpp`. The Apple networks are kept for paths no one has measured.
  - Safari on Private Relay sends a full user agent, so it stays `direct`. A bare `Mozilla/5.0` from any other network also stays `direct`.
- **The pixel stays at the end of the body** (maintainer's decision of 2026-11-24): Gmail clips messages over about 102 KB, which drops the pixel, so opens on such messages go unrecorded while the messages still count as open-tracked; this is revisited if clipped sends turn out to be common.
- **Clicks are never `apple_mpp`,** because the proxy fetches images and follows no links. A click from a Private Relay egress stays a person's, as before. One click changes: one with the bare user agent from an Apple network, which the rule above took for the proxy, is now `direct`, so human clicks can rise a little. `classifyEngagement` now takes the request's kind, `open` or `click`, for this.
- **No timing.** The proxy fetches minutes to hours after delivery. The prefetch window keeps 60 seconds for scanners and is not widened: that would erase real opens elsewhere. The proxy is recognised by network and user agent.
- **Consequence for reports.**
  - An open in Apple Mail with Protect Mail Activity or Hide IP Address on cannot be told apart from the proxy's fetch, whether or not the reader opened the message, so it counts as a machine's.
  - Human opens therefore **undercount** Apple Mail readers, rather than overcount everyone. The `opens_unreliable` caveat says so.
- **Version and list.**
  - `classifier_version` is 2026-11-24.1. The list data is unchanged, so its digest is the same as 2026-11-23.1's.
  - The egress list is regenerated before each release (architecture.md, Before launch).
  - Checks against recorded traffic after launch are listed in architecture.md, After launch.

Amendment (2026-11-28, [ADR 0039](0039-runtime-sending-domain-provisioning.md), decided by the maintainer): there is no per-workspace tracking subdomain; tracking stays on the installation's one tracking domain.
