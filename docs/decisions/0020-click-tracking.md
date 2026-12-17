# 0020. Click tracking with self-contained signed tokens and a separate tracker

- Status: Accepted
- Date: 2026-11-08

## Context

Click tracking is in the MVP ([ADR 0015](0015-mvp-scope.md)). A sent link must keep working for years, through API deploys and storage outages, and must not become an open redirect.

## Decision

- The send step rewrites links into `/c/<token>` URLs. The token is `base64url(payload).signature`, with payload `{kid, project_id, message_id, link_index, url}`, signed with HMAC-SHA256 under a rotatable key.
- The `tracker` Worker (or the `tracker` entrypoint in containers) verifies the signature, re-checks the URL rules, and replies `302` to the URL in the token. It never takes a destination from the request and needs no storage to redirect.
- Recording happens after the redirect: the click goes to a `tracking` queue, and the project store applies scanner and bot heuristics and unique-human aggregates. Bot and scanner clicks are recorded but flagged and excluded from metrics.
- The tracker is deployed separately from the API, so an API deploy cannot break sent links.
- Tracked links never use the app domain (dashboard and API), so tracked links in reported mail cannot get the app domain blocklisted, and the tracker never shares the app's cookies. The MVP uses one shared tracking domain, separate from the app domain. An optional per-workspace custom tracking subdomain (Cloudflare for SaaS custom hostnames) and send-time URL screening through the abuse-screening extension point come later.

## Consequences

- Failure to record a click never breaks the redirect.
- Key rotation keeps old keys for verification for as long as sent links should work.

Amendment (2026-11-19, pending [ADR 0046](0046-open-tracking-and-machine-open-classification.md), Proposed): the tracker also serves the open pixel at `/o/<token>`. Tokens carry a type (`t: "c"` or `"o"`) and each route accepts only its own. Requests are classified by one core function (`machine`, `proxied`, `direct`, with a reason and a classifier version), and only the result is enqueued, with a tracker-minted event ID, never the IP address or user agent; the store adds timing and burst heuristics and deduplicates by event ID. Projects can turn click tracking off, and transactional mail and customers with `trackingOptOut` are never tracked.

Amendment (2026-11-22, pending [ADR 0055](0055-links-rewritten-for-click-tracking.md), Proposed): the delivery consumer rewrites links, and "rewrites links" means only the `href` of `<a>` elements with an absolute `http(s)` URL in the HTML part ([ADR 0054](0054-html-body-on-the-send-step.md), Proposed); the text part, the `List-Unsubscribe` headers, and unsubscribe links are never rewritten, and further exclusions and limits are listed there. A link's index is its position among the `<a>` elements of the HTML that have an `href`, whatever is rewritten, so reports find its URL in the workflow version and nothing is stored per link. Tracking is off while the installation has no tracking origin or signing keys, and key rotation adds a key to the tracker before the API signs with it. A key removed from the key list is retired and its tokens are refused, as are tokens without a type. The maintainer's decisions of 2026-11-22, recorded there: a link whose visible text is itself a URL is not rewritten; the tracker holds a small blocked-projects list; and the managed service's production tracking host is a subdomain of the product's domain, a host of its own that is never the app, API, or MCP host, fixed before the first tracked production mail. With a subdomain, the separation above is by host and cookie and no longer by registrable domain, so reported mail can affect the product's domain; the maintainer accepted that trade-off.

Amendment (2026-11-28, [ADR 0039](0039-runtime-sending-domain-provisioning.md), decided by the maintainer): tracking stays on the installation's one tracking domain; there is no per-workspace tracking subdomain, so that later item is dropped. Send-time URL screening stays a later item.
