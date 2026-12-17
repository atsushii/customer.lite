// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { NoProject } from "../../project/NoProject";
import type { ProjectClient, Workflow } from "../../project/project-client";
import { useProjectRead, type ProjectRead } from "../../project/project-read";
import { readRefusal } from "../../project/refusals";
import { Button } from "../../ui/Button";
import { useLeaveGuard } from "../../ui/leave-guard";
import { PageHeader, Panel, Section } from "../../ui/layout";
import { ErrorState, LoadingState } from "../../ui/states";
import { useMounted } from "../../ui/use-mounted";
import { AuthorText, WorkflowFlow } from "../../workflows";
import {
  asEventTrigger,
  ID_FORMAT,
  issuesOf,
  sameDefinition,
  stepId,
} from "../../workflows/definition";
import { SelectField, TextField } from "../../workflows/fields";
import {
  AudienceFieldContext,
  EmailPreviewContext,
  type AudienceFieldProps,
} from "../../workflows/nodes/contract";
import { useCurrentWorkspace } from "../../workspaces/current-workspace";
import { useEmailPreviewSource } from "./email-preview-source";
import { WorkflowNotFound } from "./WorkflowNotFound";
import { editWorkflowPath, workflowPath } from "./paths";
import {
  baseOf,
  blankBase,
  saveButtonLabel,
  useWorkflowSave,
  versionContext,
  type Draft,
  type Outcome,
} from "./workflow-save";

function SavedAudienceField({ value, onChange, issues }: AudienceFieldProps) {
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const cursor = cursors.at(-1);
  const { state, reload } = useProjectRead(
    "workflow-audiences:" + (cursor ?? ""),
    (client, projectId) =>
      client.listAudiences(projectId, { limit: 100, ...(cursor !== undefined && { cursor }) }),
  );
  const audiences = state.status === "ready" ? state.data.audiences : [];
  const selected = audiences.some((a) => a.id === value);
  return (
    <div className="stack-tight">
      <SelectField
        label="Saved audience"
        value={value}
        onChange={onChange}
        issues={issues}
        options={[
          { value: "", label: "Choose an audience" },
          ...(!selected && value ? [{ value, label: value }] : []),
          ...audiences.map((a) => ({ value: a.id, label: a.name })),
        ]}
      />
      {state.status === "loading" && <p role="status">Loading audiences…</p>}
      {state.status === "error" && (
        <div role="alert">
          <p>Could not load saved audiences.</p>
          <Button onClick={reload}>Try again</Button>
        </div>
      )}
      {state.status === "ready" && (
        <>
          {audiences.length === 0 && !cursor && <p>No saved audiences in this project.</p>}
          {cursor && (
            <Button onClick={() => setCursors((items) => items.slice(0, -1))}>
              Previous audiences
            </Button>
          )}
          {state.data.nextCursor && (
            <Button onClick={() => setCursors((items) => [...items, state.data.nextCursor!])}>
              More audiences
            </Button>
          )}
        </>
      )}
    </div>
  );
}

/** What the editor of an existing workflow starts from. */
interface EditRead {
  workflow: Workflow;
  /** The IDs of the live version's steps, which a new step must not take. */
  liveStepIds: string[];
}

function readForEdit(workflowId: string) {
  return async (client: ProjectClient, projectId: string): Promise<EditRead> => {
    const workflow = await client.getWorkflow(projectId, workflowId);
    const live = workflow.liveVersion;
    const liveDefinition =
      live === null || live === workflow.latestVersion
        ? null
        : (await client.getWorkflowVersion(projectId, workflowId, live)).definition;
    const liveStepIds = (liveDefinition?.steps ?? []).flatMap((step) => stepId(step) ?? []);
    return { workflow, liveStepIds };
  };
}

const readNothing = async () => null;

/** `/workflows/_new`: a new workflow, saved as v1, a draft. */
export function NewWorkflow() {
  const { state, reload } = useProjectRead("new-workflow", readNothing);
  if (state.status === "ready") return <EditorForm projectId={state.projectId} start={null} />;
  return (
    <>
      <PageHeader title="New workflow" />
      {state.status === "no-project" ? <NoProject /> : null}
      <LoadOrError state={state} reload={reload} />
    </>
  );
}

/** `/workflows/:id/edit`: the latest version, to save as the next one. */
export function EditWorkflow() {
  const { workflowId = "" } = useParams();
  const { state, reload } = useProjectRead(`workflow-edit:${workflowId}`, readForEdit(workflowId));
  const loadKey = useLoadKey(state.status === "ready" ? state.data : null);
  if (state.status === "ready") {
    // Keyed by the load, so "Discard and load" starts the edit afresh from what it read,
    // whatever changed (a rename makes no version).
    return (
      <EditorForm
        key={`${state.projectId}/${loadKey}`}
        projectId={state.projectId}
        start={state.data}
        onReload={reload}
      />
    );
  }
  if (state.status === "no-project" || (state.status === "error" && state.code === "not_found")) {
    return <WorkflowNotFound workflowId={workflowId} noProject={state.status === "no-project"} />;
  }
  return (
    <>
      <PageHeader title="Edit workflow" description={<AuthorText mono>{workflowId}</AuthorText>} />
      <LoadOrError state={state} reload={reload} />
    </>
  );
}

/** Edits the latest definition inside the workflow page. */
export function InlineWorkflowEditor({
  workflowId,
  latest,
  onSaved,
  leaveNotice,
}: {
  workflowId: string;
  latest: number;
  onSaved: () => void;
  leaveNotice: HTMLDivElement | null;
}) {
  const { state, reload } = useProjectRead(
    `workflow-inline:${workflowId}`,
    readForEdit(workflowId),
  );
  const loadKey = useLoadKey(state.status === "ready" ? state.data : null);
  if (state.status !== "ready") return <LoadOrError state={state} reload={reload} />;
  return (
    <EditorForm
      key={loadKey}
      projectId={state.projectId}
      start={state.data}
      knownLatestVersion={latest}
      onReload={reload}
      onSaved={onSaved}
      leaveNotice={leaveNotice}
      inline
    />
  );
}

/** A key that changes with each object read, such as each load of the workflow. */
function useLoadKey(data: object | null): number {
  const keys = useRef(new WeakMap<object, number>());
  const next = useRef(0);
  if (data === null) return -1;
  let key = keys.current.get(data);
  if (key === undefined) {
    key = next.current++;
    keys.current.set(data, key);
  }
  return key;
}

/**
 * Tells the flow how much of the viewport's bottom the pinned save bar takes, as `--flow-below`
 * on the form, so a panel beside the chain ends above the bar instead of under it. The bar's
 * height changes with what a save answered, so it is measured.
 */
function useRoomForSaveBar(pinned: boolean) {
  const form = useRef<HTMLFormElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tell = () =>
      form.current?.style.setProperty(
        "--flow-below",
        `${pinned ? (bar.current?.offsetHeight ?? 0) : 0}px`,
      );
    tell();
    if (bar.current === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(tell);
    observer.observe(bar.current);
    return () => observer.disconnect();
  }, [pinned]);
  return { form, bar };
}

function LoadOrError({ state, reload }: { state: ProjectRead<unknown>; reload: () => void }) {
  if (state.status === "loading") return <LoadingState label="Loading the workflow" />;
  if (state.status !== "error") return null;
  return (
    <ErrorState title="Could not load the workflow" onRetry={reload}>
      {readRefusal(state.code ?? null)}
    </ErrorState>
  );
}

function EditorForm({
  projectId,
  start,
  onReload,
  onSaved,
  inline = false,
  knownLatestVersion,
  leaveNotice,
}: {
  projectId: string;
  /** Null for a new workflow. */
  start: EditRead | null;
  onReload?: () => void;
  onSaved?: () => void;
  inline?: boolean;
  knownLatestVersion?: number;
  leaveNotice?: HTMLDivElement | null;
}) {
  const navigate = useNavigate();
  const mounted = useMounted();
  const location = useLocation();
  const { sendApprovalRequired } = useCurrentWorkspace();
  const workflow = start?.workflow;
  const { base, outcome, saving, creating, save, confirmDiscard, outcomeRef } = useWorkflowSave(
    projectId,
    () =>
      workflow === undefined
        ? blankBase()
        : baseOf(workflow, workflow.pendingApproval?.version ?? null),
    () => {
      // The editor of a workflow just created says so, once: only for the version created.
      const created = (location.state as { created?: number } | null)?.created;
      return created !== undefined && created === workflow?.latestVersion
        ? { kind: "created", version: created }
        : null;
    },
  );
  const [draft, setDraft] = useState<Draft>(() => ({
    id: workflow?.id ?? "",
    name: base.name,
    definition: base.definition,
  }));
  // A send step's preview offers a customer's events of the trigger as it is in the draft.
  const emailPreview = useEmailPreviewSource(
    projectId,
    asEventTrigger(draft.definition.trigger)?.event || null,
    null,
  );

  // The note that the workflow was created is not shown again after a reload of the page.
  const createdState = (location.state as { created?: number } | null)?.created !== undefined;
  useEffect(() => {
    if (createdState) void navigate(location.pathname, { replace: true, state: null });
  }, [createdState, navigate, location.pathname]);

  const dirty = creating
    ? draft.id !== "" ||
      draft.name !== base.name ||
      !sameDefinition(draft.definition, base.definition)
    : draft.name !== base.name || !sameDefinition(draft.definition, base.definition);
  const { banner, release } = useLeaveGuard(dirty);
  // Overview can discover a newer version while the Workflow tab is kept mounted.
  // Hold the fields during that reload so new edits cannot be lost when it answers.
  const readingLatest =
    !dirty &&
    !saving &&
    knownLatestVersion !== undefined &&
    knownLatestVersion > base.latestVersion;
  useEffect(() => {
    if (readingLatest) onReload?.();
  }, [readingLatest, onReload]);
  const pinned = dirty || outcome !== null;
  const room = useRoomForSaveBar(pinned);

  async function submit() {
    const sent = draft;
    const saved = await save(sent);
    if (saved === null) return;
    if (creating) {
      // A workflow created after the page was left does not take the person back to it.
      if (!mounted()) return;
      release();
      void navigate(editWorkflowPath(saved.id), {
        replace: true,
        state: { created: saved.latestVersion },
      });
      return;
    }
    onSaved?.();
    // The definition as the server saved it, unless the person edited it since.
    // The name as saved (which keeps a rename made by someone else) unless the person
    // changed the name since.
    setDraft((shown) =>
      shown === sent
        ? { ...shown, name: saved.name, definition: saved.definition }
        : { ...shown, name: shown.name === sent.name ? saved.name : shown.name },
    );
  }

  const issues = outcome?.kind === "invalid" ? outcome.issues : [];
  const fieldIssues = (field: string) => issuesOf(issues, field);
  const idLooksWrong = creating && draft.id !== "" && !ID_FORMAT.test(draft.id);
  const effect = creating
    ? "It is saved as v1, a draft: nothing runs or sends until a version is made live."
    : base.liveVersion === null
      ? "Saving never makes a version live. No version is live yet."
      : `Saving never changes what is live: v${base.liveVersion} stays live until you make another version live.`;

  const nameField = (
    <TextField
      label="Name"
      value={draft.name}
      issues={fieldIssues("name")}
      hint="Shown on the dashboard and in approval emails."
      onChange={(name) => setDraft((shown) => ({ ...shown, name }))}
    />
  );
  const flow = (
    <AudienceFieldContext value={SavedAudienceField}>
      <EmailPreviewContext value={emailPreview}>
        <WorkflowFlow
          mode="edit"
          definition={draft.definition}
          diagram={inline}
          base={creating ? undefined : base.definition}
          reservedIds={start?.liveStepIds ?? []}
          issues={outcome?.kind === "invalid" ? { definition: outcome.sent, issues } : undefined}
          onChange={(definition) => setDraft((shown) => ({ ...shown, definition }))}
          toolbarStart={
            inline ? (
              <details className="workflow-name" open={fieldIssues("name").length > 0 || undefined}>
                <summary>Workflow name</summary>
                {nameField}
              </details>
            ) : undefined
          }
        />
      </EmailPreviewContext>
    </AudienceFieldContext>
  );

  return (
    <>
      {inline ? null : (
        <PageHeader
          title={creating ? "New workflow" : `Edit ${base.name}`}
          heading={
            creating ? undefined : (
              <>
                Edit <AuthorText>{base.name}</AuthorText>
              </>
            )
          }
          description={
            creating ? (
              "A new workflow is saved as v1, a draft."
            ) : (
              <>
                Workflow <AuthorText mono>{draft.id}</AuthorText>.{" "}
                <span>{versionContext(base)}</span>
              </>
            )
          }
        />
      )}
      {/* Other tabs hide the editor, but its unsaved draft can still block leaving this page. */}
      {leaveNotice == null ? banner : createPortal(banner, leaveNotice)}
      <form
        className={inline ? "editor workflow-inline-editor" : "editor"}
        ref={room.form}
        aria-busy={saving || readingLatest || undefined}
        onSubmit={(event) => {
          event.preventDefault();
          if (dirty) void submit();
        }}
      >
        {/* A new workflow's page is left once it is created, so it takes no edits meanwhile. */}
        <fieldset className="editor-fields" disabled={readingLatest || (creating && saving)}>
          {inline ? null : (
            <Panel title="Details">
              <div className="stack">
                {creating ? (
                  <TextField
                    label="ID"
                    mono
                    value={draft.id}
                    issues={fieldIssues("id")}
                    hint={
                      "Use lower-case letters, digits, - and _, starting with a letter or digit, up to 64 characters. It cannot be changed later." +
                      (idLooksWrong
                        ? " The server accepts only these characters, so it will refuse this ID."
                        : "")
                    }
                    onChange={(id) => setDraft((shown) => ({ ...shown, id }))}
                  />
                ) : null}
                {nameField}
              </div>
            </Panel>
          )}
          {inline ? flow : <Section title="Steps">{flow}</Section>}
        </fieldset>
        <div className="save-bar" ref={room.bar} data-pinned={pinned || undefined}>
          {outcome === null ? null : (
            <OutcomeMessage
              outcome={outcome}
              messageRef={outcomeRef}
              workflowId={draft.id}
              sendApprovalRequired={sendApprovalRequired}
              onAskDiscard={() => confirmDiscard(true)}
              onKeepEditing={() => confirmDiscard(false)}
              onLoadLatest={() => onReload?.()}
            />
          )}
          <div className="save-bar-actions">
            <Button type="submit" variant="primary" disabled={saving || !dirty}>
              {saveButtonLabel(base, draft, { saving, creating })}
            </Button>
            {inline ? null : (
              <Link to={creating ? "/workflows" : workflowPath(draft.id)}>
                {creating ? "Cancel" : "Back to the workflow"}
              </Link>
            )}
          </div>
          <p className="field-hint save-bar-effect">{effect}</p>
        </div>
      </form>
    </>
  );
}

function OutcomeMessage({
  outcome,
  messageRef,
  workflowId,
  sendApprovalRequired,
  onAskDiscard,
  onKeepEditing,
  onLoadLatest,
}: {
  outcome: Outcome;
  messageRef: (element: HTMLElement | null) => void;
  workflowId: string;
  sendApprovalRequired: boolean;
  onAskDiscard: () => void;
  onKeepEditing: () => void;
  onLoadLatest: () => void;
}) {
  const titleId = useId();
  const status = (title: string, body: ReactNode) => (
    <div
      className="notice save-result"
      role="status"
      aria-labelledby={titleId}
      tabIndex={-1}
      ref={messageRef}
    >
      <p id={titleId}>
        <strong>{title}</strong>
      </p>
      {body}
    </div>
  );
  const alert = (body: ReactNode) => (
    <div className="form-error save-result" role="alert" tabIndex={-1} ref={messageRef}>
      {body}
    </div>
  );
  const review = (version: number) => (
    <Link to={workflowPath(workflowId)}>{`Review v${version} and make it live`}</Link>
  );
  const goLive = (version: number) =>
    `Nothing goes live until you make v${version} live on the workflow's page${sendApprovalRequired ? " and an approver approves it" : ""}.`;
  const newTab = (label: string) => (
    <a href={workflowPath(workflowId)} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );

  switch (outcome.kind) {
    case "created":
      return status(
        `Created v${outcome.version} of this workflow`,
        <p>
          It is a draft: nothing runs or sends. {goLive(outcome.version)} {review(outcome.version)}
        </p>,
      );
    case "saved":
      return status(
        `Saved as v${outcome.version}`,
        <p>
          {outcome.live === null
            ? "No version is live yet."
            : `v${outcome.live} is still live; v${outcome.version} is not live.`}{" "}
          {goLive(outcome.version)}
          {outcome.replacedPending === null
            ? ""
            : ` The approval pending for v${outcome.replacedPending} does not cover v${outcome.version}.`}{" "}
          {review(outcome.version)}
        </p>,
      );
    case "renamed":
      return status(
        "Name saved",
        <p>{`No new version: v${outcome.version} is still the latest. A name is not versioned.`}</p>,
      );
    case "same":
      return status(
        "No changes to save",
        <p>{`Nothing was saved: the server found this the same as v${outcome.version}.`}</p>,
      );
    case "invalid": {
      const count = outcome.issues.length;
      return alert(
        <>
          <p>
            {count === 1
              ? "Not saved: the server found 1 problem. It is marked on its field."
              : `Not saved: the server found ${count} problems. They are marked on their fields.`}
          </p>
          {outcome.unplaced.length === 0 ? null : (
            <ul className="field-issues">
              {outcome.unplaced.map((issue, index) => (
                <li key={`${index} ${issue.path}`}>
                  {issue.path === "" ? "(input)" : <AuthorText mono>{issue.path}</AuthorText>}:{" "}
                  {issue.message}
                </li>
              ))}
            </ul>
          )}
        </>,
      );
    }
    case "idTaken":
      return alert(
        <p>
          Not saved: a workflow with the ID <AuthorText mono>{workflowId}</AuthorText> already
          exists. Choose another ID, or {newTab(`Open ${workflowId} in a new tab`)}.
        </p>,
      );
    case "stale": {
      const named = outcome.renamed
        ? "the workflow as it is now"
        : outcome.latestVersion === null
          ? "a newer version"
          : `v${outcome.latestVersion}`;
      const what = outcome.renamed
        ? "the workflow was renamed while you were editing, perhaps by your assistant."
        : `${named} was saved while you were editing, perhaps by your assistant.`;
      return alert(
        <>
          <p>{`Not saved: ${what} Nothing was overwritten, and your edits are still here.`}</p>
          {outcome.confirmingDiscard ? (
            <div className="row-confirm">
              <p>{`Discard your edits and load ${named}? They cannot be recovered.`}</p>
              <Button variant="danger" onClick={onLoadLatest}>
                {`Discard and load ${named}`}
              </Button>
              <Button onClick={onKeepEditing}>Keep editing</Button>
            </div>
          ) : (
            <div className="save-result-actions">
              {newTab(`View ${named} in a new tab`)}
              <Button onClick={onAskDiscard}>{`Discard my edits and load ${named}`}</Button>
            </div>
          )}
        </>,
      );
    }
    case "failed":
      return alert(<p>{outcome.message}</p>);
  }
}
