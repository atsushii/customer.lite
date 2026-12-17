# 0057. Each change to a project's workflows, settings, keys, or members is recorded with who made it, and listed newest first as Recent changes

- Status: Proposed. Accepted by the maintainer on 2026-11-23 and not reopened: that the dashboard's Overview shows Recent changes, from a record of who changed what; and that key, member, and send approval setting changes, as part of ADR 0026's audit log, are listed only to admins.
- Date: 2026-11-23
- Amends: [ADR 0026](0026-api-keys-roles-and-mcp-scopes.md) (Accepted: the audit log starts as `workspace_changes`, read by admins), [ADR 0044](0044-optional-send-approval-with-pause-and-rollback.md) (Proposed: its live changes become kinds of this ADR's changes, `liveChanges.list` becomes `changes.list`, saving a version is recorded, and `send_approval_setting_changes` becomes a kind of workspace change), [ADR 0047](0047-analytics-facts-and-reports.md) (Proposed: "went live" can read the latest change that made a version live), [ADR 0056](0056-list-pagination-by-keyset-newest-first.md) (Proposed: for `changes.list`, its guarantee holds for the changes committed before each page is read), [ADR 0041](0041-users-memberships-and-the-user-principal.md) (Accepted: member changes are recorded before the members page)

## Context

The user's own AI makes most changes through MCP ([ADR 0031](0031-mcp-surface.md)). A person who opens the dashboard needs to see what it did, and when, without opening each workflow. The maintainer chose on 2026-11-23, after a review of the dashboard against an established messaging tool, to build a Recent changes feed on the Overview.

[ADR 0044](0044-optional-send-approval-with-pause-and-rollback.md) (Proposed) designs a record of each change of a workflow's live version (`workflow_live_changes`, `liveChanges.list`, plan row P2), with a principal reference of who made it. It records nothing else: "Who saved a version is not recorded separately". A feed of what the AI did needs more than what went live: with approval on, what the AI saved and asked to make live is what waits for the person.

Facts at `f0a15a9`:

- Nothing records who made a change. A send approval records its deciding approver. An API key records its creator (`api_keys.created_by`) and when it was revoked, not by whom. A membership records when it was created; a removal deletes it.
- Workflows, versions, send approvals, and the project's tracking settings are in the project store. API keys, memberships, and workspaces are in the control plane ([Data placement](../architecture.md#data-placement-and-retention)).
- Handlers know their caller as `ActingCaller` (`core/src/actions/define.ts`): a project key by its ID, a session by its user, an MCP grant by its ID and its user. An approval is decided through a mailed link by an approver of the control plane's `approvers` table ([ADR 0033](0033-send-approval-by-a-human.md)).
- `apiKeys.*` and `members.*` are session-only, and their stores already take the acting user. `apiKeys.list` needs the `admin` role; `members.list` any member's session.
- `projects.setTracking` writes the settings even when they are unchanged, and `members.setRole`'s update matches a member who already has the role; a guard that the role differs would turn that call into a false `last_admin` refusal (`adapters/cloudflare/src/workspace-store.ts`).
- For a project action, dispatch reads the caller's role in `core/auth` (`findProjectRole` for a session, `findMembershipRole` for a grant) and checks its rank against the action's role; for a grant, it also checks the action's scope against the grant's scopes and those `GRANT_SCOPES_OF_ROLE` gives the role. A project key holds every API scope, so a rule that keeps something from keys checks the credential, not the scope. A session's role is read and then dropped (`projectScopeOfUser` answers the scope only).
- The match of a project key (`ApiKeyMatch`) carries its ID only, not its prefix or last four.
- Pause, resume, rollback, stop, and the send approval setting are not built. `workflows.setTracking` is being built.
- [ADR 0026](0026-api-keys-roles-and-mcp-scopes.md) (Accepted) gives each workspace an audit log in D1, kept about one year, then archived to R2. It is not built.

## Decision

### Terms

A **change** is one append-only row recording one change someone made to what a project does or who can reach it, and who made it. A **workspace change** is a change stored in the control plane, because it is made there. **Recent changes** is the Overview's view of a project's changes. The **live kinds** are `activated` and `published`, and, when they are built, ADR 0044's `rolled_back`, `paused`, `resumed`, `stopped`, and ADR 0048's `concluded`.

### What is recorded

A change is written by the transaction that makes it (in D1, a statement of the same batch; on Postgres, the same transaction), and only when the call changes state: a call that leaves everything as it was records nothing, and a transaction that aborts records nothing.

| Kind | When | Fields |
| --- | --- | --- |
| `version_saved` | `workflows.upsert` makes a version, the first one included | workflow, version |
| `approval_requested` | `workflows.activate` creates a pending send approval | workflow, version, approval |
| `activated`, `published` | a version goes live: activation (the epoch increments) or publishing ([ADR 0033](0033-send-approval-by-a-human.md)), by `workflows.activate` or by an approval | workflow, live version before (null when none was live) and after, activation epoch, approval (null when none made it) |
| `approval_declined` | an approver declines | workflow, version, approval |
| `tracking_changed` | `projects.setTracking` changes the project's settings, or `workflows.setTracking` a workflow's | workflow (null for the project's), the settings after |
| `api_key_created`, `api_key_revoked` | `apiKeys.create`, `apiKeys.revoke` of a key not yet revoked | key, its prefix and last four characters |
| `member_added`, `member_role_changed`, `member_removed` | `members.add`, `members.setRole` to another role, `members.remove` | user, role after (none for a removal) |

- Not recorded: a rename alone (it makes no version and changes nothing a workflow does); a repeated `workflows.activate` that reuses the pending approval and sends new links; settings or a role set to the values they have; the memberships `workspaces.create` and an installation admin's sign-in write (they follow creation or `ADMIN_EMAILS`, not a call that chose them; on a self-hosted installation that write can make an existing member an admin of every workspace, which only the history of `ADMIN_EMAILS` shows, an accepted gap until that write, and the undo the sign-in runs when a first session fails, record themselves with principal `operator`, since the operator's configuration chose them); MCP grants, which are consented and ended outside the API (open, below); operator writes ([ADR 0035](0035-sender-replication-and-operator-endpoints.md)), except the one below; how a send approval ends other than by a decision (expired, cancelled, superseded), which its status already shows; an approval of a version already live, which makes nothing live and whose approval records its approver; a replay that answers an earlier call's result (an idempotency key, a confirmed call retried).
- An action built later that changes what a project does or who can reach it (stop, broadcasts, sending domains, templates, sources, destinations) adds its kind, and its failing test, in the pull request that builds it, or is listed here as not recorded.
- ADR 0044's other live kinds join with ADR 0044's fields when they are built. A change of the workspace's send approval setting is a workspace change of kind `send_approval_setting_changed`, in place of ADR 0044's `send_approval_setting_changes` table, through the operator endpoint (principal `operator`) as through `workspaces.setSendApproval`, so every change of the setting stays recorded, as ADR 0044's Accepted section requires. Amended 2026-11-24 by [ADR 0060](0060-send-approval-off-by-default-now.md): the operator endpoint is not built, so every change of the setting is by the admin's `user`.
- `approval_requested` is recorded when the approval is created, before its links are delivered: a request whose delivery failed is listed, and the retry that delivers it records nothing more.
- A change holds IDs, versions, roles, setting values, and a key's prefix and last four characters, which ADR 0026 allows in any response. It never holds a key, a secret, an address, a name the user chose, or a definition. An approver's ID is the one `sendApprovals.get` already answers as `decidedBy`; on a self-hosted installation an installation admin's approver ID is derived from their address without a key (`core/src/approvals/approvers.ts`), so it can confirm a guessed address, and keying that derivation is a follow-up that changes it for every reader at once. With `response` delivery (development), the approver is `caller`, which names no person ([ADR 0007](0007-core-invariants.md), [ADR 0032](0032-no-personal-data-or-secrets-in-logs.md)).

### Who made it

The principal reference of ADR 0044, with `grant` carrying its user, `operator` carrying no ID, and `system` to come, is

`{ kind: "project_key", id } | { kind: "user", id } | { kind: "grant", id, userId } | { kind: "approver", id } | { kind: "operator" }`, and `{ kind: "system" }` with the first change the system makes itself (ADR 0024's automatic pause of a stream), so such a change is recorded as the system's, never as no one's or as an operator's

- It is derived from `ActingCaller` in one function: `api_key` is `project_key` with the key's ID, `session` is `user`, and `oauth_grant` is `grant` with the grant's ID and its user's, so a person reads whose assistant connection made a change without a lookup no action offers. An approval link gives `approver` with the approver's ID; ADR 0044's operator endpoint gives `operator`.
- It reaches each command in the command's input (ADR 0044 said "with the scope"). API handlers take it only from that function, whose result type has no `approver` or `operator`; a command decided through an approval link derives `approver` from the link it opened, never from its input. A command run outside an API action (a job, an operator route) records `system` or `operator` itself; `approver` is never taken from an input.
- A workspace change made through `apiKeys.*` or `members.*` is always a `user`'s, since only sessions call them.

### Where it is stored

- **Project store:** the changes of workflows, approvals, and tracking, in `changes`, keyed by `project_id` like every table, with an index on `(project_id, created_at, id)`.
- **Control plane:** the workspace changes (API keys, members, and the send approval setting), in `workspace_changes`, with the workspace, the project for a key's change and null for the others, and an index on `(workspace_id, project_id, created_at, id)`.
- In D1, the change is an `INSERT … SELECT … WHERE` placed before the write in the write's batch. Its condition is the write's own (the row exists, the guards that let the write through) plus that the value differs: a role other than the new one, a key not yet revoked, a member not yet added. So it is written exactly when the write changes a row, and the write itself is unchanged: `members.setRole` to the member's role still answers `updated` and records nothing. D1 counts the rows an update matches, not the rows it changed, so a condition read after the write cannot tell. Both statements of a write are built from one guard per write, so a guard added to the write is added to its change, and a test per refusal checks that a refused write records nothing. On Postgres, the same comparison in the same transaction, which must take a lock on the workspace row or run serializable, so two concurrent revokes or adds record one change. In the project store, a command reads the state before it writes it: `projects.setTracking` compares the input with the settings in effect (`DEFAULT_TRACKING` while unset).
- Two tables, because a change is recorded where it is made, and a write to another store would not be atomic with the change.
- `workspace_changes` is the first part of ADR 0026's audit log: later kinds of that log join it, and `changes.list` lists only the kinds this ADR names; a later kind is listed only when its ADR says so, and a kind it does not list is stored, like the copies below, where `changes.list`'s index range never passes over it. A change of the send approval setting is itself a row of the log, so ADR 0044's outbox copy of it is not made. The project store's changes are copied to the audit log through the outbox, idempotent on the row's ID, when the audit log is built, as ADR 0044 decides. A copy is stored so that `changes.list`'s index range never passes over copies (a table of its own, or a column that leads the index); which is decided when the audit log is built.
- ADR 0044's `workflow_live_changes` is the project store's `changes`: rollback reads its live kinds, and the index on `(workflow, epoch)` comes with rollback.
- A change's ID has the prefix `chg_`; its time is `createdAt`, the command's clock in the transaction that writes it.
- `changes.list` reads from the control plane only the changes made there, never the audit log's copies of project-store changes, so a change is listed once.

### Reading it

`changes.list` `{ limit?, cursor? }` replaces ADR 0044's `liveChanges.list`:

- An `api` action of target `project`, principal `any`, scope `read`, role `member`, annotated read-only and idempotent.
- It lists the project's changes and those of its workspace that are of the project or of no project, newest first, by [ADR 0056](0056-list-pagination-by-keyset-newest-first.md): by `createdAt` and then the ID, descending; `limit` 1 to 100, 50 by default; a cursor named `changes`. A page reads at most `limit + 1` rows after the cursor's position from each of three index ranges, the project store's and the control plane's of the project and of no project, and merges them, so it reads at most `3 × (limit + 1)` rows whatever the size of either store or the number of projects. For a caller who may not see workspace changes, the control-plane ranges are not read at all, so neither a page's rows, its length, nor its cursor depend on a change it may not see.
- If either store's read fails, the call fails: it never answers a page from one store, whose cursor would pass over the other's rows.
- The two stores stamp their times apart, and concurrent writes can commit out of the order of their times, so a change can commit after changes with newer times. It is listed in its place by time, below changes already read: a later page of the same walk lists it only if its place is past the cursor, and a reader that re-reads from the first page and stops at a change it has seen misses it. It is accepted for a feed: ADR 0056's guarantee, no row repeated or skipped, holds for the changes committed before each page is read. A reader that polls for what is new reads from the first page on until it passes the newest change it saw by a minute, and drops IDs it has seen; the action's description says so.
- The project-store kinds are listed to every caller of `changes.list`. The workspace changes (keys, members, the send approval setting) are part of ADR 0026's audit log, which is an admin's: they are listed only to an admin's session, or an MCP grant whose permission (ADR 0026's scope ∩ role, with the user's current role) includes `admin`, and never to a project key, which reaches no key or member action. Everyone else reads the project-store kinds only. That an admin's grant reads this history, while `apiKeys.list` and `members.list` stay session-only, is deliberate: it is a read of IDs, not management. Dispatch already reads the caller's role to check the action; it passes the handler that role and, for a grant, its scopes that the role allows, and the handler reads no role of its own, so a grant whose user is no longer an admin sees no workspace change.
- The page says whether workspace changes were included: `workspaceChanges` is `included` or `admin_only`, so a reader can tell "none" from "not shown to you".
- Each change has `id`, `createdAt`, `kind`, its fields as above, and `by`, the principal reference.
- ADR 0044's `workflowId` filter is added when the workflow page or rollback needs it.

### How long it is kept

- About one year, 13 months in both stores: a project-store change older than that is deleted by the store's retention job, and a control-plane one archived to R2 as ADR 0026 decides, when those jobs are built; until then changes are kept. They are few and small, one per call that changes something.
- ADR 0044's exemption holds: a live kind with a workflow is kept while its epoch is its workflow's current one, since rollback reads it. A project's pause or resume has no epoch and is not exempt.

### Tenant scope

- The project store holds only its project's changes. The control-plane read takes the workspace and project from the `ProjectScope` and returns only rows of that workspace that are of that project or of none. No input names a project or a workspace.
- `changes.list` gets the isolation case of every project action: another project's and another workspace's changes are never listed, and a cursor from another project positions nothing it can reveal (ADR 0056).

### Recent changes on the Overview

- The Overview shows the newest changes under Needs review: what changed, who made it, and when, each linking to what it changed (the workflow or its version, the tracking settings, the API keys, the members). It reads `changes.list`.
- A member's Overview lists no key or member changes, and says, from `workspaceChanges`, that an admin sees them.
- A change made by the person signed in reads as "you", and one by their own grant as "your assistant connection". Another user's grant reads as an assistant connection of its user. A change by a key reads as an API key; to an admin, with its prefix and last four from `apiKeys.list`. An approver reads as an approver. A user is named from `members.list`; one no longer a member reads as a former member, never as an ID alone. A kind the page does not know reads as a change, with who made it and when.

## Consequences

- A person sees what their AI saved, asked to make live, made live, and changed, and who approved or declined it, in one list. The AI reads the same list through MCP.
- New state: `changes` in the project store and `workspace_changes` in the control plane, each a migration. Every command that makes a recorded change takes a principal reference. Nothing is backfilled: the record starts empty.
- One new `api` action, `changes.list`, with REST, MCP, OpenAPI, docs, and an isolation case ([ADR 0005](0005-api-and-mcp-parity.md)). ADR 0044 now has seven new actions besides it, not eight.
- ADR 0044's P2 is built by C1, without the `(workflow, epoch)` index, which comes with rollback (P4). C2 builds the table that P1's `send_approval_setting_changes` becomes.
- [ADR 0047](0047-analytics-facts-and-reports.md)'s "went live" can read the time of the latest `activated`, `published`, or `rolled_back` change that made the version live (a pause and resume does not), for versions that go live after the record exists; earlier versions, and versions whose live change retention has removed, keep `firstRunAt`, and the report says which.
- Member changes are recorded now, ahead of the members page that [ADR 0041](0041-users-memberships-and-the-user-principal.md) says brings their audit entries.
- A member's change lists with every project of its workspace; a workspace has one project until suppression is replicated across projects ([ADR 0041](0041-users-memberships-and-the-user-principal.md)).
- Open: whether connecting and ending an MCP grant are changes; whether an approval decided once approvers are admin users ([ADR 0041](0041-users-memberships-and-the-user-principal.md)) is recorded as `approver` or `user`; whether a change of the definition records what changed (a diff is derived from the two versions today); a cap or rate limit on recorded control-plane writes per workspace, since a role toggled in a loop writes a row per call to the shared control plane.

## Build

| Row | Builds | Failing tests first |
| --- | --- | --- |
| C1 `feat: record a project's changes and list them` | `changes` in the project store; the principal reference from the caller to each command; the project-store kinds; `changes.list` | each kind is written exactly once by the transaction that makes the change, with its principal (`project_key`, `user`, `grant` with its user, `approver`); a rename, a resend of links, and tracking set to its values write none; an aborted command writes none; no change, response, or log holds a key, a secret, or an address; pages are newest first, with no row repeated or skipped as newer changes are added; another list's cursor is refused; the isolation case; parity on REST and MCP |
| C2 `feat: record API key and member changes` | `workspace_changes` in the control plane; the key and member kinds; dispatch passes the handler the caller's role and a grant's permission; `changes.list` merges both stores and says `workspaceChanges` | each kind is written once in the batch of its write, with the acting user; a revoke of a revoked key, a role set to the member's role (which still answers `updated`), an add of a member already added, a removal of a non-member, a replayed `apiKeys.create`, and a refused write write none; pages merge both stores newest first, and a change is listed once, also when changes of both stores share a time at a page boundary; a page reads no more than its bound in a workspace with two projects; a failed control-plane read fails the call; for every caller that reads `admin_only` (a member's session, a member's grant, an admin's grant without `admin`, a grant whose user is now a member, and a project key), the control plane is not read, so pages are full while more changes exist and no cursor names a workspace change; a refused write of each guard records nothing; an admin's session and an admin's grant with scope `admin` see the workspace changes and `workspaceChanges: "included"`, while an admin's grant without `admin`, a grant with `admin` whose user is now a member, a member's session, a member's grant, and a project key do not and read `admin_only`; another workspace's and another project's key changes are never listed, and member changes are listed with the project; no change, response, or log holds a key, its hash, or an address |
| C3 `feat(dashboard): Recent changes on the Overview` | the Overview section under Needs review | each kind reads as what changed and links to it; "you", "your assistant connection", another user's assistant connection, a key (with its prefix and last four to an admin), an approver, a former member, and an unknown kind read as above; a member's page says an admin sees key and member changes; an empty record says so; a refusal is shown as other Overview sections show one |

Amendment (2026-11-26, [ADR 0062](0062-sender-protection-and-auto-pause.md)): the kinds `sending_held` and `sending_hold_lifted` (with the cause and the stream) and `kill_switch_changed` (with the value after) are added, and `changes.list` lists them. A rate hold and its lift are project changes in `changes`, by `{ kind: "system" }` and `{ kind: "operator" }`. A tenant hold and its lift are workspace changes by `{ kind: "system" }`, and a kill switch change a workspace change by `{ kind: "operator" }`; workspace changes stay listed only to admins, and `sending.get` shows any hold to every reader.

Amendment (2026-11-26, pending [ADR 0064](0064-closing-and-purging-a-workspace.md), Proposed): a purged workspace's `changes` and `workspace_changes` are deleted at the purge, not kept for their retention.

Amendment (2026-11-27, pending [ADR 0070](0070-workspace-invitations.md), Proposed): three workspace change kinds of no project, listed to admins: `invitation_issued` (invitation, role; a re-issue included, whether or not its mail then reaches the mail service), `invitation_revoked` (invitation), and `invitation_accepted` (invitation, user, role), the last by the invitee. They carry IDs and roles only, never an address; an accept records `invitation_accepted` alone, not also `member_added`; a retried accept records nothing; an issue records its change after its write, found by the new token's hash, so its limits do not count it and a refused issue records none; and the revocation of a pending invitation by `members.remove` or `members.add` is part of its `member_removed` or `member_added`.

Amendment (2026-11-30, [ADR 0041](0041-users-memberships-and-the-user-principal.md)'s amendment of that date): an approval decided by an admin through their link is recorded as `approver`, with the admin's user ID as the ID. The open item above is closed.
