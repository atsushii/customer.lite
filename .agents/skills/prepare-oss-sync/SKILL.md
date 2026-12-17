---
name: prepare-oss-sync
description: Check that the repository is safe to sync to the public open-source repository, keeping cloud-only code and private rules out. Use before each sync to the public repository, and when adding files that might be private.
---

# Prepare a sync to the public repository

The private repository is the source of truth and the public repository, `atsushii/customer.lite`, receives squashed sync commits ([ADR 0002](../../../docs/decisions/0002-repository-model.md)). `pnpm oss:export` writes and checks the tree a sync publishes; this skill is the procedure around it.

## Private paths

`.gitattributes` lists them, as `export-ignore`, and every script and test that builds or checks the public tree reads them from there:

- `AGENTS.cloud.md`
- `cloud/`, including `cloud/AGENTS.md`
- `docs/cloud/`
- `.github/workflows/deploy-managed.yml`, the managed service's deployment

A new private path goes into `.gitattributes` (a directory takes both lines, `/dir` and `/dir/**`) and into the list in `AGENTS.cloud.md`.

## Export

Run `OSS_EXPORT_DENYLIST=<file> pnpm oss:export <new directory> <sha>`. It needs gitleaks on `PATH`, or Docker. `<file>` lists the operator's values, one per line: domains, Cloudflare and AWS account IDs, email addresses, the legal entity, the maintainer's personal name, and the private repository's URL once it is renamed (its `github.com/…` form: public files may name the repository, as this skill does, but never link to it). The file stays outside the repository, so those values are never committed. Leave out what the public tree names on purpose: the public repository `atsushii/customer.lite`, and the project's website `https://customerlite.io`, which the dashboard's "Powered by Customer.lite" links to (`NOTICE`, section 7(b)). Instead of the bare domain, list two entries made from it: the domain with a dot added in front, which catches every subdomain but not the website's address, and the domain with a backslash before its one dot and no dot in front, which catches it escaped, as in a regular expression. The check matches each line as a literal string in any case, never as a pattern. Spell those two entries only in the denylist file: a public file that spells either one fails the check. The script:

1. writes the commit's tree with `git archive`, which leaves the private paths out;
2. strips the `cloud/` packages from `pnpm-workspace.yaml` and regenerates `pnpm-lock.yaml` (`scripts/strip-private-workspace.sh`), failing if a `cloud/` entry is left;
3. fails on a path the commit's `.gitattributes` marks private, a denylisted value in any case in file contents or names (printing where, never the value), an email address outside reserved and known test domains, or an AWS ARN with an account other than the documentation examples (`scripts/check-public-tree.sh`);
4. scans for secrets with gitleaks 8.30.1 (`scripts/scan-secrets.sh`). Besides gitleaks' default allowlist (which skips lockfiles and some binary and encoded files), only `.gitleaks.toml` admits a finding, for one known fake value, one rule, and the files that use it; inline `gitleaks:allow` comments do not count and a `.gitleaksignore` is refused. Remove a real secret from the source, and admit a new fake value the same narrow way;
5. runs `pnpm install --frozen-lockfile` and `pnpm check` in a temporary copy of the tree with `CUSTOMER_LITE_CLOUD` unset, so the directory keeps exactly the tree that was checked.

## Checklist

- [ ] `pnpm oss:export` passed on the exact commit being synced.
- [ ] A CI run on that commit succeeded, with both `check` and `oss-build`. Take the full 40-character `<sha>` from `git rev-parse <ref>`: with a short SHA, `gh run list --commit` returns `[]` and still exits 0. `gh run list --workflow ci.yml --commit <sha> --json headSha,event,status,conclusion` must show a `push` or `workflow_dispatch` run whose `headSha` is `<sha>` and whose `conclusion` is `success`. Pull requests do not run `oss-build`, so this is its first run in CI. `gh workflow run` builds whatever `main` points to when dispatched, so if no such run exists, dispatch one and sync only if its `headSha` is `<sha>`; otherwise sync a commit that has one.
- [ ] No workflow in the exported `.github/workflows/` runs a `cloud/` script or names a deployment secret or variable: the managed deployment lives only in its private workflow file.
- [ ] Before the first sync, the pre-release checklist of [ADR 0027](../../../docs/decisions/0027-license-and-contributions.md) is done: `LICENSE`, SPDX headers, a dependency license audit, the AGPL §13 source link in the hosted UI, and `TRADEMARKS.md`.
- [ ] At the first sync, the commit being synced says in the present tense that the source is public. `grep -rn -i -E --exclude-dir=.agents 'will be released|not public yet|planned for the open-source release' <exported tree>` (this skill names the phrases itself) finds no sentence that says the code is not released yet; dated ADR amendments, such as ADR 0027's of 2026-12-10, are history and stay as written. Sentences about work required before the release, as in `docs/architecture.md`, are checked by reading, not changed by tense.
- [ ] `AGENTS.md` is byte-identical to the private copy. Cloud-only rules live only in `AGENTS.cloud.md` or `cloud/AGENTS.md`.
- [ ] No public file depends on or quotes the contents of a private path. Naming the private paths, as this skill and `AGENTS.md` do, is fine.
- [ ] No core module imports from `cloud/`. The export's `pnpm check` builds and tests the self-hosted edition with `cloud/` absent and `CUSTOMER_LITE_CLOUD` unset.
- [ ] Every extension point has a no-op default in core.
- [ ] ADRs and docs contain no private numbers, customer names, or internal links.
- [ ] No exported file prices a competitor or claims who costs less: no amount of money, no percentage saving and no word such as "cheaper" or "costs less" beside a competitor's name (ADR 0014, amendment of 2026-11-20). Competitor prices and comparisons belong in `docs/cloud/`. The private repository's tests check the exported Markdown; also read any new mention of a competitor, in code too, since a comparison worded another way or a price in a later paragraph gets past them.
- [ ] The sync pushes a snapshot of the exported tree, never the private history: earlier private commits still hold what was later moved to `docs/cloud/`.
- [ ] The sync commit message summarizes changes since the last sync and contains no private context.

## First release

The maintainer does steps 1, 3, and 4. GitHub names are case-insensitive, so the public repository can take its name only after the private one has left it, and from then on the old private URL means the public repository: a clone still pointing at it would push private branches there.

1. Rename this private repository from `atsushii/Customer.lite` to `atsushii/Customer.lite-cloud`.
2. In every clone and worktree, on every machine and cloud agent, point `origin` at the renamed repository (`git remote set-url origin` with its URL), and check with `git remote -v` that none still names the old one. Update references to the old private name: the check that public docs link to no private repository then refuses the renamed repository's URL, since the old one means the public repository.
3. Create the public repository `atsushii/customer.lite`, empty, and before anything is pushed add its rulesets ([ADR 0078](../../../docs/decisions/0078-sync-the-public-repository-by-snapshot-export.md), amendment of 2026-12-17). Rulesets with no bypass actor refuse creating any branch but `main` or any tag but a release tag `v*.*.*`, updating a tag, and force pushes and deletions on every branch, `main` included (a release tag is never moved or deleted). A separate ruleset on `main` requires a pull request with one approving review, and its only bypass actor is the Repository admin role, which only the maintainer holds, with bypass mode Always, so a sync is pushed directly. A stray push from a stale clone, and any force push, is then refused. Do this only after step 2 is done in every clone, and publish the first sync right after it: until `main` exists, the bypass would let a stale clone create it.
4. Choose the public identity of sync commits: a name and a GitHub noreply address (`…@users.noreply.github.com`), never a personal address.
5. Publish the first sync as below; it is a root commit.

## Publish

1. In a clone of the public repository (`https://github.com/atsushii/customer.lite.git`), on its `main`, stage exactly the exported directory, whatever else the clone's working tree holds: `git rm -rq --cached --ignore-unmatch .`, then `git --work-tree=<exported directory> -c core.excludesFile=/dev/null add -A --force`, so no ignore rule leaves a checked file out and no local file gets in. Commit it as one commit whose only parent is the public `main` head, with the public identity as author and committer (`git -c user.name=… -c user.email=… commit`); the first sync is a root commit. The message summarizes the changes since the previous sync, read from the difference between the two trees, and names no private pull request, issue, or commit.
2. Check the commit as the tree was checked. Write `git archive HEAD` of the commit into a new directory and check with `diff -r` that it equals the exported directory. Write `git log -1 --format='%an%n%ae%n%cn%n%ce%n%B'` to a file in an empty directory and run `OSS_EXPORT_DENYLIST=<file> sh scripts/check-public-tree.sh <that directory> <sha>` and `sh scripts/scan-secrets.sh <that directory>` from the private repository. Check that `git log` of that clone shows only public sync commits and that `git remote -v` names only the public repository.
3. Show the maintainer `git show --stat HEAD`, the message, and the identity. Push only after the maintainer's explicit go for this sync: pushing to the public repository is an external action, and GitHub sees an agent pushing with the maintainer's credentials as the maintainer, so the go is the only guard. Never change the public repository's rulesets or settings, never force-push the public `main`, and never merge a pull request there: a contribution is applied in this repository and arrives with a sync.

## Release

A release is a tag `vX.Y.Z` on a sync commit of the public repository; `.github/workflows/release-image.yml` then publishes the image to `ghcr.io/atsushii/customer.lite` ([ADR 0079](../../../docs/decisions/0079-the-container-target-on-node-and-postgres.md), amendment of 2026-12-12). It runs only in the public repository: a tag in this private one publishes nothing. Tagging is the maintainer's go, an external action.

1. Before the first release, check that the sync being tagged does not say that no image is published, in `README.md`, `docker-compose.yml`'s header, and `docs/self-hosting-docker.md` (the note at the top, "Published images", and "What is not supported yet"). Change any such sentence in the private repository, in the present tense, and sync.
2. In the clone of the public repository, tag a sync commit on `main` with an annotated tag, `git tag -a vX.Y.Z -m vX.Y.Z <sha>`, and push only that tag, after the maintainer's explicit go for that tag. Push one release tag at a time and wait for its run: GitHub keeps one waiting run of the workflow, so a third tag pushed meanwhile cancels the waiting one.
3. Watch the run: it checks the tag (a release `vX.Y.Z` on `main`), runs CI's checks on the commit, builds and pushes the image by digest with no tag and starts it on both platforms (`publish`), then signs the digest and tags it (`tag`). Until `tag` succeeds, no tag names the image.
   - A failure in the code (a check, the build, or the start check): fix it with a new sync and a new patch version, never by moving the release tag. An untagged digest may be left in the package; it is harmless, and you may delete it.
   - A passing failure (the registry, the network, Sigstore): re-run the failed jobs. A re-run of `tag` signs and tags the same digest.
4. At the first release, the package is new: in its settings on GitHub, check that it is linked to `atsushii/customer.lite` and make it public, so anyone can pull it without signing in.
5. Check the result: `docker pull ghcr.io/atsushii/customer.lite:X.Y.Z` signed out, `docker buildx imagetools inspect` lists `linux/amd64` and `linux/arm64`, the `linux/arm64` image runs (`docker run --rm --platform linux/arm64 ghcr.io/atsushii/customer.lite:X.Y.Z start-check` refuses to start, naming the commands), and `cosign verify` as in `docs/self-hosting-docker.md` passes.
