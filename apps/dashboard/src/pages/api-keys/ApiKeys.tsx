// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useRef, useState, type FormEvent, type ReactNode, type Ref } from "react";
import { Link } from "react-router";
import { mcpOAuthOn } from "../../mcp-oauth";
import { TrackingDefaultNote } from "../../tracking/TrackingDefaultNote";
import { Button } from "../../ui/Button";
import { CopyableText } from "../../ui/CopyableText";
import { formatDate, formatDateTime } from "../../ui/format";
import { PageHeader, Panel } from "../../ui/layout";
import { Table } from "../../ui/Table";
import { EmptyState, ErrorState, LoadingState } from "../../ui/states";
import { PAGE_TITLE, useFocusAfterRender } from "../../ui/use-focus-after-render";
import { useCurrentWorkspace, useWorkspacesClient } from "../../workspaces/current-workspace";
import { AuthorText } from "../../workflows";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import {
  isActiveKey,
  type ApiKey,
  type CreatedApiKey,
  type Project,
} from "../../workspaces/workspaces-client";
import {
  listRefusal,
  createKeyRefusal,
  createProjectRefusal,
  EARLIER_KEY_REFUSED,
  earlierKey,
  isRefusal,
  NAME_REFUSED,
  revokeRefusal,
} from "./refusals";
import { keyLabel, keyTitle } from "./key-label";
import { useProjectKeys, withKey } from "./use-project-keys";

const TITLE = "API keys";

/** Every project and key action needs an admin, so a member is told so and nothing is read. */
export function ApiKeys() {
  const workspace = useCurrentWorkspace();
  if (workspace.role === "admin") return <AdminApiKeys />;
  return (
    <>
      <PageHeader title={TITLE} />
      <p className="muted">
        {`Only admins of ${workspace.name} can see and manage its API keys. ${
          mcpOAuthOn()
            ? "Your assistant signs in and needs none; ask an admin for one if your backend needs it."
            : "Ask an admin to create a key for you."
        }`}
      </p>
    </>
  );
}

function AdminApiKeys() {
  const workspace = useCurrentWorkspace();
  const client = useWorkspacesClient();
  const reread = useRereadAfterRefusal();
  const { state, reload, update, showCreatedProject } = useProjectKeys(workspace.id);
  const [notice, setNotice] = useState<ReactNode>("");
  // A node, as the conflict message names a key with its name tinted.
  const [refusal, setRefusal] = useState<ReactNode>(null);
  // The key just created, with its secret: held in this page's state only, never stored,
  // and gone on Done or when the page closes.
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const [creating, setCreating] = useState(false);
  // The New API key form is open, with the name typed so far.
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  // The API refused the name typed; said under the field until it is changed.
  const [nameRefused, setNameRefused] = useState(false);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState<string | null>(null);
  // A retry of a create whose answer was lost sends the same key, so it creates no second key.
  const attempt = useRef<string | null>(null);
  const { control, focusAfterRender } = useFocusAfterRender();

  function report(message: ReactNode) {
    setRefusal(null);
    setNotice(message);
  }

  // The session check may replace a message that is still a plain string.
  function rewordRefusal(update: (shown: string | null) => string | null) {
    setRefusal((shown) => (shown === null || typeof shown === "string" ? update(shown) : shown));
  }

  function refused(message: ReactNode, caught: unknown) {
    setNotice("");
    setRefusal(message);
    reread(caught, rewordRefusal);
  }

  function setKeyBusy(keyId: string, keyBusy: boolean) {
    setBusy((keys) => {
      const next = new Set(keys);
      if (keyBusy) next.add(keyId);
      else next.delete(keyId);
      return next;
    });
  }

  function startNaming() {
    setNaming(true);
    focusAfterRender("name");
  }

  function closeForm() {
    setNaming(false);
    setName("");
    setNameRefused(false);
  }

  // A create whose answer was lost keeps its idempotency key through Cancel, so the next
  // create is still a retry of it.
  function cancelNaming() {
    closeForm();
    focusAfterRender("create");
  }

  function rename(next: string) {
    setName(next);
    setNameRefused(false);
  }

  async function createKey(event: FormEvent, project: Project) {
    event.preventDefault();
    attempt.current ??= crypto.randomUUID();
    setCreating(true);
    setRefusal(null);
    try {
      const trimmed = name.trim();
      const answer = await client.createApiKey(project.id, {
        name: trimmed === "" ? null : trimmed,
        idempotencyKey: attempt.current,
      });
      attempt.current = null;
      update(withKey(answer.key));
      closeForm();
      setCreated(answer);
      focusAfterRender("copy");
      report(
        <>
          Created <KeyTitle apiKey={answer.key} end="." />
        </>,
      );
    } catch (caught) {
      if (isRefusal(caught, "validation_error")) {
        // The API checks the name before it looks at the idempotency key, so a refused name
        // stores nothing. The key is kept: if an earlier try with it went unanswered, the
        // corrected name answers conflict and names that try's key instead of creating another.
        setNotice("");
        setNameRefused(true);
        focusAfterRender("name");
      } else if (isRefusal(caught, "conflict")) {
        attempt.current = null;
        const keys = (await reload()) ?? [];
        const earlier = earlierKey(caught, keys);
        refused(
          <>
            An earlier try already created{" "}
            {earlier === undefined ? "a key," : <KeyTitle apiKey={earlier} end="," />}{" "}
            {EARLIER_KEY_REFUSED}
          </>,
          caught,
        );
      } else {
        refused(createKeyRefusal(caught), caught);
      }
    } finally {
      setCreating(false);
    }
  }

  function done() {
    setCreated(null);
    focusAfterRender("create");
  }

  async function revoke(key: ApiKey, project: Project) {
    setKeyBusy(key.id, true);
    try {
      update(withKey(await client.revokeApiKey(project.id, key.id)));
      // A revoked key's secret is of no use to copy.
      setCreated((shown) => (shown?.key.id === key.id ? null : shown));
      if (confirming === key.id) focusAfterRender(PAGE_TITLE);
      setConfirming((current) => (current === key.id ? null : current));
      report(
        <>
          Revoked <KeyTitle apiKey={key} end="." /> Anything that still sends it, a backend or an
          assistant, is refused from now on.
        </>,
      );
    } catch (caught) {
      setNotice("");
      setRefusal(revokeRefusal(caught));
      // The keys read again show whether it is still there; that read reads the
      // workspaces again if the user is no longer in this one.
      if (isRefusal(caught, "not_found")) void reload();
      else reread(caught, rewordRefusal);
    } finally {
      setKeyBusy(key.id, false);
    }
  }

  function actions(key: ApiKey, project: Project) {
    if (!isActiveKey(key)) return null;
    const keyBusy = busy.has(key.id);
    if (confirming === key.id) {
      return (
        <span className="revoke-confirm">
          {/* It names the key: where the table scrolls, its row's Name can be out of view. */}
          <span className="revoke-confirm-question">
            Revoke <KeyTitle apiKey={key} end="?" /> Anything that uses it stops working. This
            cannot be undone.
          </span>
          <span className="row-confirm">
            <Button
              ref={control(`confirm:${key.id}`)}
              size="small"
              variant="danger"
              disabled={keyBusy}
              onClick={() => void revoke(key, project)}
            >
              Confirm revoke
            </Button>
            <Button
              size="small"
              disabled={keyBusy}
              onClick={() => {
                focusAfterRender(`revoke:${key.id}`);
                setConfirming(null);
              }}
            >
              Cancel
            </Button>
          </span>
        </span>
      );
    }
    return (
      <Button
        ref={control(`revoke:${key.id}`)}
        size="small"
        aria-label={`Revoke ${keyTitle(key)}`}
        disabled={keyBusy}
        onClick={() => {
          focusAfterRender(`confirm:${key.id}`);
          setConfirming(key.id);
        }}
      >
        Revoke
      </Button>
    );
  }

  function row(key: ApiKey, project: Project) {
    return [
      key.name === null ? (
        <span className="muted">No name</span>
      ) : (
        <AuthorText among="author-values">{key.name}</AuthorText>
      ),
      <span className="key-cell">
        <span className="mono">{keyLabel(key)}</span>
        {created?.key.id === key.id ? <span className="muted">New</span> : null}
      </span>,
      <span className="numeric">{formatDate(key.createdAt)}</span>,
      key.lastUsedAt === null ? (
        <span className="muted">Never</span>
      ) : (
        <span className="numeric">{formatDateTime(key.lastUsedAt)}</span>
      ),
      key.revokedAt === null ? (
        "Active"
      ) : (
        <span className="muted numeric">Revoked {formatDate(key.revokedAt)}</span>
      ),
      actions(key, project),
    ];
  }

  const project = state.status === "ready" ? state.project : null;

  return (
    <>
      <PageHeader
        title={TITLE}
        actions={
          project === null ? undefined : (
            <Button
              ref={control("create")}
              variant="primary"
              disabled={naming || created !== null}
              onClick={startNaming}
            >
              Create API key
            </Button>
          )
        }
      />
      <p className="notice" role="status">
        {notice}
      </p>
      {refusal === null ? null : (
        <p className="form-error" role="alert">
          {refusal}
        </p>
      )}
      {naming && project !== null ? (
        <NewKeyForm
          name={name}
          nameError={nameRefused ? NAME_REFUSED : null}
          busy={creating}
          nameRef={control("name")}
          onName={rename}
          onSubmit={(event) => void createKey(event, project)}
          onCancel={cancelNaming}
        />
      ) : null}
      {created === null ? null : (
        <NewKeySecret secret={created.secret} copyRef={control("copy")} onDone={done} />
      )}
      {state.status === "loading" ? <LoadingState label="Loading the API keys" /> : null}
      {state.status === "error" ? (
        <ErrorState title="Could not load the API keys" onRetry={() => void reload()}>
          {listRefusal(state.code)}
        </ErrorState>
      ) : null}
      {state.status === "no-project" ? (
        <CreateProject
          onCreated={(project) => {
            showCreatedProject(project);
            report("Created the project. Create its first API key.");
          }}
          onConflict={() => {
            report("This workspace already has a project: another admin created it.");
            void reload();
          }}
          onStart={() => setRefusal(null)}
          onRefused={refused}
        />
      ) : null}
      {state.status === "ready" ? (
        <Table
          caption={`API keys of ${workspace.name}`}
          columns={["Name", "Key", "Created", "Last used", "Status", "Actions"]}
          rows={state.keys.map((key) => row(key, state.project))}
          rowKeys={state.keys.map((key) => key.id)}
          stackWhenNarrow
          empty={
            <EmptyState title="No API keys yet">
              {mcpOAuthOn()
                ? "Create one for your backend to send customers and events."
                : "Create one for your backend, or for Claude Code to connect to Customer.lite."}
            </EmptyState>
          }
        />
      ) : null}
      {state.status === "ready" && state.keys.length > 0 ? (
        <p className="muted">
          Last used is recorded at most every five minutes, so a key used just now may still read
          Never or an earlier time.
        </p>
      ) : null}
    </>
  );
}

/**
 * Names a key in a sentence: its name, tinted as text a person wrote so it cannot pass for
 * the page's words, then its redacted form, which keeps `end` on its line; the redacted form
 * alone for a key without a name. `keyTitle` is the same words as a plain string.
 */
function KeyTitle({ apiKey, end }: { apiKey: ApiKey; end: string }) {
  if (apiKey.name === null)
    return <span className="key-title-label">{keyLabel(apiKey) + end}</span>;
  return (
    <>
      <AuthorText>{apiKey.name}</AuthorText>{" "}
      <span className="key-title-label">
        ({keyLabel(apiKey)}){end}
      </span>
    </>
  );
}

/** Names a new key, which the user may leave unnamed, and creates it. */
function NewKeyForm({
  name,
  nameError,
  busy,
  nameRef,
  onName,
  onSubmit,
  onCancel,
}: {
  name: string;
  /** Why the API refused the name, said under the field. */
  nameError: string | null;
  busy: boolean;
  nameRef: Ref<HTMLInputElement>;
  onName: (name: string) => void;
  onSubmit: (event: FormEvent) => void;
  onCancel: () => void;
}) {
  return (
    <Panel title="New API key">
      <form className="stack-tight" aria-label="New API key" aria-busy={busy} onSubmit={onSubmit}>
        <div className="field">
          <label htmlFor="api-key-name">Name (optional)</label>
          <input
            ref={nameRef}
            id="api-key-name"
            className="input"
            type="text"
            maxLength={100}
            autoComplete="off"
            aria-invalid={nameError === null ? undefined : true}
            aria-describedby={
              nameError === null ? "api-key-name-hint" : "api-key-name-error api-key-name-hint"
            }
            value={name}
            onChange={(event) => onName(event.target.value)}
          />
          {nameError === null ? null : (
            // An alert, so it is heard when Enter submitted and the focus stays on the field.
            <p className="field-issues" id="api-key-name-error" role="alert">
              {nameError}
            </p>
          )}
          <p className="field-hint" id="api-key-name-hint">
            Where you will use it, such as Production server, so you can tell keys apart later. It
            cannot be changed afterwards.
          </p>
        </div>
        <div className="new-key-actions">
          <Button type="submit" variant="primary" disabled={busy}>
            Create key
          </Button>
          <Button disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Panel>
  );
}

/** A new key's secret, shown this once with a copy button, until the user says Done. */
function NewKeySecret({
  secret,
  copyRef,
  onDone,
}: {
  secret: string;
  copyRef: Ref<HTMLButtonElement>;
  onDone: () => void;
}) {
  return (
    <Panel title="Copy your new key">
      <div className="stack-tight">
        <p>
          This is the only time Customer.lite shows this key: it keeps only a hash. If you lose it,
          revoke it and create another.
        </p>
        <CopyableText ref={copyRef} text={secret} copyLabel="Copy key" />
        <p className="muted">
          {mcpOAuthOn() ? (
            <>Use it in your backend&apos;s secrets.</>
          ) : (
            <>
              Use it as the Bearer token in the{" "}
              <Link to="/">Claude Code command on the Overview</Link>, or in your backend&apos;s
              secrets.
            </>
          )}
        </p>
        <div>
          <Button onClick={onDone}>Done</Button>
        </div>
      </div>
    </Panel>
  );
}

/** The workspace has no project yet: an admin creates it, which keys and workflows need. */
function CreateProject({
  onCreated,
  onConflict,
  onStart,
  onRefused,
}: {
  onCreated: (project: Project) => void;
  onConflict: () => void;
  /** Clears what an earlier try said, as a new one starts. */
  onStart: () => void;
  onRefused: (message: string, caught: unknown) => void;
}) {
  const workspace = useCurrentWorkspace();
  const client = useWorkspacesClient();
  const [busy, setBusy] = useState(false);
  const attempt = useRef<string | null>(null);
  const noteId = useId();

  async function create() {
    attempt.current ??= crypto.randomUUID();
    onStart();
    setBusy(true);
    try {
      onCreated(await client.createProject(workspace.id, attempt.current));
    } catch (caught) {
      if (isRefusal(caught, "conflict")) onConflict();
      else onRefused(createProjectRefusal(caught), caught);
      setBusy(false);
    }
  }

  return (
    <Panel title="Create the project">
      <div className="stack-tight">
        <p>
          A workspace has one project. It holds your customers, events, workflows, and the API keys
          that act on them.
        </p>
        <TrackingDefaultNote id={noteId} created="project" />
        <div>
          <Button
            variant="primary"
            disabled={busy}
            aria-busy={busy}
            aria-describedby={noteId}
            onClick={() => void create()}
          >
            Create project
          </Button>
        </div>
      </div>
    </Panel>
  );
}
