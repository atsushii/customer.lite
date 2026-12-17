# 0060. Send approval is off by default now, before pause and rollback, and an admin turns it on from the dashboard

- Status: Accepted, decided by the maintainer on 2026-11-24: sending workflows go live from `workflows.activate` with no mailed approval by default, from this change on. Proposed: the rest of the Decision.
- Date: 2026-11-24
- Amends: [ADR 0044](0044-optional-send-approval-with-pause-and-rollback.md) (its implementation order: P1 no longer waits for P3 and P4; P5 is built with P1, and the interim operator endpoint is not built; the setting is reported by the workspace view), [ADR 0033](0033-send-approval-by-a-human.md) (through ADR 0044: approval applies only where a workspace turns it on), [ADR 0050](0050-preview-then-confirm-for-sending-actions.md) (`approvalRequired` is the workspace's setting, no longer the constant `true`), [ADR 0057](0057-a-change-record-for-recent-changes.md) (the setting changes only through `workspaces.setSendApproval`, so no change of it is by `operator`)

## Context

[ADR 0033](0033-send-approval-by-a-human.md) makes every sending workflow version wait for a person to open a mailed link before it goes live. [ADR 0044](0044-optional-send-approval-with-pause-and-rollback.md) decided, and the maintainer accepted on 2026-11-18, that approval is a per-workspace setting, `sendApprovalRequired`, off by default. Its implementation plan, which is Proposed, builds pause (P3) and rollback (P4) before the setting (P1), so that no build turns approval off before a bad live change can be stopped and undone, and builds the admin's session-only `workspaces.setSendApproval` (P5) after ADR 0041's session principal, with an operator endpoint until then.

On 2026-11-24 the maintainer decided that the wait is over: "承認機能不要。基本個人開発者が使うと前提に立った時、毎回承認はだるい" (approval is not needed; for the indie developer the product is for, approving every time is a chore). Customer.lite is for an indie developer working alone ([ADR 0014](0014-pricing-and-positioning.md)). That developer is the only approver, and their AI makes most edits, so every edit of a live sending workflow costs them a mail and a click for a change they asked for a moment earlier.

Facts about the code at `72296319`:

- Send approval is built as ADR 0033 decides: `workflows.activate`, `sendApprovals.get`, the approval page and decision endpoints, approvers in the control plane, and `email` and `response` delivery.
- Preview-then-confirm ([ADR 0050](0050-preview-then-confirm-for-sending-actions.md), whose confirmation in every workspace the maintainer accepted) is built for `workflows.activate`. Its preview already reports `approvalRequired`, and its token already binds it, as the constant `true`.
- ADR 0041's session principal is built: `principal: "user"` actions such as `members.setRole` run for a signed-in admin, and no project key or MCP grant reaches them.
- The change record of [ADR 0057](0057-a-change-record-for-recent-changes.md) is built, with workspace changes for keys and members, listed to admins only.
- The dashboard already shows both modes from one workspace setting, `approvalsRequired`, which no action reads yet, so it shows approval off. Its Sending safety page shows the setting as a disabled switch.
- Pause, rollback, `workflows.stop`, the plan-limit budget, and the sender protection of [ADR 0024](0024-ses-and-sender-protection.md) are not built.

## Decision

### Approval is off by default from this change on

Decided by the maintainer on 2026-11-24. This section is Accepted.

- ADR 0044's row P1 is built now, before pause (P3) and rollback (P4). Every workspace, new and existing, has `sendApprovalRequired` off, so `workflows.activate` makes a sending version live on the call that confirms its preview, with no approval and no mail.
- A workspace that wants a person in the loop turns approval on, and then ADR 0033 applies unchanged.
- Pause and rollback are still decided (ADR 0044); they are built after this, not before.

### What stays

- **The confirmation of ADR 0050**, in both modes. It is not part of the approval flow: it binds the preview the caller saw to the call that commits, so a stale or never-previewed activation does not go live, and it gives the AI an exact view to show the user before it confirms. Its preview's `approvalRequired` is now the workspace's setting, and its token binds it, so a token issued before the setting changes is refused after it.
- **Every safeguard that is not approval:** `sender_not_verified` at activation and in `claimSend`, the unsubscribe and suppression recheck before each send, idempotency, the unknown-outcome rules, the per-occurrence recipient cap of time triggers, plan limits once built, and tenant isolation ([ADR 0007](0007-core-invariants.md)).
- **`workflows.activate` is annotated destructive**, as ADR 0044 decides, so MCP clients that honour annotations ask the user before calling it.

### The setting is changed by an admin's session, from the dashboard

- `workspaces.setSendApproval` `{ required: boolean }` is built with P1, as ADR 0044 and its amendment of 2026-11-19 design it: a `principal: "user"` `workspace` action with role `admin`, idempotent, returning the workspace. A project key and an MCP grant answer `forbidden` in both directions, so the AI cannot turn off the check that exists to hold it back. ADR 0044's row P5 waited only for the session principal, which is built.
- The operator endpoint `PUT /operator/workspaces/:workspaceId/send-approval` is not built: it was only for the time before sessions reach `api` actions.
- Each change of the value is a workspace change of kind `send_approval_setting_changed` with the value after, written in the same batch as the write, as ADR 0057 decides, and listed to admins like key and member changes. Setting the current value writes nothing.
- The dashboard's Sending safety page turns it on and off for an admin.

### Where the setting is read

- `workflows.activate` reads it from the control plane (`ControlStore.sendApprovalRequired`) for its preview and again for its commit, before the approvers, which it reads only when the setting is on. The send path never reads it.
- The workspace view (`workspaces.get`, `workspaces.list`, `workspaces.create`, and `workspaces.setSendApproval`) reports it as `sendApprovalRequired`, so the dashboard shows the mode of the workspace it is in. `sending.get` reports it too when P3 builds it.
- An API key or MCP grant reads it from `workflows.activate`'s preview, before anything goes live.

### Activation in each mode

As ADR 0044's "Activation in each mode" decides: with the setting off, a sending version goes live on the confirming call after the sender check; `no_approvers` and the approval mail cap do not apply and no approver is read; `sendApproval` is null and there is no `approvalLink`. A pending approval of the workflow's latest version is marked `cancelled` in the same transaction. A pending approval can still be approved or declined through its link after the setting is turned off. Turning it on leaves live versions live, and the next activation or publication of a sending version needs an approval.

## Consequences

- An indie developer's AI makes a sending workflow live with a preview and one confirming call. The checks left before mail goes out are the confirmation (which an AI may confirm without asking the user), the MCP client's own prompt for a destructive tool (which a client may skip), the sender check, and, once built, plan limits and sender protection.
- Until pause, rollback, and stop are built, nothing stops a live version that sends the wrong thing but activating a fixed version, which new runs start on while runs already started keep their version, or the operator's interim emergency stop of B4's deploy gate (deleting the workspace's sending domains). This is the risk ADR 0044's order avoided, and the maintainer's decision accepts it. ADR 0044's "What approval off exposes" still holds: a leaked `admin` key can send any content to any address from the verified domains.
- B4's deploy gate is unchanged: on the managed service, no workspace with approval off sends real mail until pause and rollback, the plan-limit budget, and ADR 0024's sender protection are built. With approval off by default, that now covers every managed workspace that has not turned approval on.
- ADR 0044's remaining rows are P3 (pause), P4 (rollback), and the `sending.get` part of P3. P4's rollback follows the setting as ADR 0044 decides; until P4, every rollback test of P1 waits for it.
- The site, the terms, and the acceptable use policy no longer say that every sending version needs a person's approval.
- B4's gate is the operator's procedure, not code: the setting is read only at activation, and nothing in the send path refuses a workspace with approval off. Until the gate's items are built, the SES account's sandbox and the operator's checklist in [Turning on real mail](../operations/amazon-ses-go-live.md) hold real mail back.
- An accepted window: `workflows.activate` reads the setting from the control plane before the project's transaction commits, so an admin who turns approval on while a confirming call is in flight does not hold that call. The next activation needs an approval.
- A direct activation that cancels a pending approval records no change of its own: the `activated` change records the going live, and the approval reads `cancelled`.
- The migration turns approval off for every existing workspace, with no change record and no notice to its admins or approvers. During early access the managed workspaces are the operator's own.
- An unknown workspace reads as approval off. Every caller's scope names a workspace that exists, so no call reaches that answer.

Amendment (2026-11-30, [ADR 0068](0068-organization-billing-and-plan-changes.md), its amendment of 2026-11-30): "B4's deploy gate is unchanged" has one exception for the public launch: the maintainer accepted going without ADR 0062's auto-pause (rows SP1 to SP4).
