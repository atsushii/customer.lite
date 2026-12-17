// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from "react";
import { Button } from "../../ui/Button";
import { formatDate } from "../../ui/format";
import { Section } from "../../ui/layout";
import { ROLE_LABEL } from "../../ui/roles";
import { Table } from "../../ui/Table";
import { EmptyState, ErrorState, LoadingState } from "../../ui/states";
import { useBusyRows } from "../../ui/use-busy-rows";
import { PAGE_TITLE, useFocusAfterRender } from "../../ui/use-focus-after-render";
import { useCurrentWorkspace, useWorkspacesClient } from "../../workspaces/current-workspace";
import {
  workspacesErrorCode,
  type Invitation,
  type IssuedInvitation,
} from "../../workspaces/workspaces-client";
import { inviteRefusal, isNotFound, listFailure, mayHaveIssued, revokeRefusal } from "./refusals";
import type { useInvitationList } from "./use-invitation-list";

/**
 * An admin's list of the workspace's pending invitations (ADR 0070), each with who sent it and
 * when it expires, Resend, which issues it again with the same address and role, and Revoke,
 * which asks first in the row, as a member's removal does. An invitation that has expired, or
 * whose inviter is no longer an admin, cannot be accepted until it is sent again, so it says so.
 * The page says what each did: `onReport` for what happened, `onRefused` for a refusal, and
 * `onResent` for an invitation issued again.
 */
export function PendingInvitations({
  invitations,
  admins,
  onResent,
  onGone,
  onReport,
  onRefused,
}: {
  invitations: ReturnType<typeof useInvitationList>;
  /** The workspace's admins' addresses by user ID; null while the members are not read. */
  admins: ReadonlyMap<string, string> | null;
  /** An invitation issued again, in place of the row it was resent from. */
  onResent: (issued: IssuedInvitation, resentFrom: Invitation) => void;
  /** Resend found the address a member already, or the user out of the workspace. */
  onGone: () => void;
  onReport: (message: string) => void;
  /** Shows `message` as the page's alert; `error` may mean the user's own access changed. */
  onRefused: (message: string, error: unknown) => void;
}) {
  const workspace = useCurrentWorkspace();
  const client = useWorkspacesClient();
  const busy = useBusyRows();
  const [confirming, setConfirming] = useState<string | null>(null);
  const { control, focusAfterRender } = useFocusAfterRender();
  const { list, reload, update } = invitations;

  async function resend(invitation: Invitation) {
    busy.setBusy(invitation.id, true);
    try {
      const issued = await client.inviteMember(workspace.id, invitation.email, invitation.role);
      // Its row moves to the end, with the button that had the focus; link delivery moves the
      // focus to Copy link instead.
      if (issued.delivery === "email") focusAfterRender(`resend:${issued.invitation.id}`);
      onResent(issued, invitation);
    } catch (caught) {
      onRefused(inviteRefusal(caught, invitation.email), caught);
      const code = workspacesErrorCode(caught);
      // It may have been issued again, with a new expiry; or the person accepted meanwhile.
      if (mayHaveIssued(caught) || code === "conflict") void reload();
      if (code === "conflict" || code === "not_found") onGone();
    } finally {
      busy.setBusy(invitation.id, false);
    }
  }

  async function revoke(invitation: Invitation) {
    busy.setBusy(invitation.id, true);
    try {
      await client.revokeInvitation(workspace.id, invitation.id);
      revoked(invitation, `Revoked the invitation to ${invitation.email}.`);
    } catch (caught) {
      // not_found may mean it was accepted or revoked already, as after a retry; or that the
      // user is no longer in the workspace, which the read again finds out. Only a fresh list
      // without it says it is the first.
      const fresh = isNotFound(caught) ? await reload() : null;
      if (fresh !== null && !fresh.some((i) => i.id === invitation.id)) {
        revoked(
          invitation,
          `The invitation to ${invitation.email} is no longer pending: it was accepted or revoked.`,
        );
      } else {
        onRefused(revokeRefusal(caught), caught);
      }
    } finally {
      busy.setBusy(invitation.id, false);
    }
  }

  function revoked(invitation: Invitation, message: string) {
    if (confirming === invitation.id) focusAfterRender(PAGE_TITLE);
    setConfirming((current) => (current === invitation.id ? null : current));
    update((shown) => shown.filter((i) => i.id !== invitation.id));
    onReport(message);
  }

  function actions(invitation: Invitation) {
    const rowBusy = busy.isBusy(invitation.id);
    if (confirming === invitation.id) {
      return (
        <span className="row-confirm">
          <span>Revoke this invitation? Its link stops working.</span>
          <Button
            ref={control(`confirm:${invitation.id}`)}
            size="small"
            variant="danger"
            disabled={rowBusy}
            onClick={() => void revoke(invitation)}
          >
            Confirm revoke
          </Button>
          <Button
            size="small"
            disabled={rowBusy}
            onClick={() => {
              focusAfterRender(`revoke:${invitation.id}`);
              setConfirming(null);
            }}
          >
            Cancel
          </Button>
        </span>
      );
    }
    return (
      <span className="row-actions">
        <Button
          size="small"
          ref={control(`resend:${invitation.id}`)}
          aria-label={`Resend the invitation to ${invitation.email}`}
          disabled={rowBusy}
          onClick={() => void resend(invitation)}
        >
          Resend
        </Button>
        <Button
          size="small"
          ref={control(`revoke:${invitation.id}`)}
          aria-label={`Revoke the invitation to ${invitation.email}`}
          disabled={rowBusy}
          onClick={() => {
            focusAfterRender(`confirm:${invitation.id}`);
            setConfirming(invitation.id);
          }}
        >
          Revoke
        </Button>
      </span>
    );
  }

  /**
   * Who sent it, or that its inviter is no longer an admin, so it must be sent again; not known
   * while the members are not read.
   */
  function invitedBy(invitation: Invitation) {
    if (admins === null) return <span className="muted">Not known</span>;
    const inviter = invitation.invitedBy === null ? undefined : admins.get(invitation.invitedBy);
    if (inviter !== undefined) return <span className="member-email">{inviter}</span>;
    return (
      <span className="invitation-flag">
        <span className="invitation-flag-word">No longer an admin</span>
        <span className="muted">Resend to renew</span>
      </span>
    );
  }

  function expires(invitation: Invitation) {
    const date = <span className="numeric">{formatDate(invitation.expiresAt)}</span>;
    if (invitation.expiresAt > Date.now()) return date;
    return (
      <span className="invitation-flag">
        <span className="invitation-flag-word">Expired</span>
        <span className="muted">{date}</span>
      </span>
    );
  }

  const shown = list.status === "ready" ? list.items : [];
  return (
    <Section title="Pending invitations">
      {list.status === "loading" ? <LoadingState label="Loading the pending invitations" /> : null}
      {list.status === "error" ? (
        <ErrorState title="Could not load the pending invitations" onRetry={() => void reload()}>
          {listFailure(
            list.code,
            "The dashboard could not read them. The members above are not affected.",
          )}
        </ErrorState>
      ) : null}
      {list.status === "ready" ? (
        <Table
          caption={`Pending invitations to ${workspace.name}`}
          columns={["Address", "Role", "Invited by", "Invited", "Expires", "Actions"]}
          rows={shown.map((invitation) => [
            <span className="member-email">{invitation.email}</span>,
            ROLE_LABEL[invitation.role],
            invitedBy(invitation),
            <span className="numeric">{formatDate(invitation.issuedAt)}</span>,
            expires(invitation),
            actions(invitation),
          ])}
          rowKeys={shown.map((invitation) => invitation.id)}
          stackWhenNarrow
          empty={
            <EmptyState title="No pending invitations">
              An invitation is listed here until it is accepted or revoked.
            </EmptyState>
          }
        />
      ) : null}
    </Section>
  );
}
