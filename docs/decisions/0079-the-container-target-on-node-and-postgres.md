# 0079. The container target: one Node image on Postgres, wired by the same composition code as the Worker

- Status: Accepted (decided by the maintainer on 2026-12-08: all ten items in [For the maintainer](#for-the-maintainer), as recommended). Amended in the amendments at the end of this ADR: on 2026-12-10, [the wake's sequences as built](#amendment-2026-12-10-the-wakes-sequences-as-built) and [the project's workspace, the idle timeout, and a wake's sessions](#amendment-2026-12-10-the-projects-workspace-the-idle-timeout-and-a-wakes-sessions); on 2026-12-11, [a pause between tries, and a busy store's answer](#amendment-2026-12-11-a-pause-between-tries-and-a-busy-stores-answer), [a busy store after a write of the same call](#amendment-2026-12-11-a-busy-store-after-a-write-of-the-same-call), [the start refusals as built](#amendment-2026-12-11-the-start-refusals-as-built), [Better Auth's statements on Postgres](#amendment-2026-12-11-better-auths-statements-on-postgres), [the no-workspace mail is a cloud-mode store](#amendment-2026-12-11-the-no-workspace-mail-is-a-cloud-mode-store), and [the image and compose as built](#amendment-2026-12-11-the-image-and-compose-as-built); on 2026-12-12, [publishing the image](#amendment-2026-12-12-publishing-the-image); on 2026-12-13, [who can forge the client's address](#amendment-2026-12-13-who-can-forge-the-clients-address), [start refuses a superuser as the migration role](#amendment-2026-12-13-start-refuses-a-superuser-as-the-migration-role), [the header only from trusted proxies](#amendment-2026-12-13-the-header-only-from-trusted-proxies), [every role check asks of the login, and refuses the server-file roles](#amendment-2026-12-13-every-role-check-asks-of-the-login-and-refuses-the-server-file-roles), and [how much of the internet `TRUSTED_PROXIES` may trust](#amendment-2026-12-13-how-much-of-the-internet-trusted_proxies-may-trust); and on 2026-12-16, [the owner may hold `pg_create_subscription`](#amendment-2026-12-16-the-owner-may-hold-pg_create_subscription) and [NAT64 prefixes `TRUSTED_PROXIES` recognises](#amendment-2026-12-16-nat64-prefixes-trusted_proxies-recognises)
- Date: 2026-12-08

## Context

[ADR 0008](0008-architecture-style-and-composition-roots.md) requires a container self-hosting target, the `apps/node` Docker image on Postgres, before the open-source release; [ADR 0009](0009-ports-and-contract-tests.md), [ADR 0015](0015-mvp-scope.md), [ADR 0022](0022-toolchain-layout-and-docker.md), and [ADR 0040](0040-sign-in-and-sessions-with-better-auth.md) say what it must do. The maintainer decided on 2026-12-08 to build it before the first public release. Neither `apps/node` nor `adapters/postgres` exists.

These accepted decisions stand, and this ADR builds on them:

- One image with the entrypoints `api`, `tracker`, `delivery`, `scheduler`, and `all` ([ADR 0008](0008-architecture-style-and-composition-roots.md)).
- `ProjectExecutor` takes `pg_advisory_xact_lock` per project, with row-level security under `SET LOCAL app.project_id`. Wakes are rows polled with `FOR UPDATE SKIP LOCKED`, and a Postgres jobs table is the default delivery queue. The control plane is a `control` schema. `OutboundHttp` is undici with a resolver-pinned address check ([ADR 0009](0009-ports-and-contract-tests.md)).
- The project store owns every retry, and an expired lease becomes `unknown`, never a resend ([ADR 0011](0011-run-scheduling-and-delivery.md), [ADR 0012](0012-unknown-outcomes-and-metering.md)).
- Repositories are shared through Kysely, and migrations are per dialect ([ADR 0010](0010-project-data-store.md)).
- Self-hosted installations have no send budget and no plan limits ([ADR 0003](0003-managed-first.md), [ADR 0013](0013-workspace-budget-and-plan-limits.md)).
- `SystemMailer` on containers is the self-hoster's SMTP or SES ([ADR 0029](0029-system-mail-sender.md)).
- CI's `node` job builds the image, boots `all` against Postgres, and runs a smoke scenario ([ADR 0022](0022-toolchain-layout-and-docker.md)).

An inventory of the code on 2026-12-08 found what those ADRs did not foresee:

- **The Worker's wiring is most of the application.** `apps/workers/src` holds about 3,200 lines:
  - settings parsing (`config.ts`, 802 lines, typed on `WorkerEnv`);
  - host and path routing and the sign-in wiring;
  - the queue consumers with their ack and retry decisions, and the scheduled tasks;
  - the dashboard's page, with `<meta>` settings injected by `HTMLRewriter`.

  Only the bindings, `HTMLRewriter`, the Cache API, and the Durable Object classes are Cloudflare's. `cloud/` wraps the factories `apps/workers` exports.
- **The control plane is hand-written D1 SQL:**
  - about 3,200 lines and 150 statements in the stores a self-hosted installation uses, over 34 D1 migrations written since 2026-11-09;
  - every store but `ControlStore` and `WorkspacePurgeStore` has a contract suite, run on D1;
  - Better Auth's tables are reached through Kysely, with some raw SQL in the auth adapter (bootstrap, rate limits, OAuth tokens), and its bootstrap refuses any dialect but SQLite.
- **The project store's shared code (`adapters/sql`) is SQLite-only in a few places:**
  - `INDEXED BY` hints;
  - `LIKE` relied on to ignore ASCII case;
  - two triggers and a `randomblob` column default in its migrations;
  - `sqlite_master` lookups, and four tables keyed by `seq INTEGER PRIMARY KEY AUTOINCREMENT`;
  - the store-migration contract, which asserts SQLite query plans and opens stores at old SQLite versions.

  Its queries already filter by `project_id`.
- **Single-writer assumptions.** Several conditional statements rely on D1 running one statement at a time: the bootstrap insert, the last-admin rule, the workspace cap, the invitation limits, and claims and leases. The Durable Object's wake (read the next wake, run the due work, delete the due wakes) relies on nothing else running in the object meanwhile.
- **Nothing exists yet for Node:**
  - `SystemMailer` has no SMTP adapter.
  - `OutboundHttp` has no resolver-pinned adapter, and Better Auth's CIMD fetch checks only the URL.
  - The tracker and the auth rate limits read the client address from Cloudflare's request properties.
  - `EngagementDedupe` uses the Cache API.

## Decision

### Composition shared by both roots

1. **A new package, `composition/` (`@customer-lite/composition`), is the platform-neutral half of both composition roots.**
   - **It owns:**
     - the settings parser, over a plain record of strings;
     - the `fetch` handler: hosts, the `/api/auth/*` mount, REST, MCP, the operator app, the dashboard's routing, and the `/provider-events/:provider` 503 for a wireable but unselected provider;
     - the tracker's handler (`createTracker` with its settings);
     - the queue-message consumers;
     - the scheduled tasks, the provisioning runners' backstop among them;
     - the provisioning runner's platform-neutral wiring (provider, DNS check, and settings), which the Durable Object on Cloudflare and the scheduler on Node host;
     - the dashboard page's settings.
   - **It does not own** platform bindings, executors, queues, stores, timers, or processes, nor the building of platform adapters (the Cloudflare system mailer, the Durable Object namespaces): it parses settings, and the root builds adapters from them and hands them over as a ports record.
   - **Imports.** It may import `core`, `surfaces/http`, `surfaces/mcp`, and the adapters that run on both targets (`webcrypto`, `email-fake`, `email-ses`, `dns`, `auth-better-auth`). It imports no `cloudflare:*` and no `node:*`.
   - **Queue messages.** Consumers see a `QueueMessage` with `body`, `attempts` (counted from 1), `ack()`, and `retry({ delaySeconds? })`, which falls back to the queue's retry delay. They keep the Queues rules: a message neither acked nor retried is acked when the handler returns, and a handler that throws retries the whole batch.
   - **Cloud extensions** enter as resolved values with no-op defaults: alerts, abuse screening, Terms, credit and subscription sales, an optional send budget, and the cloud-mode control stores. `cloud/` keeps wrapping `apps/workers` ([ADR 0008](0008-architecture-style-and-composition-roots.md)). `apps/workers` turns its Cloudflare-typed options into those values and keeps re-exporting what `cloud/` imports from it.
2. **The roots import the shared code, not the surfaces.**
   - `apps/workers` and `apps/node` may import `core`, `composition`, and their platform adapters; and `adapters/sql` and `adapters/webcrypto`, which the platform adapters build on and the roots configure (the store's dialect, the key ring):
     - `apps/workers`: `adapters/cloudflare`;
     - `apps/node`: `adapters/postgres`, `adapters/node-http`, `adapters/smtp`.
   - They may not import `surfaces/*` or the other target-neutral adapters (`email-fake`, `email-ses`, `dns`, `auth-better-auth`), so neither root can wire a route, a consumer, or a provider of its own.
   - dependency-cruiser enforces the rule, tightened by each refactor that empties `apps/workers` of what moves.
3. **Dashboard settings go into the page by a string transform** of `index.html` in `composition`, computed once per settings value, in place of `HTMLRewriter`. Both roots serve the same bytes.

### Packages and rules

4. **New packages.**

   | Package | Imports | `node:*` |
   | --- | --- | --- |
   | `adapters/postgres` | as [ADR 0018](0018-module-boundaries-and-enforcement.md) states | allowed |
   | `adapters/node-http` | `core` only | allowed |
   | `adapters/smtp` | `core` only | allowed |
   | `apps/node` | decision 2 | allowed |
   | `composition` | decision 1 | not allowed |
   | `testing/acceptance` | `core` and `surfaces/api-client` (tests only) | not allowed |

   - `adapters/node-http` settles ADR 0018's open placement of the Node `OutboundHttp`: a package of its own, because it is security-critical and runs its own contract suite.
   - `adapters/aws` is not created: SQS is optional in ADR 0008, and no code uses a blob store, so S3 waits for the first one (an amendment of ADR 0008 and ADR 0018, in [Amendments to accepted ADRs](#amendments-to-accepted-adrs)).
   - Shared control-plane statements, if X1 (decision 14) succeeds, live in `adapters/sql` beside the project store's.

### Data in Postgres

5. **One database, three schemas.**

   | Schema | Holds | Row-level security |
   | --- | --- | --- |
   | `project` | every project-store table | yes (decision 7) |
   | `control` | the control plane, Better Auth's tables included | no |
   | `runtime` | what only the container target has: `project_wakeups`, `project_tombstones`, `jobs`, `dead_jobs`, the schema versions, and the provisioning runners' pacing; IDs and times only | no |

   - **`project` tables** are the SQLite store's tables. Each has `project_id` leading its primary key and every index, except the four `seq`-keyed tables.
   - **The `seq`-keyed tables** (`step_logs`, `usage_ledger`, `outbox`, `webhook_outbox`) keep a `seq` from one identity column with the primary key `(project_id, seq)`. Within a project, `seq` still orders rows by commit, because the project's lock serializes its writers. Across projects it orders nothing, and no query asks it to.
   - **`control` tables** are D1's, without the tables only cloud mode uses. Those are listed in the parity test (decision 9) as a reviewed exclusion, not created.
   - **`runtime` tables** are outside the parity test.
6. **Column types.**
   - **Project and control tables** mirror SQLite's storage, so `createProjectTx` and the stores' values stay as they are on D1: `TEXT`, `BIGINT` for integers and millisecond times, `DOUBLE PRECISION`, `SMALLINT` 0 or 1 for booleans, and JSON as `TEXT`.
   - **Better Auth's tables** use the types its Kysely adapter writes for `postgres` (`boolean`, `timestamptz`), because Better Auth owns them. The parity test holds a declared mapping for those columns.
   - `pg` parses `int8` as a number; every stored integer is below 2^53.
   - The database uses the `C` collation, so text orders and compares as in SQLite. `apps/node` refuses another collation at start.
7. **Tenant isolation is enforced twice.**
   - Repositories filter by `project_id`, as today.
   - Every `project` table has `project_id NOT NULL`, row-level security with `FORCE`, and one `FOR ALL` policy with both `USING` and `WITH CHECK` on `project_id = current_setting('app.project_id', true)`, so a write can no more land in another project than a read can see one.
   - The transaction that holds the project's lock sets the value with `SELECT set_config('app.project_id', $1, true)`, a bound parameter. Never `SET` built from a string: some project IDs come from URL paths. A lint rule refuses `SET app.` and `set_config(…, false)` in `adapters/postgres` and `adapters/sql`.
   - No code runs `TRUNCATE` on a `project` table, since row-level security does not filter it.
   - The parity test, and a check at `api` start, assert row-level security, `FORCE`, and that policy on every `project` table, so a later migration cannot add a table without them.
   - **Roles.** `apps/node` refuses to start when its role is a superuser, has `BYPASSRLS`, or owns the `project` tables, since an owner can turn row-level security off. The error names the problem, never the URL. (Amended 2026-12-13 by [every role check asks of the login](#amendment-2026-12-13-every-role-check-asks-of-the-login-and-refuses-the-server-file-roles): asked of the login and every role it is a member of, and the server-file roles refused too.)
     - Migrations run as a separate owner role given by `MIGRATION_DATABASE_URL`, over a direct connection. The app role gets only data grants. Start refuses a superuser there (amended 2026-12-13 by [start refuses a superuser as the migration role](#amendment-2026-12-13-start-refuses-a-superuser-as-the-migration-role); and again that day by [every role check asks of the login](#amendment-2026-12-13-every-role-check-asks-of-the-login-and-refuses-the-server-file-roles): each role check asks of the login, and refuses the server-file roles).
     - Compose creates both roles with an init script, because the `postgres` image's own user is a superuser.
   - `control` and `runtime` are read across projects by design: the exceptions of [Tenant model](../architecture.md#tenant-model), and the scheduler's and queues' IDs.
   - The isolation fixture runs on one shared database. This closes the follow-up "a contract run on one shared node-sqlite database for several projects, to exercise the `project_id` filters" for Postgres.
8. **The project store's shared code gets a dialect seam, limited to known differences.** `createProjectTx` takes a small dialect value:
   - the index hint (`INDEXED BY` on SQLite, none on Postgres);
   - a case-insensitive `LIKE` (`LIKE` on SQLite, `ILIKE` on Postgres);
   - the table check that replaces `sqlite_master`.

   A further difference joins the seam only in the pull request whose Postgres test fails on it. The store-migration contract (`describeStoreMigrations`) stays SQLite's: every case opens a store at an old SQLite version and reads SQLite plans, and its plan reader stays in test harnesses, never in `createProjectTx`. On Postgres, the parity test and the runner's tests cover the baseline, and each later Postgres migration brings its own data test. The two triggers are written as Postgres triggers in the baseline, and the parity test compares them by name and table.
9. **Migrations.**
   - **Where they live.** Postgres migrations of the `project` schema live in `adapters/sql`, beside the SQLite ones, as [ADR 0018](0018-module-boundaries-and-enforcement.md) places them. The `control` and `runtime` migrations live in `adapters/postgres`.
   - **Baselines.** Each schema starts from a baseline:
     - `project` from the SQLite store at its version when the baseline lands;
     - `control` from D1's schema at its version then.

     Later migrations are forward-only and numbered per schema in `runtime`'s schema versions.
   - **The runner** is our own, about the size of `migrateSqlite`, with no new dependency.
     - `api` and `all` apply pending migrations at start, under a session advisory lock, as the owner role of `MIGRATION_DATABASE_URL` and over a direct connection, never through a pooler. Without that variable they apply none, and wait as the other services do. `apps/node migrate` applies them alone.
     - `delivery`, `scheduler`, and `tracker` wait at start until the schema is at the version they were built for, and refuse a newer one.
     - A data step runs once per project, each under its own `SET LOCAL`.
     - Upgrades stop the old release before the new one starts, as compose does; a rolling upgrade across releases is not supported in the first container release, and the self-hosting guide says so.
   - **A schema-parity test** in `pnpm check` compares the SQLite store with `project`, and D1's control schema with `control`. It compares:
     - tables and columns, by type class and nullability;
     - defaults;
     - primary keys (with the `seq` rule of decision 5);
     - unique and partial indexes;
     - triggers.

     A migration that lands on one side only fails it. From then on, every project-store or control-plane schema change carries its Postgres migration in the same pull request.

### Execution

10. **Executor.** `adapters/postgres`'s `ProjectExecutor` runs each command in one `READ COMMITTED` transaction:
    - it takes the project's `pg_advisory_xact_lock`, runs `SET LOCAL app.project_id`, and reads the tombstone (decision 12);
    - then it runs `createProjectTx`;
    - it writes `runtime.project_wakeups.next_at` only when `nextWakeAt` changed, as the Durable Object compares before it arms its alarm (null while the workspace is closed);
    - after commit, it drains the outbox in process, as the Durable Object does.

    Every access to a project's rows, the drains and the wake's steps included, goes through such a transaction, so row-level security always has its project: nothing reads `project` without `app.project_id` set.

    A crash between commit and drain leaves the wake at the current time that every outbox write registers, so the scheduler drains it (amended 2026-12-10 by [the wake's sequences as built](#amendment-2026-12-10-the-wakes-sequences-as-built): a write while a wake is due relies on that wake's settle). `lock_timeout` and `statement_timeout` are constants of the adapter, so a stuck command cannot hold a project's lock indefinitely.
11. **A wake keeps every wake registered while it runs.** On a Durable Object, nothing runs between a wake's steps (read the next wake, run the due work, delete the due wakes). On Postgres an API command can commit between them, so the wake protocol in `adapters/sql` changes for every target:
    - Each `wakeups` row carries a write sequence, raised whenever the row is written, a coalesced re-registration included.
    - A wake reads the sequences of the due rows when it starts. At its end it deletes only those rows at those sequences, in one transaction that holds the project's lock.
    - A wake registered or re-registered meanwhile has a newer sequence and survives, so its work runs at the next wake.

    The Durable Object and node-sqlite run the same protocol, and the `ProjectExecutor` contract gains the case. No lock is held across a wake, and every step is an ordinary command transaction.

    The scheduler polls every second:
    1. **Claim.** It claims due `project_wakeups` rows with `FOR UPDATE SKIP LOCKED` and sets a lease with a token, committing the claim before it runs anything. It never holds a row lock while waiting for a project's lock.
    2. **Run.** It runs the wake through the executor, at most a fixed number of projects at once, below the pool's size, with a timeout on acquiring a connection.
    3. **Release.** It releases the lease conditionally on its token. Releasing never writes `next_at`; only the executor's transaction does, under the lock, from `nextWakeAt` read there.

    The lease outlasts a wake's bounded rounds. If a lease expires while its wake still runs, a second wake of that project may overlap it. That is safe, because each item is a command that re-reads its state under the lock, as a Durable Object's retried alarm is.

    "Due" compares against the injected `Clock`, never the database's `now()`. A wake therefore never fires early by the clock of the process that runs it, and replicas' clocks must be synchronized (NTP), which the self-hosting guide requires.

    Several scheduler replicas are safe. There is no cron sweeper: the table is the index. The services keep no session state across transactions, and every transaction states its own isolation level, so a transaction-mode pooler between the app role and Postgres does not change their meaning; migrations still need the direct connection.
12. **Purge.** Purging takes the project's lock and, in one transaction:
    - deletes the project's rows from every `project` table, with the list read from the schema's catalog;
    - deletes its `project_wakeups` row;
    - writes the tombstone.

    The tombstone is a row of `runtime.project_tombstones`, outside the parity test and the catalog sweep. The executor reads it before running anything, as the Durable Object does.
13. **Queues.** `runtime.jobs` carries `deliveries`, `webhooks`, and `tracking`.
    - **Consuming.** The `delivery` service claims a batch per queue with `FOR UPDATE SKIP LOCKED` at `READ COMMITTED`, under a lease, and hands it to `composition`'s consumers as `QueueMessage`s (decision 1).
    - **Per-queue settings** are those of `apps/workers/wrangler.jsonc`: batch size, maximum retries, retry delay, and a dead-letter queue for `webhooks` and `tracking` (`runtime.dead_jobs`).
    - **Past its retries,** a `deliveries` job is dropped, as on Cloudflare, where the store's `queued` deadline re-enqueues it.
    - **An expired lease** makes a job claimable again. Consumers are idempotent, and a send whose store lease expired is `unknown`, never resent.
    - **Bodies** are the Queues payloads: IDs and references, no personal data.
    - SQS is not built.
14. **Control-plane stores.**
    - **Implemented.** `adapters/postgres` implements, in Postgres SQL, each control-plane store a self-hosted installation uses:
      - `ControlStore`, `ApiKeyStore`, `WorkspaceStore`, `InvitationStore`, and `WorkspaceChangeStore`;
      - `SenderSetupStore`, `WorkspacePurgeStore`, `ProvisioningStore`, and `TermsAcceptanceStore`.

      Each runs its D1 store's contract suite. `ControlStore` and `WorkspacePurgeStore` first get suites, run on D1.
    - **Not implemented,** because they are cloud mode's: `BudgetSourceStore`, `CreditGrantStore`, `CreditCheckoutStore`, `OrganizationBillingStore`, and `WorkspaceBudget`.
    - **Shared statements are tested before they are ruled out.** X1 is a trial.
      - **The trial.** It moves `TermsAcceptanceStore` and `ApiKeyStore` to Kysely statements in `adapters/sql`, shared by both targets: one D1 batch on Cloudflare, and one `SERIALIZABLE` transaction on Postgres.
      - **If it succeeds,** it merges. Success means both D1 suites pass unchanged, and the SQL each D1 store sends, recorded by a statement recorder in its tests, is unchanged apart from formatting. The other stores then follow the same way, one pull request each (parallel change).
      - **If it fails,** it does not merge. Each store is written in Postgres SQL, and P4 and P6 take back the two stores.

      The plan records the result.
15. **Control-plane writes run at `SERIALIZABLE`.** Each D1 batch becomes one Postgres transaction at `SERIALIZABLE`. It is tried at most three times when Postgres reports a serialization failure or a deadlock; the third failure is an error (amended 2026-12-11 by [a pause between tries, and a busy store's answer](#amendment-2026-12-11-a-pause-between-tries-and-a-busy-stores-answer): a random pause between tries, and a busy store's 503).
    - The conditional statements that rely on D1's single writer then keep their meaning without a lock each: the bootstrap insert, the last-admin rule, the workspace cap, the invitation limits, claims, and leases.
    - This settles [ADR 0040](0040-sign-in-and-sessions-with-better-auth.md)'s "row lock or `SERIALIZABLE`". The port comment that asks for a workspace row lock is changed to match.
    - The control plane's connections also default to `SERIALIZABLE` (`default_transaction_isolation`), set on each connection and checked at start, so Better Auth's single-statement writes, which it runs outside a transaction, are covered too.
    - The queues' and scheduler's claims use the runtime connections, at `READ COMMITTED`.
16. **Cloud mode is refused.** `apps/node` refuses to start with `CUSTOMER_LITE_CLOUD` set: the managed service runs on Cloudflare only, and the budget, billing, and the minute cron are not built for Postgres.

### Services

17. **Processes.**
    - Every entrypoint is one command of the same image. `all` runs `api`, `tracker`, `delivery`, and `scheduler` in one process.
    - HTTP is `@hono/node-server`: `api` on `PORT` (3000), and `tracker` on `TRACKER_PORT` (3001) for the separate tracking domain ([ADR 0020](0020-click-tracking.md)).
    - `GET /healthz` answers on both ports before any routing and reads the database with a short timeout. Its body is fixed, with no error, version, or detail. It joins the paths the dashboard never serves.
    - On `SIGTERM`, a service stops claiming, lets in-flight work finish for up to 25 seconds, and exits. A send cut off is `unknown` by its lease, as on Cloudflare.
    - The daily cleanup runs in the scheduler once a UTC day. It is idempotent, so a second replica running it changes nothing.
18. **Dashboard.** `api` serves `apps/dashboard/dist`, copied into the image, with the Worker's rule: an API path never falls back to the SPA. It uses the same CSP and page (decision 3).
19. **Client addresses.** On `api` and `tracker`, the client address is the socket's, or the value of `CLIENT_IP_HEADER` when the installation sits behind a proxy it trusts. For a list such as `X-Forwarded-For`, that is the right-most entry, the one the proxy appended (amended 2026-12-13 by [the header only from trusted proxies](#amendment-2026-12-13-the-header-only-from-trusted-proxies): read only on a connection from a proxy `TRUSTED_PROXIES` lists, past the entries those proxies appended).
    - Without the variable, no forwarded header is read, and an incoming one is never passed to Better Auth's limits.
    - The tracker has no network number on Node (`null`), so open classification uses the address lists only, which the self-hosting guide states ([ADR 0046](0046-open-tracking-and-machine-open-classification.md)).
    - `EngagementDedupe` is an in-process map with expiry: best effort per process, with the store the authority, as the port allows.
20. **Outbound HTTP.** `adapters/node-http` is one resolver-pinned undici dispatcher, used for two things:
    - **`OutboundHttp.post`**, which re-checks `readWebhookUrl` before every attempt, follows no redirect, times out after 10 seconds, and reads no body;
    - **a guarded GET** for Better Auth's CIMD fetch, with no redirect and the body capped at its current limit.

    Its `connect.lookup` refuses the connection if any resolved address is one it may not reach, and connects to the address it checked, so a rebinding answer cannot move it. It allows only addresses the IANA IPv4 and IPv6 special-purpose address registries leave globally reachable:
    - Everything else is refused, including `0.0.0.0/8`, `::`, `192.0.0.0/24` (which holds a cloud metadata address), `198.18.0.0/15`, `240.0.0.0/4`, `255.255.255.255`, `100::/64`, `fec0::/10`, and the private, loopback, link-local, unique-local, carrier-grade NAT, and multicast ranges.
    - Every IPv6 form that embeds an IPv4 address is judged by that address or refused: IPv4-mapped, IPv4-compatible (`::/96`), 6to4 (`2002::/16`), Teredo (`2001::/32`), and NAT64 (`64:ff9b::/96`, `64:ff9b:1::/48`).
    - The dispatcher ignores the HTTP proxy environment variables.

    `apps/node` wires it from its first pull request. No unguarded `fetch` serves webhooks or CIMD on Node.
21. **Mail.**
    - **System mail.** `adapters/smtp` is a `SystemMailer` over SMTP (nodemailer).
      - **Configuration.** `SMTP_URL` sets the server and its credentials, and `SYSTEM_MAIL_FROM` the sender.
        - We parse the URL ourselves and refuse query parameters, since nodemailer would read options from them.
        - TLS is required (implicit TLS, or STARTTLS with `requireTLS`), with certificates always verified, except to a loopback host.
        - nodemailer's logging stays off, and no server reply text is logged.
      - **Outcomes.** It makes one attempt:
        - a 2xx reply to the end of `DATA` is `accepted`;
        - a 4xx or 5xx reply at any step, the end of `DATA` included, is `rejected`;
        - a timeout, a reset, or no reply once `DATA` has been sent is `unknown`.
      - It covers SES too, through SES's SMTP interface.
    - **Without system mail,** an installation keeps today's paths: `SEND_APPROVAL_DELIVERY=response`, invitation links to the inviting admin, and `BOOTSTRAP_TOKEN`.
    - **Workspace mail** is `adapters/email-ses` and `adapters/email-fake`, unchanged: SESv2 over `fetch` runs on Node.
22. **Sign-in and MCP OAuth on Postgres.**
    - The auth adapter's raw SQL gets its Postgres form: bootstrap under `SERIALIZABLE`, rate limits, cleanup, OAuth token rotation, revocation, and CIMD resolutions.
    - The adapter's suite then runs on Postgres in Node, which is ADR 0040's Node and Postgres check, MCP OAuth included.
    - Until that row lands, `apps/node` refuses `MCP_OAUTH=true` and `BOOTSTRAP_TOKEN`, and its sign-in routes answer a configuration error.

### Configuration, image, compose, and tests

23. **Configuration.** Settings are environment variables with the Worker's names and meanings, parsed by `composition`.
    - **Node adds only:** `DATABASE_URL`, `MIGRATION_DATABASE_URL`, `PORT`, `TRACKER_PORT`, `CLIENT_IP_HEADER`, and `SMTP_URL` (amended 2026-12-13 by [the header only from trusted proxies](#amendment-2026-12-13-the-header-only-from-trusted-proxies): and `TRUSTED_PROXIES`).
    - **Constants instead of settings:** poll intervals, timeouts, pool size, and the shutdown grace. One becomes configurable when a measurement asks.
    - **Secrets** come from the environment, or from a file named by the same variable with `_FILE` appended (Docker secrets). `.dockerignore` keeps `.env*` out of the build context.
    - **The database connection** requires `sslmode=verify-full` unless the host is local or on the compose network.
    - **Uncaught errors and rejections** on Node go through `logError` and the process exits, so `pg` and SMTP details never reach the console unredacted ([ADR 0032](0032-no-personal-data-or-secrets-in-logs.md)).
    - **Errors:** a missing or malformed value fails with an error naming the variable, never its value ([ADR 0032](0032-no-personal-data-or-secrets-in-logs.md)).
24. **Image.** One multi-stage `apps/node/Dockerfile`:
    - built on `node:24-bookworm-slim`, with `pnpm deploy` of `apps/node` and the dashboard's build;
    - a non-root user, `HEALTHCHECK`, and OCI labels for source and license (AGPL-3.0-only, [ADR 0027](0027-license-and-contributions.md));
    - built from the public tree: CI's `node` job builds it from a copy without the private paths;
    - base images pinned by digest, dependencies installed from the frozen lockfile, and a dependency audit in CI;
    - when it is published (Deferred): signed with cosign, with build provenance and an SBOM (built: [the amendment of 2026-12-12](#amendment-2026-12-12-publishing-the-image)).

    Supported Postgres: 17 or later.
25. **Compose.** `docker-compose.yml` runs `postgres:17` with a named volume and the image's `all`, with an `.env.example` listing every required variable, empty.
    - Its init script creates the owner and app roles. No password has a default: an empty one refuses to start.
    - Postgres publishes no port.
    - `api` and `tracker` publish on `127.0.0.1` only, so API keys and bearer tokens never cross plain HTTP off the host, Docker's published ports cannot slip past a host firewall, and a forged `CLIENT_IP_HEADER` cannot come through the published ports from another machine (amended 2026-12-13 by [who can forge the client's address](#amendment-2026-12-13-who-can-forge-the-clients-address): it could still come from the host or compose's network, until, later that day, [the header only from trusted proxies](#amendment-2026-12-13-the-header-only-from-trusted-proxies) read the header only from the proxies `TRUSTED_PROXIES` lists).
    - It has no TLS proxy: the self-hosting guide shows one in front. `http://localhost` works for a local trial, because browsers treat it as a secure context for the `__Host-` cookie; Safari stays ADR 0040's open item.
26. **Tests.**
    - **PGlite** runs the repository-level contract suites inside `pnpm check`: the project-store suites through a single-connection executor, the control-store suites, and the parity test. It runs them as a role without `BYPASSRLS` that is not a superuser, so row-level security applies (its login is PGlite's superuser, which switches to that role, so the start check refuses PGlite: amended 2026-12-13 by [every role check asks of the login](#amendment-2026-12-13-every-role-check-asks-of-the-login-and-refuses-the-server-file-roles)). Contributors need no Docker. The tier keeps within 60 seconds of `pnpm check`'s time. What outgrows that moves to the real-Postgres tier.
    - **Real Postgres** runs everything that needs concurrency, through `pnpm test:postgres`, which fails, never skips, without `TEST_DATABASE_URL`:
      - locks, the wake, schedulers, and job leases;
      - the `SERIALIZABLE` statements;
      - the role and collation refusals;
      - two concurrent migration runners.
    - **CI** runs that tier in a required `node` job on every pull request, against a `postgres:17` service container, from the first pull request that adds a real-Postgres test. The same job later builds the image, boots `all`, and runs the smoke scenario: the first validation milestone's flow over HTTP with the fake provider.
    - **Concurrency tests** step two transactions on two connections with explicit barriers, and each is shown to fail without the lock or at `READ COMMITTED` before it is kept.
    - **Locally,** `docker compose -f docker-compose.test.yml up` gives the same database.
27. **One acceptance suite for both roots.** `testing/acceptance` takes a harness that each root implements:
    - a `fetch` handler;
    - a clock;
    - settings overrides;
    - a seeder that writes control-plane rows: workspaces, projects, API keys, memberships, and grants, as the tests write them today with D1 SQL;
    - a probe that answers whether a project has a store (on Cloudflare, by listing Durable Object IDs);
    - a driver that fires due wakes and drains queues;
    - recorders of system mail (from which session tests read sign-in codes), sent mail, and outbound requests;
    - the target's declared capabilities.

    It holds the four checks of the [first validation milestone](../architecture.md#first-validation-milestone), the isolation fixture, and the REST and MCP parity runs, which move from `apps/workers/test` before any refactor. `apps/workers` runs it on workerd, and `apps/node` on Postgres. Two checked lists govern the Node run:
    - **Not applicable:** a short, reviewed list derived from declared capabilities, such as the `sendingDomains.add`, `verify`, and `remove` cases, which need `PROVIDER_PROVISIONING=fake` until the runner is built. Each has a Node twin where one exists: `manual` mode's `provisioning_unavailable`.
    - **Expected to fail:** a list that each later row shrinks.

    Correction (2026-12-09, plan row T2): the seeder writes no grants, which the tests never wrote with SQL either. The suite makes grants through each root's own OAuth flow, so the harness also serves the suite's OAuth client metadata document and answers whether the control plane holds a user's grant on a project.

    Nothing is skipped. The container target is releasable when the expected-failure list is empty, every not-applicable entry is reviewed, the contract matrix passes, and the smoke scenario passes.

### Amendments to accepted ADRs

- **[ADR 0008](0008-architecture-style-and-composition-roots.md).** The container target has no S3 blob store and no SQS until code needs one (decision 4). Its dashboard is served by the image, not by S3 and CloudFront (decision 18).
- **[ADR 0018](0018-module-boundaries-and-enforcement.md).** It changes as follows:
  - the packages and rules of decisions 1, 2, and 4, including that `apps/workers` reaches `adapters/auth-better-auth` and the other target-neutral adapters only through `composition` (which also changes ADR 0040's "`apps/workers` may import it");
  - `adapters/node-http` settles its open placement;
  - `adapters/aws` is not created yet;
  - Postgres migrations stay in `adapters/sql` for the `project` schema, and the `control` and `runtime` migrations go in `adapters/postgres`.

  `.dependency-cruiser.cjs`, `docs/architecture.md`'s code layout, and the `check-dependencies` skill change in the same pull requests.
- **[ADR 0009](0009-ports-and-contract-tests.md).** It changes in three ways:
  - "PGlite only for repository tests" widens to the single-connection runs of the project-store and control-store suites (decision 26).
  - Concurrency contracts stay on real Postgres, on every pull request, as ADR 0009 requires.
  - Its container executor row gains the scheduler's lease and the wake's sequences (decision 11).
- **[ADR 0040](0040-sign-in-and-sessions-with-better-auth.md).** `SERIALIZABLE` is chosen over a row lock (decision 15).
- **[ADR 0041](0041-users-memberships-and-the-user-principal.md).** The last-admin statement runs at `SERIALIZABLE` instead of locking the workspace's row (decision 15).
- **[ADR 0070](0070-workspace-invitations.md).** The invitation writes run at `SERIALIZABLE` instead of locking the user's and the workspace's rows (decision 15).

Each amended ADR has an amendment line pointing here.

### Deferred

Each of these needs its own pull request or decision:

- **The provisioning runner on Node.** With `PROVIDER_PROVISIONING=ses` or `fake`, one runner per Region would run in the scheduler under `pg_try_advisory_lock` of the Region, with its pacing in `runtime` ([ADR 0039](0039-runtime-sending-domain-provisioning.md)). Recommended after the first container release. Until then `apps/node` refuses `ses` and `fake`, naming the variable, and `manual`, the default, works.
- **Publishing the image.** Recommended: GitHub Container Registry under the public repository, multi-arch (`amd64`, `arm64`), built by CI on each SemVer tag. Until the maintainer decides, nothing is published, and self-hosters run `docker build`. Decided on 2026-12-12 and built ([the amendment of 2026-12-12](#amendment-2026-12-12-publishing-the-image)); the first image is published with the first tagged release.
- **An SMTP `EmailProvider`.** It needs its own decision on unknown outcomes and on the Send event that `accepted` and billing rely on ([ADR 0012](0012-unknown-outcomes-and-metering.md)).
- **Other deferrals:** SQS and S3 adapters, `LISTEN`/`NOTIFY` for wakes, and archival and retention jobs (not built on either target).

### For the maintainer

The maintainer accepted all ten items as recommended on 2026-12-08. Decision 2 stays decided by X1's result: shared statements if X1 shows they work, separate Postgres stores otherwise. Decision 10 accepts the registry and the way of publishing; publishing the image still waits for the maintainer's go.

1. the `composition` package and the root rule (1, 2, 4);
2. shared control-plane statements decided by X1's evidence, with separate Postgres stores as the fallback (14);
3. `SERIALIZABLE` control-plane writes (15);
4. column types that mirror SQLite, except Better Auth's tables (6);
5. SMTP as the Node `SystemMailer`, and SES as the only real workspace provider on Node at first (21);
6. the provisioning runner after the first container release (Deferred);
7. the tracker without network numbers (19);
8. Postgres 17 or later (24);
9. migrations applied at start (9);
10. the image's registry and publishing (Deferred).

## Consequences

- The container target follows the Worker by construction: the roots can only wire through `composition`, run one acceptance suite, and pass the same contract suites. `apps/workers` changes only by refactoring before any Node code lands, guarded by the acceptance suite moved first, its own tests, `cloud/`'s tests, and `pnpm check:oss`.
- Scheduling on Postgres keeps the Durable Object's contract: never early, at least once, coalesced, and serialized per command. Unlike a Durable Object, API commands can run between a wake's steps; the wake's sequences keep that from losing a wake, and items re-read their state under the lock. A wake can wait up to a second longer than an alarm. Sends do not, since the outbox drains on commit.
- Every later schema change in the project store or the control plane costs a Postgres migration in the same pull request, which the parity test enforces. A control-plane change also costs a second store, unless X1 shows the statements can be shared.
- A self-hosted container installation keeps all projects in one database, isolated by row-level security rather than physically. Tables grow until archival and retention are built.
- No SSRF protection sits behind Node's egress, as Workers' does behind theirs: `adapters/node-http` and its tests are the whole guard.

## Amendment (2026-12-10): the wake's sequences as built

W1 builds decision 11 in `adapters/sql` for the Durable Object and node-sqlite (project-store migration 37):

- The write sequence comes from one counter per project (`wakeup_sequence`) that only rises, not from the row, so a time registered again after a wake deleted it never reuses a sequence some wake read, and overlapping wakes stay safe. A command takes one sequence for every wake it registers; all are newer than any a running wake read.
- A wake keeps one number: the highest sequence of the wakes due at its start. At its end it deletes the wakes due by its start at or below that sequence. Because sequences only rise and every write raises its row's, these are exactly the rows it read, at the sequences it read. Postgres must keep both conditions: every write to a wake takes a new sequence, and the read is serialized with commands by the project's lock.
- An outbox write registers its wake at the current time only when no wake is due, as before: a due wake hands the row over, since it drains after it settles. A wake that survived the settle at the current time would wake the store again at once and cut the drain's retry backoff short. Instead, the settle registers one wake `ALERT_OUTBOX_RETRY_MS` after it while outbox rows wait for the drain, unless one comes sooner, in the same transaction. So a crash between the settle and the drain, or between a command's commit and its drain, still leaves every row a wake. That wake is the longest retry delay, so it never fires before the retry a failed drain registers; when the drain succeeds it fires once and finds nothing to do.

## Amendment (2026-12-10): the project's workspace, the idle timeout, and a wake's sessions

P2b builds decisions 7, 10, 11, and 12 on real Postgres, and adds three things the decisions above did not name:

- **The project's workspace.** A Durable Object binds its store to the first command's workspace and project, and refuses a scope that pairs the project with another workspace. On Postgres the scope's project ID alone keyed the rows, so `runtime` gains `project_bindings` (`project_id`, `workspace_id`). Every transaction reads it with the tombstone, under the project's lock; the first command (not an email preview) writes it; a command, a wake, a drain, or a purge whose scope names another workspace is refused with the Durable Object's error and changes nothing; the purge deletes it. The `ProjectExecutor` and `ProjectStorePurger` contracts gain the case, so every target refuses it. The scheduler reads a due wake's scope from it.
- **The idle timeout.** Each transaction also sets `idle_in_transaction_session_timeout` with `set_config(…, true)`, an adapter constant as `lock_timeout` and `statement_timeout` are, so a process that stalls mid-transaction cannot hold its project's lock indefinitely. Postgres then ends the session; the executor listens for that while it holds a session, since a pool does not, and discards it.
- **A wake's sessions.** The outbox drain's three kinds take turns on one session at a time, so a wake never borrows more than one. A scheduler that runs fewer wakes at once than its pool has sessions (decision 11) therefore never waits for one.

## Amendment (2026-12-11): a pause between tries, and a busy store's answer

Decision 15's third failure is no longer the database's own error:

- **A pause between tries.** After a failed try the transaction waits a random time, up to 50 ms after the first and up to 100 ms after the second, before it runs again, so the transactions that failed each other do not meet again at once. Still at most three tries.
- **A busy store.** The third failure throws `StoreBusyError`, a core error that carries nothing of the database's error. REST answers it `temporarily_unavailable` with 503 and `Retry-After: 1`; MCP answers it with HTTP 503, `Retry-After`, and JSON-RPC error -32002 whose data is the REST error body (ADR 0005); the `/api/auth/*` routes answer it as REST does. It is logged by its name only, with no SQLSTATE and no personal data (ADR 0032).
- **Why MCP answers 503, not 200.** MCP answers an internal error with HTTP 200 and JSON-RPC error -32603, since trying again does not help. A busy store is different: the call wrote nothing and may succeed shortly. A 503 with `Retry-After` lets the client's and any proxy's retry handling act on it, as they do for REST, at the cost that a client which treats every non-2xx answer as a transport failure does not show the -32002 error's text.
- **The cost of the pause.** The transaction keeps its pooled session while it waits, at most 150 ms over the three tries.
- **D1.** D1's single writer never fails a batch this way, so the Worker never throws it, and its answers do not change. The operator endpoints (ADR 0035), which any installation with an operator token serves, answer it as REST does.


## Amendment (2026-12-11): a busy store after a write of the same call

[A pause between tries, and a busy store's answer](#amendment-2026-12-11-a-pause-between-tries-and-a-busy-stores-answer) answers a busy store with 503 because the call wrote nothing. On Postgres each step of a call is a transaction of its own, as each D1 batch is, so one step can commit before a later one stays busy: an invitation issued before the reads that mail it, a workspace or project created before its sender setup is copied, a sign-in code used up before the session is written.

- **Such a call answers `internal_error`.** Its outcome is unknown, so it answers as any internal error does (500; MCP's JSON-RPC -32603), never 503. A 503 still means the call wrote nothing.
- **How the Node root knows.** `api` serves each request as one call (`servingOneCall` in `adapters/postgres`). A committed transaction, and a statement of the auth database other than a read, note a write of the call; a store that then stays busy throws `StoreBusyAfterWriteError`, which is neither a `StoreBusyError` nor carries one.
- **Any committed write counts**, bookkeeping included (rate-limit counts, a key's or a grant's last use, a project's next wake), and a transaction that changed no row. So does a COMMIT cut off with its outcome unknown. A call may then answer `internal_error` where a retry would have been safe; it never answers 503 after a write. In particular, every sign-in route counts its rate limits first, so on Node it answers 503 only when that count itself stays busy, and `internal_error` for a busy store after it.
- **Unchanged.** Work outside a request (the queues and the scheduler) throws `StoreBusyError` as before. D1 never answers busy, and of the code the Worker runs only the API reference's text changes, so the Worker's answers do not change.

## Amendment (2026-12-11): the start refusals as built

N0 builds decisions 6, 7, 9, and 27 with four additions the decisions above did not name:

- **The character classification.** Besides the collation, start refuses a database whose `ctype` is not C, since `lower()` and `ILIKE` fold case by it.
- **The isolation check's objects.** Besides the rules on tables, start refuses a view, a materialized view, or a foreign table in `project`, which row-level security does not bind, and a `SECURITY DEFINER` function there, which runs as its owner.
- **Waiting for the migrations.** A service without `MIGRATION_DATABASE_URL` waits while the versions' table is missing, or while a runner holds the migrations' lock; once neither holds and its role still reads nothing, it refuses, naming `DATABASE_URL`. A service that migrated refuses a `DATABASE_URL` whose database the migrations did not reach.
- **The expected-failure list.** It is checked case by case: a root lists the checks it cannot pass yet, and for each a file of the cases that fail; a case whose outcome differs from its file fails the run.
- **Sign-in before A1.** Until A1, the Node root's sign-in database refuses every statement, so a sign-in route that reads it answers 500 `internal_error`, not decision 22's configuration error; start refuses `MCP_OAUTH` and `BOOTSTRAP_TOKEN` meanwhile. A1 replaces it with sign-in on Postgres and lifts both refusals ([Better Auth's statements on Postgres](#amendment-2026-12-11-better-auths-statements-on-postgres)).

## Amendment (2026-12-11): Better Auth's statements on Postgres

Decision 22 as built (plan row A1):

- **One statement at a time.** Better Auth runs its statements outside a transaction (`transaction: false`), so the auth adapter's database on Postgres (`createPostgresAuthDatabase`) runs each statement on its own pooled session, at the control plane's SERIALIZABLE default, and opens no transaction. The adapter's raw SQL (the bootstrap's insert, the rate limits, the cleanup, token revocation, and the replay copies' clearing) is single statements too; the bootstrap's insert of the first user writes `true` and `timestamptz` on Postgres, and its SQLite statement is unchanged.
- **A statement that fails to serialize runs again.** It wrote nothing, so it runs again after decision 15's pause, at most three tries in all, and the third failure throws `StoreBusyError` ([a pause between tries, and a busy store's answer](#amendment-2026-12-11-a-pause-between-tries-and-a-busy-stores-answer)). Better Auth turns a database's error in its session read into its own 500 refusal; the adapter answers such a refusal by the busy store it was caused by, 503 on the `/api/auth/*` routes, and the session verifier rejects with the busy store itself, so REST and MCP answer it as their own.
- **The search path.** The auth adapter's database sets `search_path` to `control` once per pooled session, the first time it borrows it, since Better Auth's table names are bare and its getMigrations reads the first schema of the search path. The control-plane stores share that session setting (refactor of 2026-12-11), so each of their reads is its one statement at the connection's SERIALIZABLE default, and each write one SERIALIZABLE transaction with no search-path statement of its own.
- **The check.** The adapter's suite runs on D1 in workerd, on PGlite in `pnpm test`, and on a real Postgres in `pnpm test:postgres`: ADR 0040's Node and Postgres check, MCP OAuth included.
- **On Node.** `apps/node` passes `createPostgresAuthDatabase` over the control plane's pool as the sign-in database, and start no longer refuses `MCP_OAUTH` or `BOOTSTRAP_TOKEN`.

## Amendment (2026-12-11): the no-workspace mail is a cloud-mode store

`ControlStore` carried the no-workspace mail of [ADR 0068](0068-organization-billing-and-plan-changes.md): which organization a closure left with no open workspace, and the claim and release of `organizations.no_workspace_mailed_at`, whose column the `control` schema leaves out (decision 5). Only cloud mode's billing mail calls them, so P4's Postgres store refused the claim and the release.

- **A separate store.** They move, unchanged, to `NoWorkspaceMailStore`, one of composition's cloud-mode stores. Decision 14's list of stores that are not implemented on Postgres gains it; `ControlStore` keeps its place in the implemented list, without them.
- **No change on the Worker.** D1's store sends the same statements, as the statement recorder shows, and the close mails as before. A root without cloud-mode stores has no organization notices, so the Node root needs none.

## Amendment (2026-12-11): the image and compose as built

D1 builds decisions 24, 25, and 26's image, compose, and smoke scenario, with these additions:

- **The image's build.** Its stages install only what `apps/node` and the dashboard need, from the frozen lockfile, and `apps/node`'s workspace code is bundled into `dist/`. Its production dependencies are installed from the frozen lockfile too, flat (`node-linker=hoisted`), with no package needing a second version, rather than by `pnpm deploy`, whose flat install does not read the lockfile; the dashboard's build sits where the bundle looks for it. `scripts/build-node-image.sh` builds it from the public tree that `scripts/copy-public-tree.sh` copies, which `pnpm check:oss` tests too. It runs `NODE_ENV=production`, and start refuses any other `NODE_ENV`, and `TEST`, under which Better Auth relaxes its checks.
- **The health check.** `HEALTHCHECK` asks `/healthz` of each HTTP service of the command the container runs; `delivery` and `scheduler`, which serve none, are healthy while they run.
- **The roles.** Compose's roles are `customer_lite_owner`, which owns the database, and `customer_lite_app`; the database's `CONNECT` is theirs alone. The image's superuser has no password once the init script has run, so it logs in only inside the container. Compose builds both database URLs from the two passwords, with `sslmode=disable` on its own network.
- **Sessions.** One process opens at most 52 sessions; compose's Postgres has `max_connections=100`, which holds one process, its migrations, and the superuser's reserve. A test holds the two together.
- **Ports.** Compose publishes `api` and `tracker` on `127.0.0.1` (decision 25), and restarts the service only when it exits: `/healthz` follows the database, so a restart would not help during an outage.
- **Hardening.** The service stops with a 30-second grace (decision 17's 25 seconds and the exit), and runs read-only, with no capabilities and no new privileges.
- **The smoke scenario** is `pnpm test:smoke`, which `scripts/smoke-node-image.sh` runs on a new stack: the bootstrap sign-in, a workspace, its sending domain verified by the operator endpoint, an API key, the milestone's flow with a replayed event and a short delay, MCP, and the dashboard's legal notices, which it checks in the image instead of a second dashboard build in `pnpm check`.
- **The audit** is `pnpm audit --prod --audit-level=high`, in CI's `node` job.

## Amendment (2026-12-12): publishing the image

The maintainer chose GitHub Container Registry on 2026-12-12, as recommended under Deferred: the image is `ghcr.io/atsushii/customer.lite`, under the public repository. Plan row I1 builds the way of publishing; nothing is published until the maintainer pushes the first release tag to the public repository.

- **The trigger.** `.github/workflows/release-image.yml` runs on a pushed tag `vX.Y.Z`. A tag that matches the trigger but is not a release, such as a pre-release `v1.0.0-rc.1`, or that names a commit not on `main`, fails at its first job and publishes nothing. Releases run one at a time; GitHub keeps one waiting run, so the maintainer pushes one release tag at a time.
- **Only in the public repository.** Every job runs only when the repository is `atsushii/customer.lite` and is not private. The name alone would not do: expressions compare strings without regard to case, so it also matches a private repository whose name differs only in case. A tag pushed to the private repository therefore runs nothing.
- **Checks first.** The workflow runs CI's own workflow (`check`, `node` with the image's smoke scenario, and `oss-build`) on the tagged commit, and publishes only after it passes.
- **The public tree.** It builds from the copy `scripts/copy-public-tree.sh` makes, as `scripts/build-node-image.sh` does (decision 24), never from the checkout itself.
- **Two architectures.** `linux/amd64` and `linux/arm64`, in one job, `arm64` under emulation: self-hosters run on ARM servers and machines as often as on `amd64`, and the base image is a multi-arch index already. Separate native runners joined by a manifest would be faster but add a job and a merge step for a build that runs once a release.
- **Pushed by digest, started, signed, then tagged.** The `publish` job pushes the image by its digest alone, with no tag, and starts the pushed image on each platform: its command line loads the whole bundle and, given no command, refuses to start naming the commands, with no database. CI's smoke scenario boots an `amd64` build of the same tree; this start check is what runs the published `arm64` image. The `tag` job then signs the digest and only after that gives it the release's tags, checking that each names the signed digest, so no tag ever names an unsigned image. A re-run of `tag` signs and tags the same digest again.
- **Tags.** `X.Y.Z`, `X.Y`, and `latest`, named by `scripts/release-image-tags.sh` in the `tag` job right before tagging, from the release tags on `main`. `X.Y` moves only to the highest release of its line and `latest` only to the highest release, so a fix to an older line, a late release, a re-run, or a stray tag leaves them where they are. `X.Y.Z` names one digest for good: the `tag` job refuses a version already tagged with another.
- **Labels.** The Dockerfile's source and license labels (`AGPL-3.0-only`), with the version and revision added by the build; the index carries the source, license, version, and description as annotations, which the registry reads for a multi-arch image.
- **Decision 24's signing.** The digest is signed with cosign's keyless signing, and the build attaches its provenance (`mode=max`) and an SBOM. The docs show how to verify the signature against the workflow's identity for the tag, with cosign 3 or later, which the workflow signs with.
- **Nothing cached.** The `publish` job holds the right to push, so it restores nothing from the Actions cache, which other runs can write: QEMU's image and BuildKit's are pinned by digest and buildx by version, each fetched fresh, and `setup-node` caches nothing.
- **Credentials.** The job token alone: `packages: write` to push (in `publish` and `tag`), and `id-token: write` for the keyless signature (in `tag` only); the workflow grants nothing at the top and names no other secret or variable. Every action this workflow uses is pinned by commit SHA; CI's workflow, which it calls for the checks, keeps its own version tags and holds no write permission.
- **Unchanged.** CI's `node` job still builds the image on every pull request and pushes nothing. Self-hosters can still build the image themselves, and do until the first release.

## Amendment (2026-12-13): who can forge the client's address

Decision 25 said that publishing on `127.0.0.1` lets a forged `CLIENT_IP_HEADER` come only through the proxy. It keeps the published ports off other machines only. With `CLIENT_IP_HEADER` set, the Node root reads the header's right-most entry from any request, whatever its socket address (`apps/node/src/client-address.ts`), so a process or user on the host, or a container on compose's network, can reach the ports directly and name any address: sign-in's rate limits and open classification then use it.

- **What the guide says.** The self-hosting guide tells self-hosters to let only the proxy reach the ports, and to have the proxy write the connection's address as the header's last entry.
- **Unchanged.** The binding, the right-most rule, and sign-in's refusal of a request without an address. Refusing a header from a socket address that is not a trusted proxy would close the gap; it is not decided.

## Amendment (2026-12-13): start refuses a superuser as the migration role

Decision 7 refused a superuser as the app role only. `MIGRATION_DATABASE_URL` took any role that could run the migrations, a superuser included, though the migrations need only the database's owner, and a superuser's password opens every database on the server.

- **The refusal.** Before it applies any migration, `api`, `all`, and `apps/node migrate` refuse a `MIGRATION_DATABASE_URL` whose role is a superuser, or a member of one, naming the variable and never its value. The database is left untouched.
- **The login, not the role it runs as.** The check asks whether the login (`session_user`) is a member of any superuser role, itself included: a superuser whose sessions start as the owner (`ALTER ROLE … SET role`) can return to its own role, and a member of a superuser role can become it, or, granted without `SET`, still inherits its objects, so each password still opens every database.
- **An installation a superuser migrated.** Its schemas and tables belong to that superuser, so the owner cannot migrate them further. The guide says how to give them to the owner before switching `MIGRATION_DATABASE_URL`.
- **Unchanged.** The other attributes of the migration role, such as `CREATEROLE` or `BYPASSRLS`, are not checked: the owner needs none of them, and the guide says to use the owner. Compose's owner role is not a superuser, so compose starts as before.

## Amendment (2026-12-13): the header only from trusted proxies

Decided on the maintainer's behalf. [Who can forge the client's address](#amendment-2026-12-13-who-can-forge-the-clients-address) left a forged `CLIENT_IP_HEADER` open to a process on the host, or a container on compose's network, that reaches the ports directly. The Node root now reads the header only from the proxies a setting lists.

- **The setting.** `TRUSTED_PROXIES`: IP addresses and CIDR ranges, IPv4 or IPv6, separated by commas, such as `172.31.250.1` or `172.31.250.0/28`. An IPv4 address mapped into IPv6 is its IPv4 address, in the setting and on the socket. Start refuses anything else, naming the variable and never its value: an empty entry, a host name, a zone, a range of every address (`/0`), which would keep the gap (amended 2026-12-13 by [how much of the internet `TRUSTED_PROXIES` may trust](#amendment-2026-12-13-how-much-of-the-internet-trusted_proxies-may-trust): a list holding more public addresses than a limit, however written), a mapped address with a prefix, whose length would be ambiguous, and an IPv6 range reaching into the IPv4-mapped addresses (`::ffff:0:0/96`), which every IPv4 peer would match.
- **Both or neither.** Start refuses `CLIENT_IP_HEADER` without `TRUSTED_PROXIES`, and `TRUSTED_PROXIES` without `CLIENT_IP_HEADER`, naming the missing one. A default list would be wrong somewhere: loopback is not where Docker's published ports come from (the network's gateway is), and the gateway is not known before compose creates the network. Trusting every address would keep the gap. An installation that set `CLIENT_IP_HEADER` alone stops at start rather than run as before, so the operator learns of the gap; compose sets neither, so it starts as before.
- **From a trusted connection only.** On a connection whose socket address is not in the list, the header is ignored and the client address is the socket's, as without `CLIENT_IP_HEADER`.
- **The walk.** On a trusted connection, the header's entries are read right to left, since each proxy appends the address it accepted the connection from: entries in the list are skipped, and the first that is not is the client's. If every entry is in the list, the left-most is, as nginx's `real_ip_recursive` and Express's `trust proxy` answer. An entry that is not an address ends the walk with no address: the entries to its left were never a trusted proxy's word, so none is stepped over to. No entries, the same. Sign-in refuses a request without an address, as before.
- **Why not the right-most entry alone.** With a CDN or load balancer in front of the proxy, the right-most entry is theirs; the walk lets their ranges join the list instead of every client sharing their address. A list holding a range that clients themselves connect from would let those clients name an address again, which the guide says.
- **Unchanged.** The header the root writes for `composition` (`x-customer-lite-client-address`), which a client's own copy never stands in for; the binding of decision 25; and the Cloudflare target, which reads `CF-Connecting-IP` from the platform. The guide no longer lists "no list of trusted proxies" as not supported.

## Amendment (2026-12-13): every role check asks of the login, and refuses the server-file roles

Decision 7 refused an app role that is a superuser, has `BYPASSRLS`, or owns the project tables, and asked it of the role a session runs as (`current_user`). A superuser login whose sessions start as the app role (`ALTER ROLE … SET role`) passed, though it can `RESET ROLE` to its own; so did a member of a superuser or `BYPASSRLS` role, which can `SET ROLE` to it. The migration role's check ([start refuses a superuser as the migration role](#amendment-2026-12-13-start-refuses-a-superuser-as-the-migration-role)) already asked of the login, so "superuser" meant two things in one file.

- **One question, of the login.** Each role check asks of the login (`session_user`) and every role it is a member of, itself included, for both `DATABASE_URL` and `MIGRATION_DATABASE_URL`: the app role is refused when any of them is a superuser, has `BYPASSRLS`, or owns the project tables; the migration role when any is a superuser. Membership counts whatever its `SET` and `INHERIT` options, as [start refuses a superuser as the migration role](#amendment-2026-12-13-start-refuses-a-superuser-as-the-migration-role) decided. The error names the variable and the problem, never the URL, role, or password.
- **The server's files.** Both roles are also refused as members of `pg_read_server_files`, `pg_write_server_files`, or `pg_execute_server_program`, which read and write any file the server's operating-system user can, and run programs as it. Neither role needs them, and either holding them would reach past the database: the app role to other databases' files, the migration role likewise. The same holds for `REPLICATION`, held or through a membership: it reads every database's changes through logical decoding, past row-level security, and over a replication connection copies the whole server, so both roles are refused with it too.
- **Compose and PGlite.** Compose's two roles hold none of these, so compose starts as before. The PGlite test harness logs in as a superuser and switches to its app role, so the check refuses it as a superuser; `apps/node` refused it already, for its character classification.
- **The project schema's owner.** The app role is also refused when it owns the `project` schema, or is a member of its owner: a schema's owner can drop and replace the tables in it.
- **Not refused.** `pg_create_subscription` lets a role with `CREATE` on the database create subscriptions, which the app role does not have (amended 2026-12-16 by [the owner may hold `pg_create_subscription`](#amendment-2026-12-16-the-owner-may-hold-pg_create_subscription): the owner has `CREATE`, and is left unchecked for the reasons there). `pg_read_all_data` and `pg_write_all_data` reach every table, but row-level security still binds their members, and reaching another database still takes `CONNECT` on it, as without them; unlike the server-file roles, they reach nothing outside the server's databases.
- **The fix the error gives.** Each refusal says to connect as the right role without the attribute or membership, and points to the guide, which shows how to find it and revoke it. An installation on its own Postgres whose roles hold one of these stops at start after the upgrade; the guide's upgrade notes say so.
- **Unchanged.** `BYPASSRLS`, `CREATEROLE`, and the other attributes of the migration role are not checked, as before.

## Amendment (2026-12-13): how much of the internet `TRUSTED_PROXIES` may trust

The amendment [the header only from trusted proxies](#amendment-2026-12-13-the-header-only-from-trusted-proxies) refused a range of every address (`/0`), but a list of ranges that together hold almost every address, such as `0.0.0.0/1,128.0.0.0/1` or `2000::/3`, kept the gap it closed: nearly every peer could name the client's address again.

- **The rule.** Start refuses a `TRUSTED_PROXIES` whose ranges hold, together, more public addresses than a `/8` of IPv4 (2^24) or a `/24` of IPv6 (2^104), naming the variable and never its value. The IPv6 limit holds as many `/48` sites as a `/8` holds IPv4 addresses. Each range counts whole, and overlapping ranges count twice, so the sum is never less than what the list trusts.
- **Why a total, not a shortest prefix.** A shortest prefix per entry is passed by splitting a range into many; the total is what a list trusts, however it is written. The limit sits far above any proxy fleet's own ranges: a large CDN's published IPv4 ranges hold under two million addresses, and its IPv6 ranges a few `/29`s or `/32`s, so a self-hoster can still list them behind their proxy. A list that held more stops at start after the upgrade, and must be narrowed to the proxies' own ranges.
- **Private ranges do not count.** A range wholly inside `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `fc00::/7`, `fe80::/10`, or `::1` counts for nothing toward the limit, however wide: the limit guards against trusting the internet, and peers in those ranges are on networks the operator runs or joins. They are trusted on the operator's word, as before; the guide says to list only proxies there, since on a LAN or a VPN clients connect from such ranges too. A range that holds a private one and public addresses besides, such as `0.0.0.0/4` or `10.0.0.0/7`, counts whole.
- **Translated addresses count as IPv4.** An IPv6 range reaching into NAT64's prefixes (`64:ff9b::/96`, `64:ff9b:1::/48`) or Teredo's (`2001::/32`) counts toward IPv4's limit as many addresses as it holds there, up to all of IPv4: IPv4 peers arrive from them through a translator, as they would match the IPv4-mapped addresses that amendment refuses (amended 2026-12-16 by [NAT64 prefixes `TRUSTED_PROXIES` recognises](#amendment-2026-12-16-nat64-prefixes-trusted_proxies-recognises): a network-specific prefix outside these is not recognised).
- **`/0` is the same rule.** A `/0` is no longer refused as malformed; `0.0.0.0/0` holds more public addresses than the limit, and `::/0` reaches into the IPv4-mapped addresses, as before.
- **Unchanged.** The list's syntax, the walk, and both-or-neither.

## Amendment (2026-12-16): the owner may hold `pg_create_subscription`

Decided on the maintainer's behalf. [Every role check asks of the login](#amendment-2026-12-13-every-role-check-asks-of-the-login-and-refuses-the-server-file-roles) left `pg_create_subscription` unchecked because the app role has no `CREATE` on the database. The migration role does: it owns the database, so as a member it can create a subscription, which makes the database server connect out to a server the subscription names and write the rows that server publishes into tables here.

- **Still not refused, for the owner too.** Start does not refuse a `MIGRATION_DATABASE_URL` login that is a member of `pg_create_subscription`, itself or through a group.
- **Why: a common managed provider's logins appear to hold it.** From Postgres 16, creating a subscription takes the privileges of `pg_create_subscription` unless the role is a superuser. Google Cloud SQL makes a user created through its console or API a member of `cloudsqlsuperuser` when no other role is given; its documentation says that role creates subscriptions, and that such users have neither `SUPERUSER` nor `REPLICATION`. So those users hold the privileges of `pg_create_subscription`, inferred from that documentation and not tested on an instance. An installation whose owner was created that way passes start's checks; a refusal would stop it at start after the upgrade. The guide already says to create the two roles yourself on a managed provider, and an owner created with `CREATE ROLE` holds no such membership, so such an operator has a way out; but the owner needs nothing a subscription adds, and stopping working installations buys little (next point). Neon gives `neon_superuser`, which lists `pg_create_subscription`, to the roles it creates, but that group also has `REPLICATION`, which start refuses already, so a refusal would change nothing there. Amazon RDS (`rds_superuser`) and Azure (`azure_pg_admin`) document subscriptions created by their administrative logins without naming the role, so whether those hold it is not confirmed.
- **Why: what it adds is small next to what the owner already holds.** The owner already owns every table a subscription could write into, and its password can change or delete all of Customer.lite's data. A subscription adds a connection out from the database server, over the Postgres protocol, to a host and port the owner names. It must authenticate there with a password (`password_required`, as for every subscription a non-superuser owns), and a server the owner runs asks for one. The connection is opened before any password is checked, so its errors and timing tell the owner which hosts the database server reaches, such as ones on its own network that Customer.lite's containers do not; the connection string may name files on the server for its TLS key and certificates, which the server opens as itself; and each subscription's worker takes one of the server's `max_logical_replication_workers`, shared with every other database. That is accepted: each needs the owner's password, which already opens all of Customer.lite's data, the operator controls where the database server may connect and who shares it, and the guide says to revoke the membership where the provider lets them. Beyond opening those files as TLS credentials, it reads and writes none of the server's files and runs none of its programs, unlike the server-file roles, and reaches no other database's rows, unlike `REPLICATION`, which start refuses.
- **What the guide says.** The guide tells the operator to revoke it from the owner where the provider lets them, how to find the group it comes through, and that start does not refuse it.
- **Revisit when.** If Cloud SQL's users turn out not to hold it, or every common provider gives it only to logins start refuses for other reasons, a new amendment refuses it for the owner, as for the server-file roles.
- **Unchanged.** Every refusal of [every role check asks of the login](#amendment-2026-12-13-every-role-check-asks-of-the-login-and-refuses-the-server-file-roles), and the app role's case: it needs no `CREATE` on the database, and the guide says how to check that it has none.

## Amendment (2026-12-16): NAT64 prefixes `TRUSTED_PROXIES` recognises

Decided on the maintainer's behalf. [How much of the internet `TRUSTED_PROXIES` may trust](#amendment-2026-12-13-how-much-of-the-internet-trusted_proxies-may-trust) counts an IPv6 range toward IPv4 when it reaches into NAT64's well-known prefix (`64:ff9b::/96`) or its local-use block (`64:ff9b:1::/48`, RFC 8215), from which an operator takes a prefix of an RFC 6052 length from `/48` to `/96`. A network-specific prefix taken from the operator's own IPv6 space is not recognised: it counts as IPv6, or for nothing inside `fc00::/7`, so the whole prefix, which stands for all of IPv4 behind a translator, passes the limit whatever its length.

- **No setting for it.** A setting naming the installation's NAT64 prefix would only help an operator who knows a translator sits in front of Customer.lite, and the guide tells that operator to list the proxies' translated addresses, never the prefix. Nothing on the socket tells such a prefix from native IPv6, so no rule without a setting could count it; counting every IPv6 `/96` as translated would refuse ordinary narrow lists. The limit stays a guard against lists that trust the internet as written, not a proof that a list trusts only proxies, as for the private ranges.
- **Unchanged.** Every rule of that amendment.
