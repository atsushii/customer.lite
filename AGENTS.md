# AGENTS.md

Instructions for coding agents (Codex, Claude Code, and others) working in this repository. Humans should read [CONTRIBUTING.md](CONTRIBUTING.md), which follows the same rules.

If a file named `AGENTS.cloud.md` exists next to this file, read it too and follow it. It holds rules for the managed service that are not part of the open-source edition.

## Project

Customer.lite is customer messaging automation for indie developers: customer and event APIs, inbound webhooks, event-driven workflows that send email and outbound webhooks, and MCP so the user's own AI assistant can create and operate them. The managed service runs on Cloudflare; self-hosting runs on Cloudflare or as a Docker image with Postgres ([ADR 0008](docs/decisions/0008-architecture-style-and-composition-roots.md)).

Status: walking skeleton. The first validation milestone runs on the Cloudflare target ([ADR 0030](docs/decisions/0030-walking-skeleton-implementation.md)); most features are not built yet.

## Commands

- `pnpm install`, then `pnpm check`: formatting, lint (including the determinism ban in core), `tsc -b` with project references, dependency-cruiser, and every test (workerd tests through `@cloudflare/vitest-plugin`).
- Single steps: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm depcruise`, `pnpm test`, `pnpm test:contracts`.
- `pnpm test:postgres` runs the tests that need a real Postgres against `TEST_DATABASE_URL`, and fails without it; `docker-compose.test.yml` starts one locally.
- `pnpm docs:generate` regenerates `docs/api/reference.md`, `docs/llms.txt`, and the typed client in `surfaces/api-client/src/generated/` from the action registry; `pnpm test` fails while they are stale.
- `pnpm check:oss` builds and tests a copy of the repository without the private paths `.gitattributes` marks `export-ignore` (`cloud/`, `AGENTS.cloud.md`, `docs/cloud/`, and the private deployment workflow).
- `OSS_EXPORT_DENYLIST=<file> pnpm oss:export <dir> [<commit>]` writes the tree the public repository receives from a commit and checks it for private paths, operator values, and secrets, then runs `pnpm check` in it (the `prepare-oss-sync` skill).

## Where to look

- [docs/architecture.md](docs/architecture.md): deployment targets, code layout and dependency rules, ports, tenant model, data placement, workflow execution, sending, ingestion, email delivery, auth, and cloud vs self-hosted. Sections are marked Decided, Proposed, or Open.
- [docs/decisions/](docs/decisions/): ADRs. Decided items are not reopened without a new ADR. Start with [0008](docs/decisions/0008-architecture-style-and-composition-roots.md) (architecture), [0011](docs/decisions/0011-run-scheduling-and-delivery.md) (send state machine), [0012](docs/decisions/0012-unknown-outcomes-and-metering.md) (unknown outcomes and metering), and [0018](docs/decisions/0018-module-boundaries-and-enforcement.md) (module boundaries).
- `.agents/skills/` (`.claude/skills` is a symlink to it): step-by-step procedures for recurring changes. Use the matching skill when a task fits one.

## Rules for every change

- **Core invariants** ([ADR 0007](docs/decisions/0007-core-invariants.md)): tenant isolation, idempotency, no unconditional resend after an unknown send outcome, versioned workflow definitions, pre-send unsubscribe and suppression recheck, and no secrets in logs or API/MCP responses. Logs also carry no personal data, and server code logs only through `logError` or `logWarning` ([ADR 0032](docs/decisions/0032-no-personal-data-or-secrets-in-logs.md)). Scope every lookup by project; the only exception is documented in [Tenant model](docs/architecture.md#tenant-model).
- **Test first.** Start every behaviour change with a failing test. Every invariant needs a test that would catch its violation ([ADR 0006](docs/decisions/0006-engineering-conventions.md)).
- **First code.** The first code pull requests build the [first validation milestone](docs/architecture.md#first-validation-milestone) as a walking skeleton, with its four checks as executable tests, before other features.
- **License headers** ([ADR 0027](docs/decisions/0027-license-and-contributions.md)). Every public source file starts with an `SPDX-License-Identifier: AGPL-3.0-only` comment, after a shebang or doctype if it has one; a generated snapshot of a third-party list names that list's license instead. `pnpm lint` checks it, and generators write it.
- **Secrets in the repository.** Never put secrets or operator-specific values (account IDs, domains, emails) in code, tests, fixtures, docs, or history. Configuration comes from environment variables and platform secrets ([ADR 0002](docs/decisions/0002-repository-model.md)).
- **API parity** ([ADR 0005](docs/decisions/0005-api-and-mcp-parity.md)). Every action exists in REST, MCP, OpenAPI, and the docs with the same inputs, validation, and errors.
- **Module boundaries** ([ADR 0018](docs/decisions/0018-module-boundaries-and-enforcement.md)). Core uses ports, never platform APIs; adapters implement ports; only `apps/workers`, `apps/node`, and `apps/dashboard` wire them. Use the `check-dependencies` skill when adding a package, import, port, or adapter.
- **Cloud boundary** ([ADR 0002](docs/decisions/0002-repository-model.md)). Cloud-only behaviour is selected by `CUSTOMER_LITE_CLOUD` and plugs in through extension points with no-op defaults. Public code never imports `cloud/`; the cloud composition root lives in `cloud/`.
- **Decisions.** Do not silently change a Decided item. Propose a new ADR instead. Record new significant decisions as ADRs.

## Git and pull requests

- One logical change per pull request. Keep refactors separate from behaviour changes.
- Short-lived branches from `main`, named `<type>/<short-description>`. Work on parallel tasks in separate worktrees and branches.
- Conventional Commits for commit messages and pull request titles. Pull requests are squash-merged, so the title becomes the commit on `main`.
- Every commit builds and passes tests once code exists.
- Releases use SemVer tags.
- Do not merge, push to `main`, or force-push without explicit approval from a maintainer.
- Use the `create-pull-request` skill to open pull requests.
