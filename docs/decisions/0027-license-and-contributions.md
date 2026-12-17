# 0027. AGPL-3.0, personally held copyright, and no external pull requests yet

- Status: Accepted
- Date: 2026-11-08

## Context

Self-hosting is free ([ADR 0003](0003-managed-first.md)), and the open-source edition should not let a third party run a closed hosted fork. The product is still being designed and changes quickly.

## Decision

- License: AGPL-3.0.
- Copyright is held personally by the maintainer; it may move to a company later by assignment.
- External pull requests are not accepted until the product is complete. The README and CONTRIBUTING say so.
- Before accepting external pull requests, a contributor license agreement is required, covering successors and assigns.
- Pre-release checklist for the public repository: `LICENSE` file, SPDX headers in source files, a dependency license audit, an AGPL §13 source link in the hosted UI, and `TRADEMARKS.md`.

## Consequences

- The name "Customer.lite" is kept for now. Open: trademark risk, to be reviewed before the public release (settled by the amendment of 2026-12-09).
- Resolves the license and CLA items left open in [ADR 0002](0002-repository-model.md).

Amendment (2026-12-08, the maintainer's decision): the license is AGPL-3.0-only, without "or later". Public source files carry an SPDX license identifier and no per-file copyright line; the copyright line is in `NOTICE` alone. A generated snapshot of a third-party list keeps that list's license in its header (the Public Suffix List, MPL-2.0; disposable-email-domains, CC0-1.0). Code under the private paths of [ADR 0002](0002-repository-model.md) is not part of the open-source program and is not licensed under the AGPL.

Amendment (2026-12-09, the maintainer's decision): others keep the name, with a "Powered by Customer.lite" notice. The license stays AGPL-3.0-only.

- **Others keep the name.** Anyone may call an installation Customer.lite, unmodified or modified, including one hosted for others, commercially or not, for the publicity it gives the project. [TRADEMARKS.md](../../TRADEMARKS.md) grants this under two conditions: the installation is not presented as the official Customer.lite service, or as run or endorsed by the maintainer; and it keeps the attribution below. Development forks and truthful references need no permission. The policy names no other company.
- **Attribution as an additional term.** [NOTICE](../../NOTICE) adds terms under the license's section 7, to the material whose copyright the maintainer holds. Under 7(b), the dashboard shows "Powered by Customer.lite", linking to the project's public repository (its website since the amendment of 2026-12-10), with its Appropriate Legal Notices, and every work based on it preserves that notice in each interactive user interface that displays them. Under 7(c), a modified version's notice says it is modified. Under 7(e), the license grants no trademark rights. The license text in `LICENSE` is unchanged. A host that builds its own interface on the API owes no notice there; the name's conditions still apply to it.
- **The dashboard shows Appropriate Legal Notices**: the attribution, the copyright line, that there is no warranty, and a link to the license, beside the section 13 source link, in a later pull request.
- **Pre-release checklist, added:** the dashboard's Appropriate Legal Notices above, and a pointer to the additional terms in the source files (section 7's last paragraph), such as a line after each SPDX header that `pnpm lint` checks.
- **Alternatives.** Requiring others to use a different name, the policy drafted first, gives up the publicity the maintainer wants. Requiring the name to be kept as a bare condition of the license, with no basis in section 7, would be a further restriction, which section 7 lets any recipient remove. A license that forbids hosting for others (a source-available license) was rejected earlier the same day.
- **Not reviewed by a lawyer.** These terms and the policy are the maintainer's draft, written without legal advice.

Amendment (2026-12-10, the maintainer's decision): "Powered by Customer.lite" links to the project's website, https://customerlite.io, in place of the repository named above, which is not public yet; `NOTICE`'s 7(b) term names that address. The license's link in the dashboard goes to the AGPL's text at gnu.org. The source stays where `SOURCE_URL` names it (section 13), and nothing else in the dashboard names the repository. The website's address is the project's public identity, as the repository's name is, so the public tree names it on purpose.

Amendment (2026-12-10, the maintainer's decision): the copyright line names the project, not a person: `NOTICE` reads "Copyright (C) 2026 Customer.lite", and the dashboard's notice "© 2026 Customer.lite". No product surface, legal file, or source header names the maintainer. The maintainer still holds the copyright, as above, and the additional terms in `NOTICE` come from the holder; only the notice's wording changes. `pnpm lint` checks `NOTICE`'s line (`scripts/check-license-headers.mjs`), and the dashboard's tests check its notice; a change of year changes both. Git history keeps its authorship. Not reviewed by a lawyer.

Amendment (2026-12-11, the maintainer's decision): the website's own pages, at customerlite.io, end their footer with the same "© 2026 Customer.lite", the year fixed as in `NOTICE` and the dashboard. The website's build test (`cloud/site/test/build.test.ts`) checks it. A change of year changes `NOTICE`, the dashboard, and the website together; each one's check fails until its copy changes.
