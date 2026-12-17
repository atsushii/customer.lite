# 0052. Staging gets a noindex copy of the public site on a host of its own, with no redirect

- Status: Proposed. That the public site and its docs can be checked on staging is the maintainer's decision of 2026-11-20, Accepted and not reopened. How the copy is hosted, below, is Proposed.
- Date: 2026-11-21

## Context

- [ADR 0042](0042-public-site-docs-and-legal-hosting.md) gives the public site one environment, production. Staging got no copy because a second public copy of the legal pages and docs could be indexed and quoted as the real one, and because a build is previewed locally before a deploy.
- On 2026-11-20 the maintainer asked for a state that can be checked completely on staging, the site and the docs included. A local preview does not show the deployed Worker, its custom domain, its response headers, or the links between the site and the staging app.
- The staging hosts are under `dev.<domain>`, in the same DNS zone as production's. Production's `www.` redirect is configured for the whole zone, and production owns that configuration.
- Search engines drop a page from their results when it answers with `X-Robots-Tag: noindex` or carries `<meta name="robots" content="noindex">`. Both work only if the crawler can fetch the page, so `robots.txt` must not disallow it.

## Decision

- **Staging has a copy of the public site.** It is the same build, with staging's values, on a host of its own under `dev.<domain>`, such as `site.dev.<domain>`. The host comes from configuration, never from code. The build refuses a staging build whose site or app host is not under `dev.`, and a production build whose host is, so neither environment's values end up in the other's links.
- **The copy is never indexed.** Every response has `X-Robots-Tag: noindex`, and every page has a robots `noindex` meta tag. Production's build has neither. The build sets both from its environment, and each environment's deploy command builds for the Worker it deploys to.
- **The copy has a Worker of its own and no redirect.** It shares no Worker with production, and each Worker is deployed from its own build output, so neither can be given the other's build. Staging adds no `www.` host and no redirect, and never changes production's redirect configuration.
- This replaces ADR 0042's "One environment" rule. The rest of ADR 0042 stands.

## Consequences

- A change to the site or the docs can be deployed to staging and checked there before production.
- The legal pages exist at a second public URL. noindex keeps it out of search results, but it does not stop a reader who has the link from quoting it.
- Staging's site has no `www.` host. A redirect added later is still added to production's ruleset only, and cannot be checked on staging first.
- The copy is static like production's, sets no cookies, and is open to anyone who knows its host.

Amendment (2026-11-21, pending [ADR 0053](0053-site-app-api-and-mcp-hosts-for-the-managed-service.md), Proposed): staging's site is on `dev.<domain>` itself, the host staging's app leaves for `app.dev.<domain>`, not on a host under it such as `site.dev.<domain>`. A staging host is its production host with `dev.` inserted before the domain, so the build's check becomes: a staging host is `dev.<domain>` or under it, and a production host is neither. The rest stands: noindex, a Worker of its own, and no `www.` or redirect.
