---
name: create-pull-request
description: Prepare and open a pull request that follows this repository's conventions (single purpose, Conventional Commits title, description with verification evidence). Use whenever you are about to push a branch and open or update a pull request.
---

# Create a pull request

Pull requests are squash-merged into `main`, so the pull request title becomes the commit on `main` ([ADR 0006](../../../docs/decisions/0006-engineering-conventions.md)).

## 1. Scope

- One logical change. If the diff mixes a refactor with a behaviour change, or two unrelated changes, split it into separate branches and pull requests.
- Aim for a size a reviewer can read in one sitting. Split large changes into a sequence of pull requests that each build and pass tests.

## 2. Branch

- Branch from an up-to-date `origin/main`, in its own worktree when other tasks run in parallel.
- Name it `<type>/<short-kebab-description>`, using the Conventional Commits type, for example `feat/inbound-source-mapping` or `docs/architecture-outbound-webhooks`.
- Keep it short-lived: open the pull request as soon as the change is coherent.

## 3. Commits and title

- Format: `<type>(<optional scope>)!: <imperative summary>`. Types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`.
- Mark breaking changes with `!` and a `BREAKING CHANGE:` footer in the description.
- The pull request title must follow the same format; it becomes the squash commit.
- Every commit builds and passes tests.

## 4. Verify before pushing

- Before every push, run `pnpm check` and `pnpm check:oss` and record the commands and results. When the change touches Postgres code (`adapters/postgres`, and later `apps/node`), also run `pnpm test:postgres` (CI's `node` job). CI does not run `oss-build` on pull requests and skips draft pull requests, so these local runs are the check.
- Run `check-tenant-safety` when the change touches data, APIs, jobs, sending, webhooks, or logging.
- Run `add-api-action`'s parity checklist when an API action changed.
- Run `check-dependencies` when the change adds or moves packages, imports, ports, or adapters.
- Confirm no secrets or operator-specific values are in the diff.
- Review the full diff yourself, or have an independent reviewer do it, and remove unrelated changes.

## 5. Description

Fill in every section of `.github/pull_request_template.md`, which is the single source of the description structure. Verification must list the commands run and their results. `gh pr create` does not apply the template when `--body` is given, so build the body from that file.

Add any attribution lines your tool or maintainer requires at the end.

## 6. Open

- Push the branch and open the pull request against `main` with `gh pr create --draft`. A draft runs no CI, so review fixes cost no Actions minutes.
- Mark it ready with `gh pr ready` only when reviews are done and merge approval is about to be requested (in agent work, when the orchestrator says so). That runs CI; a newer push, or converting the pull request back to a draft, cancels the run in progress.
- To run CI on a draft, add the `ci` label; pushes keep running CI while the label stays. Pull requests that change only the guides named in `.github/workflows/ci.yml` (such as `README.md` and `AGENTS.md`) run no CI.
- Do not merge, push to `main`, or force-push shared branches without explicit maintainer approval.
