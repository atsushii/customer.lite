// SPDX-License-Identifier: AGPL-3.0-only
import { useId } from "react";
import { useSearchParams } from "react-router";
import { LoadMore, usePagedList } from "../../project/paged-list";
import type { Page, Run, RunsQuery, Workflow } from "../../project/project-client";
import { useProjectClient, useProjectRead, type ProjectAnswer } from "../../project/project-read";
import { Refresh } from "../../project/Refresh";
import { readRefusal } from "../../project/refusals";
import { browserTimeZone, dayIn, formatPeriod, readDeliveryLink } from "../../metrics/period";
import { Button } from "../../ui/Button";
import { CodeSelect } from "../../ui/CodeSelect";
import { Section } from "../../ui/layout";
import { EmptyState, ErrorState, LoadingState } from "../../ui/states";
import { RunTable } from "../runs/RunTable";
import {
  clearWaitingScope,
  matchingWaitingRuns,
  readWaitingScope,
  type WaitingScope,
} from "./waiting-scope";
import { RUNS_ID } from "./paths";

/**
 * The search parameter of the Runs section's status filter: a status as the API names it, or
 * `all` for every status. Without it the section lists who is in the workflow now, its waiting
 * runs.
 */
export const RUN_STATUS_PARAM = "runStatus";

/** The link's value for every status. */
const ALL = "all";

/** The filter's choices besides its default, "In the workflow now" (waiting). */
const CHOICES = [
  ["completed", "Completed"],
  ["exited", "Exited"],
  ["failed", "Failed"],
  [ALL, "Any status"],
] as const;

/** A choice of the filter: an ended status, or every status. */
type Choice = (typeof CHOICES)[number][0];

/** The choice the link names: undefined for the default, also when it names `waiting`. */
function linkedValue(params: URLSearchParams): string | undefined {
  const value = params.get(RUN_STATUS_PARAM) || undefined;
  return value === "waiting" ? undefined : value;
}

function isChoice(value: string): value is Choice {
  return CHOICES.some(([code]) => code === value);
}

/** What `runs.list` is asked for a choice: every status for `all`, the waiting runs for none. */
function queryOf(workflowId: string, choice: Choice | undefined): RunsQuery {
  if (choice === ALL) return { workflowId };
  return { workflowId, status: choice ?? "waiting" };
}

/** An ended status in words, mid-sentence, as in "No runs are completed". */
function endedWords(choice: Exclude<Choice, typeof ALL>): string {
  return CHOICES.find(([code]) => code === choice)![1].toLowerCase();
}

/**
 * The workflow's runs (ADR 0061): by default who is in it now, the waiting runs, quarantined
 * ones included, and with the Status filter those that completed, exited or failed, or all. It
 * reads them on its own, so the rest of the page never waits for it, with Refresh and the time of
 * the answer, 50 a page with Load more. A status the list does not take is said so, with no read.
 */
export function WorkflowRunList({ workflow }: { workflow: Workflow }) {
  const [params, setParams] = useSearchParams();
  const selectId = useId();
  const value = linkedValue(params);
  const scope = readWaitingScope(params);
  const zone = readDeliveryLink(params, browserTimeZone()).link.timeZone;

  function choose(next: string | undefined) {
    const search = new URLSearchParams(params);
    clearWaitingScope(search);
    if (next === undefined) search.delete(RUN_STATUS_PARAM);
    else search.set(RUN_STATUS_PARAM, next);
    // A new entry in the history, as the Messages filters write theirs, keeping the page's tab.
    // The fragment is dropped, as a tab's link drops it: an earlier link's #runs would scroll to
    // the section and move the focus off the select.
    setParams(search, { preventScrollReset: true });
  }

  return (
    <Section title="Runs" id={RUNS_ID}>
      <StatusFilter id={selectId} value={value} onChange={(next) => choose(next || undefined)} />
      {scope && scope !== "invalid" ? (
        <div className="run-step-filter">
          <span>
            Waiting at {scope.step} on v{scope.version}
          </span>{" "}
          <span>
            {" "}
            · Runs started {formatPeriod(dayIn(scope.from, zone), dayIn(scope.to - 1, zone))} (
            {zone}).
          </span>
          <Button size="small" onClick={() => choose(undefined)}>
            Clear step filter
          </Button>
        </div>
      ) : null}
      {scope !== "invalid" &&
      (scope === null || value === undefined) &&
      (value === undefined || isChoice(value)) ? (
        <RunRead
          // A new filter reads afresh, so the runs of the one before never show under this one.
          key={JSON.stringify([value, scope])}
          workflow={workflow}
          scope={scope}
          choice={value}
          onShowAll={() => {
            choose(ALL);
            document.getElementById(selectId)?.focus();
          }}
        />
      ) : scope !== null ? (
        <EmptyState title="This step filter is unavailable">
          <p>Choose a workflow step and its waiting runs again.</p>
          <Button size="small" onClick={() => choose(undefined)}>
            Remove step filter
          </Button>
        </EmptyState>
      ) : (
        <RefusedFilter />
      )}
    </Section>
  );
}

function RunRead({
  workflow,
  scope,
  choice,
  onShowAll,
}: {
  workflow: Workflow;
  scope: WaitingScope | null;
  choice: Choice | undefined;
  onShowAll: () => void;
}) {
  const query = queryOf(workflow.id, choice);
  const { state, reload, refresh } = useProjectRead(
    JSON.stringify(["workflow-runs", workflow.id, choice, scope]),
    async (client, projectId) =>
      matchingWaitingRuns(await client.listRuns(projectId, query), scope),
  );
  if (state.status === "loading") return <LoadingState label="Loading the runs" />;
  if (state.status === "error") {
    if (state.code === "validation_error") return <RefusedFilter />;
    return (
      <ErrorState title="Could not load the runs" onRetry={reload}>
        {readRefusal(state.code)}
      </ErrorState>
    );
  }
  if (state.status !== "ready") return null;
  return (
    <RunList
      // A new answer, such as after Refresh, starts the list afresh.
      key={state.projectId}
      answer={state}
      scope={scope}
      onRefresh={refresh}
      workflow={workflow}
      query={query}
      choice={choice}
      onShowAll={onShowAll}
    />
  );
}

/** A filter the list does not take, from an old or edited link: no read, and no Try again. */
function RefusedFilter() {
  return (
    <EmptyState title="The list does not take these filters">
      Choose another status under Status above.
    </EmptyState>
  );
}

function RunList({
  answer,
  scope,
  onRefresh,
  workflow,
  query,
  choice,
  onShowAll,
}: {
  answer: ProjectAnswer<Page<Run>>;
  onRefresh: () => void;
  workflow: Workflow;
  query: RunsQuery;
  scope: WaitingScope | null;
  choice: Choice | undefined;
  onShowAll: () => void;
}) {
  const client = useProjectClient();
  const list = usePagedList(answer.data, async (cursor) =>
    matchingWaitingRuns(await client.listRuns(answer.projectId, { ...query, cursor }), scope),
  );
  return (
    <div className="stack-tight">
      <Refresh answer={answer} onRefresh={onRefresh} what="runs" label="Refresh runs" />
      <RunTable
        caption={`Runs of ${workflow.name}`}
        runs={list.items}
        firstColumn="customer"
        empty={
          scope ? (
            <EmptyState
              title={
                list.hasMore
                  ? "No matching waiting runs on this page"
                  : "No runs waiting at this step in the selected period"
              }
            >
              {list.hasMore ? "Load more to check older runs." : null}
            </EmptyState>
          ) : (
            <NoRuns workflow={workflow} choice={choice} more={list.hasMore} onShowAll={onShowAll} />
          )
        }
      />
      <LoadMore list={list} noun={["run", "runs"]} afterEmptyPage={afterEmptyPage} />
    </div>
  );
}

/**
 * What a click of Load more that added no rows did, as on Messages. With rows on screen it says
 * none of those read matched; with none, the empty state already says so, and the line says only
 * what was read.
 */
function afterEmptyPage({ shown, hasMore }: { shown: number; hasMore: boolean }): string {
  if (shown === 0) return hasMore ? "Read the next older runs." : "Read to the oldest run.";
  return hasMore
    ? "None of the next runs read matched. Load more reads older ones."
    : "None of the next runs read matched, and there are no older ones.";
}

/**
 * Why the list shows no run. A page read outside the list's order can hold none while older runs
 * may match: Load more reads them. Otherwise, with a filter, Show all runs; with none, how a run
 * starts, and no action, since sending the trigger event could start a send.
 */
function NoRuns({
  workflow,
  choice,
  more,
  onShowAll,
}: {
  workflow: Workflow;
  choice: Choice | undefined;
  more: boolean;
  onShowAll: () => void;
}) {
  // Only an ended status reads outside the list's order: the waiting runs are an order of their
  // own, and all of the workflow's runs another (ADR 0061).
  if (more && choice !== undefined && choice !== ALL) {
    return (
      <EmptyState title={`None of the runs read so far are ${endedWords(choice)}`}>
        Older runs may be. Load more reads them.
      </EmptyState>
    );
  }
  if (choice !== ALL) {
    const action = (
      <Button size="small" onClick={onShowAll}>
        Show all runs
      </Button>
    );
    return choice === undefined ? (
      <EmptyState title="No one is in the workflow now" action={action}>
        A customer is in the workflow while their run waits at a delay.
      </EmptyState>
    ) : (
      <EmptyState title={`No runs are ${endedWords(choice)}`} action={action} />
    );
  }
  const live = workflow.status === "active" ? workflow.liveVersion : null;
  return (
    <EmptyState title="No runs yet">
      {live === null
        ? "No version is live, so no run starts."
        : `A run starts each time the trigger event of the live version, v${live}, arrives for a customer.`}
    </EmptyState>
  );
}

/** The Status filter: it reads the link and writes it, so a link names the list it shows. */
function StatusFilter({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string | undefined;
  onChange: (value: string) => void;
}) {
  return (
    <div className="delivery-controls">
      <div className="field">
        <label htmlFor={id}>Status</label>
        {/* CodeSelect's "no filter" option is this list's default: the waiting runs. */}
        <CodeSelect
          id={id}
          value={value}
          any="In the workflow now"
          options={CHOICES}
          onChange={onChange}
        />
      </div>
    </div>
  );
}
