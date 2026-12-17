# 0070. Workspace invitations: a mailed single-use link that the invited address accepts

- Status: Proposed
- Date: 2026-11-27
- Amends: [ADR 0026](0026-api-keys-roles-and-mcp-scopes.md) (the `cl_inv_` prefix), [ADR 0029](0029-system-mail-sender.md) (link delivery without system mail), [ADR 0040](0040-sign-in-and-sessions-with-better-auth.md) (who may sign in while a list restricts it), [ADR 0041](0041-users-memberships-and-the-user-principal.md) (invitations, and what an address let in by an invitation may do), [ADR 0057](0057-a-change-record-for-recent-changes.md) (three workspace change kinds), [ADR 0064](0064-closing-and-purging-a-workspace.md) (a purge deletes the workspace's invitations, and deleting a user ends the invitations they issued)

## Context

[ADR 0041](0041-users-memberships-and-the-user-principal.md) plans invitations, accepted by the invitee, with the dashboard's members page. Its amendment of 2026-11-19 closes `members.add` while anyone may sign in (`SIGN_IN_OPEN=true`), because adding a user needs no consent and tells an admin whether an address has signed in; invitations must exist before sign-in opens to anyone. Until then a team can grow only on an installation whose sign-in lets in a list of addresses (`ALLOWED_EMAILS`), and only among people already on it. The managed service runs with such a list today, so an invitation is useless there unless it also lets the invitee sign in.

An invitation names an address that may have no account yet, so it has to reach that person by mail, and the person has to prove the address before joining. The system already mails its own mail apart from customers' mail ([ADR 0029](0029-system-mail-sender.md)), and a self-hosted installation may have no system mail at all.

## Decision

### Actions

| Action | Principal | Target | Role | REST |
| --- | --- | --- | --- | --- |
| `invitations.create` | `user` | `workspace` | `admin` | `POST /api/workspace/invitations` |
| `invitations.list` | `user` | `workspace` | `admin` | `GET /api/workspace/invitations` |
| `invitations.revoke` | `user` | `workspace` | `admin` | `POST /api/workspace/invitations/:invitationId/revoke` |
| `invitations.accept` | `user` | `actor` | none | `POST /api/invitations/accept` |

- All four are session-only, as ADR 0041 decides for managing memberships: no project key and no MCP grant reaches them. An assistant that could invite could add people to a workspace and make the system mail any address. They stay in MCP as tools that answer `forbidden`, with the same error as REST ([ADR 0005](0005-api-and-mcp-parity.md)).
- `invitations.create` takes `{ email, role }` and issues an invitation: it writes it, then delivers its link (below). It answers the invitation, the delivery (`email` or `link`), and the link only with `link` delivery. Inviting an address that is already a member of the workspace answers `conflict`; members' addresses are already listed to every member, so this reveals nothing new. Whether an address has an account is never revealed: an invitation to an address with an account and to one without answer the same.
- Inviting an address that has a pending invitation to the workspace issues it again: the same invitation, with the new role, a new token, a new expiry, and the re-issuing admin as its inviter. The old link stops working. This is the dashboard's Resend; there is no separate action. A retried call therefore mails a second link and ends the first; there is no idempotency key, because a retry is a re-issue, which the limits bound, and the plaintext token cannot be answered again.
- `invitations.list` lists the workspace's pending invitations (neither accepted nor revoked), expired ones included so they can be issued again, oldest first, with the address, role, inviter, and times.
- `invitations.revoke` revokes a pending invitation. Revoking an invitation that is not pending (accepted, revoked, unknown, or another workspace's) answers `not_found`, so a retry after success does too, as `members.remove` does.
- Each admin write checks again, in the statement that writes, that the caller is still an admin (`forbidden`), as the member writes do. `members.remove` also revokes, in the same write, a pending invitation to the removed member's address, so a removal is not undone by a link the person still holds. `members.add` likewise revokes, in its write, a pending invitation to the address it adds, so that invitation can no longer be accepted.

### The token and the link

- A token is `cl_inv_` and 256 random bits, base64url. Only its SHA-256 is stored; the plaintext exists only in the mail, or in the one response that delivers the link (below). No log line carries it ([ADR 0032](0032-no-personal-data-or-secrets-in-logs.md)).
- The link is `APP_ORIGIN/invitations/accept#token=…`. The token is in the fragment, as an approval link's secret is ([ADR 0033](0033-send-approval-by-a-human.md)), so it reaches no server log or `Referer`. The dashboard's accept page sits outside the workspace gate, since the invitee may have no workspace yet. It moves the token into the tab's session storage and strips the fragment from the address before any redirect or request, keeps it there while the invitee signs in, posts it in the body of `invitations.accept` when the invitee chooses to join, never on page load, and forgets it once the join succeeds.
- An invitation expires 7 days after it is issued. It is single-use: once accepted, the token admits no one else.

### Accepting

`invitations.accept` `{ token }`, by any signed-in user, answers in this order:

1. A token that names no invitation, or one replaced by a re-issue, answers `not_found`.
2. The caller's verified address must equal the invited address, compared in `normalizeEmail`'s form (trimmed, lower case). Otherwise `forbidden`, which says to sign in with the address the invitation was sent to and does not name it. Nothing else about the invitation is checked first, so a link that reaches someone else tells them only that it is current (not replaced), nothing about its state or its workspace.
3. An invitation of a closed workspace ([ADR 0064](0064-closing-and-purging-a-workspace.md)) answers `not_found`.
4. An accepted invitation answers the workspace again when the caller is still a member of it (a retry succeeds); otherwise `conflict` ("already used"). A removed member never gets that `conflict`: `members.remove` deletes the accepted invitation (Storage and retention), so their link answers `not_found` at step 1.
5. A revoked or expired invitation, or one whose inviter is no longer an admin of the workspace (or, while a list restricts sign-in, no longer on it), answers `conflict`, whose message says which and to ask an admin for a new invitation. The messages differ by cause and the answer has no other field: only the token's holder, signed in as the invited address, gets past step 2, so they tell no one else anything. An invitation is a delayed admin write, so it holds only while its inviter could still make it, as every admin write checks its admin again when it writes; this also ends the invitations of a deleted inviter.
6. Otherwise, in one transaction: the change is recorded, the membership is created with the invited role, and the invitation is marked accepted, each conditional on the same guard (the token's hash, pending, not expired, the caller's verified address, an open workspace, an inviter who is still an admin), so an accept that races a revoke or a re-issue either wins whole or changes nothing (the invitation is marked accepted last, so every write still sees it pending). While a list restricts sign-in, accepting also requires the inviter to be on it, as sign-in does, so an inviter taken off the list grants nothing more. The same write records on the invitation whether this accept is what let the address in, which sign-in later reads (below): it is only when a list restricted sign-in at the accept, the list did not name the address, and the caller was not already a member of the workspace (decided before the membership is written). A caller who is already a member keeps their role, and the invitation is still marked accepted, letting no one in. The answer is the workspace and the caller's role in it, which the dashboard opens.

### Delivery

- The invitation mail is system mail, through `SystemMailer` ([ADR 0029](0029-system-mail-sender.md)): never a customer's sending path, never metered, and never counted against a workspace's budget or allowance. It names the inviter's address, the role, the address to sign in with, and the expiry; the workspace's name appears only in its body, quoted and said to be the admins' choice, never in its subject.
- The mail is sent after the invitation is written. If it is not accepted by the mail service, `invitations.create` answers `invitation_delivery_failed` (502), a new error code; the invitation stays listed, and issuing it again replaces its link (the mail may still arrive when the outcome was unknown).
- A self-hosted installation with no system mail at all, whose composition root wires no `SystemMailer` (on Cloudflare, neither `SYSTEM_MAIL` nor `SYSTEM_MAIL_FROM` set), delivers by link: `invitations.create` answers the link itself, for the admin to copy and pass on, and the dashboard says that no mail was sent. This is ADR 0033's `response` delivery for invitations, chosen by the absence of system mail rather than by a setting, because the maintainer asked that such an installation show the link. The composition root picks mail or link delivery explicitly, once, from the configuration: link only for that case, mail otherwise. One half of the mail setup is therefore still a mail delivery: each invitation answers `invitation_delivery_failed`, and its log line names the missing setting, so a mistake is not taken for no system mail. The link reaches only the inviting admin's session (the action is session-only, so never MCP), and it works only for the invited address. On such an installation sign-in codes cannot be mailed either, so the invitee signs in with Google. The managed service always mails; a cloud installation without system mail, or with half of it, answers `invitation_delivery_failed` to each invitation in the same way.

### Limits

Each is counted in the same conditional statement as the write, which D1's single writer runs atomically, so concurrent calls cannot pass it; each refusal answers `rate_limited` (429). The invitation is written first, and its `invitation_issued` change is inserted after it in the same transaction, found by the new token's hash: a refused issue therefore records nothing, and the limits never count a change for an invitation that was not written. A Postgres store gets the same by locking, before it counts, the acting user's row and then the workspace's row, always in that order; accepting and revoking take the workspace's row lock too.

- a workspace issues at most 20 invitations (re-issues included) in any 24 hours;
- a user issues at most 20 in any 24 hours, across all their workspaces;
- a workspace issues at most 3 invitations to one address in any 24 hours, re-issues included.

The first two bound the system mail one person can make anyone receive, and the third what one workspace can send one address by issuing again. The workspace and user counts read the `invitation_issued` changes below, which ADR 0057 keeps about 13 months, longer than the window; the address count reads the changes of every invitation of the workspace to the address, revoked and expired ones included, so revoking and inviting again does not reset it. No limit counts across workspaces for one address: such a limit would let three workspaces stop everyone else from inviting an address, and its refusal would tell an admin that other tenants invited it. What many accounts can send one address is bounded by open sign-up's screening, which limits the users one client IP creates (ADR 0040, amendment of 2026-12-06), and not by an installation-wide cap, which is open (Consequences). An issue whose mail the mail service then rejects still counts against all three: its write and its change come before the mail is tried, and its link may still have been mailed when the outcome was unknown. Not counting it would let a failing or refusing mail service be retried without bound; the cost is that an admin whose mail keeps failing waits out the window, as after any burst.

### Who may sign in

While a list restricts sign-in (`ALLOWED_EMAILS`, and `ADMIN_EMAILS` on a self-hosted installation), an address the list does not name may also sign in while:

- it holds a pending invitation, not expired, to an open workspace, issued by a user who is still an admin of it and whose verified address the list names; or
- an accepted invitation let it in, and its user is still a member of that open workspace, which still has an admin whose verified address the list names. An accept lets its address in only when the accept itself is what let the address into the workspace: a list restricted sign-in at the accept, the list did not name the address, and the caller was not already a member. The accept records this on the invitation (Accepting, step 6).

Only such an accept lets an address in. A membership made otherwise (creating a workspace, `members.add`, an installation admin's) does not, and neither does an invitation accepted by an address the list named then, by a user who was already a member, or while anyone could sign in. So taking an address off the list still ends its user's sign-in, as ADR 0040 decides, unless it holds a pending invitation from a listed admin, or an invitation let it in while the list did not name it and its user is still in that workspace: the operator who takes an address off the list also revokes its pending invitations and removes it from the workspaces an invitation let it into, or asks their admins to. The list stays the operator's trust in its users; an address a listed user invites, an alias of their own included, is let in on that user's word while it lasts.

While a list restricts sign-in, `members.add` adds only an address the list names; any other address answers `not_found` and nothing is written, as for one that never signed in, so it neither adds an invitee without their consent nor tells an admin whether an invited address signed in.

The check fails closed: if the control plane cannot answer it, no user or session is created and no code is mailed, and a session read answers an error without ending the sessions. And a user whose address the list does not name may not create a workspace, issue an invitation, add a member, or change the role of or remove another member (`forbidden`) while the list restricts sign-in. They may still list and revoke invitations, and change their own role or remove themselves (the last-admin rule still applies), which can only lessen what they hold. So everything such a user can reach was given to them by listed users: no chain of invitations or direct adds grows past the list, and no such user can push the listed admins out of a workspace. Once a workspace has no admin whose verified address the list names, none of the users it invited signs in by it any more, and its pending invitations let no one in; the operator recovers it by listing the address of one of its admins again. And removing such a user from the workspace (or revoking their pending invitation) ends their sign-in, whatever else they did meanwhile. API keys they created in a workspace remain that workspace's keys, which its admins see and revoke.

This is checked wherever the list is: creating a user, creating a session, mailing a sign-in code (in the background, so a code request's answer and timing still say nothing about the list or an invitation), each session read (which ends the sessions of an address no longer let in), and each MCP grant's refresh and use. The check is one method of a core port, the control-plane store's `admitsUnlisted(email, list, at)`, which the composition root passes to the auth adapter; the adapter calls it only for an address the list does not name. When anyone may sign in (`SIGN_IN_OPEN=true`) none of this applies: every address may already sign in.

### `members.add`

Apart from the list rule above (an address the list does not name answers `not_found` and nothing is written) and the revocation of a pending invitation to the added address (Actions), it stays as ADR 0041 left it: `forbidden` while anyone may sign in. The dashboard's members page invites instead of adding directly, so the dashboard never adds a user without their consent. Retiring the action is left to a later change.

### The change record

Three workspace changes of [ADR 0057](0057-a-change-record-for-recent-changes.md), of no project, with IDs and roles only, never an address:

| Kind | When | Fields | By |
| --- | --- | --- | --- |
| `invitation_issued` | `invitations.create`, a re-issue included, whether or not its mail then reaches the mail service | invitation, role | the inviting admin |
| `invitation_revoked` | `invitations.revoke` of a pending invitation | invitation | the revoking admin |
| `invitation_accepted` | `invitations.accept` that marks it accepted | invitation, user, role of the membership after | the invitee |

`changes.list` lists them to admins, with the other workspace changes. A retried accept records nothing. The membership an accept creates is recorded by `invitation_accepted` alone, not also as `member_added`. A revocation by `members.remove` is part of the removal's `member_removed`, and one by `members.add` part of its `member_added`.

### Storage and retention

- The control plane's `invitations` table: ID (`inv_…`), workspace, address in `normalizeEmail`'s form, role, token hash (unique), inviter (a user ID, null once that user is deleted), issued, expiry, accepted, and revoked times, and whether its accept let its address in (Accepting, step 6: a list restricted sign-in, the list did not name the address, and the caller was not yet a member), stored as `accepted_while_unlisted`. A unique index allows one pending invitation per workspace and address; an index on the address serves sign-in's check; an index on `workspace_changes` by acting user, kind, and time serves the user limit.
- Lookups that are not scoped by the workspace a session selects, each returning no other tenant's row: accepting finds an invitation by its token's hash and checks the caller's address against it; the sign-in check answers only whether an address is let in; the user limit counts one user's changes across workspaces.
- An accepted invitation is the record that lets an invited address sign in, so `members.remove` deletes it in the removal's write: a later membership of the same user, by `members.add`, is not an invitation's. The daily cleanup deletes an invitation 30 days after it was revoked or expired unaccepted, and an accepted one whose user is no longer a member, so an invitation keeps an address only while it is needed. A workspace's purge deletes its invitations; deleting a user ([ADR 0064](0064-closing-and-purging-a-workspace.md)) clears their name as the inviter of invitations in other workspaces; those still pending then let no one in and can no longer be accepted.

### Build

| Pull request | Tests that define it |
| --- | --- |
| This ADR | none |
| Actions, store, migration, mail | contract suite, issuing: issue and record, re-issue ends the old link and makes the re-issuer the inviter, member and limit refusals record nothing, each limit at its bound, the workspace limit and the user and address limits each under concurrent issues, each workspace counted apart |
| | contract suite, revoking, accepting, cleanup: revoke once and never an accepted one, a removal revokes and a refused one does not, accept once and under a race, a member keeps their role, address checked first whatever the state, unknown token, expiry at its boundary, closed workspace, inviter still an admin, cleanup of ended invitations |
| | dispatch tests: session-only, not_found outside the workspace, the address in normal form and the hash not the token, the link only in link delivery, error mapping, the mail's content and subject, no address or token in logs |
| | Worker tests: mail and accept, another address and a revoked one change nothing, the same answer with or without an account, admin only, the change record, isolation across workspaces, link delivery and the half-configured refusal, the managed service always mails, the cron |
| Sign-in admission | contract suite: each condition above (expiry, revocation, a closed workspace, an inviter no longer an admin, off the list, or unverified, a workspace whose only listed user is unverified or not an admin); a membership not made by an invitation lets no one in; an invitee accepted while listed, an accept by a member, and an invitee added directly before accepting let no one in, while an unlisted invitee's accept does; accepting needs a listed inviter; `members.add` revokes a pending invitation; a removal deletes the accepted invitation and a refused one keeps it |
| | adapter tests: an invited address signs in and its sessions end once not let in, a listed one is never looked up, open sign-in never looks up, a rejected check creates no user or session, an admitted user's MCP grant refreshes and is used, and ends once not let in |
| | core tests: only a listed, verified admin creates a workspace, invites, or adds; an unlisted address answers `not_found` to `members.add`; an unlisted admin may change their own role or remove themselves but not another's |
| | Worker tests: an unlisted invitee joins, then loses sign-in when removed or revoked; cannot create a workspace, invite, or manage members; an address taken off the list loses sign-in although it is a member; invitees lose sign-in once no listed admin remains; an invitation from an inviter taken off the list neither lets in nor is accepted; with anyone allowed to sign in, an unlisted address signs in and creates a workspace |
| The members page and the accept page | dashboard tests, and design review in light and dark at 1280 and 390 pixels |

## Consequences

- ADR 0041's open item, invitations that replace direct adding, is resolved for the dashboard.
- ADR 0040's list check becomes asynchronous and reads the control plane for an address the list does not name.
- New error code `invitation_delivery_failed` (502), and a new credential prefix `cl_inv_`, which log redaction masks.
- Opening sign-in to anyone relies on open sign-up's screening (ADR 0040, amendment of 2026-12-06), which bounds the accounts one client IP creates to 5 an hour and 20 a day; these limits bound invitation mail per workspace, user, and workspace and address, so one IP's accounts can mail at most about 400 invitations a day. An installation-wide cap on invitation mail that keeps room for sign-in codes, and bounces and complaints of system mail, are open; the mail's sender reputation is shared with sign-in codes.
- The workspace's name in the mail is the admins' text, quoted and labelled as theirs, never in the subject; it can still carry a lure, which the per-workspace and per-user limits bound.
- Not decided here: an invitation to an organization ([ADR 0068](0068-organization-billing-and-plan-changes.md)); a member leaving a workspace by themselves; retiring `members.add`.

Amendment (2026-12-11, [ADR 0079](0079-the-container-target-on-node-and-postgres.md), decision 15): a Postgres store takes no row lock for the issue limits, nor for accepting and revoking. Each invitation write runs, as one batch of the statements shared with D1, in one `SERIALIZABLE` transaction, tried at most three times; of two concurrent issues that would together pass a limit, Postgres fails one, and its retry answers `rate_limited`.
