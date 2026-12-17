# 0078. Sync the public repository by a checked snapshot export

- Status: Accepted (by the maintainer on 2026-12-08); amended on 2026-12-17 (the maintainer's go before anything reaches the public `main`, and no force push to it) and on 2026-12-18 (the public repository exists); see the end of this ADR
- Date: 2026-12-08
- Amends: [ADR 0002](0002-repository-model.md) (its open sync tooling, and secret scanning in pre-commit) and [ADR 0006](0006-engineering-conventions.md) (gitleaks in pre-commit)

## Context

[ADR 0002](0002-repository-model.md) makes this private repository the source of truth, has the public repository receive squashed sync commits without the private paths, and leaves the sync tooling open. ADR 0002 and [ADR 0006](0006-engineering-conventions.md) call for gitleaks in pre-commit and CI; the repository has no Git hooks, and gitleaks runs nowhere yet.

The private history cannot be published: earlier commits still hold what later moved to `docs/cloud/`, and a leak in history cannot be removed by a later commit. GitHub reads workflows only from `.github/workflows/`, so a private workflow cannot live under a private directory such as `cloud/`. The managed service's deployment is a job in the public `ci.yml` that runs private scripts and names the deployment's secrets and variables.

## Decision

- **Private paths are listed once**, as `export-ignore` in `.gitattributes`, read from the commit being exported. Every tool that builds or checks the public tree reads them from there; `AGENTS.cloud.md` and the `prepare-oss-sync` skill name them. A new private file is added there when it is created.
- **The export is checked and fails closed.** `pnpm oss:export <dir> <commit>` writes the commit's tree with `git archive`, strips the private packages from the workspace files, and fails on:
  - a file under a private path;
  - an operator value from a denylist the maintainer keeps outside the repository (required: no denylist, no export);
  - an email address outside reserved and known test domains, or an AWS ARN with an account other than the documentation examples;
  - a secret gitleaks finds outside the narrow allowlist in `.gitleaks.toml` (gitleaks is required, on `PATH` or through Docker);
  - a failing `pnpm install` or `pnpm check` in the tree, with `CUSTOMER_LITE_CLOUD` unset.
- **A sync publishes one snapshot.** The exported tree is committed in a clone of the public repository as one commit whose only parent is the public `main` head (the first sync is a root commit). Its author and committer are a public identity with a GitHub noreply address, and its message summarizes the changes since the previous sync, from the difference between the two trees, and holds no private context; the identity and message pass the same checks as the tree. Before the push, the commit's history is checked to hold only public sync commits. The public `main` receives nothing else; a public contribution is applied in the private repository and arrives with the next sync.
- **Repositories.** The public repository is `atsushii/customer.lite`. Just before the first release, the maintainer renames this private repository to `atsushii/Customer.lite-cloud`, and only then creates the public one: GitHub names are case-insensitive, so the public repository can take the name only once the private one has left it. From then on the old private URL means the public repository, so every clone points `origin` at the new private name first, and the public repository gets a ruleset before its first push that refuses any branch or tag but `main`, force pushes, and deletions, so a stale clone's push is refused. References to the old private name are updated, including the check that public docs link to no private repository, which then refuses the new private repository's URL.
- **An agent prepares, the maintainer approves.** An agent runs the export and the `prepare-oss-sync` checklist on a commit whose CI passed, and pushes only after the maintainer approves the tree and its message. No CI job in the private repository holds a credential for the public repository.
- **Private workflows are their own files in `.github/workflows/`**, each a private path. The managed service's deployment moves out of `ci.yml` into `.github/workflows/deploy-managed.yml`, which calls `ci.yml` as a reusable workflow and deploys a `main` commit only after those checks pass; the release check reads the staging deployment from that workflow's runs. `ci.yml` runs no private script and names no deployment secret or variable.
- **Secret scanning runs in CI and in the export**, with the same configuration and pinned gitleaks version, instead of in a pre-commit hook. Both scan the checked-out files, not the history. In the private repository, CI also scans the private paths.

## Consequences

- This resolves ADR 0002's open sync tooling and replaces pre-commit scanning in ADR 0002 and ADR 0006 with CI and the export.
- A secret committed to the private repository stays in its history; the export keeps it out of the public one, and CI reports it whenever it runs on the change (not on a draft pull request, nor on one that changes only the guides CI skips).
- The denylist is only as complete as the maintainer keeps it; the email and AWS-account checks cover only those two shapes.
- With deployments on, a push to `main` runs the CI checks twice: in `ci.yml`'s own run and in the deployment's.
- Open: the public repository's creation date.

Amendment (2026-12-17, the maintainer's decision): nothing reaches the public `main` without the maintainer's explicit go, and the public `main` is never force-pushed. Before the first push, the public repository gets rulesets of two kinds. Those with no bypass actor refuse creating any branch but `main` or any tag but a release tag `v*.*.*`, updating a tag, and force pushes and deletions on every branch, `main` included, so GitHub refuses a force push from anyone, the maintainer included, while the rulesets stand; only the maintainer changes them. A separate ruleset on `main` requires a pull request with one approving review; its only bypass actor is the repository admin role, which only the maintainer holds, with bypass always allowed, so an approved sync is pushed directly. Public pull requests are still never merged, as above: the review rule only refuses every other change to `main`. GitHub sees an agent pushing with the maintainer's credentials as the maintainer, so the go is a procedure, not a GitHub check: an agent never pushes a sync or a tag to the public repository without the maintainer's explicit go for that item, and never changes its rulesets or settings.

Amendment (2026-12-18): the public repository `atsushii/customer.lite` exists; it was created on 2026-12-17 (UTC), after this repository was renamed `atsushii/Customer.lite-cloud`. This closes the open creation date above and in ADR 0002. Its first sync is still pushed only after the maintainer's go, as the amendment of 2026-12-17 requires.
