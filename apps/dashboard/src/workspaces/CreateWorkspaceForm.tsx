// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useRef, useState, type FormEvent } from "react";
import { TrackingDefaultNote } from "../tracking/TrackingDefaultNote";
import { Button } from "../ui/Button";
import { useMounted } from "../ui/use-mounted";
import { useWorkspaces, useWorkspacesClient } from "./current-workspace";
import { SESSION_ENDED, useRereadAfterRefusal } from "./reread";
import { busyChangeRefusal, workspacesErrorCode, type Workspace } from "./workspaces-client";

const MESSAGES = {
  workspace_limit_reached:
    "You have created the most workspaces you can. Use one you have, or ask an admin to add you to theirs.",
  validation_error: "Give the workspace a name of up to 100 characters.",
  // A user the installation's sign-in list does not name, let in only by an invitation (ADR 0070).
  forbidden:
    "This installation lets only the addresses on its sign-in list create a workspace, and yours is not on it. Ask an admin of a workspace to invite you, or the operator to add your address.",
  // The organization is gone, or the user is no longer its admin.
  not_found:
    "The workspace could not be added to this organization. Reload the page and try again.",
  unauthorized: SESSION_ENDED,
  unexpected: "The workspace could not be created. Try again.",
} as const;

function message(error: unknown): string {
  const busy = busyChangeRefusal(error);
  if (busy !== null) return busy;
  const code = workspacesErrorCode(error);
  return code === "workspace_limit_reached" ||
    code === "validation_error" ||
    code === "forbidden" ||
    code === "not_found" ||
    code === "unauthorized"
    ? MESSAGES[code]
    : MESSAGES.unexpected;
}

/**
 * Creates a workspace and shows it, in `organizationId` when given (ADR 0068), so it shares that
 * organization's plan; without it, in a new organization. A retry of the same name in the same
 * organization sends the same idempotency key, also after trying another organization meanwhile,
 * so a create whose answer was lost does not make a second one. Another organization takes its own
 * key: a replay that names no organization answers the first workspace wherever it is, so reusing
 * the key would land it in the organization left.
 */
export function CreateWorkspaceForm({
  organizationId,
  onCreated,
}: {
  organizationId?: string;
  /** Called once the workspace is created and shown, unless the form was left before. */
  onCreated?: (workspace: Workspace) => void;
}) {
  const client = useWorkspacesClient();
  const { created } = useWorkspaces();
  const reread = useRereadAfterRefusal();
  const mounted = useMounted();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One idempotency key for each name in each organization, kept for the form's life.
  const keys = useRef(new Map<string, string>());
  const noteId = useId();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    // `required` lets a name of spaces through; the API would refuse it.
    if (trimmed === "") {
      setError(MESSAGES.validation_error);
      return;
    }
    const attempt = JSON.stringify([organizationId ?? null, trimmed]);
    const key = keys.current.get(attempt) ?? crypto.randomUUID();
    keys.current.set(attempt, key);
    setBusy(true);
    setError(null);
    try {
      const workspace = await client.createWorkspace(trimmed, key, organizationId);
      // A workspace created after the page was left is listed, but does not take the person
      // away from where they went.
      const shown = mounted();
      created(workspace, { show: shown });
      if (shown) onCreated?.(workspace);
    } catch (caught) {
      setError(message(caught));
      setBusy(false);
      reread(caught, setError);
    }
  }

  return (
    <form className="stack" onSubmit={(event) => void onSubmit(event)} aria-busy={busy}>
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="field">
        <label htmlFor="workspace-name">Workspace name</label>
        <input
          id="workspace-name"
          className="input"
          type="text"
          required
          maxLength={100}
          autoComplete="organization"
          aria-describedby="workspace-name-hint"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <p className="field-hint" id="workspace-name-hint">
          Usually your product or company. You can be in more than one.
        </p>
      </div>
      <TrackingDefaultNote id={noteId} created="workspace" />
      <div>
        <Button type="submit" variant="primary" disabled={busy} aria-describedby={noteId}>
          Create workspace
        </Button>
      </div>
    </form>
  );
}
