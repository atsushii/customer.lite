# 0053. The managed service gives its site, dashboard, API, and MCP hosts of their own, with one Worker serving the app, API, and MCP hosts

- Status: Proposed.
  - Accepted (the maintainer's decision of 2026-11-21, made after comparing other developer tools, not reopened): the managed service has a public site on the apex and the `app.`, `api.`, and `mcp.` hosts.
  - Proposed (settled the same day by the orchestrating agent, not by the maintainer): everything else below, the configuration, the routing by host, the path prefix, the OAuth placement, and the staging rule.
- Date: 2026-11-21
- Amends: [ADR 0028](0028-frontend-and-hosting.md) (its same-origin routing holds while the API and MCP origins equal the app origin; where they differ, some of the API's paths move to those hosts), [ADR 0042](0042-public-site-docs-and-legal-hosting.md) (`llms.txt` gives `/api` and `/mcp` the API and MCP origins), [ADR 0051](0051-mcp-oauth-in-the-first-release.md) (the protected resource is `{MCP_ORIGIN}/mcp`; the issuer is unchanged), and [ADR 0052](0052-a-noindex-staging-copy-of-the-public-site.md) (staging's site is on `dev.<domain>` itself). See Consequences.

## Context

- [ADR 0028](0028-frontend-and-hosting.md) serves the dashboard and the whole API on one app domain, with a routing table by path: `/api/*`, `/mcp`, `/.well-known/*`, `/in/*`, `/provider-events/ses`, `/u/*`, and, by amendment, `/approvals/*` and `/operator/*` go to the API; every other path is the dashboard's. The Worker's list of the API's paths is `isApiPath` in `apps/workers/src/dashboard.ts`. `docs/architecture.md` ("Deployment units") records this as Decided.
- The public site is on the apex ([ADR 0042](0042-public-site-docs-and-legal-hosting.md)). Staging's app is on `dev.<domain>`, and staging's site copy is to be on a host of its own under `dev.<domain>`, such as `site.dev.<domain>` ([ADR 0052](0052-a-noindex-staging-copy-of-the-public-site.md)).
- The URLs a user copies are the app domain's: `{APP_ORIGIN}/api/...` for REST, `{APP_ORIGIN}/in/...` for inbound webhooks, and `{APP_ORIGIN}/mcp` for their AI assistant. Developer tools commonly give their API and their MCP server hosts of their own, apart from the dashboard (for example `api.stripe.com` beside `dashboard.stripe.com`, and `mcp.linear.app` and `mcp.notion.com` for MCP; all resolving on 2026-11-21). On 2026-11-21 the maintainer chose the same for the managed service.
- MCP OAuth names its URLs by origin: the issuer is `{APP_ORIGIN}/api/auth`, the protected resource and token audience are `{APP_ORIGIN}/mcp`, and the protected resource metadata (RFC 9728) is at `{APP_ORIGIN}/.well-known/oauth-protected-resource/mcp` ([ADR 0051](0051-mcp-oauth-in-the-first-release.md)). It is built (S1); ADR 0051 and its production amendment of 2026-11-30 say where it may run. Claude Code was verified to discover the authorization server from the 401 challenge's `resource_metadata` ([findings](../spikes/mcp-oauth-o0.md)); claude.ai and ChatGPT are checked in S2.
- The dashboard signs in with a `__Host-` session cookie (no `Domain`, so the browser sends it only to the host that set it) and talks only to its own origin: its Content-Security-Policy has `connect-src 'self'` ([ADR 0040](0040-sign-in-and-sessions-with-better-auth.md)). `/mcp` and API-key requests already ignore cookies.
- Cloudflare's Universal SSL certificate covers a zone's apex and one level of subdomains. A staging host such as `api.dev.<domain>` is two levels down and is not covered. A Workers Custom Domain creates the host's DNS record and issues a certificate for that host itself; a route serves a host only through a proxied DNS record of its own, under the zone's certificate.
- Amazon SES events reach the Worker through an EventBridge API destination at `/provider-events/ses` on the app domain ([ADR 0034](0034-ses-adapter-and-event-ingestion.md)); the origin comes from the infrastructure's configuration. EventBridge retries an API destination on 401, 407, 409, 429, and 5xx answers and on timeouts, and sends an event that gets any other 4xx, such as 404, to the dead-letter queue without retrying.
- The open-source edition and self-hosted installations run on one origin, and nothing in this decision should change them.

## Decision

### Hosts

| Role | Production | Staging |
| --- | --- | --- |
| Public site: landing page, pricing, legal pages, docs under `/docs`, `llms.txt` ([ADR 0042](0042-public-site-docs-and-legal-hosting.md)) | `<domain>`, with `www.` redirecting to it | `dev.<domain>`, noindex, no `www.` |
| Dashboard, sign-in, the OAuth authorization server, consent, send approval pages, unsubscribe links | `app.<domain>` | `app.dev.<domain>` |
| Public REST API, its OpenAPI document, inbound webhooks, SES provider events, operator endpoints | `api.<domain>` | `api.dev.<domain>` |
| MCP | `mcp.<domain>/mcp` | `mcp.dev.<domain>/mcp` |
| System mail and the operator's SES sending domain | unchanged | unchanged |

- **Staging rule.** A staging host is its production host with `dev.` inserted before the domain: the apex becomes `dev.<domain>`, and `x.<domain>` becomes `x.dev.<domain>`. The hosts come from configuration, never from code.
- **One Worker serves the app, API, and MCP hosts.** Each environment's one `api` Worker ([ADR 0008](0008-architecture-style-and-composition-roots.md)) gets the three hosts as Workers Custom Domains. Never a route with a proxied DNS record: a custom domain issues the certificate for its own host, which the two-level staging hosts need, and keeps one owner for the host's record. The site stays an assets-only Worker of its own.
- The tracking domain ([ADR 0020](0020-click-tracking.md)) is unchanged, and is never the API or MCP host.
- In prose, "app host" is the host of `APP_ORIGIN`, the app domain of earlier ADRs; "API host" and "MCP host" are the hosts of `API_ORIGIN` and `MCP_ORIGIN`.

### Configuration

- Two optional variables, `API_ORIGIN` and `MCP_ORIGIN`, beside the required `APP_ORIGIN`. Each is validated as `APP_ORIGIN` is: an origin with no path, `https:` outside local development. Two origins with the same host but a different scheme or port are refused. They are generic configuration: `apps/node`, when it is built, reads the same variables.
- Unset, each defaults to `APP_ORIGIN`. With both unset or equal to `APP_ORIGIN`, the Worker behaves exactly as today: the open-source edition and self-hosted installations change nothing, and every existing test passes unchanged.
- Anything that builds or shows a URL of the API or of MCP uses that origin, not the app's or the page's: the dashboard's MCP connection command, inbound webhook URLs, the EventBridge destination (`{API_ORIGIN}/provider-events/ses`), the docs, and `llms.txt`. How the static dashboard learns the two origins is left to its implementation; whatever it is must not widen its `connect-src` and must not add an action outside parity ([ADR 0005](0005-api-and-mcp-parity.md)). Approval and unsubscribe links keep `APP_ORIGIN` ([ADR 0033](0033-send-approval-by-a-human.md), [ADR 0036](0036-one-click-unsubscribe-links.md)).

### Routing by host

When `API_ORIGIN` or `MCP_ORIGIN` differs from `APP_ORIGIN`, the Worker's `fetch` first classifies each request by the host of its URL (`new URL(request.url).host`, never a forwarded header) against the configured origins' hosts, then routes by path within that host. The classification is in `apps/workers`, in front of `isApiPath`, not in `surfaces/http`, whose app also serves requests the Worker builds itself:

| Host | Serves | Answers 404 |
| --- | --- | --- |
| App (`APP_ORIGIN`) | Everything ADR 0028 routes today, minus the paths that moved: the dashboard, `/api/*` with `/api/auth/*`, `/approvals/*`, `/u/*`, `/oauth/consent`, the authorization server metadata `/.well-known/oauth-authorization-server/api/auth`. Cookies are honoured | `/mcp` and its protected resource metadata, when `MCP_ORIGIN` differs; `/in/*`, `/provider-events/*`, and `/operator/*`, when `API_ORIGIN` differs |
| API (`API_ORIGIN`) | `/api/*` except `/api/auth/*`, with `/api/openapi.json`; `/in/*`; `/provider-events/*`; `/operator/*`. Cookies are ignored: a project API key or the operator token authenticates | everything else: `/`, the dashboard, `/api/auth/*`, `/approvals/*`, `/u/*`, `/oauth/consent`, `/mcp`, `/.well-known/*` |
| MCP (`MCP_ORIGIN`) | `/mcp` and `/.well-known/oauth-protected-resource/mcp`. Cookies are ignored | everything else, `/` included |

- **Fail closed.** A request whose host matches no configured origin answers 404 while the hosts are split. A host serving more than one role, because two origins are equal, serves the union of their paths, and honours cookies if one of its roles is the app's.
- **Why the app host stops serving the moved paths.** One public URL per endpoint: the API and MCP hosts are canonical, webhook and SES traffic leaves the dashboard's host, and a client configured with the old URL learns at once instead of keeping a second URL alive. `/api/*` is the exception because the dashboard calls it.
- **Not indexed.** Every response from the API and MCP hosts carries `X-Robots-Tag: noindex`. Their root answers 404 rather than redirecting to the site or the dashboard, so nothing on them is a page; the site's docs are where a person learns the URLs.
- **Cookies ignored on the API and MCP hosts.** The browser does not send the app's `__Host-` cookie to another host, and these hosts never read one either: no session is ever accepted there, so they have no cookie-based CSRF surface and no credentialed CORS. The protected resource metadata keeps the `Access-Control-Allow-Origin: *` it has today.
- **The dashboard stays same-origin.** It keeps calling `/api/*` and `/api/auth/*` on the app host with its cookie, as ADR 0028 decided. It needs no CORS and no change to its Content-Security-Policy. `/api/*` on the app host stays the same API (a project key works there too), but the documented public URL is the API host's.

### Path prefix

- The REST API keeps the `/api` prefix on the API host, so a call is `{API_ORIGIN}/api/customers`, not `/v1/customers`. It is the smallest change: the same path on both hosts, the same OpenAPI document, generated client, docs, and dashboard calls, and the same route table in `surfaces/http`. Self-hosted installations keep one origin, where a prefix is needed to keep the API's paths apart from the dashboard's, so the prefix cannot simply be dropped. Versioning the API is a separate decision, for when a breaking change needs it; it is not taken here.

### OAuth for MCP

- **The issuer is unchanged**: `{APP_ORIGIN}/api/auth`, with its authorization server metadata on the app host at `/.well-known/oauth-authorization-server/api/auth`. Sign-in, the authorize endpoint, consent, and the token endpoint stay on the app host, with the session.
- **The protected resource is `{MCP_ORIGIN}/mcp`**, the URL the user enters, and the token audience is the same value: authorization and token requests must name it as `resource`, and only tokens with that audience are accepted on `/mcp`.
- **Its metadata is on the MCP host** at `{MCP_ORIGIN}/.well-known/oauth-protected-resource/mcp`, with `authorization_servers` naming the issuer. The 401 challenge on `/mcp` names that URL in `resource_metadata`.
- **Our own hosts** in every SSRF guard, the outbound-webhook rules and the CIMD fetches that follow them ([ADR 0051](0051-mcp-oauth-in-the-first-release.md)), include every host the Worker serves: the app, API, and MCP hosts.

## Consequences

- Users copy `api.` URLs for REST and inbound webhooks and an `mcp.` URL for their assistant. The dashboard, sign-in, consent, approval, and unsubscribe pages stay on `app.`.
- With both new origins unset, today's tests pass unchanged; they are the regression check. The implementation adds tests for: each host × path, served or 404 (table-driven); `X-Robots-Tag` on the API and MCP hosts; a session cookie ignored there; a request on an unknown host; equal origins serving the union; the 401 `resource_metadata` URL on the MCP host; a token whose audience is another resource answering `invalid_token`; and the SSRF guard refusing each of our hosts.
- **Turning the split on is a breaking change** for URLs already handed out on the app host: inbound webhook sources and MCP clients configured with `{APP_ORIGIN}/in/...` or `{APP_ORIGIN}/mcp` get 404 and must be reconfigured; `/api/*` keeps answering on the app host. On the managed service that affects staging only, before launch. After launch, moving a path between hosts needs a migration period, decided then.
- [ADR 0008](0008-architecture-style-and-composition-roots.md)'s same-origin rule still holds: the dashboard and the API it calls share the app host. The API and MCP hosts are further entry points to the same Worker.
- The dashboard must learn the API and MCP origins to show them (its MCP connection command uses `window.location.origin` today); it still calls only its own origin.
- **MCP discovery across hosts.** The client reaches `/mcp` on the MCP host, reads the protected resource metadata there, and follows `authorization_servers` to the app host. Claude Code follows the metadata, so it is expected to work; it is checked again across hosts, and claude.ai and ChatGPT are untested across hosts. A client that does not follow `resource_metadata`, such as one implementing only the 2025-03-26 authorization discovery (authorization server metadata at the MCP server's own origin), cannot find the issuer across hosts; such clients stay unsupported. Serving metadata at the MCP host's root is not a workaround: under RFC 9728 its `resource` would be the bare origin, not `/mcp`. Staging runs the S2-style public-URL check of ADR 0051 for all three clients on `mcp.dev.<domain>` before production gets the split, and a client that does not follow `resource_metadata` fails it. For production's split, ADR 0051's release decision of 2026-12-05 narrowed this to Claude Code; claude.ai and ChatGPT are checked across hosts at S2. If a client fails across hosts, the fallback is to serve MCP at `{APP_ORIGIN}/mcp` again by leaving `MCP_ORIGIN` unset; the API host does not depend on it.
- **Changing `MCP_ORIGIN` changes the resource.** Setting or unsetting it moves the audience, so grants issued for the other value answer `invalid_token` and their users connect again, in either direction. Production keeps its separate MCP host from its first grants (release decision of 2026-12-05 in ADR 0051's production amendment of 2026-11-30).
- **Moving staging's app host** from `dev.<domain>` to `app.dev.<domain>` ends every staging session (the `__Host-` cookie belongs to the old host), every staging OAuth grant (their audience is the old `/mcp` URL, so their tokens answer `invalid_token` and users connect again), and every link already mailed from staging (approval, unsubscribe, sign-in). Google sign-in needs the new callback URL.
- **A browser that opens the API or MCP host sees a bare 404**, with noindex; nothing there links to the docs.
- **SES events during the switch.** Moving the EventBridge destination between hosts can send events to the dead-letter queue, because EventBridge does not retry a 404. The Worker serves every path on every host until it is split, so the change can be ordered to avoid it; the managed service's runbook does that, and redrives anything that still lands there.
- The site's build gets the API origin and the MCP URL as configuration, and its `llms.txt` rewrite makes `/mcp` the MCP URL (`{MCP_ORIGIN}/mcp`) and gives `/api` the API origin, not the app origin as ADR 0042 says.
- ADR 0052's staging site moves from a host such as `site.dev.<domain>` to `dev.<domain>` itself, which staging's app frees. The build's environment checks follow the staging rule: a staging host is `dev.<domain>` or under it, and a production host is neither.
- The docs and the generated reference name `<api-origin>` and `<mcp-url>` where they named `<app-origin>`, and the self-hosting docs say both default to the app origin.
- Three hosts are three custom domains and three certificates per environment, and the Worker must be configured with matching origins. A mismatch fails closed with 404, not open.

## Alternatives considered

- **Everything on the app host** (ADR 0028 as it stands). One host, one certificate, no host routing, and OAuth all on one origin. Rejected by the maintainer: the API and MCP URLs a user copies would name the dashboard host, unlike the tools they are compared with, and the API's public URL could not later be given its own limits, caching, or domain-level controls apart from the dashboard. (While `/api/*` on the app host also accepts project keys, such controls on the API host can be bypassed there; restricting the app host's `/api/*` to sessions is a later decision, not taken here.)
- **Paths on one host as the split** (for example `app.<domain>/api` and `app.<domain>/mcp`, as today, only documented as separate products). No change, but no separation either; it is the fallback for MCP above.
- **An `api.` host with `/v1` instead of `/api`.** Common elsewhere, and `api.<domain>/api/...` repeats itself. Rejected for now: it would give the managed service and self-hosted installations different paths for the same action, or move every client, the OpenAPI document, the docs, and the dashboard to a new prefix at once, while no breaking change needs a version.
- **One Worker per host.** Separate deploys and limits per host, but the API and MCP share the composition root, bindings, queues, and Durable Objects; splitting them would duplicate the wiring for no present need.
- **Keep the moved paths on the app host as aliases.** No breaking change for URLs already handed out, and no ordering for the SES switch. Rejected: two public URLs per endpoint, and the app host keeps webhook and SES traffic; the reasons are under "Routing by host".
- **Routes with proxied DNS records instead of custom domains.** Rejected: the zone's Universal SSL certificate does not cover the two-level staging hosts (an advanced certificate would, at a fixed monthly cost), and the DNS records would be owned apart from the Worker.
- **Staging hosts as `dev-api.<domain>` and so on.** One level, covered by the zone's certificate, but a second naming rule beside the existing staging hosts, which already follow "insert `dev.`".

## Amendment (2026-12-10): no host is indexed

Every response the shared fetch handler (`handleRequest` in `composition`) returns carries `X-Robots-Tag: noindex`: on the app host as on the API and MCP hosts, on a single origin, and so in self-hosted installations and every composition root. Search engines found the dashboard's routes through the site's sign-in links; each route answers the same page, so they reported the routes as duplicates without a canonical. Nothing the handler serves is meant for search results: the dashboard needs a session, and sign-in, approval, unsubscribe, and consent pages are reached from a link. The public site is where search leads.
