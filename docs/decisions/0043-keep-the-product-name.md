# 0043. The product keeps the name "Customer.lite"

- Status: Accepted
- Date: 2026-11-18

## Context

- [ADR 0027](0027-license-and-contributions.md) kept the name "Customer.lite" for now and left its trademark review open until before the public release. `docs/architecture.md` listed the product name, the public domain, and a final brand review as an open decision.
- [ADR 0042](0042-public-site-docs-and-legal-hosting.md) puts the public site on the apex of the product domain. The site, the legal pages, and the docs name the product, so the name has to be settled before they are published.

## Decision

- The maintainer keeps the name "Customer.lite".
- The product is published at the apex of the product domain, as [ADR 0042](0042-public-site-docs-and-legal-hosting.md) decides. The domain is an operator value and is not recorded in the repository.

## Consequences

- Resolves the open naming point of [ADR 0027](0027-license-and-contributions.md). ADR 0027's decisions are unchanged.
- `TRADEMARKS.md` stays on ADR 0027's pre-release checklist, to be written before the public release.
- Renaming the product needs a new ADR.
