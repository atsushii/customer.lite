# 0026. Workspace roles, project API keys, and MCP grant scopes

- Status: Accepted
- Date: 2026-11-08

## Context

[ADR 0005](0005-api-and-mcp-parity.md) requires scoped API keys and OAuth for MCP, and left scope names open. Keys used in browsers and mobile apps are public and will be abused. Users with several projects connect one AI assistant.

## Decision

Workspace roles:

| Role | Can |
| --- | --- |
| owner | everything an admin can, plus billing, deleting or transferring the workspace, sending domains, and managing admins |
| admin | everything a member can, plus members, API keys, webhook secrets, activating and stopping workflows, export and bulk delete, and the audit log |
| member | drafts, test runs, viewing and editing data |

Amendment (2026-11-19, [ADR 0041](0041-users-memberships-and-the-user-principal.md), decided by the maintainer): there is no `owner` role. The workspace roles are `admin` and `member`. Everything the owner row lists (billing, deleting the workspace, sending domains, managing admins) is `admin`'s, and transferring the workspace goes away with the role. A workspace always keeps at least one admin. Where this ADR, its amendments included, says owner, read admin. ADR 0041 is now Accepted, so the amendment below that is marked pending it holds.

Project API keys:

| Prefix | Kind | Access |
| --- | --- | --- |
| `cl_sk_` | secret | full API for the project |
| `cl_rk_` | restricted | the scopes chosen at creation |
| `cl_pk_` | publishable | events for existing customers and anonymous events only |
| `cl_whsec_` | webhook signing secret | signs our outbound webhooks so receivers can verify them |

Amendment (2026-11-13, [ADR 0033](0033-send-approval-by-a-human.md)): send approval link secrets carry the prefix `cl_apsec_`. They are not API keys; the prefix lets log redaction and secret scanners recognize them.

Amendment (2026-11-27, pending [ADR 0070](0070-workspace-invitations.md), Proposed): workspace invitation tokens carry the prefix `cl_inv_`, for the same reason; they are not API keys.

Amendment (2026-11-13, [ADR 0036](0036-one-click-unsubscribe-links.md)): one-click unsubscribe tokens carry the prefix `cl_unsub_`, for the same reason. They are not API keys either.

- Publishable keys cannot create customers or change emails, accept only allowlisted event names, and are rate limited per key and per IP with a daily cap. Their events are tagged with their provenance and cannot trigger send-capable workflows or satisfy conditions unless the workflow opts in. Optional HMAC identity verification lets the user's backend vouch for a customer ID.
- Every key and secret is returned in plaintext only in the response that creates it (creation or rotation) and is redacted everywhere else: other API and MCP responses, logs, and step logs show only its prefix and last four characters. Keys and secrets are prefixed so secret scanners recognize them. API keys are stored hashed and record a coarse last-used time; `cl_whsec_` secrets are stored encrypted because signing needs the plaintext ([ADR 0021](0021-secrets-at-rest.md)). Key lookups use a short-TTL cache. Rotation supports an overlap period, and keys can expire.

MCP grants:

- Scopes are `read`, `write`, `send`, and `admin`. A grant is bound to one project.
- The effective permission of every request is the grant's scope intersected with the user's current role, computed per request, so a demoted user loses access immediately.

Audit log:

- Each workspace has an audit log in D1, kept about one year, then archived to R2.

## Consequences

- The OAuth implementation is in [ADR 0025](0025-authentication.md), which stays Proposed until its spike passes.
- Action definitions declare both the required scope and the required role ([ADR 0019](0019-action-registry.md)).

Amendment (2026-11-18, [ADR 0040](0040-sign-in-and-sessions-with-better-auth.md)): ADR 0025 is superseded by ADR 0040, which accepts sign-in and sessions; MCP OAuth waits for its own spike of `@better-auth/oauth-provider`.

Amendment (2026-11-18, pending [ADR 0044](0044-optional-send-approval-with-pause-and-rollback.md), Proposed): pausing a workflow or a project's sending is open to `member` (scope `write`), because it is the safe direction; resuming and rolling back need `admin`, like activating. Changing whether send approval is required is an owner's, by session only.

Amendment (2026-11-18, pending [ADR 0041](0041-users-memberships-and-the-user-principal.md), Proposed): actions that need a signed-in user (workspaces, projects, API key management) stay MCP tools, and answer `forbidden` to project keys and to MCP grants. A grant reaches only actions open to every principal, with its scope ∩ the user's role.

Amendment (2026-11-20, pending [ADR 0051](0051-mcp-oauth-in-the-first-release.md), Proposed): MCP grant tokens carry the prefixes `cl_oat_` (access) and `cl_ort_` (refresh), and OAuth authorization codes `cl_oac_`; all are stored hashed, except that a refresh rotation's response is kept encrypted, from rotation until it is cleared, with the auth secret (ADR 0051, amending [ADR 0021](0021-secrets-at-rest.md)). The user chooses a grant's project and scopes on the consent page, within the scopes their role allows, with `read`, `write` and, where the role allows it, `admin` preselected (ADR 0051's amendment of 2026-11-29).

Amendment (2026-11-23, [ADR 0057](0057-a-change-record-for-recent-changes.md); that only admins read it is the maintainer's decision of 2026-11-23, Accepted, and the rest is Proposed): the audit log starts as the control plane's `workspace_changes`, which records API key, member, and send approval setting changes with who made them. Only an admin's session, or a grant whose scope ∩ role includes `admin`, reads it, through `changes.list`; the archive to R2 comes with its retention job.

Amendment (2026-11-24, built with the API keys page, Proposed): the coarse last-used time is built, and keys get names. A request authenticated by a key records its use only when the recorded one is at least five minutes old, with one conditional `UPDATE`, scoped by project, that leaves a later recorded use as it is: a busy key changes its row at most once per five minutes, and of concurrent requests that read the same old time each sends the statement but only the first changes the row; `apiKeys.list` shows it as `lastUsedAt`, up to five minutes behind the latest use, null until first use. The write is awaited in the request on every target. A failed one is logged and does not refuse the request; the recorded time then stays old, so each request with that key tries again until a write succeeds, and the bound of one write per interval holds only while writes succeed. It is not deferred to `waitUntil`, which the Node target does not have, so both targets behave the same. When the short-TTL lookup cache comes, it must hold the time a request wrote too, or every request while a stale time is cached sends a statement that changes nothing; the conditional write keeps the data right either way. `apiKeys.create` takes an optional `name` for people (omitted or null for none) (1 to 100 characters after trimming, one line, no control, format, or separator characters, as a workspace name, and no credential prefix, so a pasted secret is refused rather than stored for good), not unique, shown in `apiKeys.*` views; it cannot be changed, so a key made without one, every key made before this amendment included, keeps none until it is replaced. Names are not recorded in `workspace_changes`, whose API key entries keep naming a key by ID, prefix, and last four characters: as ADR 0057 decides, the change record holds no text a person wrote, and a reader looks a key's name up by its ID in `apiKeys.list`.

Amendment (2026-11-26, pending [ADR 0064](0064-closing-and-purging-a-workspace.md), Proposed): a purged workspace's audit rows are deleted at the purge, not kept for the year above.
