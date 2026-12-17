# 0055. Click tracking rewrites only anchor links in the HTML part, numbers links by position, and is off without a tracking origin

- Status: Proposed. The link-text rule, the blocked-projects list in the tracker, and a subdomain of the product's domain as the managed service's production tracking host are the maintainer's decisions of 2026-11-22, Accepted and not reopened; so is the reading of the blocked-projects list entry by entry, the maintainer's decision of 2026-11-23 in the amendment below.
- Date: 2026-11-22
- Amends: [ADR 0020](0020-click-tracking.md) (the tracking domain may be a host under the product's registrable domain, so ADR 0020's separation is by host and cookie, not by registrable domain; the delivery consumer rewrites links, not the send step; which links it rewrites; how links are numbered and found again for reports; how an installation without a tracker behaves; and two deliberate ways a sent link stops working: a retired key and the tracker's blocked-projects list)
- Amended by [ADR 0072](0072-template-variables-and-a-rendered-email-preview.md) (Proposed): send steps have variables, and no tag adds or removes an anchor, so a version's link indexes hold in every filled-in copy.

## Context

[ADR 0020](0020-click-tracking.md) (Accepted) decides the click token, the redirect, the separate tracker, and the separate tracking domain. It says "the send step rewrites links" and leaves open which links, and it was written before these facts:

- Mail gets an HTML part with [ADR 0054](0054-html-body-on-the-send-step.md) (Proposed); every message keeps a text part.
- Marketing mail carries a one-click unsubscribe link on the app host in its `List-Unsubscribe` header, and later in its body ([ADR 0036](0036-one-click-unsubscribe-links.md)). That link must keep working whatever happens to tracking.
- Queue payloads carry no URL ([ADR 0046](0046-open-tracking-and-machine-open-classification.md)), so the project store knows a click's `link_index` and not its URL. A report of clicks per link needs the URL from somewhere else.
- At `0689c01` no tracker exists: one Worker serves the app, API, and MCP hosts, and there is one queue, `deliveries`. The open-source edition runs on one origin ([ADR 0053](0053-site-app-api-and-mcp-hosts-for-the-managed-service.md)).
- The redirect needs no storage, by ADR 0020's design. So nothing in the store can stop the links of a project that was closed for abuse from redirecting.
- A link whose visible text is a URL that differs from where it leads is a common sign of phishing to mail filters and to readers (industry practice, not verified against a primary source on 2026-11-22). Mail providers judge links by the reputation of their domain (a mail provider's sender documentation, checked 2026-11-22).

## Decision

### Which links are rewritten

- The delivery consumer rewrites links after `claimSend`, outside the transaction, where it builds the unsubscribe link today. ADR 0020's "the send step rewrites links" is read that way.
- Only the `href` of an `<a>` element in the HTML part, and only when it is an absolute `http:` or `https:` URL. Nothing else of what the author wrote changes: only the characters of the `href` value are replaced. (The pixel and the optional decoy link of [ADR 0046](0046-open-tracking-and-machine-open-classification.md) are appended at the end.)
- The HTML is read by a tokenizer that follows the HTML standard's rules for tags, attributes, comments, and raw-text elements, never by a pattern over the text. `<area>` and links in other attributes are not rewritten. Everything from an `<svg>` or `<math>` start tag to its matching end tag is read as foreign content: its links are neither numbered nor rewritten. When a `<script>` holds `<!--`, the reader stops there, and no link after it is numbered or rewritten.
- **The URL of a link** is its `href` value with character references decoded and surrounding space trimmed, accepted only if the URL standard's parser reads it as `http:` or `https:` with a host and without user information. The token carries that URL. The tracker applies the same rules again to the URL of a verified token, which are the "URL rules" ADR 0020 has it re-check, and answers 404 when they fail.
- **Left as written because the `href` is not a link URL:**
  - `mailto:`, `tel:`, fragment, relative, and any other non-`http(s)` link;
  - an `href` that cannot be read with certainty: user information (`user@host`), a backslash, a control character or space inside it, a malformed character reference, or a host that is not a plain name or address;
  - a URL longer than 2,000 characters in the parser's form.
- **Left as written by a rule, although the `href` is a link URL:**
  - any link to the unsubscribe path `/u/` on the app's host, with any scheme or port, compared on the parsed URL and not on its spelling;
  - a link whose `<a>` has the attribute `data-cl-no-track`;
  - a link that already points to the tracking origin's host, with any scheme or port;
  - **the link-text rule** (maintainer's decision): a link whose whole visible text is itself a URL or a domain name. The text is the anchor's content with tags removed, character references decoded, zero-width characters removed, surrounding space trimmed, and brackets around it and punctuation after it removed; a domain name may be in any script. `https://shop.example/a`, `shop.example/pricing`, and `www.shop.example`, `(shop.example)`, and `例え.jp` are such text; `Shop`, `See our pricing`, `v2.0`, `9.99`, an image, and a sentence that only mentions a domain are not. The rule keeps a link that shows a URL from opening the tracker's;
  - a link whose URL contains something shaped like an email address, percent-encoded or not, so no address enters a token or the tracker's request URL;
  - every link after the first 100 rewritten in one message, and every link numbered above 9,999.
- **Never touched at all:** the text part (a token URL in plain text is long and unreadable), and the `List-Unsubscribe` and `List-Unsubscribe-Post` headers.
- A link that cannot be read with certainty is left as written. Not tracking a link is always preferred to changing mail in a way its author did not write. The cases, which are also the tests:

  | In the HTML | Result |
  | --- | --- |
  | `href` in double quotes, single quotes, or unquoted; tag or attribute in upper case | rewritten; only the `href` value changes |
  | `&amp;` and other character references in the `href` | decoded before the URL goes into the token, so the redirect opens the URL a mail client would |
  | a character reference that is malformed, or decodes to a control character or space inside the URL | left as written |
  | `&name` without a semicolon, such as `&utm_medium=` or `&copy=2` | read as written, as HTML reads it in an attribute, and rewritten; but a legacy name HTML decodes without a semicolon (`&copy`, `&not`) followed by anything other than `=`, a letter, or a digit, as in `&copy_x=2` or a final `&not`, leaves the link as written |
  | two `href` attributes on one tag | the first counts, as HTML parsers read it |
  | an `<a>` inside a comment, `<script>`, `<style>`, or another raw-text element | not a link; left as written |

- Each rule is one named function with its own tests, so a rule can be changed in one place.
- **Rewriting never fails a send.** If rewriting or signing fails for a message, it is sent as its author wrote it and recorded as not tracked, and the failure is reported through `logError` with IDs only, never the HTML or a URL ([ADR 0032](0032-no-personal-data-or-secrets-in-logs.md)).

### Link numbering

- A link's `link_index` is its position, from 0 and in document order, among the `<a>` elements with an `href` attribute that the reader above finds in the HTML part, whatever the `href` holds and whatever the rules above decide. Both groups of links left as written have a number, like the rewritten ones. The rules decide only whether a link is rewritten, never its number: marking the second link `data-cl-no-track` leaves the third link's index at 2.
- So a version's links and their indexes are a pure function of its HTML, which is immutable, and do not depend on a project's settings, the installation's configuration, or which build sent a message. Changing a rule later never makes a recorded click name another URL, and an `href` that cannot be read when the version is saved but becomes a URL when a message is sent, as a template variable would, keeps its number.
- The core function that reads the HTML is part of this definition: a change to which `<a>` elements it finds renumbers links of mail already sent, so it needs a new ADR that says how old clicks keep their URL. A test pins the numbering of a realistic message.
- The limit that remains: markup that adds or removes whole anchors per recipient, as a template's loop or conditional would, renumbers the anchors after it. Templates are [ADR 0072](0072-template-variables-and-a-rendered-email-preview.md) (Proposed): it has no loops or conditionals, and no tag adds or removes an anchor.
- The limit of 100 is on rewritten links; the links after them keep their positional index and are left as written.
- The decoy link of ADR 0046 has no `link_index`, is outside the limit, and is in no per-link count. Its token field comes with the pull request that builds it; until then a click token has the fields of ADR 0020 and the type.

### Tokens and keys

- The token is ADR 0020's, with the type field of ADR 0046. Apart from the author's URL it holds no customer ID, address, or secret; the URL is carried whole, in the form the URL standard's parser writes it and with nothing removed, so whatever its author put in it reaches the tracker, and the docs advise `data-cl-no-track` on sign-in and password links. Our code never logs a token or its URL. When templates substitute variables into URLs, their ADR decides whether such a link is rewritten, before templates ship. A token without a type is refused on both routes: no tracked link was sent before tokens had one, so [ADR 0046](0046-open-tracking-and-machine-open-classification.md)'s allowance for untyped click tokens is not needed.
- The signing keys are `TRACKING_SIGNING_KEYS`, an ordered list of `kid` and key: a platform secret that the composition roots of the API and of the tracker each pass in. The first key signs; every listed key verifies, and the tracker ignores the order.
- **Rotation has two steps in a fixed order,** because the two are deployed separately and a link signed with a key the tracker does not have answers 404: first add the new key after the current one in both lists and deploy the tracker; then move it to the front where the API signs. A deploy check compares key IDs, never keys: the tracker's list must include the `kid` the API signs with.
- A key removed from the list is retired: its tokens are refused, the click redirect answers 404, and nothing is recorded. The redirect of a valid token is sent with `Cache-Control: no-store`, so every click reaches the tracker. ADR 0020 keeps old keys "for as long as sent links should work"; removing one is the deliberate end of those links.
- Signing and verifying are pure functions in core, shared by the delivery consumer and each target's tracker.

### Link URLs for reports

- Nothing is stored per link. A click's `link_index` and its message's workflow, version, and step give the URL: the report lists the links of that step's HTML when it is asked, with the same core function that numbers them at send time, which also says for each link whether it is rewritten and, if not, by which rule, with no write per send, no table, and no per-recipient URL in the store.
- A table of links per step is added only if listing them at report time is measured to be too slow.
- Per-link counts in reports are [ADR 0047](0047-analytics-facts-and-reports.md)'s.

### Without a tracking origin

- `TRACKING_ORIGIN` is the public origin of the tracker, validated like `APP_ORIGIN` ([ADR 0053](0053-site-app-api-and-mcp-hosts-for-the-managed-service.md)); it must not have the host of `APP_ORIGIN`, `API_ORIGIN`, `MCP_ORIGIN`, or any other host the installation serves, and it must be `https:` when a real email provider is wired, as the unsubscribe link must ([ADR 0036](0036-one-click-unsubscribe-links.md)).
- While it or `TRACKING_SIGNING_KEYS` is unset, tracking is off for the installation: no link is rewritten, no pixel is added, and messages are recorded as not tracked. No second switch reaches reports: what a report shows for a range in which no message was tracked is [ADR 0047](0047-analytics-facts-and-reports.md)'s to say, whatever the reason none was.
- **A message is recorded as tracked for clicks only when at least one of its links was rewritten,** and as tracked for opens only when it carries the pixel. An HTML message with no rewritable link is in no click rate's denominator.
- A self-hosted installation that wants tracking deploys the tracker and sets both. It is the second deployment ADR 0020 already describes.
- **The managed service's production tracking host is a subdomain of the product's domain** (maintainer's decision of 2026-11-22), for example `<tracking-host>.<domain>`, with staging's host under its staging domain. It is a host of its own and never the app, API, or MCP host, and it shares no cookie with them: ADR 0020's separation by host and by cookie is kept. Its protection of the product's domain against blocklisting is narrowed, as the next point says.
  - The trade-off, heard and accepted: blocklists and mail providers often judge a link by its registrable domain, so tracked links in reported mail can affect the product's domain, where a registrable domain of its own would have kept the two apart. Against that stand one domain to operate and to explain to recipients, the blocked-projects list below, and the per-workspace tracking subdomain ADR 0020 plans for later.
  - The host must be fixed before the first tracked production mail is sent: sent links name it for as long as they should work, so a later change needs the old host served beside the new one.

### A blocked-projects list in the tracker

- The tracker reads a small list of blocked project IDs from its configuration, `TRACKER_BLOCKED_PROJECTS` (maintainer's decision). It is generic configuration in both editions, empty by default. A click token of a listed project answers 404 instead of redirecting, and its pixel answers the GIF and records nothing. The operator sets it when a project is closed for abuse. It stops links already sent; it does not stop a new project, which is the abuse screening's work. A list that cannot be read blocks nothing and is reported through `logError`, because the links of every other project must keep working.

## Consequences

- Text-only mail has no tracked links. Its messages are recorded as not tracked, so they are in no click rate's denominator.
- The link-text rule and `data-cl-no-track` leave some clicks uncounted on purpose; the docs say which links are tracked.
- Rotating keys is the two steps above; retiring one is a decision to break the links it signed. Key lists that differ between the API and the tracker break sent links with a 404 and no other sign, which is why the deploy check exists.
- The tracker holds the signing keys and so could mint tokens; it holds nothing else of a tenant's. ADR 0020 accepted a symmetric key.
- A destination URL is readable in its token, as it is in the mail itself, and the platform's request logs can record it: the existing open item on platform logs ([ADR 0032](0032-no-personal-data-or-secrets-in-logs.md)).
- Open: links in elements other than `<a>` (image maps, buttons built from tables use `<a>` already); send-time URL screening and a per-workspace tracking subdomain stay ADR 0020's later items.

## Amendment (2026-11-23)

- **The blocked-projects list is read entry by entry** (the maintainer's decision of 2026-11-23). "A list that cannot be read blocks nothing" applies to each entry: an entry that is not a project ID blocks nothing and is reported through `logError` by its position, never its value, and the entries that can be read stay blocked. The security review of G7a (tracked links that redirect) found that reading the whole list as one, so that one bad entry unblocks every project, lets a typo added later reopen the links of a project closed for abuse. Every other project's links keep working either way.
- **A click marks its message tracked** (built by G7b). A message whose links were rewritten but whose attempt's outcome was never recorded (the worker stopped after the send, or the provider's Send event accepted the message before an `unknown` or `adapter_error` response came back) keeps `tracked_clicks` false. The first recorded click on it sets it, so it joins the click rate's denominator. Before any write, the store confirms the click's project and message against the stored message of its own project.

Amendment (2026-11-28, [ADR 0039](0039-runtime-sending-domain-provisioning.md), decided by the maintainer): there is no per-workspace tracking subdomain; tracking stays on the installation's one tracking domain.
