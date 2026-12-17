// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from "react";
import { useSession } from "../../auth/session";
import { Button } from "../../ui/Button";
import { formatDate, formatDateTime } from "../../ui/format";
import { PageHeader } from "../../ui/layout";
import { RoleOptions } from "../../ui/RoleOptions";
import { ROLE_LABEL, roleWords } from "../../ui/roles";
import { Table } from "../../ui/Table";
import { EmptyState, ErrorState, LoadingState } from "../../ui/states";
import { useBusyRows } from "../../ui/use-busy-rows";
import { PAGE_TITLE, useFocusAfterRender } from "../../ui/use-focus-after-render";
import {
  useCurrentWorkspace,
  useWorkspaces,
  useWorkspacesClient,
} from "../../workspaces/current-workspace";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import type {
  Invitation,
  IssuedInvitation,
  Member,
  Role,
} from "../../workspaces/workspaces-client";
import { InvitePanel, type LinkToPassOn } from "./InvitePanel";
import { PendingInvitations } from "./PendingInvitations";
import { changeRefusal, isNotFound, listFailure } from "./refusals";
import { useInvitationList } from "./use-invitation-list";
import { useMemberList, withMember } from "./use-member-list";

/**
 * A row waits for a second step before it changes anything: a new role is saved
 * with Save role, and a removal is confirmed. Choosing a role does not send it,
 * so moving through the options with the arrow keys changes nothing (WCAG 3.2.2).
 */
type Pending = { userId: string; kind: "role"; role: Role } | { userId: string; kind: "remove" };

export function Members() {
  const workspace = useCurrentWorkspace();
  const client = useWorkspacesClient();
  const { reload: reloadWorkspaces } = useWorkspaces();
  const reread = useRereadAfterRefusal();
  const { state: session } = useSession();
  const me = session.status === "signed-in" ? session.session.user.id : null;
  const isAdmin = workspace.role === "admin";

  const { members, reload, update } = useMemberList(workspace.id);
  const invitations = useInvitationList(workspace.id, isAdmin);
  // Held in this page's state only, never stored, as a new API key's secret is.
  const [linkToPassOn, setLinkToPassOn] = useState<LinkToPassOn | null>(null);
  const [notice, setNotice] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const busy = useBusyRows();
  const [pending, setPending] = useState<Pending | null>(null);
  // What waits in which row when an answer lands, which may be another row by then.
  const pendingNow = useRef(pending);
  useEffect(() => {
    pendingNow.current = pending;
  });
  const { control, focusAfterRender } = useFocusAfterRender();

  function report(message: string) {
    setRefusal(null);
    setNotice(message);
  }

  /**
   * Shows a refusal as the page's alert. After not_found the caller reads a list again, and that
   * read, not this, reads the workspaces again if the user is no longer in this one.
   */
  function showRefusal(message: string, caught: unknown) {
    setNotice("");
    setRefusal(message);
    if (!isNotFound(caught)) reread(caught, setRefusal);
  }

  /** A role change's or a removal's refusal. */
  function changeRefused(caught: unknown) {
    showRefusal(changeRefusal(caught), caught);
  }

  /**
   * An invitation issued, from the form or by Resend (`resentFrom`): says how it reached the
   * invitee. Issuing to an address with a pending invitation issues that one again; a Resend of
   * a row another admin revoked meanwhile issues a new one, which takes the row's place.
   */
  function issued(result: IssuedInvitation, resentFrom?: Invitation) {
    const { invitation } = result;
    const again =
      resentFrom !== undefined ||
      (invitations.list.status === "ready" &&
        invitations.list.items.some((i) => i.email === invitation.email));
    // An address has one pending invitation at a time (ADR 0070): the new one takes the place
    // of any earlier row for it, which another admin may have revoked meanwhile.
    invitations.update((list) => [...list.filter((i) => i.email !== invitation.email), invitation]);
    if (result.delivery === "link") {
      setLinkToPassOn({
        invitationId: invitation.id,
        email: invitation.email,
        link: result.link,
        expiresAt: invitation.expiresAt,
      });
      focusAfterRender("copy-link");
      report(
        `Copy the link of the invitation to ${invitation.email} and pass it on: it works until ${formatDateTime(invitation.expiresAt)}.`,
      );
      return;
    }
    setLinkToPassOn(null);
    // The expiry makes a second Resend's line differ from the first, so it is announced too.
    report(
      again
        ? `Sent ${invitation.email} a new invitation, which works until ${formatDateTime(invitation.expiresAt)}. The earlier link no longer works.`
        : `Sent an invitation to ${invitation.email} to join as ${roleWords(invitation.role)}.`,
    );
  }

  function choose(member: Member, role: Role) {
    setPending(role === member.role ? null : { userId: member.userId, kind: "role", role });
  }

  function cancel(focus: string) {
    focusAfterRender(focus);
    setPending(null);
  }

  async function saveRole(member: Member, role: Role) {
    busy.setBusy(member.userId, true);
    try {
      update(withMember(await client.setMemberRole(workspace.id, member.userId, role)));
      // Another row's pending change, and the focus there, stay as they are.
      if (pendingNow.current?.userId === member.userId) {
        // Demoting oneself takes the select away, so focus goes to the title.
        const demotedSelf = member.userId === me && role !== "admin";
        focusAfterRender(demotedSelf ? PAGE_TITLE : `role:${member.userId}`);
      }
      setPending((current) => (current?.userId === member.userId ? null : current));
      report(`${member.email} is now ${roleWords(role)}.`);
      if (member.userId === me) reloadWorkspaces();
    } catch (caught) {
      changeRefused(caught);
      if (isNotFound(caught)) void reload();
    } finally {
      busy.setBusy(member.userId, false);
    }
  }

  async function remove(member: Member) {
    busy.setBusy(member.userId, true);
    try {
      await client.removeMember(workspace.id, member.userId);
      removed(member, `Removed ${member.email}.`);
    } catch (caught) {
      // not_found may mean they are gone already, as after a retry; or that the user is
      // no longer in the workspace. Only a fresh list without them says it is the first.
      const list = isNotFound(caught) ? await reload() : null;
      if (list !== null && !list.some((m) => m.userId === member.userId)) {
        removed(member, `${member.email} was already removed.`);
      } else {
        changeRefused(caught);
      }
    } finally {
      busy.setBusy(member.userId, false);
    }
  }

  function removed(member: Member, message: string) {
    if (pendingNow.current?.userId === member.userId) focusAfterRender(PAGE_TITLE);
    setPending((current) => (current?.userId === member.userId ? null : current));
    update((list) => list.filter((m) => m.userId !== member.userId));
    report(message);
    if (member.userId === me) reloadWorkspaces();
    // A removal also revokes a pending invitation to their address (ADR 0070).
    else if (isAdmin) void invitations.reload();
  }

  function rowActions(member: Member) {
    const rowBusy = busy.isBusy(member.userId);
    if (pending?.userId === member.userId && pending.kind === "remove") {
      return (
        <span className="row-confirm">
          <span>{member.userId === me ? "Leave this workspace?" : "Remove from workspace?"}</span>
          <Button
            ref={control(`confirm:${member.userId}`)}
            size="small"
            variant="danger"
            disabled={rowBusy}
            onClick={() => void remove(member)}
          >
            Confirm removal
          </Button>
          <Button size="small" disabled={rowBusy} onClick={() => cancel(`remove:${member.userId}`)}>
            Cancel
          </Button>
        </span>
      );
    }
    return (
      <Button
        size="small"
        ref={control(`remove:${member.userId}`)}
        aria-label={`Remove ${member.email}`}
        disabled={rowBusy}
        onClick={() => {
          focusAfterRender(`confirm:${member.userId}`);
          setPending({ userId: member.userId, kind: "remove" });
        }}
      >
        Remove
      </Button>
    );
  }

  /**
   * The role, and for an admin a select. Save role and Cancel appear under the select,
   * not in the Actions column, so they stay beside the select, where the table has its
   * columns and where it is stacked on a narrow screen.
   */
  function roleCell(member: Member) {
    if (!isAdmin) return ROLE_LABEL[member.role];
    const rowBusy = busy.isBusy(member.userId);
    const chosen =
      pending?.userId === member.userId && pending.kind === "role" ? pending.role : null;
    return (
      <span className="role-cell">
        <select
          ref={control(`role:${member.userId}`)}
          className="select select-small"
          aria-label={`Role of ${member.email}`}
          value={chosen ?? member.role}
          disabled={rowBusy}
          onChange={(event) => choose(member, event.target.value as Role)}
        >
          <RoleOptions />
        </select>
        {chosen === null ? null : (
          <span className="role-confirm">
            {member.userId === me && chosen === "member" ? (
              <span>You will no longer manage this workspace.</span>
            ) : null}
            <span className="role-confirm-buttons">
              <Button
                size="small"
                variant="primary"
                disabled={rowBusy}
                onClick={() => void saveRole(member, chosen)}
              >
                Save role
              </Button>
              <Button
                size="small"
                disabled={rowBusy}
                onClick={() => cancel(`role:${member.userId}`)}
              >
                Cancel
              </Button>
            </span>
          </span>
        )}
      </span>
    );
  }

  function row(member: Member) {
    const cells = [
      <span className="member">
        <span className="member-email">{member.email}</span>
        {member.userId === me ? <span className="muted">You</span> : null}
      </span>,
      roleCell(member),
      <span className="numeric">{formatDate(member.createdAt)}</span>,
    ];
    return isAdmin ? [...cells, rowActions(member)] : cells;
  }

  return (
    <>
      <PageHeader title="Members" />
      <p className="notice" role="status">
        {notice}
      </p>
      {refusal === null ? null : (
        <p className="form-error" role="alert">
          {refusal}
        </p>
      )}
      {isAdmin ? (
        <InvitePanel
          linkToPassOn={
            linkToPassOn !== null &&
            invitations.list.status === "ready" &&
            !invitations.list.items.some((i) => i.id === linkToPassOn.invitationId)
              ? null
              : linkToPassOn
          }
          emailRef={control("invite-email")}
          copyRef={control("copy-link")}
          onIssued={(result) => issued(result)}
          onListChanged={() => void invitations.reload()}
          onDone={() => {
            focusAfterRender("invite-email");
            setLinkToPassOn(null);
            setNotice("");
          }}
        />
      ) : null}
      {members.status === "loading" ? <LoadingState label="Loading the members" /> : null}
      {members.status === "error" ? (
        <ErrorState title="Could not load the members" onRetry={reload}>
          {listFailure(members.code, "The dashboard could not reach the server.")}
        </ErrorState>
      ) : null}
      {members.status === "ready" ? (
        <section className="stack-tight" aria-label="Member list">
          <Table
            caption={`Members of ${workspace.name}`}
            columns={isAdmin ? ["Member", "Role", "Added", "Actions"] : ["Member", "Role", "Added"]}
            rows={members.members.map(row)}
            rowKeys={members.members.map((member) => member.userId)}
            stackWhenNarrow
            empty={<EmptyState title="No members to show" />}
          />
          {isAdmin ? (
            <p className="muted">
              When send approval is on, admins are the approvers, unless a self-hosted installation
              sets it differently.
            </p>
          ) : (
            <p className="muted">
              You are a member of this workspace. Only admins can invite members, change roles, or
              remove members.
            </p>
          )}
        </section>
      ) : null}
      {isAdmin ? (
        <PendingInvitations
          invitations={invitations}
          admins={
            members.status === "ready"
              ? new Map(
                  members.members
                    .filter((member) => member.role === "admin")
                    .map((member) => [member.userId, member.email]),
                )
              : null
          }
          onResent={issued}
          onGone={() => void reload()}
          onReport={report}
          onRefused={showRefusal}
        />
      ) : null}
    </>
  );
}
