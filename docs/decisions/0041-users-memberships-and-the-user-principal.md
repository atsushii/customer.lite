# 0041. Users, workspace memberships, and the user principal of API actions

- Status: Accepted
- Date: 2026-11-19 (proposed 2026-11-18)
- Amends: [ADR 0013](0013-workspace-budget-and-plan-limits.md), [ADR 0016](0016-time-based-triggers.md), [ADR 0019](0019-action-registry.md), [ADR 0026](0026-api-keys-roles-and-mcp-scopes.md) (two workspace roles, `admin` and `member`; no `owner`), [ADR 0033](0033-send-approval-by-a-human.md), [ADR 0039](0039-runtime-sending-domain-provisioning.md), [ADR 0040](0040-sign-in-and-sessions-with-better-auth.md), and [ADR 0044](0044-optional-send-approval-with-pause-and-rollback.md) (see Consequences)

## Context

Every `api` action today is authenticated by a project key: `core/auth` mints the `ProjectScope` from the key's project, and the action's `auth` is always `"api_key"` ([ADR 0019](0019-action-registry.md)). Sign-in ([ADR 0040](0040-sign-in-and-sessions-with-better-auth.md)) adds users. Users belong to workspaces with roles ([ADR 0026](0026-api-keys-roles-and-mcp-scopes.md)) and may reach several projects. Some actions have no project at all: creating or listing workspaces, which the open items list as not fitting the `ProjectScope` contract. Others act on a workspace: the sending-domain actions of [ADR 0039](0039-runtime-sending-domain-provisioning.md). Some must never be done with a project key. An AI assistant or a leaked key that could mint keys or create workspaces would escape the limits that send approval relies on ([ADR 0033](0033-send-approval-by-a-human.md)). Approvers are operator-provisioned addresses until users exist (ADR 0033). Suppression is still kept per project, which is acceptable only while each workspace has one project.

## Decision

### Tables

In the control plane, next to the `users` table of ADR 0040:

- `memberships(workspace_id, user_id, role, created_at)`: primary key `(workspace_id, user_id)`, an index on `user_id`, and `role` one of `admin`, `member`.
- A workspace always keeps at least one `admin`. Removing or demoting a member is one conditional statement, so concurrent requests cannot remove the last two admins at once. For example:

  ```sql
  DELETE FROM memberships
  WHERE workspace_id = ?1 AND user_id = ?2
    AND (role <> 'admin'
         OR (SELECT count(*) FROM memberships WHERE workspace_id = ?1 AND role = 'admin') > 1)
  ```

  No row changed answers `conflict`. This relies on D1's single writer; on Postgres the statement locks the workspace row (`SELECT … FOR UPDATE`) first.
- `workspaces` gains `name` and `created_by`. `api_keys` gains `created_by`, a user ID; it is null for keys made before users.

### Roles

A workspace has two roles, where [ADR 0026](0026-api-keys-roles-and-mcp-scopes.md) had three:

| Role | Can |
| --- | --- |
| `admin` | everything a member can, plus members and admins, API keys, webhook secrets, activating and stopping workflows, export and bulk delete, the audit log, sending domains ([ADR 0039](0039-runtime-sending-domain-provisioning.md)), whether send approval is required ([ADR 0044](0044-optional-send-approval-with-pause-and-rollback.md)), the workspace's settings, billing, and deleting the workspace |
| `member` | drafts, test runs, viewing and editing data |

- There is no `owner` role, decided by the maintainer on 2026-11-19. ADR 0026's owner powers belong to `admin`. The product is for indie developers working alone or in small teams ([ADR 0014](0014-pricing-and-positioning.md)), where a third tier adds a concept, a transfer flow, and more role checks without a separate person to give it to.
- Trade-off: any admin can remove or demote another admin, and can change the dangerous settings (sending domains, send approval, billing, deleting the workspace). This is accepted for small teams. Only the last admin cannot be removed.
- Workspace-level powers that bill, destroy, or govern the workspace are session-only. Billing, deleting the workspace, changing workspace settings (`workspaces.setSendApproval` among them), and managing memberships are `principal: "user"` actions, so no project key and no MCP grant reaches them, whatever its scope. Every later workspace-level action that is destructive or touches billing follows this rule. The one deliberate exception is `sendingDomains.add`, `sendingDomains.verify`, and `sendingDomains.remove`, which stay `principal: "any"` as [ADR 0039](0039-runtime-sending-domain-provisioning.md) decides, because no action sets `verified`; only SES does, after the domain's DNS proves control. Dropping `owner` therefore gives keys and grants, as a category, no reach they did not have. Within a team, though, the users whose grant with scope `admin` can write sending domains grow from the owners to every admin, and the users who hold the session-only powers grow the same way.
- A separate top tier can be added later by a new ADR without a hard migration: the last-admin rule keeps an admin in every workspace, and `workspaces.created_by` names the user who created it.

### Principals

A request has one principal:

| Principal | From | Gives |
| --- | --- | --- |
| `project_key` | `Authorization: Bearer cl_sk_…` | the key's project and workspace, and the key's API scopes; no role |
| `user` | the session cookie, through `SessionVerifier` | the user, and every API scope the user's role in the selected workspace allows |

An MCP OAuth grant, when built, acts as its user. It is bound to the grant's one project and that project's workspace. Its permission is the grant's scopes intersected with the user's role ([ADR 0026](0026-api-keys-roles-and-mcp-scopes.md)). It is accepted only by `any` actions. A `user`-only action needs a session, so an assistant holding a grant can no more create keys, workspaces, or projects than one holding a key.

### What an action declares

`ApiAction` gains three fields, and `principal` replaces `auth: "api_key"`:

- `principal: "project_key" | "user" | "any"`: who may call it. `user` means a session. `any` accepts a key, a session, or a grant. Any other caller gets `forbidden`.
- `target: "project" | "workspace" | "actor"`: what the handler acts on.
  - `project` handlers receive a `ProjectScope`, as today.
  - `workspace` handlers receive a `WorkspaceScope`.
  - `actor` handlers receive an `ActorScope`, which holds the user ID only.
- `role`: the least role a session or grant needs (`admin` > `member`). It is checked on every request against the current membership, so a demotion applies at once. `scope` stays the API scope a key or grant needs.

Valid combinations:

| Target | `project_key` | session | grant |
| --- | --- | --- | --- |
| `project` | its own project, by `scope` | the header's project, by `role` | its project, by `scope` ∩ `role` |
| `workspace` | its project's workspace, only for actions whose `scope` is `read` | the header's workspace, by `role` | its project's workspace, by `scope` ∩ `role` |
| `actor` | never | yes | never |

So, on [ADR 0039](0039-runtime-sending-domain-provisioning.md)'s actions (`target: "workspace"`, `principal: "any"`):

- `sendingDomains.list` and `sendingDomains.get` (`scope: read`, role `member`) are open to a project key.
- `sendingDomains.add`, `sendingDomains.verify`, and `sendingDomains.remove` (`scope: admin`, role `admin`) need an admin's session, or a grant with `admin` held by an admin.

### Selecting the project or workspace

- Inputs never carry a project or workspace ID ([ADR 0019](0019-action-registry.md)). A session names its tenant in a header:
  - `Customer-Lite-Project: <projectId>` for `project` actions;
  - `Customer-Lite-Workspace: <workspaceId>` for `workspace` actions.
- `core/auth`, the only minter of scopes, resolves it in order: the project through `ControlStore` (which gives its workspace), the user's membership in that workspace, then the role.
  - An unknown project or workspace, or one the user is not a member of, answers `not_found`, as cross-project access does.
  - A missing header answers `validation_error`.
  - A role that is too low answers `forbidden`.
- A project key and a grant ignore these headers: their project and workspace are fixed. For a grant, a header that names another tenant answers `not_found`.

### First actions

| Action | Principal | Target | Role | Does |
| --- | --- | --- | --- | --- |
| `workspaces.create` | `user` | `actor` | none | creates a workspace with the caller as `admin`, with abuse screening on the managed service |
| `workspaces.list` | `user` | `actor` | none | the caller's workspaces, and the caller's role in each |
| `projects.create` | `user` | `workspace` | `admin` | creates the workspace's project |
| `projects.list` | `user` | `workspace` | `member` | the workspace's projects |
| `apiKeys.create`, `apiKeys.list`, `apiKeys.revoke` | `user` | `project` | `admin` | project key management; the plaintext appears only in the creating response, as ADR 0026 decides |

- **Workspaces per user**: a user may create at most `MAX_WORKSPACES_PER_USER` workspaces (configuration, default 3), counted by `workspaces.created_by`, so the memberships of `ADMIN_EMAILS` admins do not count. The count and the insert are one conditional statement, and over the cap `workspaces.create` answers `workspace_limit_reached` (422), a new error code.
- **One project per workspace** until suppression is replicated across a workspace's projects: `projects.create` on a workspace that has a project answers `conflict`. The change that replicates suppression lifts this.
- The existing project actions (customers, events, workflows, send approvals) become `principal: "any"`, `target: "project"`, with the roles of ADR 0026: `member` for reading, editing data, drafts, and test runs; `admin` for activating and stopping workflows.
- Key management, workspaces, projects, and later memberships and invitations are `user` only. No key and no grant can create a key, a workspace, or a project.

### Self-hosted admins and the first user

- An `ADMIN_EMAILS` user is `admin` of every workspace of the installation, through real membership rows. They are written when such a user is created and when any workspace is created.
- The first user, made by ADR 0040's bootstrap route, has no workspace. Like any user, they create one with `workspaces.create`; the dashboard does this as its first step.

### Parity

- Every action keeps its REST route, MCP tool, OpenAPI entry, and docs ([ADR 0005](0005-api-and-mcp-parity.md)); `user`-only actions stay in MCP too.
- A `user`-only action called with a project key or a grant answers `forbidden` on both surfaces, with the same error, and its description says it needs a signed-in user. Until MCP OAuth exists, that is every MCP call to it. The parity test checks this for every `user`-only action.
- The dashboard calls the same `api` actions with its session cookie and the header ([ADR 0028](0028-frontend-and-hosting.md)).

### Approvers

- When users exist, a workspace's approvers on the managed service are its `admin` users.
  - `ControlStore.approversOf(workspaceId)` reads them from `memberships` and `users`, and the approver ID is the user ID.
  - The `approvers` table and its operator endpoint are retired in that change.
  - A workspace with no admin still answers `no_approvers`.
- Self-hosted `ADMIN_EMAILS` keeps approving. Its users are admins through membership rows, so their approver ID becomes the user ID too.
- The switch changes every approver ID, so links minted before it answer `approver_removed`. Pending approvals are requested again after the switch, which mails new links. Nothing is deployed with real approvals yet.
- Approval stays by the mailed link only.
  - The dashboard shows a pending approval's status and content (`sendApprovals.get`).
  - It can mail the links again by repeating `workflows.activate`.
  - It never approves, and there is no `api` action that approves ([ADR 0033](0033-send-approval-by-a-human.md)).

Amendment (2026-11-18, [ADR 0044](0044-optional-send-approval-with-pause-and-rollback.md)): decided by the maintainer, approvers are mailed only in workspaces whose `sendApprovalRequired` setting is on; it is off by default. Proposed in ADR 0044, not decided: `workspaces.setSendApproval` is a `user`-only `workspace` action with role `admin`, so only an admin's session changes the setting, and no project key or MCP grant can. ADR 0044's other new actions are `project` actions with `principal: "any"`.

Amendment (2026-11-19, built with the first workspace actions): `workspaces.get` is a `user`-only `workspace` action with role `member`, at `GET /api/workspace`. The path is singular because the `Customer-Lite-Workspace` header, not the path, names the workspace; later header-selected resources follow the same convention. `workspaces.create` accepts an optional `idempotencyKey`, unique per creator, and a repeated key returns the workspace the first call created.

Amendment (2026-11-19, built with member management): `members.list` (role `member`) and `members.add`, `members.setRole`, and `members.remove` (role `admin`) are `user`-only `workspace` actions under `/api/workspace/members`. `members.list` shows every member's address and role to every member of the workspace. `members.add` adds only a user who has already signed in, by the address they sign in with, and sends no mail; an address no user has signed in with answers `not_found`, and adding a member again with the same role returns them (with another role, `conflict`). An admin may demote or remove themselves, unless they are the last admin, which answers `conflict`. A member cannot leave a workspace by themselves yet; an admin removes them. Each write checks again, in its own statement, that the caller is still an admin, so an admin demoted or removed while a request is in flight cannot act once more (`forbidden`). A removal is `POST …/:userId/remove`, not `DELETE`, because ADR 0040's CSRF rule requires a JSON body on every session write, and a body on `DELETE` is not dependable across clients and proxies; later removals of a sub-resource use `POST /…/:id/<verb>` too.

Amendment (2026-11-19, the gate on adding members directly): direct adding needs no consent from the user added, and tells a workspace's admins whether an address has signed in. It is therefore enforced, not only documented: while anyone may sign in (`SIGN_IN_OPEN=true` on the managed service), `members.add` answers `forbidden` before it reads anything, and names invitations. Invitations, which the invitee accepts, replace it with the dashboard's members page, before sign-in opens to anyone and before the managed service mails admins as approvers, so that adding a user cannot make the system mail them. The residual risk is accepted: while sign-in lets in only listed addresses (`ALLOWED_EMAILS`, and `ADMIN_EMAILS` on a self-hosted installation), those users, whom the operator trusts, can still find whether another of them has signed in, and add them, until invitations exist.

Amendment (2026-11-19, `workspaces.create` replays): a repeated key is looked up by its creator and key alone, without the creator's membership. It returns the first workspace only for the same name, and while the creator is still a member of it; otherwise it answers `conflict`, which names no workspace. Before this, a replay with another name returned the first workspace (200), and a replay by a removed creator answered `workspace_limit_reached`. The name is compared with the workspace's current name, which is the first call's while no action renames a workspace; an action that renames one must store what the key was first sent with. A removed creator's workspace still counts against `MAX_WORKSPACES_PER_USER`, which counts `workspaces.created_by` as decided above.

Amendment (2026-11-20, built with the installation admins' memberships): an installation admin is a user who signed in with a verified address that `ADMIN_EMAILS` lists, so they exist only on a self-hosted installation; the cloud mode refuses the variable. Their rows are written in two places. `workspaces.create` writes them in the same batch as the workspace. Each sign-in of an installation admin, ADR 0040's bootstrap included, makes them `admin` of every workspace before their session is written: it adds the memberships they lack and promotes a `member` one. That one step covers a user's creation, an address added to the list later, and the workspaces created before this change, with nothing for the operator to run. A user who stays signed in gets the rows at their next sign-in, so the operator signs out and in again to have them at once. With the undo below, these are the only writes that span workspaces. They never remove or demote, so the last-admin rule holds. "Every workspace" includes those made by the operator before users existed. While an address is listed, `members.setRole` and `members.remove` refuse to demote or remove its user with `conflict`, which names `ADMIN_EMAILS`, checked in the same conditional statement as the write: the invariant above holds at write time instead of being undone at the next sign-in. An address removed from the list keeps its rows, which become ordinary memberships that the workspace's admins manage. To take an address's access away, the operator removes it from both `ADMIN_EMAILS` and `ALLOWED_EMAILS`. If its user was a workspace's only admin, the operator recovers the workspace by listing another address, whose user is admin of every workspace at their next sign-in. The rows carry no source column: whether a row's user is an installation admin is read from the current list at each write, which is all the refusal needs, and the source of an earlier row matters only to a bulk removal, which is open. Deriving the memberships from the variable instead of writing rows would contradict this ADR's real membership rows and is not done. If the bootstrap route removes its user because the session failed, it first undoes the sign-in step's rows, keeping any that is the only admin of a workspace with other members.

Amendment (2026-11-20, built with the projects): `projects.create` and `projects.list` are at `POST` and `GET /api/workspace/projects`, under the workspace the `Customer-Lite-Workspace` header selects. A project has an ID and a creation time, and no name yet: with one project per workspace, the workspace's name names it. `projects.create` checks again, in the same conditional statement as the one-project rule, that the caller is still an admin (`forbidden`), so concurrent calls create at most one project, and the admin check holds at write time. It accepts an optional `idempotencyKey`, unique per workspace: a replay by any admin of the workspace returns the project the key created, and a replay after a project was made without that key answers `conflict`. The new project's store receives the workspace's sender setup ([ADR 0035](0035-sender-replication-and-operator-endpoints.md)), so a project created after its workspace's domains were verified can send. Every call by a confirmed admin replicates again, a replay and a `conflict` included, and a replication that does not reach the new project answers an internal error. An internal error may therefore leave the project created; a retry finishes it, with the same key (which returns the project) or without one (which answers `conflict` once the copy is written). The action's description says so. Interim: when [ADR 0039](0039-runtime-sending-domain-provisioning.md)'s `replicate` job exists, `projects.create` writes that job in the same batch as the insert, and this synchronous step goes away. Projects get names before the one-project rule is lifted, because [ADR 0051](0051-mcp-oauth-in-the-first-release.md)'s consent screen picks a project. Lifting the rule also needs two follow-ups: the insert gets `ON CONFLICT (workspace_id, create_idempotency_key) DO NOTHING`, so a race on one key answers `duplicate` rather than an internal error, and replication is skipped or limited to the new project when the other stores already hold the current replica.

Amendment (2026-11-20, built with key management): `apiKeys.create`, `apiKeys.list`, and `apiKeys.revoke` are `user`-only `project` actions with role `admin`, at `POST` and `GET /api/api-keys` and `POST /api/api-keys/:id/revoke`, for the project the `Customer-Lite-Project` header selects. `TARGET_RULES` now allows `user` on a `project` action for them. `apiKeys.list` is `admin` too, as the table above says, so members do not see a project's keys. Only secret keys (`cl_sk_`) are created; restricted and publishable keys, expiry, rotation with overlap, and the last-used time of [ADR 0026](0026-api-keys-roles-and-mcp-scopes.md) are not built yet.
- **Stored IDs.** Keys get a stored ID (`key_` and 32 hex characters), which `apiKeys.list` shows, `apiKeys.revoke` takes, and `core/auth` returns as the key's identity. That identity is what a send confirmation binds ([ADR 0050](0050-preview-then-confirm-for-sending-actions.md)) and what the dashboard names a key by. It replaces `deriveId("key", keyHash)`, so the ID no longer depends on the hash. `0008_api_key_management` rebuilds `api_keys` with `id` NOT NULL and gives each existing key a random ID. A token previewed by such a key before the migration then answers `confirmation_invalid`, with a fresh token, once. The migration also adds `created_by` and `create_idempotency_key`.
- **The plaintext is in the creating response only.** It is `cl_sk_` and 256 random bits. Only its SHA-256 and its prefix and last four characters are stored, and every other response shows that redacted form. No log line carries it.
- **Retries.** `apiKeys.create` takes an optional `idempotencyKey`, unique per project. The plaintext cannot be shown again, so a replay answers `conflict` and names the key the first call created, which the caller revokes if the plaintext was lost.
- **Write-time checks.** Each create and revoke checks again, in the statement that writes, that the caller is still an admin of the project's workspace, as the member writes above do. A demoted admin cannot mint a key that outlives their role.
- **Revocation** takes effect on the next request. The key lookup reads `revoked_at` on every request, and there is no lookup cache yet; when ADR 0026's short-TTL cache is built, revocation must clear it. Revoking a revoked key returns it unchanged. An ID that names no key of the selected project answers `not_found`, so another project's key is never revealed. Revocation stops the key, not what it already started: a send approval a key's call requested, and the approval link `SEND_APPROVAL_DELIVERY=response` returned to it, stay decidable until they expire, since a person decides them by the link ([ADR 0033](0033-send-approval-by-a-human.md)). A send confirmation token the key previewed is refused, because confirming needs the key. Expiring a revoked key's pending approvals and links on revoke is a follow-up.

## Consequences

- This resolves the open item "workspace-level actions do not fit the `ProjectScope` contract", with the `workspace` and `actor` targets.
- The isolation fixture also runs every action as a session, with a user who is a member of workspace A only:
  - every project or workspace action naming a tenant of workspace B answers `not_found`;
  - naming the other project of A works only with a membership in A.
- `surfaces/http` gains session authentication (with the CSRF rule of ADR 0040) and the two headers. The REST and MCP authentication seams converge on one `core/auth` entry that returns the principal, as the MCP open item asks.
- Invitations, member management, and their audit log entries come with the dashboard's members page.
- With one project per workspace, the per-project daily approval-mail cap of ADR 0033 is also a per-workspace cap for now.
- This amends eight ADRs, each with an amendment line:
  - [ADR 0013](0013-workspace-budget-and-plan-limits.md): plan-limit notices go to the workspace's admins;
  - [ADR 0016](0016-time-based-triggers.md): the recipient-cap notice goes to the workspace's admins;
  - [ADR 0019](0019-action-registry.md): handlers may also receive a `WorkspaceScope` or an `ActorScope`, and `auth` becomes `principal`;
  - [ADR 0026](0026-api-keys-roles-and-mcp-scopes.md): the workspace roles are `admin` and `member`, and the owner's powers are `admin`'s;
  - [ADR 0033](0033-send-approval-by-a-human.md): approvers are the workspace's admins, from memberships, and the `approvers` table is retired;
  - [ADR 0039](0039-runtime-sending-domain-provisioning.md): the key-and-grant reach of its actions follows the table above, and the role they need is `admin`, not `owner`;
  - [ADR 0040](0040-sign-in-and-sessions-with-better-auth.md): `ADMIN_EMAILS` users are admins, and its last-owner rule is the last-admin rule;
  - [ADR 0044](0044-optional-send-approval-with-pause-and-rollback.md): `workspaces.setSendApproval` needs an admin's session.
- Amendment lines in [ADR 0026](0026-api-keys-roles-and-mcp-scopes.md) and [ADR 0031](0031-mcp-surface.md) record the MCP exposure of `user`-only actions, written while this ADR was Proposed.

Amendment (2026-11-20, pending [ADR 0051](0051-mcp-oauth-in-the-first-release.md), Proposed): an MCP grant is the `oauth_grant` credential of the `user` principal, accepted only by `any` actions, so workspace-level and `user`-only actions stay session-only.

Amendment (2026-11-21, decided by the maintainer, built with it): creating a workspace also creates its one project. `workspaces.create` writes the workspace, its admins, and its project in one transaction, and answers the workspace with `projectId`, the project a session then names in the `Customer-Lite-Project` header. The project has no idempotency key of its own: the workspace's key covers both, so a replay returns the same workspace and project and writes no second project; a workspace the transaction inserts has no project yet, so the one-project rule holds without a check of its own. As `projects.create` does, the call then replicates the workspace's sender setup to the new project ([ADR 0035](0035-sender-replication-and-operator-endpoints.md)), on a replay too (only its creator, while still a member, can replay it), since the copy is idempotent and holds only the workspace's own setup. A replication that does not reach the new project answers an internal error with the workspace created: a retry with the same key finishes it, and without a key a retry creates another workspace and the operator's resync finishes the first. A replay of a key whose workspace was created before this amendment and still has no project answers `conflict`; an admin creates that project with `projects.create`, which stays for such workspaces and answers `conflict` in every workspace that has a project. Against the 2026-11-20 projects amendment, a new workspace no longer starts without a project, and the interim synchronous copy covers `workspaces.create` too: once ADR 0039's `replicate` job exists, `workspaces.create` writes that job in its batch as `projects.create` will. Against the 2026-11-19 replays amendment, a replay can now also answer `conflict`, for a workspace created before this amendment.

Amendment (2026-11-23, [ADR 0057](0057-a-change-record-for-recent-changes.md), Proposed): member changes (added, role changed, removed) are recorded in the control plane's `workspace_changes` from ADR 0057's row C2, ahead of the members page, which can read them; invitations' entries still come with that page.

Amendment (2026-11-27, pending [ADR 0068](0068-organization-billing-and-plan-changes.md), Proposed): billing (the subscription, plan changes, payment methods, and invoices) belongs to the workspace's organization and is managed by the organization's admins, so "billing" in the role table above no longer applies to the workspace `admin`. A workspace admin still buys credit packs for that workspace ([ADR 0063](0063-budget-before-billing-and-credits.md)). Creating a workspace creates its organization in the same write, with the creator as its admin, and a replay of the creation answers the same organization. An organization keeps at least one admin, as a workspace does, also when it has no workspace; being an organization's admin is a membership that keeps the user when their last workspace is purged, and such a user reaches their organization's billing page without being sent to create a workspace first.

Amendment (2026-11-27, pending [ADR 0070](0070-workspace-invitations.md), Proposed): invitations are `invitations.create`, `invitations.list`, and `invitations.revoke` (session-only `workspace` actions, role `admin`) and `invitations.accept` (a session-only `actor` action), by a mailed single-use link that only the invited address can accept, while its inviter is still an admin. While a list restricts sign-in, an address it does not name may also sign in while it holds a pending invitation from a listed admin, or while its user is still a member of a workspace that an invitation let it into (accepted while the list did not name it and before it was a member) and that workspace has a listed admin. Such a user may not create a workspace, invite, add a member, or change the role of or remove another member; they may still change their own role or remove themselves. While a list restricts sign-in, `members.add` adds only an address the list names; any other answers `not_found` and nothing is written. `members.add` and `members.remove` also revoke a pending invitation to the address, and `members.remove` deletes its accepted one. `members.add` keeps its gate, and the dashboard invites instead of adding directly.

Amendment (2026-11-30, built with admins as approvers): what "Approvers" above decides is built, with these choices.

- **Who.** `ControlStore.approversOf` answers the workspace's current `admin` memberships whose user's address is verified, as `{ id: user ID, email }`, the same users other system mail to a workspace's admins goes to. It is read on every request: by `workflows.activate` to choose who is mailed, and by the view and the decision of a link after its secret matched. So an admin demoted, removed, or deleted after the mail is refused with `approver_removed` from the next request on (a role read before the change may still decide the request it was read for), and an admin of another workspace never decides. An admin who is demoted and made an admin again is an approver again, and a link of theirs still decides unless a request in between deleted it; a request made while they are not an admin, and not refused (by the cap, with `no_approvers`, or otherwise), deletes it, as before. An admin whose address sign-in no longer admits (off the list, and let in by no invitation, [ADR 0070](0070-workspace-invitations.md)) is not an approver either, though still a member, by the rule sessions and MCP grants follow: a link is refused while they are, and the same for former `ADMIN_EMAILS` users, whose admin rows stay, once that variable is unset. Sign-in that admits nobody, or whose list cannot be read because its settings are invalid, has no approvers without `ADMIN_EMAILS`; go-live's moment between deleting `ALLOWED_EMAILS` and setting `SIGN_IN_OPEN` is one. A link refused for that works again once its admin is admitted. A link is its user's, not its address's: if a user's address changes, which nothing in the product does today, the link mailed to the old one decides until it expires or is requested again.
- **Where.** The managed service, and a self-hosted installation with `email` delivery and no `ADMIN_EMAILS`.
- **Self-hosted `ADMIN_EMAILS` does not change.** Against "their approver ID becomes the user ID too" above: while it is set, the addresses listed approve in every workspace, in place of the workspace's admins, under the IDs ADR 0033 derives from them. An installation admin approves without having signed in, and an address taken off the list stops approving at once, which a membership row would not give, since rows are only added. A workspace admin who is not listed does not approve there.
- **The `approvers` table, the `ApproverStore` port, and `PUT /operator/workspaces/:workspaceId/approvers` are removed** (`0033_drop_approvers`), with no conversion of the rows: no workspace depends on them. A pending approval requested before is requested again. The operator has no approver endpoint in its place: an admin invites the person as an admin, or changes their role. The drop goes forward only: a Worker from before it, still running between the migration and the deploy or after a rollback, fails to request, show, or decide an approval and to purge a workspace, until the Worker is deployed forward.
- **The daily cap of links** (`SEND_APPROVAL_DAILY_LINK_CAP`) still counts links per project and UTC day, and now refuses a request once the count has reached it, rather than one that would pass it. A request under the cap is not refused for the number of admins: a new one mails every admin, a retry only those without a delivered link. Before, a workspace with more admins than the cap could never go live, and nobody there can raise it. A retry after a delivery failure is refused at the cap too: the links that were delivered still decide, and the rest wait for the next UTC day. A day's links stay below the cap plus the number of admins, each of whom accepted the invitation, created the workspace, or was listed by the operator. With one project per workspace, the cap is still also a workspace's.
- **`no_approvers`** stays for a workspace with no admin whose address is verified and whom sign-in admits, as one the operator inserted by SQL, or whose every admin was taken off the list. A workspace with members always keeps an admin.
- **An approval decided by an admin is recorded as `{ kind: "approver", id }`** with the user ID, not as `user`: the link decided, not their session. This closes ADR 0057's open item.

Amendment (2026-12-11, [ADR 0079](0079-the-container-target-on-node-and-postgres.md), decision 15): on Postgres the last-admin statement above takes no row lock of the workspace (`SELECT … FOR UPDATE`). It runs, as one batch of the statements shared with D1, in one `SERIALIZABLE` transaction, tried at most three times; of two concurrent demotions or removals that would together leave no admin, Postgres fails one, and its retry answers `conflict`.
