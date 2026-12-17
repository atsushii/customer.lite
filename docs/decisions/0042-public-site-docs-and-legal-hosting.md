# 0042. A static public site on the apex domain serves the landing page, pricing, legal pages, and the docs

- Status: Accepted; its "One environment" rule is to be superseded by [0052](0052-a-noindex-staging-copy-of-the-public-site.md) (Proposed). Amended in the amendments at the end of this ADR: on 2026-11-20, the pricing page shows no comparison with competitors; on 2026-11-21, `llms.txt` gives the MCP URL and the API origin, pending [ADR 0053](0053-site-app-api-and-mcp-hosts-for-the-managed-service.md) (Proposed); on 2026-11-22 (the maintainer's decision), the site does not publish `docs/decisions/`; and on 2026-12-16 (the maintainer's decision), it does not publish `docs/spikes/`
- Date: 2026-11-18

## Context

- The managed service needs a public website before it can send real mail: Amazon SES reviews a production-access request against the sender's website, and expects to find what the service does, its terms, its privacy policy, its acceptable use policy, and a contact for abuse.
- The app domain serves the API and the dashboard, and routes every path the API does not own to the dashboard SPA ([ADR 0028](0028-frontend-and-hosting.md)). It has no room for marketing or legal pages, and they need no sign-in.
- The documentation is public and lives in `docs/` ([ADR 0002](0002-repository-model.md)). `docs/llms.txt` and `docs/api/reference.md` are generated from the action registry ([ADR 0031](0031-mcp-surface.md)), whose open point is the public URL of the generated docs: `llms.txt` links to `api/reference.md` relatively, which would resolve under the API's `/api/*` if `llms.txt` were served at the app domain's root.
- The managed service adds no fixed cost by default (`docs/architecture.md`, Cost model). Workers Static Assets serve files with no script at no extra cost on the Workers plan the service already has (checked 2026-11-18).
- The landing page, prices, and legal texts are the managed service's, not the open-source edition's: a self-hoster has no use for them, and they name the operator.

## Decision

- **One public site, on the apex of the product domain.** It serves the landing page, pricing, the legal pages (terms of service, privacy policy, acceptable use and anti-spam policy, contact and abuse reporting, and, once the payment and refund terms are decided, a commercial disclosure required in some jurisdictions; [ADR 0066](0066-credit-refunds-and-terms-notice.md), amendment of 2026-11-28, publishes none), the docs under `/docs`, and `llms.txt` at `/llms.txt`. `www.` redirects permanently to the apex, keeping the path and query. The app domain ([ADR 0028](0028-frontend-and-hosting.md)) is unchanged and serves no site page.
- **Static, built with Astro and Starlight.** Starlight renders the docs; the other pages are Astro pages. The site runs no server-side code and sets no cookies.
- **Hosted as an assets-only Worker.** A Worker of its own with Workers Static Assets and no script, deployed with `wrangler` by the operator. Not Cloudflare Pages, so the site uses the same product, tooling, and custom-domain mechanism as the API Worker. It shares nothing with the API Worker: no binding, no route, no secret.
- **One environment.** The site exists only in production. Staging gets no public copy: the site has no backend whose environment it would follow, a second public copy of the legal pages and docs could be indexed and quoted as the real one, and a build is previewed locally before a deploy.
- **The site's code is private; its docs content is public.** The site lives in `cloud/site/`, which is never synced to the public repository ([ADR 0002](0002-repository-model.md)). The docs stay in `docs/` as the single source, and the site renders them at build time. `docs/cloud/` is private and is never rendered.
- **`llms.txt` is served at the site's root with absolute links.** The site's build copies the generated `docs/llms.txt`, rewrites its links to absolute URLs of the rendered pages under `https://<apex>/docs/`, and gives the endpoint paths it names (such as `/mcp`) the app origin. The committed `docs/llms.txt` keeps relative links, which resolve in the repository. This resolves ADR 0031's open point.
- **Operator values come from the build environment.** The domain, the app URL, the legal entity, its address, and the contact and abuse addresses are build-time environment variables, never committed. The build fails if one is missing. Plan values are configuration, rendered on the pricing page with the scenario and the check date that [ADR 0014](0014-pricing-and-positioning.md) requires for every comparison.

## Consequences

- The open-source edition has no public site, landing page, or legal pages. Its docs remain readable in the repository, and a self-hoster can publish them with any static site generator.
- A change to `docs/` changes the public site at its next deploy. Docs must keep working when rendered: relative links between Markdown files, which the build rewrites to site paths.
- The legal texts are drafts until legal review; publishing them is the operator's decision, not a pull request's.
- The apex and `www.` custom domains, and the redirect, are managed with the rest of the managed service's Cloudflare resources.
- The pricing page reads plan values from the site's own configuration. When billing in core gets its plan configuration ([ADR 0013](0013-workspace-budget-and-plan-limits.md)), the site reads that instead, so the values are kept in one place.
- Open:
  - The refund policy, which the terms of service need (`docs/architecture.md`, Open decisions).
  - Whether the site later carries a sign-up flow or waitlist form, which would need a backend.

Amendment (2026-11-20): the pricing page shows no comparison with competitors, following [ADR 0014](0014-pricing-and-positioning.md)'s amendment of the same date. The scenario and check date above apply only if that decision changes.

Amendment (2026-11-21, pending [ADR 0053](0053-site-app-api-and-mcp-hosts-for-the-managed-service.md), Proposed): `llms.txt` makes `/mcp` the MCP URL (`{MCP_ORIGIN}/mcp`) and gives `/api` the API origin, instead of the app origin, and the build gets the API origin and the MCP URL as environment variables beside the app URL. The site stays on the apex with its `www.` redirect.

Amendment (2026-11-22, the maintainer's decision): the public site does not publish `docs/decisions/` for now. The ADRs stay in the repository and the open-source edition, the site builds no page for them, and a link to one from another doc keeps its text and loses the link; the excluded paths are `unpublishedPaths` in the site's docs import. The rest of the docs and `llms.txt` are rendered as decided above. The ADRs' competitor prices, which also kept them off the site, moved to the private repository's notes the same day ([ADR 0014](0014-pricing-and-positioning.md), amendment of 2026-11-22); publishing the ADRs again takes a new decision by the maintainer.

Amendment (2026-12-16, the maintainer's decision): the public site does not publish `docs/spikes/`. Spike findings are internal engineering notes, not user documentation, so no spike, present or future, gets a page. They stay in the repository and the open-source edition, and a link to one from another doc keeps its text and loses the link, as for the ADRs; the path is in `unpublishedPaths` in the site's docs import.
