// SPDX-License-Identifier: AGPL-3.0-only
import { API_SCOPES } from "@customer-lite/api-client";
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { mcpOAuthOn } from "../../mcp-oauth";
import { mcpAddCommand } from "../../mcp-url";
import { PERMISSIONS } from "../../permissions";
import { readRefusal } from "../../project/refusals";
import { Button } from "../../ui/Button";
import { CopyableText } from "../../ui/CopyableText";
import { formatDate, formatDateTime } from "../../ui/format";
import { PageHeader } from "../../ui/layout";
import { EmptyState, ErrorState, LoadingState } from "../../ui/states";
import { PAGE_TITLE, useFocusAfterRender } from "../../ui/use-focus-after-render";
import { AuthorText } from "../../workflows/AuthorText";
import { SESSION_ENDED, useRereadAfterRefusal } from "../../workspaces/reread";
import {
  busyChangeRefusal,
  workspacesErrorCode,
  type Grant,
} from "../../workspaces/workspaces-client";
import { useWorkspacesClient } from "../../workspaces/current-workspace";
import { useGrants, type Grants } from "./use-grants";

// Connected assistants (DESIGN.md): the AI assistants the signed-in user connected to MCP by
// OAuth, their own grants in all their workspaces (ADR 0051), and revoking one.

const TITLE = "Connected assistants";

/**
 * How a grant's client is named: the name it gives itself, which it only asserts, and the host
 * of its metadata URL, which fetching that URL proves. A client ID is an https URL (CIMD); any
 * other ID is shown whole rather than as a host it does not prove.
 */
function clientOf(grant: Grant): { name: string | null; host: string } {
  let host = grant.clientId;
  try {
    const url = new URL(grant.clientId);
    if (url.protocol === "https:") host = url.host;
  } catch {
    // Not a URL: the ID itself is shown.
  }
  const name = grant.clientName?.trim() ? grant.clientName : null;
  return { name, host };
}

/** The client in words, with its host: "Claude Code (claude.ai)", or the host alone. */
function clientNameWithHost(grant: Grant): string {
  const { name, host } = clientOf(grant);
  return name === null ? host : `${name} (${host})`;
}

/** The client in a sentence: its name tinted as author text, then its host in mono. */
function ClientInSentence({ grant }: { grant: Grant }) {
  const { name, host } = clientOf(grant);
  const hostElement = <bdi className="mono client-host">{host}</bdi>;
  if (name === null) return hostElement;
  return (
    <>
      <AuthorText>{name}</AuthorText> ({hostElement})
    </>
  );
}

/** Why the list could not be read: the shared wording, and no claim of the network when the server answered. */
function listRefusal(state: Extract<Grants, { status: "error" }>): string {
  if (
    state.code === "unauthorized" ||
    state.code === "temporarily_unavailable" ||
    !state.answered
  ) {
    return readRefusal(state.code);
  }
  return "The server could not list them. Try again.";
}

/** What the status line says after a revoke: the client in its own words, set apart. */
type Notice = { kind: "revoked" | "gone"; grant: Grant } | null;

function NoticeText({ notice }: { notice: NonNullable<Notice> }) {
  const { grant } = notice;
  if (notice.kind === "gone") {
    return (
      <>
        <ClientInSentence grant={grant} /> is no longer one of your connected assistants.
      </>
    );
  }
  return (
    <>
      Revoked the access of <ClientInSentence grant={grant} /> to <bdi>{grant.workspaceName}</bdi>.
      Its next request is refused.
    </>
  );
}

export function ConnectedAssistants() {
  const client = useWorkspacesClient();
  const reread = useRereadAfterRefusal();
  const { state, reload, remove } = useGrants();
  const [notice, setNotice] = useState<Notice>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{ grantId: string; message: string } | null>(null);
  const { control, focusAfterRender } = useFocusAfterRender();

  function ask(grant: Grant) {
    setRefusal(null);
    setConfirming(grant.id);
    // Cancel first: a held Enter that opened the question must not run on into the revoke.
    focusAfterRender(`cancel:${grant.id}`);
  }

  function cancel(grant: Grant) {
    setRefusal(null);
    setConfirming(null);
    focusAfterRender(`revoke:${grant.id}`);
  }

  async function revoke(grant: Grant) {
    setRevoking(grant.id);
    setRefusal(null);
    setNotice(null);
    try {
      await client.revokeGrant(grant.id);
      remove(grant.id);
      setConfirming(null);
      setNotice({ kind: "revoked", grant });
      focusAfterRender(PAGE_TITLE);
    } catch (caught) {
      const code = workspacesErrorCode(caught);
      if (code === "not_found") {
        // No such grant of the user's: revoking an ended or revoked one succeeds, so this one is
        // gone, or was never theirs. It goes from the list now, and the list is read again.
        remove(grant.id);
        setConfirming(null);
        setNotice({ kind: "gone", grant });
        focusAfterRender(PAGE_TITLE);
        void reload();
      } else {
        const message =
          code === "unauthorized"
            ? SESSION_ENDED
            : (busyChangeRefusal(caught) ??
              "The access may not have been revoked. Try again: revoking twice is safe.");
        setRefusal({ grantId: grant.id, message });
        reread(caught, (update) =>
          setRefusal((shown) =>
            shown?.grantId === grant.id
              ? { grantId: grant.id, message: update(shown.message) ?? shown.message }
              : shown,
          ),
        );
      }
    } finally {
      setRevoking(null);
    }
  }

  return (
    <>
      <PageHeader
        title={TITLE}
        description="The AI assistants you connected to Customer.lite by signing in, in all your workspaces. Each acts as you, on one workspace's project, with the permissions you allowed. Only you see yours."
      />
      <p className="notice" role="status">
        {notice === null ? null : <NoticeText notice={notice} />}
      </p>
      {state.status === "loading" ? (
        <LoadingState label="Loading your connected assistants" />
      ) : null}
      {state.status === "error" ? (
        <ErrorState title="Could not load your connected assistants" onRetry={() => void reload()}>
          {listRefusal(state)}
        </ErrorState>
      ) : null}
      {state.status === "ready" && state.grants.length === 0 ? <NoAssistants /> : null}
      {state.status === "ready" && state.grants.length > 0 ? (
        <ul className="grant-list" aria-label="Your connected assistants">
          {state.grants.map((grant) => (
            <GrantRow key={grant.id} grant={grant}>
              {confirming === grant.id ? (
                <RevokeConfirmation
                  grant={grant}
                  busy={revoking === grant.id}
                  refusal={refusal?.grantId === grant.id ? refusal.message : null}
                  cancelRef={control(`cancel:${grant.id}`)}
                  onConfirm={() => void revoke(grant)}
                  onCancel={() => cancel(grant)}
                />
              ) : null}
              {confirming === grant.id ? null : (
                <Button
                  ref={control(`revoke:${grant.id}`)}
                  size="small"
                  className="grant-revoke"
                  // One revoke at a time: another row's question would hide this one's answer.
                  disabled={revoking !== null}
                  // Two connections of one client in one workspace differ by when they were made.
                  aria-label={`Revoke ${clientNameWithHost(grant)} in ${grant.workspaceName}, connected ${formatDateTime(grant.createdAt)}`}
                  onClick={() => ask(grant)}
                >
                  Revoke
                </Button>
              )}
            </GrantRow>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/** One connected assistant: who it is, where it acts, when, and what it may do. */
function GrantRow({ grant, children }: { grant: Grant; children: ReactNode }) {
  const headingId = useId();
  const permissionsId = useId();
  const { name, host } = clientOf(grant);
  const scopes = API_SCOPES.filter((scope) => grant.scopes.includes(scope));
  return (
    <li className="grant-row" aria-labelledby={headingId}>
      <h2 id={headingId} className="grant-name">
        {name === null ? null : (
          <>
            <AuthorText>{name}</AuthorText>{" "}
          </>
        )}
        <bdi className="mono client-host">{host}</bdi>
      </h2>
      <ul className="grant-facts">
        <li>
          <span className="muted">Workspace</span> <bdi>{grant.workspaceName}</bdi>
        </li>
        <li>
          <span className="muted">Connected</span>{" "}
          <span className="numeric">{formatDateTime(grant.createdAt)}</span>
        </li>
        <li>
          {grant.lastUsedAt === null ? (
            <span className="muted">Never used</span>
          ) : (
            <>
              <span className="muted">Last used</span>{" "}
              <span className="numeric">{formatDateTime(grant.lastUsedAt)}</span>
            </>
          )}
        </li>
        <li>
          <span className="muted">Expires</span>{" "}
          <span className="numeric">{formatDate(grant.expiresAt)}</span>
        </li>
      </ul>
      {/* One block, so the lead-in sits on its list rather than a row gap away. */}
      <div>
        <p id={permissionsId} className="muted grant-can">
          It can:
        </p>
        <ul className="grant-permissions" aria-labelledby={permissionsId}>
          {scopes.map((scope) => (
            <li key={scope}>
              <span className="permission-name">{PERMISSIONS[scope].name}</span>{" "}
              <span className="permission-description">{PERMISSIONS[scope].description}</span>
            </li>
          ))}
        </ul>
      </div>
      {children}
    </li>
  );
}

/**
 * What revoking a grant with the admin scope leaves in place (ADR 0051, amendment of 2026-11-30).
 * It names the pages rather than linking them: the grant's project may not be the one selected.
 */
const WHAT_AN_ADMIN_GRANT_LEAVES =
  "What it added or changed stays. Workflows it activated or resumed keep running, webhook endpoints it set up or changed keep receiving your customers' data, and sending domains stay as it left them. Review them under Workflows, Sending, and Integrations.";

/**
 * Revoke asks first, in the row, and says what stops working and what keeps working. While the
 * revoke is on its way its buttons are held with aria-disabled, not disabled, so the focused one
 * keeps focus and Escape still reaches the question once the answer is in.
 */
function RevokeConfirmation({
  grant,
  busy,
  refusal,
  cancelRef,
  onConfirm,
  onCancel,
}: {
  grant: Grant;
  busy: boolean;
  refusal: string | null;
  cancelRef: (element: HTMLElement | null) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const warningId = useId();
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && !busy) {
      event.preventDefault();
      onCancel();
    }
  }
  return (
    <div className="grant-confirm" onKeyDown={onKeyDown}>
      {/* Both answers describe themselves with it, so focus on Cancel reads the warning too. */}
      <p id={warningId}>
        <ClientInSentence grant={grant} /> loses access to <bdi>{grant.workspaceName}</bdi> at once.{" "}
        {grant.scopes.includes("admin") ? `${WHAT_AN_ADMIN_GRANT_LEAVES} ` : null}To use it again,
        connect it again.
      </p>
      <div className="row-confirm">
        <Button
          size="small"
          variant="danger"
          aria-describedby={warningId}
          aria-disabled={busy}
          aria-busy={busy}
          onClick={() => {
            if (!busy) onConfirm();
          }}
        >
          {busy ? "Revoking…" : "Revoke access"}
        </Button>
        <Button
          ref={cancelRef}
          size="small"
          aria-describedby={warningId}
          aria-disabled={busy}
          onClick={() => {
            if (!busy) onCancel();
          }}
        >
          Cancel
        </Button>
      </div>
      {refusal === null ? null : (
        <p className="form-error" role="alert">
          {refusal}
        </p>
      )}
    </div>
  );
}

/** No assistant is connected: how to connect one, the one next step. */
function NoAssistants() {
  if (!mcpOAuthOn()) {
    return (
      <EmptyState title="No assistants connected">
        Here an assistant connects to MCP with a project API key, not by signing in, so it is not
        listed here. Its key is under <Link to="/settings/api-keys">API keys</Link>.
      </EmptyState>
    );
  }
  return (
    <EmptyState
      title="No assistants connected"
      action={
        <div className="stack-tight">
          <CopyableText text={mcpAddCommand()} copyLabel="Copy command" />
          <p className="muted">
            Then run <span className="mono">/mcp</span> in Claude Code and allow it in your browser.
            It is listed here once you allow it.
          </p>
        </div>
      }
    >
      Add Customer.lite to Claude Code with this command. No API key is needed.
    </EmptyState>
  );
}
