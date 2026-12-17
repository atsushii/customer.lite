---
description: "Run Customer.lite yourself from its AGPL source on your own Cloudflare and email provider accounts, with no plan limits and no billing."
---

# Self-hosting

Customer.lite is open source under the GNU Affero General Public License v3.0 (`AGPL-3.0-only`), and its source is public at [github.com/atsushii/customer.lite](https://github.com/atsushii/customer.lite). You can run it yourself: the same open-source code the managed service is built on, with your own email provider account. A self-hosted installation has no plan limits and no billing. It runs on one of two targets:

- **Cloudflare**, on your own Cloudflare account: this page.
- **Docker and Postgres**, on any machine that runs Docker: [Self-hosting with Docker and Postgres](self-hosting-docker.md). Settings have the same names and meanings on both targets, so the sections below on settings, sending domains, tracking, webhooks, and closing a workspace apply there too, with the differences that page lists.

> [!NOTE]
> **Early.** There is no one-command installer yet: the steps below assume you are comfortable with `wrangler` and the Cloudflare dashboard.

## What runs where

By default, one Worker serves everything on one origin (plus the tracker, if you turn on [open and click tracking](#click-tracking)), your `<app-origin>` (for example `https://app.example.com`). The docs write the REST API's origin as `<api-origin>` and the MCP endpoint as `<mcp-url>` ([placeholders](quickstart.md#before-you-start)), because the managed service serves them on hosts of their own ([ADR 0053](decisions/0053-site-app-api-and-mcp-hosts-for-the-managed-service.md)). On your installation they default to the app origin: `<api-origin>` is your `<app-origin>` unless you set `API_ORIGIN`, and `<mcp-url>` is `<app-origin>/mcp` unless you set `MCP_ORIGIN`.

| Path | What |
| --- | --- |
| `/api/*` | The REST API, and sign-in under `/api/auth/*` |
| `/mcp` | MCP for AI assistants |
| `/u/*` | One-click unsubscribe links |
| `/approvals/*` | Send approval pages |
| `/provider-events/ses` | Delivery events from Amazon SES |
| `/operator/*` | Operator endpoints, only when `OPERATOR_TOKEN` is set |
| everything else | The dashboard |

The Worker uses a D1 database for accounts and settings (`CONTROL_DB`), one Durable Object per project for that project's data (`PROJECTS`), a Queue for deliveries, a Queue for recorded clicks and opens (`tracking`, with its dead-letter queue `tracking-dead-letter`), a Queue for message events bound for webhook endpoints (`webhooks`, with `webhooks-dead-letter`), and a daily cron that deletes expired sign-in records. The development configuration, [apps/workers/wrangler.jsonc](../apps/workers/wrangler.jsonc), declares them all.

## Try it locally first

[CONTRIBUTING.md](../CONTRIBUTING.md#build-and-test) runs the whole app on your machine with `wrangler dev` and a fake email provider that sends nothing. It is the quickest way to see the dashboard, the API, MCP, and the approval flow before you deploy.

## Deploy

You need Node 24 or later, pnpm, and a Cloudflare account on which you can create Workers with Durable Objects, D1, and Queues.

1. **Install and build.** In a checkout of the repository: `pnpm install`, then `pnpm --filter @customer-lite/app-dashboard build`. The Worker serves the dashboard's build, and `wrangler` refuses to deploy without it.
2. **Create the resources.** From `apps/workers`: `npx wrangler d1 create <database-name>`, then `npx wrangler queues create` for each of `deliveries`, `tracking`, `tracking-dead-letter`, `webhooks`, and `webhooks-dead-letter`. The Worker consumes `tracking` whether or not you run the tracker. An installation deployed before clicks were recorded must create `tracking` and `tracking-dead-letter` before its next deploy, or the deploy fails.
3. **Write your deployment configuration.** Copy `apps/workers/wrangler.jsonc` to a new file in `apps/workers/` (its paths are relative to that folder), keep that file out of your commits (for example by listing it in `.git/info/exclude`), and in it set:
   - your Worker's `name`, and the route or custom domain of `<app-origin>`;
   - the D1 `database_name` and `database_id` from step 2;
   - `APP_ORIGIN` to `<app-origin>` (it must be `https:` for real mail);
   - optionally, `API_ORIGIN` or `MCP_ORIGIN`, to serve the REST API or MCP on a host of its own, with its own route or custom domain ([ADR 0053](decisions/0053-site-app-api-and-mcp-hosts-for-the-managed-service.md)). The app origin then answers 404 for `/provider-events/*` and `/operator/*` once `API_ORIGIN` is set, and for `/mcp` once `MCP_ORIGIN` is, so point the SES EventBridge destination at `<api-origin>` first;
   - the `SYSTEM_MAIL` binding and `SYSTEM_MAIL_FROM`, which sign-in codes and approval links are mailed from ([ADR 0029](decisions/0029-system-mail-sender.md)). Each mail signs off with the logo at `<app-origin>/mail-logo.png`, which the dashboard serves, so nothing else needs setting;
   - `SEND_APPROVAL_DELIVERY` to `email`, so approval links are mailed to approvers: the addresses of `ADMIN_EMAILS`, or each workspace's admins without it;
   - `ADMIN_EMAILS`: the addresses of the people who run the installation, and who approve sends in a workspace that turns send approval on;
   - optionally, the links of Help in the dashboard's sidebar, each left out while unset: `DOCS_URL`, where `docs/` is published with each page at its path (`docs/a/b.md` at `a/b/`), such as the project's public docs site or your own copy (a repository's file view does not fit), which also gives the API reference and MCP setup; `CHANGELOG_URL`; `STATUS_URL`; and `CONTACT_URL`, a web page or a `mailto:` address. Every page names them, the sign-in page too, so they are public, and one with a user name or password is refused. Help is not shown when none is set;
   - `SOURCE_URL`, where the source code of the version your installation runs can be had. Every page names it, so it is public: one with a user name or password is refused, and put no token in it. The dashboard shows it as Source code in the sidebar's footer and on the pages outside it, such as sign-in, never inside Help, beside "Powered by Customer.lite". That notice is always shown: [NOTICE](../NOTICE) requires it under the license's section 7, and a modified version must keep it and say it is modified, for example "Powered by Customer.lite (modified)" (`apps/dashboard/src/ui/LegalNotices.tsx`). Customer.lite is under the AGPL-3.0: if you run a modified version, set it to where your users can get the source of the version you run (a tag or commit, not only the repository's front page), and check that Source code appears, since a refused value is only logged, as `refusing a dashboard link: SOURCE_URL …`. Unset, no link is shown;
   - and remove `FAKE_EMAIL_DUPLICATE_WEBHOOKS`, which is for development only.
4. **Set the secrets** with `npx wrangler secret put <NAME> --config <your-config>`: at least `BETTER_AUTH_SECRET`, and `FAKE_EMAIL_WEBHOOK_SECRET` while you use the fake provider. [Setting up sign-in](operations/sign-in-setup.md) lists every sign-in setting.
5. **Apply the database migrations**: `npx wrangler d1 migrations apply CONTROL_DB --remote --config <your-config>`.
6. **Deploy**: `npx wrangler deploy --config <your-config>`.
7. **Sign in.** Open `<app-origin>` and sign in with an address from `ADMIN_EMAILS`. [Setting up sign-in](operations/sign-in-setup.md#the-first-user-of-a-self-hosted-installation) covers the first user, Google sign-in, and who else may sign in.

Then follow the [Quickstart](quickstart.md) from step 1, with your `<app-origin>`.

## Send real email

The Worker starts with `EMAIL_PROVIDER=fake`, which sends nothing. To send through your own Amazon SES account:

1. [Setting up Amazon SES](operations/amazon-ses-setup.md): credentials, configuration sets, delivery events back to the Worker, and your sending domains.
2. [Turning on real mail](operations/amazon-ses-go-live.md): the checks before the first real message.

Sending domains are added and verified through the operator endpoints, with `OPERATOR_TOKEN`: the SES guide shows the calls. See [Sending domains](#sending-domains) for letting workspace admins add their own.

## Sending domains

`PROVIDER_PROVISIONING` says how sending domains are set up ([ADR 0039](decisions/0039-runtime-sending-domain-provisioning.md)):

- `manual`, the default: the operator adds them through the operator endpoints, as above. The `sendingDomains.add`, `verify`, and `remove` actions answer `provisioning_unavailable`; `list` and `get` show the workspace's domains.
- `ses`: workspace admins add their own domains with those actions, and a runner per SES Region sets each up in your SES account once the workspace has proved it controls the domain. It needs the settings in [Sending-domain provisioning](#sending-domain-provisioning) below.
- `fake`: as `ses`, against an in-memory provider, for development. With `CUSTOMER_LITE_CLOUD` set it is `manual`.

Any other value refuses those actions, naming the variable. These settings shape what the actions allow:

| Setting | Default | What it is |
| --- | --- | --- |
| `SENDING_DOMAINS_PER_WORKSPACE` | 10 | Domains a workspace may hold a claim on: being set up, waiting for DNS, verified, or being removed. A domain waiting for its TXT record, expired, or failed is not counted, nor one the operator set up. Checked when a domain is added and again when its TXT record is found: a domain found past the limit waits (`waitingReason` `domain_limit`) until one is removed, expires, or fails. |
| `SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE` | 3, or `SENDING_DOMAINS_PER_WORKSPACE` if lower | Of those, how many may be not yet verified. A domain whose TXT record is found past this limit waits (`domain_limit`) until one is verified, removed, expires, or fails. |
| `SENDING_DOMAINS_ADDED_PER_DAY` | 10 | Domains a workspace may add per UTC day. A domain removed and added again counts twice; adding one the workspace already has does not count. |
| `MAIL_FROM_LABEL` | `bounce` | The label of each new domain's bounce (MAIL FROM) subdomain, `<label>.<domain>`: one DNS label in lower case (letters, digits, and inner hyphens, at most 63 characters). A domain keeps the one it was added with, so a change moves no existing domain. |

A limit is a positive whole number; any other value refuses to serve, naming the variable. A `MAIL_FROM_LABEL` the Worker refuses fails the actions that add, check, and remove, and leaves the rest serving. The DNS check looks the records up through a public DNS-over-HTTPS resolver, so that resolver sees the domain names your users add.

### Sending-domain provisioning

Runtime provisioning ([ADR 0039](decisions/0039-runtime-sending-domain-provisioning.md)) runs a runner per SES Region, which creates each workspace's SES tenant and domain identity once the workspace proves it owns the domain.

| Setting | Meaning |
| --- | --- |
| `PROVIDER_PROVISIONING` | `manual` (the default): the operator endpoints add domains and no runner runs. `fake`: an in-memory provider for development, which verifies a domain at its first read. `ses`: SES, with `EMAIL_PROVIDER=ses`, its `SES_*` settings, and a provisioning IAM user of its own whose key is in `SES_PROVISIONING_ACCESS_KEY_ID` and `SES_PROVISIONING_SECRET_ACCESS_KEY` (secrets; never the sending key). |
| `PROVISIONING_RUNNERS` | The binding of the `ProvisioningRunnerDO` Durable Object, one object per Region, required unless `manual`. Add it to the Worker's configuration with a new `migrations` tag (`new_sqlite_classes: ["ProvisioningRunnerDO"]`) and the backstop cron `*/5 * * * *`, which wakes each Region's runner in case an alarm was lost. |
| `PROVISIONING_INTERVAL_MS` | The least time between two provider calls of a Region's runner; 1000 by default, at most 30000. SES allows one management call per second per account and Region, shared by everything that uses that account. |
| `PROVISIONING_CALL_LIMITS` | Optional caps on the runner's calls, a JSON list such as `[{"operations":["createDomain","deleteDomain"],"windowMs":300000,"max":25}]`, each operation one of `ProviderProvisioning`'s. A call waits until its window has room. None by default. |
| `PROVISIONING_PROBE_DOMAIN` | A domain identity this installation owns in `SES_REGION` that the provisioning credential can read: with SES, created with the `customer-lite:environment` tag set to `TENANT_PREFIX` (`customer-lite` when unset), and recorded through the operator endpoints so no workspace can claim it. Unset by default; required in cloud mode with `PROVIDER_PROVISIONING=ses`. See below. |
| `TENANT_PREFIX` | The prefix of each SES tenant, `<TENANT_PREFIX>-<workspace id>`, and the value of the `customer-lite:environment` tag on what the runner creates: 1 to 20 letters, digits, and `-`. Unset, the tenant is the workspace ID and the tag is `customer-lite`. Set it when several installations share an AWS account. Do not change it on a running installation: identities keep the tag they were created with, and with `PROVISIONING_PROBE_DOMAIN` re-tagged their refused reads would read as gone. |
| `DNS_RESOLVER` | `doh` (the default) checks the records a workspace publishes through a DNS-over-HTTPS resolver; `fake` treats every record as published, and is accepted only with `PROVIDER_PROVISIONING=fake`. |
| `DOH_URL` | The resolver's JSON endpoint, `https://cloudflare-dns.com/dns-query` by default. The names checked (each domain's ownership, DKIM, and MAIL FROM records) are sent to that resolver. |

After SES refuses the read of a domain's identity, the runner reads `PROVISIONING_PROBE_DOMAIN` to tell an identity outside its reach from a credential refused every read. Set it whenever the provisioning credential reaches identities by tag, as the managed service's policy does. Unset, or for a workspace in another Region, the runner reads the workspace's own tenant instead, which cannot tell a misdeployed policy apart: under such a policy, adoptions fail as `domain_in_use`, verified domains are revoked, and removals release their claim. If the probe identity is deleted, loses its tag, or is named wrong, every refused read alerts with `identity_reads_refused` and concludes nothing until it is fixed or the variable is unset; check both the policy and this identity when that alert fires.

A value that cannot be used is logged by the setting's name, and fails only what needs it: the runner's ticks, the backstop, and the operator's `DELETE` of a domain the runner manages, never sends or the other endpoints. The `fake` provider keeps its state in its Durable Object's memory, so the domains it had set up are lost whenever that object is evicted or `pnpm dev` restarts. Keep a Region in `SES_REGIONS` while any of its workspaces has a domain the runner manages: the runner of a Region no longer allowed is not woken, and that Region's removals wait. With a runner, the operator's `DELETE` of a domain the runner manages starts its removal and answers 202; the runner deletes the identity and then the row. Without one (`manual`), that `DELETE` answers 409, and a `PUT` of such a domain, or of one another workspace's runner claim holds, answers 409 in every mode.

## Click tracking

Links and opens are tracked only when the installation runs the tracker, a second Worker on a host of its own that redirects each tracked link to its URL and serves the open image ([ADR 0055](decisions/0055-links-rewritten-for-click-tracking.md), [ADR 0046](decisions/0046-open-tracking-and-machine-open-classification.md)). Without it, no link is rewritten, no image is added, and no message is tracked. The tracker records each click and open through a queue, `tracking`, that the main Worker consumes.

1. **Choose the tracking host**, for example `https://track.example.com`. It must not be the app's, the API's, or MCP's host, and it must be `https:` for real mail. Sent links name it for as long as they should work, so choose it before the first tracked mail.
2. **Create the signing keys.** `TRACKING_SIGNING_KEYS` is a JSON list `[{"kid": "<key-id>", "secret": "<secret>"}]`: a key ID of 1 to 32 letters, digits, `_` or `-`, and a secret of at least 32 printable characters without spaces, made by a random generator (for example `openssl rand -base64 48`), never chosen by hand. Use different keys for each installation and environment: anyone with a key can make the tracker redirect anywhere. The first key signs; every listed key verifies.
3. **Deploy the tracker.** The `tracking` queue is the one from step 2 of [Deploy](#deploy). Copy `apps/workers/wrangler.tracker.jsonc` to a file you keep out of your commits, set its `name` and the route or custom domain of the tracking host, set the secret with `npx wrangler secret put TRACKING_SIGNING_KEYS --config <your-tracker-config>`, and deploy with `npx wrangler deploy --config <your-tracker-config>`.
4. **Check the tracker has the key**: `sh scripts/check-tracker-keys.sh <tracking-origin> <key-id>`.
5. **Turn tracking on in the main Worker**: set `TRACKING_ORIGIN` to the tracking host's origin in your configuration, and the same `TRACKING_SIGNING_KEYS` as a secret, then deploy it.

To rotate a key, add the new key after the current one in the tracker's list and deploy the tracker, check it (step 4), and only then put it first in the main Worker's list. A key removed from the tracker's list is retired: links it signed answer 404. `TRACKER_BLOCKED_PROJECTS`, comma-separated project IDs on the tracker, makes the links of those projects answer 404, for a project closed for abuse; an entry that is not a project ID is logged and blocks nothing, and the other entries stay blocked. `TRACKER_DEDUPE_WINDOW` (seconds, 10 by default) is how long one location drops a repeat of the same click or open; a value that is not a positive integer turns recording off, with a log line, and links still redirect. On the main Worker, `ENGAGEMENT_PREFETCH_WINDOW` (60) and `ENGAGEMENT_BURST_WINDOW` (2) set when a click is taken for a machine's (the first also for an open), and `ENGAGEMENT_MAX_COUNT_PER_MESSAGE` (100) is the most clicks one message keeps, and apart from them the most opens.

When an upgrade changes what the tracker puts on the queue, deploy the main Worker before the tracker. The release that adds opens is the exception: deploy the tracker first, because the new main Worker adds the open image at once and an older tracker answers it with 404, a broken image. The new tracker records no open before a mail carries the image, so the older main Worker meanwhile has nothing new to read. Rolling the main Worker back past that release stops it reading opens: it retries the tracker's open jobs, and a job whose retries run out (about 50 minutes with the shipped `apps/workers/wrangler.jsonc`) goes to the `tracking` queue's dead-letter queue, which nothing reads. Roll forward within that time to lose none; opens in the dead-letter queue are kept for its retention period (four days by default) and come back only if you move them to `tracking` yourself. While the keys are missing or refused the tracker answers links with 503, but still answers the open image. The main Worker keeps a queue message it is too old to read on the queue, and then on `tracking-dead-letter`, rather than drop it; nothing reads the dead-letter queue, so its messages last only as long as the queue keeps messages (four days by default). Put the tracker on a custom domain, not a workers.dev address: the Cache API, which drops repeats of a click, keeps nothing there, so every repeat reaches the queue.

## Webhook endpoints

A project's admins add webhook endpoints with `webhookEndpoints.create` (ADR 0059), and each project's message events go to them a few seconds after they happen, through a queue, `webhooks`, that the main Worker consumes. Their signing secrets are stored encrypted, so the installation needs a key that encrypts them. Without the key or the queue, `create`, `rotateSecret`, and `test` answer `webhooks_unavailable`.

1. **Create the queue and its dead-letter queue**: from `apps/workers`, `npx wrangler queues create webhooks` and `npx wrangler queues create webhooks-dead-letter`. An installation deployed before webhooks must create both before its next deploy, or the deploy fails. Give `webhooks` a message retention of at least 28 hours, the time a batch is retried for (the default, four days, is enough). Unbinding the queue later turns the actions off, but events already produced for existing endpoints wait in each project's store, are retried once a minute with a log line, and are dropped after 28 hours.
2. **Create a key**: 32 random bytes in standard base64, for example `openssl rand -base64 32`, never chosen by hand. Keep it in your password manager: without it, no stored secret can be read.
3. **Set it** as the secret `SECRET_KEK_<kid>`, where the kid is 1 to 64 letters, digits, or `_` (for example `SECRET_KEK_k1`), and set `SECRET_KEK_ID` to the kid in your configuration. Then deploy.

To rotate the key, set a new `SECRET_KEK_<kid>` and point `SECRET_KEK_ID` at it. Keep the old key set: each stored secret names the key that encrypted it, and nothing re-encrypts stored secrets yet. A key that is set but is not 32 bytes of base64, or a `SECRET_KEK_ID` that names no key, turns webhook endpoints off (`webhooks_unavailable`) with a log line naming the variable, and the rest of the Worker keeps serving.

On Docker and Postgres, webhooks go only to publicly reachable addresses, and Docker's `extra_hosts` is not read: see [Webhook endpoints](self-hosting-docker.md#webhook-endpoints) there.

## Closing a workspace

The operator closes a workspace with `POST /operator/workspaces/<workspace-id>/close` and reopens it with `POST /operator/workspaces/<workspace-id>/reopen`, with `OPERATOR_TOKEN` ([ADR 0064](decisions/0064-closing-and-purging-a-workspace.md)). Closing deletes nothing: its API keys, sessions, and assistant connections stop working, and its stores send nothing, run no workflow, and deliver no webhook, until it is reopened; unsubscribe links and delivery events still record. Each call answers 200 once every project store took the state, or 503 with the stores that did not, and then you repeat it. Close answers `purgeAfter`, the end of the grace period `WORKSPACE_PURGE_GRACE_DAYS` (7 days by default, a whole number from 0 to 14; any other value refuses to serve). The first close that every store took mails the workspace's admins with a verified address through system mail; `adminMail` says how many it reached. While any admin's mail failed, the next close mails them all again; once every one was accepted, a repeat mails no one and answers `adminMail` null. A Worker that stops between claiming the mail and sending it leaves the closure unmailed: check `adminMail` on the first 200. Once the grace period has passed, `DELETE /operator/workspaces/<workspace-id>` purges the closed workspace, and **a purge cannot be undone**: it records its start, so the workspace can no longer be reopened, empties each project store down to a tombstone that later jobs and wakes find and do nothing at, and deletes the workspace's control-plane rows, audit rows included, with its members who belong to no other workspace. It answers 200 once it is done, or 503 with the step it stopped at (`stoppedAt`) and what remains, and then you repeat it; while the workspace still has a provider tenant or a sending domain, it stops before the control plane, so clear them first through the operator endpoints above; once a purge has started, those endpoints only remove a domain or clear the tenant, and refuse to add or set one with 409. Once the workspace is gone it answers 404, as close and reopen do. From the purge's start, unsubscribe links, provider events, clicks, and webhook batches of the workspace are answered as for an unknown project; a queued delivery job that reaches a purged store is acknowledged and does nothing.

- Close stops new work: a request or a send already under way when it answers can still finish.
- Work that falls due while closed waits. A reopen sends the mail that fell due during the closure, each send rechecked first, and hands over the webhook events the closure held, which count their 28 hours from the reopen. The kill switch that would let you skip that mail ([ADR 0062](decisions/0062-sender-protection-and-auto-pause.md)) is not built yet.
- Operator alerts a closed workspace's store raises wait for a reopen too, and are never raised if it is purged.

## Settings that differ from the managed service

| Setting | On a self-hosted installation |
| --- | --- |
| `ADMIN_EMAILS` | Installation admins: `admin` of every workspace, and the approvers in every workspace that turns send approval on, in place of its admins. Unset, each workspace's admins approve. |
| `ALLOWED_EMAILS` | Other addresses that may sign in. Nobody else can, but for an address a listed admin invites to a workspace, while that invitation or the membership it made lasts ([ADR 0070](decisions/0070-workspace-invitations.md)). |
| `SEND_APPROVAL_DELIVERY` | `email` mails approval links. `response` returns them to the API key that activated the workflow instead. It suits a single developer on a private installation, but drops the guarantee that a person other than the caller approves, and it needs `ADMIN_EMAILS` unset (so sign-in goes by `ALLOWED_EMAILS` alone). |
| `MAX_WORKSPACES_PER_USER`, `SEND_CONFIRMATION_TTL`, `SEND_CONFIRMATION_RATE_LIMIT`, `SEND_APPROVAL_DAILY_LINK_CAP`, `SENDING_DOMAINS_PER_WORKSPACE`, `SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE`, `SENDING_DOMAINS_ADDED_PER_DAY` | The limits in [Errors and limits](errors-and-limits.md#limits). |
| `PROVIDER_PROVISIONING`, `MAIL_FROM_LABEL` | How sending domains are set up ([Sending domains](#sending-domains)). |

Leave `CUSTOMER_LITE_CLOUD` unset: it turns on the managed service's behaviour.

## Updating

Pull the new version, rebuild the dashboard, apply the migrations (step 5), and deploy again (step 6). Migrations are applied before the Worker that needs them. Apply and deploy back to back, and if the deploy fails, deploy forward rather than return to the older Worker: a migration may drop a table the older one reads, as `0033_drop_approvers` does (an older Worker then fails to purge a workspace and, with `email` delivery and no `ADMIN_EMAILS`, to request, show, or decide a send approval).
