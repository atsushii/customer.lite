// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type FormEvent, type Ref } from "react";
import { Button } from "../../ui/Button";
import { RoleOptions } from "../../ui/RoleOptions";
import { useCurrentWorkspace, useWorkspacesClient } from "../../workspaces/current-workspace";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import type { IssuedInvitation, Role } from "../../workspaces/workspaces-client";
import { inviteRefusal, mayHaveIssued } from "./refusals";

/**
 * Invites an address to the workspace with a role (ADR 0070): the invitee gets a link to join,
 * and joins only by accepting it. The dashboard never adds a member directly. It does not wait for
 * the member list: the API refuses a member's address. `onListChanged` is called when an invitation may have
 * been written although the call did not answer it: its mail failed, or no answer came.
 */
export function InviteForm({
  onIssued,
  onListChanged,
  emailRef,
}: {
  onIssued: (issued: IssuedInvitation) => void;
  onListChanged: () => void;
  /** The address field, for a page that moves the focus back to it. */
  emailRef?: Ref<HTMLInputElement>;
}) {
  const workspace = useCurrentWorkspace();
  const client = useWorkspacesClient();
  const reread = useRereadAfterRefusal();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const address = email.trim();
    setBusy(true);
    setError(null);
    try {
      onIssued(await client.inviteMember(workspace.id, address, role));
      setEmail("");
      setRole("member");
    } catch (caught) {
      setError(inviteRefusal(caught, address));
      if (mayHaveIssued(caught)) onListChanged();
      reread(caught, setError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="invite-form"
      aria-label="Invite a member"
      aria-busy={busy}
      onSubmit={(event) => void onSubmit(event)}
    >
      {error === null ? null : (
        <p className="form-error invite-form-wide" role="alert">
          {error}
        </p>
      )}
      <div className="field invite-form-email">
        <label htmlFor="invite-email">Email</label>
        <input
          ref={emailRef}
          id="invite-email"
          className="input"
          type="email"
          required
          autoComplete="off"
          aria-describedby="invite-email-hint"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            setError(null);
          }}
        />
      </div>
      <div className="field">
        <label htmlFor="invite-role">Role</label>
        <select
          id="invite-role"
          className="select"
          value={role}
          onChange={(event) => setRole(event.target.value as Role)}
        >
          <RoleOptions />
        </select>
      </div>
      <Button type="submit" variant="primary" disabled={busy}>
        {busy ? "Sending…" : "Send invitation"}
      </Button>
      <p className="field-hint invite-form-wide" id="invite-email-hint">
        They get a link to join that works once, for 7 days, and only when they sign in with this
        address. Signing in with it creates their account if they have none.
      </p>
    </form>
  );
}
