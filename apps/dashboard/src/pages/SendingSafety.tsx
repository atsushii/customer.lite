// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from "react";
import { docsUrl } from "../help-links";
import { Button } from "../ui/Button";
import { PageHeader, Panel } from "../ui/layout";
import { useFocusAfterRender } from "../ui/use-focus-after-render";
import { WebLink } from "../ui/WebLink";
import { SESSION_ENDED, rereadAfter, useRereadAfterRefusal } from "../workspaces/reread";
import {
  useCurrentWorkspace,
  useWorkspaces,
  useWorkspacesClient,
} from "../workspaces/current-workspace";
import { busyChangeRefusal, workspacesErrorCode } from "../workspaces/workspaces-client";

// The workspace's sending safety controls. Send approval (ADR 0044, ADR 0060) is off by
// default; an admin turns it on or off here, and only a signed-in admin can: no API key or
// MCP connection reaches the setting. Turning it off lowers a check, so it is confirmed in
// place first; turning it on is not.

const CHANGE_REFUSED = {
  forbidden:
    "Nothing was changed: only admins can change send approval, and you may no longer be an admin of this workspace.",
  not_found: "Nothing was changed: you may no longer be in this workspace.",
  unauthorized: SESSION_ENDED,
  unexpected:
    "The change may not have been saved. The page is reading the workspace again to show what the server has.",
} as const;

function changeRefusal(error: unknown): string {
  const busy = busyChangeRefusal(error);
  if (busy !== null) return busy;
  const code = workspacesErrorCode(error);
  return code === "forbidden" || code === "not_found" || code === "unauthorized"
    ? CHANGE_REFUSED[code]
    : CHANGE_REFUSED.unexpected;
}

const NOTICE = {
  on: "Send approval is on. The next version that sends email waits for this workspace's approvers; while it has none, making such a version live is refused.",
  off: "Send approval is off. A version that sends email goes live as soon as its preview is confirmed, with no approval email.",
} as const;

export function SendingSafety() {
  const workspace = useCurrentWorkspace();
  const isAdmin = workspace.role === "admin";
  const pauseReference = docsUrl("api/reference/#sendingpause");
  const client = useWorkspacesClient();
  const { state, updated, reload } = useWorkspaces();
  const reread = useRereadAfterRefusal();
  const { control, focusAfterRender } = useFocusAfterRender();
  const [saving, setSaving] = useState(false);
  const [confirmingOff, setConfirmingOff] = useState(false);
  const [notice, setNotice] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  // After a failed change the switch is held until the workspaces read again answers, so it
  // never shows a value the server may not have. `heldAt` is the state that read replaces.
  const [heldAt, setHeldAt] = useState<typeof state | null>(null);
  const held = heldAt !== null && heldAt === state;
  const readFailed = heldAt !== null && !held && state.status === "ready" && state.refreshFailed;

  async function change(required: boolean) {
    setSaving(true);
    setConfirmingOff(false);
    setNotice("");
    setRefusal(null);
    setHeldAt(null);
    try {
      const answer = await client.setSendApproval(workspace.id, required);
      updated(answer);
      setNotice(answer.sendApprovalRequired ? NOTICE.on : NOTICE.off);
    } catch (caught) {
      setRefusal(changeRefusal(caught));
      const what = rereadAfter(caught);
      // A refusal for the user's access reads the workspaces again in reread(); any other
      // failure may or may not have changed the setting, so it reads them again here.
      // Either way the switch is held until that read answers. After unauthorized the
      // session is checked instead, and nothing is read.
      if (what !== "session") setHeldAt(state);
      reread(caught, setRefusal);
      if (what === null) reload();
    } finally {
      setSaving(false);
      focusAfterRender("require-approval");
    }
  }

  const busy = saving || held;
  const describedBy = [
    "require-approval-hint",
    "require-approval-default",
    isAdmin ? "" : "require-approval-admins-only",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <>
      <PageHeader
        title="Sending safety"
        description="Controls that limit what your AI assistant's changes can send."
      />
      <Panel title="Workspace">
        <div aria-busy={busy}>
          <div className="setting">
            <div className="setting-text">
              <label htmlFor="require-approval">
                <strong>Require send approval</strong>
              </label>
              <p className="muted" id="require-approval-hint">
                When on, a new or changed version that sends email goes live only after an approver
                approves it from the link in the approval email. When off, it starts sending as soon
                as its preview is confirmed. Versions already live keep sending either way.
              </p>
              <p className="muted" id="require-approval-default">
                Off by default.
              </p>
              {isAdmin ? null : (
                <p className="muted" id="require-approval-admins-only">
                  Only admins can change this.
                </p>
              )}
              {confirmingOff ? (
                <div
                  className="setting-confirm"
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    setConfirmingOff(false);
                    focusAfterRender("require-approval");
                  }}
                >
                  <p id="confirm-off-text">
                    Turn off send approval? Approvals already requested can still be approved from
                    their links.
                  </p>
                  <div className="setting-confirm-actions">
                    <Button
                      ref={control("confirm-off")}
                      size="small"
                      variant="danger"
                      aria-describedby="confirm-off-text"
                      disabled={saving}
                      onClick={() => void change(false)}
                    >
                      Turn off
                    </Button>
                    <Button
                      size="small"
                      disabled={saving}
                      onClick={() => {
                        setConfirmingOff(false);
                        focusAfterRender("require-approval");
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
            <input
              ref={control("require-approval")}
              id="require-approval"
              type="checkbox"
              role="switch"
              checked={workspace.sendApprovalRequired}
              disabled={!isAdmin || busy || confirmingOff}
              aria-describedby={describedBy}
              onChange={(event) => {
                if (event.target.checked) {
                  void change(true);
                  return;
                }
                setNotice("");
                setRefusal(null);
                setConfirmingOff(true);
                focusAfterRender("confirm-off");
              }}
            />
          </div>
          <div className="setting">
            <div className="setting-text">
              <strong>Pause all sending</strong>
              <p className="muted">
                The dashboard has no pause button yet: run <code>sending.pause</code> through the
                API, or ask a connected assistant to pause sending for this workspace’s project.
                {pauseReference && (
                  <>
                    {" "}
                    <WebLink href={pauseReference}>sending.pause in the API reference</WebLink>
                  </>
                )}
              </p>
            </div>
          </div>
        </div>
        <p className="notice" role="status">
          {notice}
        </p>
        {refusal === null ? null : (
          <p className="form-error" role="alert">
            {refusal}
          </p>
        )}
        {readFailed ? (
          <div className="form-error" role="alert">
            <p>
              Could not read the workspace again, so the switch may not show what the server has.
            </p>
            <Button size="small" onClick={reload}>
              Try again
            </Button>
          </div>
        ) : null}
      </Panel>
    </>
  );
}
