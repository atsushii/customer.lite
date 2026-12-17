# Contributing

This guide covers building and testing Customer.lite, running it locally, and how changes are made. What the product does today is in the [README](README.md).

External pull requests are not accepted yet; see [Pull requests](#pull-requests).

## Build and test

You need Node 24 or later and pnpm (the version is pinned in `package.json`).

```sh
pnpm install
pnpm check       # format, lint, typecheck, dependency rules, all tests
pnpm check:oss   # the same, on the tree the public repository receives
```

To run the API locally on the Cloudflare target with the fake email provider:

```sh
cd apps/workers
echo "FAKE_EMAIL_WEBHOOK_SECRET=local-development-only" > .dev.vars
pnpm dev:setup   # local D1 migrations, a development project, and its sender replica
pnpm dev         # builds the dashboard, then wrangler dev
```

The development project's API key is `cl_sk_local_development_only_0001` (`dev/seed.sql`). To check that the API answers:

```sh
curl -X PUT http://localhost:8787/api/customers/user_123 \
  -H "Authorization: Bearer cl_sk_local_development_only_0001" \
  -H "content-type: application/json" \
  -d '{"email": "ada@example.test", "attributes": {"plan": "trial"}}'
```

`pnpm dev` serves the dashboard at <http://localhost:8787/> from its build, with the production security headers, and signs in for real through `/api/auth/*` on the same origin ([ADR 0040](docs/decisions/0040-sign-in-and-sessions-with-better-auth.md)). To work on the dashboard's screens alone with hot reload, run `pnpm --filter @customer-lite/app-dashboard dev` instead: a `vite` development server does not reach the API and signs in with a fake (any address, code `123456`). `apps/dashboard/src/auth/index.ts` makes that choice: the fake under `vite` development, the real sign-in in a build.

To sign in to the dashboard served by `pnpm dev` (settings in [Setting up sign-in](docs/operations/sign-in-setup.md)):

1. Add to `.dev.vars` `BETTER_AUTH_SECRET` (any 32 or more random characters), `ALLOWED_EMAILS` (your address; leave `ADMIN_EMAILS` unset, which local development's `SEND_APPROVAL_DELIVERY=response` refuses), and `BOOTSTRAP_TOKEN` (`cl_boot_` followed by 32 to 128 letters, digits, `_` or `-`), then restart `pnpm dev`.
2. Sign-in codes go through the `SYSTEM_MAIL` binding, which `wrangler dev` does not configure: a code request answers success, mails nothing, and logs `sign-in code mail rejected (SYSTEM_MAIL_not_configured)`. So create the first user with the bootstrap route instead. Open <http://localhost:8787/> and, in the browser's developer console on that page, run `fetch("/api/auth/bootstrap", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "<token>", email: "<your address>" }) })`. A 200 sets the session cookie; reload the page and you are signed in.
3. The session lasts 7 days and is extended while the dashboard is open. The bootstrap route answers 404 once any user exists, so to start over, stop `pnpm dev`, delete `.wrangler/state`, and run `pnpm dev:setup` again.

The session cookie is `__Host-cl_session`, which is `Secure`; see [Setting up sign-in](docs/operations/sign-in-setup.md) for which browsers accept it on `http://localhost`.

The development workspace may send from `example.test`, a reserved domain, and the fake provider mails nothing. `pnpm dev:setup` needs `curl`: it starts `wrangler dev` briefly to write the project store's sender replica ([ADR 0035](docs/decisions/0035-sender-replication-and-operator-endpoints.md)). Run it again after adding a project to `dev/seed.sql`, and not while `pnpm dev` is running: both use `.wrangler/state`.

Activating a sending workflow works as [Sending](docs/concepts/sending.md) describes. To try send approval locally, turn it on for the development workspace (stop `pnpm dev` first, as both use `.wrangler/state`):

```sh
npx wrangler d1 execute control --local --command "UPDATE workspaces SET send_approval_required = 1 WHERE id = 'wsp_local'"
```

The confirmed activation then returns the approval link (`approvalLink`, from `SEND_APPROVAL_DELIVERY=response`) instead of mailing it; open it in the browser to approve or decline.

## Before you change something

- Read [docs/architecture.md](docs/architecture.md). Sections are marked Decided, Proposed, or Open.
- Decided items are recorded in [docs/decisions/](docs/decisions/). To change one, propose a new ADR.
- Coding agents follow [AGENTS.md](AGENTS.md); the rules there apply to human contributors too.
- Each doc in `docs/`, except the ADRs in `docs/decisions/` and the spikes in `docs/spikes/`, opens with front matter holding one key, `description: "..."` on one line in double quotes: a 70 to 160 character summary of what the page says, unique to it, which a docs site shows as the page's meta description. `docs/api/reference.md` gets its description from its generator.
- Changes are test-first: every behaviour change starts with a failing test, and every core invariant has a test that would catch its violation ([ADR 0006](docs/decisions/0006-engineering-conventions.md), [ADR 0007](docs/decisions/0007-core-invariants.md)).

## Pull requests

External pull requests are not accepted yet ([ADR 0027](docs/decisions/0027-license-and-contributions.md)). Before they are, contributors will need to sign a contributor license agreement, covering successors and assigns. Until then, open an issue for a bug or a feature request. Nothing reaches the public repository's `main` without the maintainer's approval, and that `main` is never force-pushed ([ADR 0078](docs/decisions/0078-sync-the-public-repository-by-snapshot-export.md), amendment of 2026-12-17). Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

Maintainers follow the Git and pull request rules in [AGENTS.md](AGENTS.md#git-and-pull-requests) and [ADR 0006](docs/decisions/0006-engineering-conventions.md), and open pull requests with the [`create-pull-request`](.agents/skills/create-pull-request/SKILL.md) skill, which covers the pull request template, the local checks to run before each push, and when CI runs.

## Security and secrets

Never report a vulnerability in public, in an issue, a discussion, or a pull request; follow [SECURITY.md](SECURITY.md) instead.

Changes follow the secret and logging rules in [AGENTS.md](AGENTS.md#rules-for-every-change): no secrets or deployment-specific values in the repository, and no personal data or secrets in logs ([ADR 0032](docs/decisions/0032-no-personal-data-or-secrets-in-logs.md)).

## License

Customer.lite is licensed under AGPL-3.0-only ([ADR 0027](docs/decisions/0027-license-and-contributions.md)): see [LICENSE](LICENSE) and [NOTICE](NOTICE), which also holds the license's additional terms. [TRADEMARKS.md](TRADEMARKS.md) says how the name may be used. NOTICE's copyright line names Customer.lite; `pnpm lint` checks it. Public source files carry an SPDX license header near the top, which `pnpm lint` checks (`scripts/check-license-headers.mjs`).

## Agent instructions and skills

`AGENTS.md` is the single source of truth for coding agents. Codex reads it directly; Claude Code reads it through the `@AGENTS.md` import in `CLAUDE.md`, which also imports `AGENTS.cloud.md` when that file exists. Skills live once in `.agents/skills/`, and `.claude/skills` is a symlink to that directory. The managed-service repository adds private instruction files that are never part of the public repository.

```mermaid
flowchart LR
  subgraph Public["Public (synced to the open-source repository)"]
    README[README.md] --> ARCH[docs/architecture.md]
    README --> CONTRIB[CONTRIBUTING.md]
    ARCH --> ADR[docs/decisions/]
    AGENTS[AGENTS.md] --> ARCH
    AGENTS --> ADR
    AGENTS --> SK[.agents/skills/]
    CLAUDE[CLAUDE.md] -- "@AGENTS.md import" --> AGENTS
    CSK[.claude/skills] -- symlink --> SK
    TPL[.github/pull_request_template.md]
    SK -- create-pull-request --> TPL
  end
  subgraph Private["Private repository only"]
    CLOUD[AGENTS.cloud.md]
    CLOUDDIR[cloud/AGENTS.md]
    CDOCS[docs/cloud/]
  end
  AGENTS -. "read if it exists" .-> CLOUD
  CLAUDE -. "@AGENTS.cloud.md import, skipped if absent" .-> CLOUD
  CLOUD --> CLOUDDIR
  CLOUD --> CDOCS
  Codex((Codex)) --> AGENTS
  Codex --> SK
  CC((Claude Code)) --> CLAUDE
  CC --> CSK
```
