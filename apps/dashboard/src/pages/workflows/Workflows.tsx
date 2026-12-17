// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { Link, useLocation, useNavigationType, useSearchParams } from "react-router";
import {
  LAST_THIRTY_DAYS_WORDS,
  lastThirtyDaysDeliveryLink,
  useLastThirtyDays,
  type LastThirtyDaysRead,
} from "../../metrics/last-thirty-days";
import { cohortLine } from "../../metrics/period";
import { figuresRefusal } from "../../metrics/refusal";
import { sentOfCreated, type Share } from "../../metrics/share";
import { ShareValue } from "../../metrics/ShareValue";
import { WhatSentAndDeliveredCount } from "../../metrics/WhatSentAndDeliveredCount";
import { MAX_PAGE, type MetricsGroup, type WorkflowSummary } from "../../project/project-client";
import type { ProjectRead } from "../../project/project-read";
import { Button } from "../../ui/Button";
import { CodeSelect } from "../../ui/CodeSelect";
import { formatDate } from "../../ui/format";
import { PageHeader } from "../../ui/layout";
import { LinkedFigure } from "../../ui/LinkedFigure";
import { Table } from "../../ui/Table";
import { EmptyState, ErrorState, LoadingState } from "../../ui/states";
import { AuthorId, AuthorText } from "../../workflows";
import { NoProject } from "../../project/NoProject";
import { readRefusal } from "../../project/refusals";
import { useCurrentWorkspace } from "../../workspaces/current-workspace";
import { NEW_WORKFLOW_PATH, workflowDeliveryPath, workflowPath } from "./paths";
import { PendingApprovalTag } from "./PendingApprovalTag";
import { useWorkflowList } from "./workflow-list";
import { STATUS_WORDS, WorkflowStatus } from "./WorkflowStatus";

/** The search parameter of the status filter: a status as the API names it, such as `active`. */
const STATUS_PARAM = "status";

/** The search parameter of the search: the words as typed, matched in a name or an ID. */
const SEARCH_PARAM = "search";

/** The history state of an entry the search field wrote, so the field does not read it back. */
const WRITTEN_BY_SEARCH = { writtenBySearch: true } as const;

function isWrittenBySearch(state: unknown): boolean {
  return typeof state === "object" && state !== null && "writtenBySearch" in state;
}

/** How long typing pauses before the search is written to the link. */
const WRITE_AFTER_MS = 300;

/** How long typing pauses before a screen reader is told how many workflows are shown. */
const ANNOUNCE_AFTER_MS = 600;

const LOWER_WORDS = LAST_THIRTY_DAYS_WORDS.toLowerCase();

export function Workflows() {
  const { state, reload } = useWorkflowList();
  const { sendApprovalRequired } = useCurrentWorkspace();
  // Read beside the workflows, so neither waits for the other.
  const lastThirtyDays = useLastThirtyDays({ groupBy: "workflow" });

  return (
    <>
      <PageHeader
        title="Workflows"
        actions={
          state.status === "ready" ? (
            <Link className="button" to={NEW_WORKFLOW_PATH}>
              New workflow
            </Link>
          ) : undefined
        }
      />
      {state.status === "loading" ? <LoadingState label="Loading the workflows" /> : null}
      {state.status === "error" ? (
        <ErrorState title="Could not load the workflows" onRetry={reload}>
          {readRefusal(state.code)}
        </ErrorState>
      ) : null}
      {state.status === "no-project" ? <NoProject /> : null}
      {state.status === "ready" ? (
        <WorkflowTable
          workflows={state.data}
          // A pending approval is shown whenever there is one; "None" only where approval is on.
          withApprovals={sendApprovalRequired || state.data.some((w) => w.pendingApproval !== null)}
          lastThirtyDays={lastThirtyDays.state}
          onReadLastThirtyDaysAgain={lastThirtyDays.reload}
        />
      ) : null}
    </>
  );
}

function WorkflowTable({
  workflows,
  withApprovals,
  lastThirtyDays,
  onReadLastThirtyDaysAgain,
}: {
  workflows: WorkflowSummary[];
  withApprovals: boolean;
  lastThirtyDays: ProjectRead<LastThirtyDaysRead>;
  onReadLastThirtyDaysAgain: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const searchField = useRef<HTMLInputElement>(null);
  const status = params.get(STATUS_PARAM) || undefined;
  const [searchText, typeSearch, dropPendingSearch] = useSearchText();
  const words = searchWords(searchText);
  // As typed, for the sentence that none matches; undefined when there is nothing to look for.
  const search = words.length === 0 ? undefined : searchText.trim();
  const shown = workflows.filter(
    (w) => (status === undefined || w.status === status) && matches(w, words),
  );
  const figures =
    lastThirtyDays.status === "ready" ? lastThirtyDaysFigures(lastThirtyDays.data) : null;

  // What a reader acts on comes straight after the name, so it stays in view first: the status,
  // the approval, and what is live and latest; then how the workflow sent, then the rest.
  const columns = [
    "Workflow",
    "Status",
    ...(withApprovals ? ["Pending approval"] : []),
    "Live version",
    "Latest version",
    `Sent, ${LOWER_WORDS}`,
    `Delivered, ${LOWER_WORDS}`,
    workflows.some((workflow) => workflow.trigger.type === "once") ? "Trigger" : "Trigger event",
    "Updated",
  ];

  function row(workflow: WorkflowSummary): ReactNode[] {
    return [
      <span className="workflow-cell">
        <Link className="workflow-name" to={workflowPath(workflow.id)}>
          <AuthorText among="author-values">{workflow.name}</AuthorText>
        </Link>
        <AuthorId>{workflow.id}</AuthorId>
      </span>,
      <WorkflowStatus status={workflow.status} />,
      ...(withApprovals ? [<PendingCell workflow={workflow} />] : []),
      workflow.liveVersion === null ? (
        <span className="muted">None</span>
      ) : (
        <span className="numeric mono">v{workflow.liveVersion}</span>
      ),
      <span className="version-cell">
        <span className="numeric mono">v{workflow.latestVersion}</span>
        {workflow.latestVersion === workflow.liveVersion ? null : (
          <span className="muted">not live</span>
        )}
      </span>,
      ...figureCells(workflow, figures),
      <AuthorText among="author-values" mono>
        {workflow.trigger.type === "once"
          ? `Once: ${workflow.trigger.at} (${workflow.trigger.timezone})`
          : workflow.trigger.event}
      </AuthorText>,
      <span className="numeric">{formatDate(workflow.updatedAt)}</span>,
    ];
  }

  return (
    <>
      {workflows.length === 0 ? null : (
        <div className="delivery-controls">
          <SearchField inputRef={searchField} text={searchText} onType={typeSearch} />
          <StatusFilter
            value={status}
            onChange={(value) => {
              // This change writes the words itself, so a write still waiting cannot undo it.
              dropPendingSearch();
              setParams((current) => {
                const next = new URLSearchParams(current);
                if (value === "") next.delete(STATUS_PARAM);
                else next.set(STATUS_PARAM, value);
                // The search as typed, which the link may not have yet.
                if (search === undefined) next.delete(SEARCH_PARAM);
                else next.set(SEARCH_PARAM, searchText);
                return next;
              });
            }}
          />
        </div>
      )}
      <div className="stack-tight workflows-table">
        <Table
          caption="Workflows"
          stackWhenNarrow
          columns={columns}
          rows={shown.map(row)}
          rowKeys={shown.map((workflow) => workflow.id)}
          empty={
            (status === undefined && search === undefined) || workflows.length === 0 ? (
              // No action of its own: New workflow is in the header.
              <EmptyState title="No workflows yet">
                New workflow creates one as a draft: nothing sends until it is made live and, when
                approval is on, approved.
              </EmptyState>
            ) : (
              <EmptyState
                title={
                  search === undefined
                    ? "No workflows match this filter"
                    : status === undefined
                      ? "No workflows match this search"
                      : "No workflows match this search and filter"
                }
                action={
                  // The link goes with the state, so the focus goes to the search, still there.
                  <Link
                    to="/workflows"
                    onClick={() => {
                      dropPendingSearch();
                      searchField.current?.focus();
                    }}
                  >
                    Show all workflows
                  </Link>
                }
              >
                <NoneMatches status={status} search={search} listed={workflows.length} />
              </EmptyState>
            )
          }
        />
        {workflows.length === 0 ? null : (
          <ShownLine
            shown={shown.length}
            listed={workflows.length}
            filtered={status !== undefined || search !== undefined}
          />
        )}
        {/* With no row, no figure is shown, so the period they count is not said. */}
        {shown.length === 0 ? null : (
          <>
            <LastThirtyDaysLine read={lastThirtyDays} onReadAgain={onReadLastThirtyDaysAgain} />
            {lastThirtyDays.status === "ready" ? <WhatSentAndDeliveredCount /> : null}
          </>
        )}
      </div>
    </>
  );
}

/**
 * Text as the search compares it: compatibility forms folded, as a full-width "ｗｆ" to "wf", and
 * characters with nothing to see removed, in lower case.
 */
function searchForm(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, "")
    .toLowerCase();
}

/** The words of a search, or none when it has nothing to look for. */
function searchWords(text: string | null): string[] {
  return searchForm(text ?? "")
    .split(/\s+/)
    .filter((word) => word !== "");
}

/** Whether a workflow's name or ID has each of the words, whatever their case. */
function matches(workflow: WorkflowSummary, words: readonly string[]): boolean {
  const name = searchForm(workflow.name);
  const id = searchForm(workflow.id);
  return words.every((word) => name.includes(word) || id.includes(word));
}

/** A status in words, or as the link gives it when the dashboard does not know it. */
function statusWords(status: string): string {
  return Object.hasOwn(STATUS_WORDS, status)
    ? STATUS_WORDS[status as keyof typeof STATUS_WORDS]
    : status;
}

/** The workflows the search and the filter look among: "the workflows", or only the most recent. */
function listedWorkflows(listed: number): string {
  return listed === MAX_PAGE ? `the ${MAX_PAGE} most recently updated workflows` : "the workflows";
}

/**
 * Why the filters list none: "None of the workflows is Live.", "None of the workflows has “x”
 * in its name or ID.", or both: "None of the Live workflows has …"; among only the most recent
 * when the list is cut at MAX_PAGE, since neither the search nor the filter looks further.
 */
function NoneMatches({
  status,
  search,
  listed,
}: {
  status: string | undefined;
  search: string | undefined;
  listed: number;
}) {
  if (search === undefined) return `None of ${listedWorkflows(listed)} is ${statusWords(status!)}.`;
  let workflows = listedWorkflows(listed);
  if (status !== undefined) {
    workflows =
      listed === MAX_PAGE
        ? `the ${statusWords(status)} workflows among the ${MAX_PAGE} most recently updated`
        : `the ${statusWords(status)} workflows`;
  }
  return (
    <>
      {`None of ${workflows} has `}
      <bdi className="search-words">{`“${search}”`}</bdi>
      {" in its name or ID."}
    </>
  );
}

/**
 * Under the table, how many of the listed workflows the search and the filter show; with
 * neither, only that the list is cut at MAX_PAGE. A screen reader is told the same once typing
 * pauses, by a region always in the page, and told "No workflows match." when the empty state
 * says it on screen.
 */
function ShownLine({
  shown,
  listed,
  filtered,
}: {
  shown: number;
  listed: number;
  filtered: boolean;
}) {
  const of =
    listed === MAX_PAGE
      ? listedWorkflows(listed)
      : `${listed} ${listed === 1 ? "workflow" : "workflows"}`;
  let words = "";
  if (filtered) words = shown === 0 ? "No workflows match." : `Showing ${shown} of ${of}.`;
  else if (listed === MAX_PAGE) words = `Showing ${of}.`;
  const [announced, setAnnounced] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setAnnounced(filtered ? words : ""), ANNOUNCE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [filtered, words]);
  return (
    <>
      {words === "" || (filtered && shown === 0) ? null : <p className="muted">{words}</p>}
      <p className="visually-hidden" aria-live="polite">
        {announced}
      </p>
    </>
  );
}

/**
 * The search's text: the link's `search`, and what is typed, which lists the workflows at once
 * and is written to the link once typing pauses for WRITE_AFTER_MS, since a browser refuses a
 * page that rewrites its address on every key. The first write adds a history entry and later
 * ones, emptying the field included, replace it, so Back undoes the whole search at once; a link
 * it did not write, such as one opened with a search, gets an entry of its own. On any change of
 * the link it did not write, such as Back, Forward or Show all workflows, it takes the link's
 * text and drops a write not made yet; a change of the link the page makes itself drops it first,
 * since a write already dispatched would rebuild the link from the params it last rendered.
 */
function useSearchText(): [text: string, type: (text: string) => void, dropPending: () => void] {
  const [params, setParams] = useSearchParams();
  const value = params.get(SEARCH_PARAM) ?? "";
  const [text, setText] = useState(value);
  // The link's text when a pending write runs, so a write that changes nothing is not made.
  const linked = useRef(value);
  linked.current = value;
  // Whether this search has its history entry yet: later writes replace it.
  const hasEntry = useRef(false);
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  const location = useLocation();
  const navigationType = useNavigationType();
  const written = navigationType !== "POP" && isWrittenBySearch(location.state);
  useEffect(() => {
    if (written) return;
    clearTimeout(pending.current);
    setText(value);
    hasEntry.current = false;
  }, [location.key, written, value]);
  useEffect(() => () => clearTimeout(pending.current), []);

  function type(next: string) {
    setText(next);
    clearTimeout(pending.current);
    pending.current = setTimeout(() => {
      const empty = searchWords(next).length === 0;
      if ((empty ? "" : next) === linked.current) return;
      setParams(
        (current) => {
          const params = new URLSearchParams(current);
          if (empty) params.delete(SEARCH_PARAM);
          else params.set(SEARCH_PARAM, next);
          return params;
        },
        { replace: hasEntry.current, preventScrollReset: true, state: WRITTEN_BY_SEARCH },
      );
      hasEntry.current = true;
    }, WRITE_AFTER_MS);
  }
  return [text, type, () => clearTimeout(pending.current)];
}

/** The search field, labelled by what it matches. */
function SearchField({
  inputRef,
  text,
  onType,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  text: string;
  onType: (text: string) => void;
}) {
  const id = useId();
  return (
    <div className="field workflows-search">
      <label htmlFor={id}>Name or ID</label>
      <input
        ref={inputRef}
        id={id}
        type="search"
        className="input"
        value={text}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => onType(event.target.value)}
      />
    </div>
  );
}

/** The status filter: it reads the link and writes it, so a link names the list it shows. */
function StatusFilter({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>Status</label>
      <CodeSelect
        id={id}
        value={value}
        any="Any status"
        options={Object.entries(STATUS_WORDS)}
        onChange={onChange}
      />
    </div>
  );
}

/** The last 30 days as read, with each workflow's figures; a workflow with no message has none. */
interface LastThirtyDaysFigures {
  read: LastThirtyDaysRead;
  byWorkflow: ReadonlyMap<string, MetricsGroup>;
}

function lastThirtyDaysFigures(read: LastThirtyDaysRead): LastThirtyDaysFigures {
  const byWorkflow = new Map(
    read.report.groups.flatMap((group) =>
      group.workflowId === null ? [] : [[group.workflowId, group] as const],
    ),
  );
  return { read, byWorkflow };
}

/**
 * A workflow's Sent, of the messages created, and Delivered, of sent, as the Overview shows
 * them (DESIGN.md, "Figures and the chart"), each linking to its Delivery section on the same
 * days. Delivered is the delivery rate's count, of the sent messages only (issue #192).
 */
function figureCells(
  workflow: WorkflowSummary,
  figures: LastThirtyDaysFigures | null,
): [sent: ReactNode, delivered: ReactNode] {
  // Empty until the figures are read: the line under the table says why.
  if (figures === null) return [null, null];
  const { read } = figures;
  const group = figures.byWorkflow.get(workflow.id);
  if (group === undefined || group.messages === 0) {
    return [<span className="muted">None</span>, <span className="muted">None sent</span>];
  }
  const to = workflowDeliveryPath(workflow.id, lastThirtyDaysDeliveryLink(read.timeZone));
  // Each name says which figure it is, so a list of the page's links tells them apart.
  const linked = (figure: string, share: Share) => (
    <LinkedFigure to={to} what={`Delivery of ${workflow.name}, ${figure}:`}>
      <ShareValue share={share} />
    </LinkedFigure>
  );
  return [
    linked("sent", sentOfCreated(group)),
    group.sent === 0 ? (
      <span className="muted">None sent</span>
    ) : (
      linked("delivered", group.rates.delivery)
    ),
  ];
}

/**
 * Under the table, the last 30 days in words, as the Overview says them; or, while they are
 * read or when they cannot be, a polite status with its own Try again. The workflows are what
 * the page lists, so a failure here is no alert.
 */
function LastThirtyDaysLine({
  read,
  onReadAgain,
}: {
  read: ProjectRead<LastThirtyDaysRead>;
  onReadAgain: () => void;
}) {
  switch (read.status) {
    case "loading":
      return (
        <p className="muted" role="status">
          {`Loading the ${LOWER_WORDS}…`}
        </p>
      );
    case "error":
      return (
        <div className="stack-tight">
          <p className="muted" role="status">
            {`Could not read the ${LOWER_WORDS}. ${figuresRefusal(read.code, "This browser's time zone may be one the server does not know.")}`}
          </p>
          <div>
            <Button onClick={onReadAgain}>Try again</Button>
          </div>
        </div>
      );
    case "no-project":
      return null;
    case "ready":
      return (
        <p className="muted">
          {`${LAST_THIRTY_DAYS_WORDS}: ${cohortLine(read.data.period, "day", read.data.timeZone)}`}
        </p>
      );
  }
}

function PendingCell({ workflow }: { workflow: WorkflowSummary }) {
  const pending = workflow.pendingApproval;
  if (pending === null) return <span className="muted">None</span>;
  return (
    <span className="pending-cell">
      <PendingApprovalTag workflowId={workflow.id} approval={pending} />
    </span>
  );
}
