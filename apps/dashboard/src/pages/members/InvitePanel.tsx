// SPDX-License-Identifier: AGPL-3.0-only
import type { Ref } from "react";
import { Button } from "../../ui/Button";
import { CopyableText } from "../../ui/CopyableText";
import { formatDateTime } from "../../ui/format";
import { Panel } from "../../ui/layout";
import type { IssuedInvitation } from "../../workspaces/workspaces-client";
import { InviteForm } from "./InviteForm";

/** An invitation's link, answered where no mail is sent, for the admin to pass on (ADR 0070). */
export interface LinkToPassOn {
  /** The invitation it is the link of: it is taken away once that one is no longer pending. */
  invitationId: string;
  email: string;
  link: string;
  expiresAt: number;
}

/**
 * The Members page's one panel, for admins: the invite form and, where no mail is sent, the link
 * of the invitation just issued, under the form, until Done.
 */
export function InvitePanel({
  linkToPassOn,
  onDone,
  onIssued,
  onListChanged,
  emailRef,
  copyRef,
}: {
  linkToPassOn: LinkToPassOn | null;
  onDone: () => void;
  onIssued: (issued: IssuedInvitation) => void;
  onListChanged: () => void;
  emailRef: Ref<HTMLInputElement>;
  copyRef: Ref<HTMLButtonElement>;
}) {
  return (
    <Panel title="Invite a member">
      <div className="stack">
        <InviteForm emailRef={emailRef} onIssued={onIssued} onListChanged={onListChanged} />
        {linkToPassOn === null ? null : (
          <div className="invitation-link stack-tight">
            <h3>Pass this link on</h3>
            <p>
              This installation sends no mail, so {linkToPassOn.email} got no invitation. Copy the
              link and send it to {linkToPassOn.email} yourself. It works once, until{" "}
              {formatDateTime(linkToPassOn.expiresAt)}, and only for someone who signs in as{" "}
              {linkToPassOn.email}. It is not shown again: Resend makes a new one.
            </p>
            <CopyableText ref={copyRef} text={linkToPassOn.link} copyLabel="Copy link" />
            <div>
              <Button onClick={onDone}>Done</Button>
            </div>
          </div>
        )}
      </div>
    </Panel>
  );
}
