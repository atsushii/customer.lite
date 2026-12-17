// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useRef, useState, type Ref } from "react";
import { useLocation, useNavigate, useParams, useSearchParams, type To } from "react-router";
import {
  MAX_PAGE,
  type ProjectClient,
  type Workflow,
  type WorkflowVersionSummary,
} from "../../project/project-client";
import { useProjectClient, useProjectRead } from "../../project/project-read";
import { Button } from "../../ui/Button";
import { formatDate } from "../../ui/format";
import { PageHeader, Section, SummaryItem } from "../../ui/layout";
import { Table } from "../../ui/Table";
import { EmptyState, ErrorState, LoadingState } from "../../ui/states";
import { TabPanel, Tabs, type TabLink } from "../../ui/Tabs";
import { SAME_ENTRY, useScrollToSection } from "../../ui/use-scroll-to-section";
import {
  ActivationRows,
  AuthorId,
  AuthorText,
  InShort,
  InShortRows,
  WorkflowViews,
  type StepRequest,
} from "../../workflows";
import { asEventTrigger } from "../../workflows/definition";
import { EmailPreviewContext } from "../../workflows/nodes/contract";
import { useEmailPreviewSource } from "./email-preview-source";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import { workspacesErrorCode, type WorkspacesErrorCode } from "../../workspaces/workspaces-client";
import { usePeriodView } from "../../metrics/period-link";
import { readRefusal } from "../../project/refusals";
import { GoLivePanel } from "./GoLivePanel";
import { LastThirtyDaysFigures } from "./LastThirtyDaysFigures";
import {
  readVersionLink,
  readWorkflowTab,
  STEPS_ID,
  TAB_PARAM,
  VERSIONS_ID,
  withoutVersionLink,
  withTab,
  withVersionLink,
  WORKFLOW_TABS,
  PENDING_APPROVAL_ID,
  TAB_OF_SECTION,
  type WorkflowTab,
} from "./paths";
import { PendingApprovalLink } from "./PendingApprovalTag";
import { VersionMarks, versionMarks } from "./VersionMarks";
import { InlineWorkflowEditor } from "./WorkflowEditor";
import { WorkflowNotFound } from "./WorkflowNotFound";
import { WorkflowDelivery } from "./WorkflowDelivery";
import { stepCounts, StepCountsLine, WorkflowRunsRead, type Runs } from "./WorkflowRuns";
import { WorkflowRunList } from "./WorkflowRunList";
import { WorkflowSettings } from "./WorkflowSettings";
import { ScheduleStatus } from "./ScheduleStatus";
import { WorkflowStatus } from "./WorkflowStatus";

/** The words of each tab, in their order (paths.ts, WORKFLOW_TABS). */
const TAB_LABELS: Readonly<Record<WorkflowTab, string>> = {
  overview: "Overview",
  steps: "Workflow",
  metrics: "Metrics",
  runs: "Runs",
  versions: "Versions",
  settings: "Settings",
};

/** The sections a link can name, each on its tab, which the page scrolls to. */
const SECTION_IDS = Object.keys(TAB_OF_SECTION);

/** The prefix of the IDs of the page's tabs and their panels. */
const TABS_ID = "workflow";

interface WorkflowRead {
  workflow: Workflow;
  versions: WorkflowVersionSummary[];
}

function readWorkflow(workflowId: string) {
  return async (client: ProjectClient, projectId: string): Promise<WorkflowRead> => {
    const [workflow, versions] = await Promise.all([
      client.getWorkflow(projectId, workflowId),
      client.listWorkflowVersions(projectId, workflowId),
    ]);
    return { workflow, versions };
  };
}

/**
 * A workflow's versions, what new runs start on, its go-live panel, the flow of one version, its
 * delivery, its runs, and its settings that are not versioned.
 */
export function WorkflowDetail() {
  const { workflowId = "" } = useParams();
  const { state, reload, refresh } = useProjectRead(
    `workflow:${workflowId}`,
    readWorkflow(workflowId),
  );

  if (state.status === "ready") {
    // Keyed, so nothing a shown workflow kept, such as its versions read, outlives it.
    return (
      <WorkflowView
        key={`${state.projectId}/${state.data.workflow.id}`}
        projectId={state.projectId}
        onChanged={reload}
        onSaved={refresh}
        {...state.data}
      />
    );
  }
  if (state.status === "no-project" || (state.status === "error" && state.code === "not_found")) {
    return <WorkflowNotFound workflowId={workflowId} noProject={state.status === "no-project"} />;
  }
  return (
    <>
      {/* The ID is the address bar's, not yet a workflow's: tinted, as in "Workflow not found". */}
      <PageHeader title="Workflow" description={<AuthorText mono>{workflowId}</AuthorText>} />
      {state.status === "loading" ? <LoadingState label="Loading the workflow" /> : null}
      {state.status === "error" ? (
        <ErrorState title="Could not load the workflow" onRetry={reload}>
          {readRefusal(state.code)}
        </ErrorState>
      ) : null}
    </>
  );
}

/** A version of the workflow on screen, and the step a link asked to open on it, if any. */
type VersionView = { version: number; step?: StepRequest | undefined; readOnly?: boolean };

/**
 * The version and step the address names (`?version&step`), such as a message's link or one
 * of In short's, or null when it names none the workflow has. It is read at each navigation,
 * so a link followed on the page itself opens its step too: its step is a request keyed by the
 * navigation, so each opens it again.
 */
function useVersionLink(latest: number): VersionView | null {
  const [params] = useSearchParams();
  const { key } = useLocation();
  function read(): VersionView | null {
    const link = readVersionLink(params, latest);
    if (link === null) return null;
    return {
      version: link.version,
      readOnly: true,
      step: link.trigger
        ? { trigger: true, key }
        : link.step === undefined
          ? undefined
          : { id: link.step, key },
    };
  }
  // Read once a navigation, so the same navigation gives the same link.
  const [last, setLast] = useState(() => ({ key, link: read() }));
  if (last.key === key) return last.link;
  const next = { key, link: read() };
  setLast(next);
  return next.link;
}

/**
 * Makes the address forget the version and step it names, keeping the rest of the link and its
 * fragment, so a reload, Try again or Back from the editor shows the page as usual. It names the
 * tab the link opened, too, when only its version or, when the page opened, its fragment did,
 * such as an earlier link to `#delivery`: so a change of period, which drops the fragment, keeps
 * the tab.
 */
function useTidyAddress(latest: number): number | null {
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [opened] = useState(location.key);
  useEffect(() => {
    const tab = readWorkflowTab(params, location.hash);
    const named = params.has("version") || params.has("step");
    const untabbed = location.key === opened && !params.has(TAB_PARAM) && tab !== "overview";
    if (!named && !untabbed) return;
    const search = withTab(withoutVersionLink(params), tab).toString();
    const rawVersion = params.get("version") ?? "";
    const requested = Number(rawVersion);
    const unavailableVersion =
      /^\d+$/.test(rawVersion) &&
      Number.isSafeInteger(requested) &&
      (requested < 1 || requested > latest)
        ? requested
        : null;
    void navigate(
      {
        pathname: location.pathname,
        search: search === "" ? "" : `?${search}`,
        hash: location.hash,
      },
      {
        replace: true,
        preventScrollReset: true,
        state: unavailableVersion === null ? SAME_ENTRY : { ...SAME_ENTRY, unavailableVersion },
      },
    );
  }, [navigate, location, params, opened, latest]);
  const unavailable = (location.state as { unavailableVersion?: unknown } | null)
    ?.unavailableVersion;
  return typeof unavailable === "number" ? unavailable : null;
}

/** The page's tabs, each a link that keeps the page's period and drops its fragment. */
function useWorkflowTabs(): { tab: WorkflowTab; tabs: TabLink<WorkflowTab>[] } {
  const [params] = useSearchParams();
  const { hash } = useLocation();
  const tab = readWorkflowTab(params, hash);
  const tabs = WORKFLOW_TABS.map((id) => {
    const search = withTab(withoutVersionLink(params), id).toString();
    return { id, label: TAB_LABELS[id], to: { search: search === "" ? "" : `?${search}` } };
  });
  return { tab, tabs };
}

function WorkflowView({
  projectId,
  workflow,
  versions,
  onChanged,
  onSaved,
}: { projectId: string; onChanged: () => void; onSaved: () => void } & WorkflowRead) {
  // The version shown, and the step a link asked to open on it: a link's when the page opens,
  // or the latest version, and each link's that is followed after. A link that names no version
  // the workflow has keeps the version shown once the page is open. None once another version is shown,
  // since the flow is keyed by the version.
  const linked = useVersionLink(workflow.latestVersion);
  const [view, setView] = useState<VersionView>(linked ?? { version: workflow.latestVersion });
  const [linkSeen, setLinkSeen] = useState(linked);
  if (linked !== linkSeen) {
    setLinkSeen(linked);
    if (linked !== null) setView(linked);
  }
  const unavailableVersion = useTidyAddress(workflow.latestVersion);
  const { version: shown, step: openStep } = view;
  // A reload that finds a newer version, such as after "Show vN", shows that version.
  const [latestSeen, setLatestSeen] = useState(workflow.latestVersion);
  if (latestSeen !== workflow.latestVersion) {
    setLatestSeen(workflow.latestVersion);
    setView({ version: workflow.latestVersion });
  }
  const { tab, tabs } = useWorkflowTabs();
  const editing = shown === workflow.latestVersion && !view.readOnly;
  const [editorVisited, setEditorVisited] = useState(false);
  const [leaveNotice, setLeaveNotice] = useState<HTMLDivElement | null>(null);
  if (tab === "steps" && editing && !editorVisited) setEditorVisited(true);
  // The tabs selected so far, whose panels stay rendered (TabPanel).
  const [visited, setVisited] = useState<ReadonlySet<WorkflowTab>>(() => new Set([tab]));
  if (!visited.has(tab)) setVisited(new Set([...visited, tab]));
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const latest = versions.find((version) => version.version === workflow.latestVersion);
  // The version on screen, which Steps shows in full and Overview in short.
  const definition = useVersionDefinition(projectId, workflow, shown);
  // The step counts and the Delivery section count the same period, the one the link names.
  const periodView = usePeriodView();

  // Links name the page's sections: the list's the pending approval, and the Overview's and the
  // summary's figures' Delivery; earlier links name the others. Each opens its tab, and renders
  // only once the workflow is read, so the browser cannot scroll to it by itself. A change of
  // the Delivery period drops the fragment, so it does not scroll.
  useScrollToSection(SECTION_IDS);

  // The flow's heading, focused once Steps shows the version asked for: at the next render on
  // Steps, which may be after the tab's panel is first rendered.
  const definitionHeading = useRef<HTMLHeadingElement | null>(null);
  // In short's heading on Overview, focused when its note shows another version, as Steps
  // focuses the flow's: the note and its button may go with the version.
  const inShortHeading = useRef<HTMLHeadingElement | null>(null);
  const focusOnSteps = useRef(false);
  useEffect(() => {
    if (!focusOnSteps.current || tab !== "steps" || definitionHeading.current === null) return;
    focusOnSteps.current = false;
    definitionHeading.current.focus();
  });

  /** Opens Steps, with a history entry from another tab, and the focus on the flow's heading. */
  function openSteps() {
    focusOnSteps.current = true;
    if (tab !== "steps") void navigate({ search: `?${withTab(params, "steps").toString()}` });
  }

  /** Shows `version` on Steps (Show on Versions and in a version's note). */
  function show(version: number) {
    setView({ version, readOnly: true });
    openSteps();
  }

  /** Shows the version saved since the page loaded, which a reload makes the latest (above). */
  function showLatest() {
    onChanged();
    openSteps();
  }

  return (
    <>
      <PageHeader
        title={tab === "overview" ? workflow.name : `${TAB_LABELS[tab]} · ${workflow.name}`}
        heading={<AuthorText>{workflow.name}</AuthorText>}
        description={<AuthorId>{workflow.id}</AuthorId>}
      />
      {workflow.schedule && (
        <ScheduleStatus
          key={workflow.schedule.version}
          schedule={workflow.schedule}
          workflow={workflow}
          projectId={projectId}
          onRefresh={onSaved}
        />
      )}
      {unavailableVersion === null ? null : (
        <p
          role="status"
          className="version-note"
        >{`The linked version v${unavailableVersion} is unavailable. Showing v${shown}.`}</p>
      )}
      {tab === "steps" && editing ? null : (
        <Summary workflow={workflow} latest={latest} onOverview={tab === "overview"} />
      )}
      <div className="workflow-leave-notice" ref={setLeaveNotice} />
      <Tabs label="Workflow" prefix={TABS_ID} tabs={tabs} selected={tab} />
      {visited.has("overview") ? (
        <TabPanel prefix={TABS_ID} id="overview" selected={tab === "overview"}>
          <GoLivePanel
            projectId={projectId}
            workflow={workflow}
            latestSendsEmail={latest?.sendsEmail ?? false}
            onChanged={onChanged}
            onShowLatest={showLatest}
            reviewVersion={(version, containsSends) => (
              <ActivationSummary
                projectId={projectId}
                workflow={workflow}
                version={version}
                containsSends={containsSends}
              />
            )}
          />
          <ul className="summary-list" aria-label="At a glance">
            <LastThirtyDaysFigures workflowId={workflow.id} />
          </ul>
          <OverviewInShort
            workflow={workflow}
            shown={shown}
            definition={definition}
            onShow={(version) => {
              setView({ version });
              inShortHeading.current?.focus();
            }}
            headingRef={inShortHeading}
            stepLink={(stepId) => ({
              search: `?${withVersionLink(withTab(params, "steps"), shown, stepId).toString()}`,
            })}
          />
        </TabPanel>
      ) : null}
      {visited.has("steps") || visited.has("metrics") ? (
        <WorkflowRunsRead
          workflowId={workflow.id}
          period={periodView.period}
          timeZone={periodView.link.timeZone}
        >
          {(runs) => (
            <>
              {visited.has("steps") ? (
                <TabPanel prefix={TABS_ID} id="steps" selected={tab === "steps"}>
                  {editorVisited ? (
                    <div className="workflow-draft" hidden={!editing}>
                      <section id={editing ? STEPS_ID : undefined} className="section">
                        <div className="workflow-version-heading">
                          <h2 tabIndex={-1} ref={editing ? definitionHeading : undefined}>
                            {versionHeading(workflow, workflow.latestVersion)}
                          </h2>
                          <Button size="small" onClick={() => show(workflow.latestVersion)}>
                            View saved version
                          </Button>
                        </div>
                        <InlineWorkflowEditor
                          workflowId={workflow.id}
                          latest={workflow.latestVersion}
                          onSaved={onSaved}
                          leaveNotice={leaveNotice}
                        />
                      </section>
                    </div>
                  ) : null}
                  {editing ? null : (
                    <DefinitionSection
                      projectId={projectId}
                      workflow={workflow}
                      shown={shown}
                      definition={definition}
                      onShow={show}
                      headingRef={(element) => {
                        definitionHeading.current = element;
                      }}
                      runs={runs}
                      openStep={openStep}
                      onEditLatest={() => {
                        setView({ version: workflow.latestVersion });
                        openSteps();
                      }}
                    />
                  )}
                </TabPanel>
              ) : null}
              {visited.has("metrics") ? (
                <TabPanel prefix={TABS_ID} id="metrics" selected={tab === "metrics"}>
                  <WorkflowDelivery workflow={workflow} view={periodView} runs={runs} />
                </TabPanel>
              ) : null}
            </>
          )}
        </WorkflowRunsRead>
      ) : null}
      {visited.has("runs") ? (
        <TabPanel prefix={TABS_ID} id="runs" selected={tab === "runs"}>
          <WorkflowRunList workflow={workflow} />
        </TabPanel>
      ) : null}
      {visited.has("versions") ? (
        <TabPanel prefix={TABS_ID} id="versions" selected={tab === "versions"}>
          <Section title="Version history" id={VERSIONS_ID}>
            <Table
              caption={`Versions of ${workflow.name}`}
              stackWhenNarrow
              columns={["Version", "Saved", "Sends email", "State", "Shown on Workflow"]}
              rowKeys={versions.map((v) => String(v.version))}
              currentRow={String(shown)}
              rows={versions.map((v) => [
                <span className="numeric mono">v{v.version}</span>,
                <span className="numeric">{formatDate(v.createdAt)}</span>,
                v.sendsEmail ? "Yes" : "No",
                <VersionMarks workflow={workflow} version={v.version} />,
                v.version === shown ? (
                  <span className="muted">Shown</span>
                ) : (
                  <Button
                    size="small"
                    aria-label={`Show version ${v.version} on Workflow`}
                    onClick={() => show(v.version)}
                  >
                    Show
                  </Button>
                ),
              ])}
              empty={<EmptyState title="No versions to show" />}
            />
            {versions.length === MAX_PAGE ? (
              <p className="muted">{`Showing the ${MAX_PAGE} newest versions.`}</p>
            ) : null}
          </Section>
        </TabPanel>
      ) : null}
      {visited.has("settings") ? (
        <TabPanel prefix={TABS_ID} id="settings" selected={tab === "settings"}>
          <WorkflowSettings projectId={projectId} workflow={workflow} />
        </TabPanel>
      ) : null}
    </>
  );
}

function Summary({
  workflow,
  latest,
  onOverview,
}: {
  workflow: Workflow;
  /** The latest version as the history lists it; the newest page always has it. */
  latest: WorkflowVersionSummary | undefined;
  /** Whether Overview, the approval's tab, is the one shown. */
  onOverview: boolean;
}) {
  // The API reports only the latest version's pending approval.
  const { pendingApproval } = workflow;
  const [params] = useSearchParams();
  // The approval on Overview, keeping the period as a tab does.
  const search = withTab(withoutVersionLink(params), "overview").toString();
  return (
    <ul className="summary-list" aria-label="Summary">
      <SummaryItem label="Status">
        <WorkflowStatus status={workflow.status} />
      </SummaryItem>
      <SummaryItem label="Live version">
        {workflow.liveVersion === null ? (
          <span className="muted">Not activated</span>
        ) : (
          <span>
            <span className="mono numeric">v{workflow.liveVersion}</span> · Live
          </span>
        )}
      </SummaryItem>
      <SummaryItem label="Latest version">
        <span>
          <span className="mono numeric">v{workflow.latestVersion}</span> · Latest
        </span>
        <LatestNotes workflow={workflow} latest={latest} />
        {/* On every tab, so a pending approval is never behind one: it links to the approval. */}
        {pendingApproval === null ? null : (
          <PendingApprovalLink
            workflowId={workflow.id}
            approval={pendingApproval}
            to={{ search: search === "" ? "" : `?${search}`, hash: PENDING_APPROVAL_ID }}
            replace={onOverview}
          />
        )}
      </SummaryItem>
    </ul>
  );
}

/** Beside the latest version: that it is not the live one, and whether it sends email. */
function LatestNotes({
  workflow,
  latest,
}: {
  workflow: Workflow;
  latest: WorkflowVersionSummary | undefined;
}) {
  const notes = [
    ...(workflow.latestVersion === workflow.liveVersion ? [] : ["not live"]),
    ...(latest === undefined ? [] : [latest.sendsEmail ? "sends email" : "sends no email"]),
  ];
  return notes.length === 0 ? null : <span className="muted">{notes.join(" · ")}</span>;
}

function versionHeading(workflow: Workflow, version: number): string {
  const marks = versionMarks(workflow, version);
  return marks.length === 0
    ? `Version ${version}`
    : `Version ${version} (${marks.join(" and ").toLowerCase()})`;
}

function DefinitionSection({
  projectId,
  workflow,
  shown,
  definition,
  onShow,
  headingRef,
  runs,
  openStep,
  onEditLatest,
}: {
  projectId: string;
  workflow: Workflow;
  shown: number;
  /** The definition of the version on screen, as read. */
  definition: ShownDefinition;
  onShow: (version: number) => void;
  headingRef: (element: HTMLHeadingElement | null) => void;
  /** The runs started in the period Metrics shows, whose counts sit beside the steps. */
  runs: Runs;
  /** The step of the version on screen whose panel a link asked to open. */
  openStep: StepRequest | undefined;
  onEditLatest: () => void;
}) {
  const headingId = useId();
  const live = workflow.liveVersion;
  // The live version the one on screen is compared with, read beside it.
  // An earlier version than the live one is history: nothing in it is marked against live.
  const compared = live === null || shown <= live ? null : live;
  const liveRead = useVersionDefinition(projectId, workflow, compared);
  const heading = useRef<HTMLElement | null>(null);
  const [params] = useSearchParams();
  const stepAside = stepCounts(runs, shown, params);
  const emailPreview = useEmailPreviewSource(
    projectId,
    definition.status === "ready"
      ? asEventTrigger(definition.definition.trigger)?.event || null
      : null,
    shown,
  );
  return (
    <section className="section" id={STEPS_ID} aria-labelledby={headingId}>
      <div className="workflow-version-heading">
        <h2
          id={headingId}
          tabIndex={-1}
          ref={(element) => {
            heading.current = element;
            headingRef(element);
          }}
        >
          {versionHeading(workflow, shown)}
        </h2>
        <Button size="small" onClick={onEditLatest}>
          Edit latest draft
        </Button>
      </div>
      <VersionNote workflow={workflow} shown={shown} onShow={onShow} />
      {
        // Always there, so a screen reader is told when its words change.
        <div role="status" className="compare-status">
          {definition.status === "ready" && liveRead?.status === "loading" ? (
            <p className="version-note">{`Comparing with live v${compared}…`}</p>
          ) : null}
          {definition.status === "ready" && liveRead?.status === "error" ? (
            <div className="version-note">
              <p>{`Could not read the live version, v${compared}, so changes from it are not marked.`}</p>
              <Button
                size="small"
                onClick={() => {
                  // The button goes once the read starts: focus stays in the section.
                  heading.current?.focus();
                  liveRead.retry();
                }}
              >
                Try again
              </Button>
            </div>
          ) : null}
        </div>
      }
      <ShownVersionState shown={shown} definition={definition} />
      {definition.status === "ready" ? <StepCountsLine runs={runs} version={shown} /> : null}
      {definition.status === "ready" ? (
        <EmailPreviewContext value={emailPreview}>
          <WorkflowViews
            // Another version starts with no step selected: its steps may not be the same ones.
            key={shown}
            definition={definition.definition}
            label={`Steps of version ${shown}`}
            stepAside={stepAside}
            openStep={openStep}
            compare={
              compared !== null && liveRead?.status === "ready"
                ? { version: shown, live: { version: compared, definition: liveRead.definition } }
                : undefined
            }
          />
        </EmailPreviewContext>
      ) : null}
    </section>
  );
}

function ActivationSummary({
  projectId,
  workflow,
  version,
  containsSends,
}: {
  projectId: string;
  workflow: Workflow;
  version: number;
  containsSends: boolean;
}) {
  const [params] = useSearchParams();
  const Heading = containsSends ? "h4" : "h3";
  const definition = useVersionDefinition(projectId, workflow, version);
  return (
    <section className="stack-tight" aria-label={`Audience and timing for v${version}`}>
      <Heading>Audience and timing</Heading>
      {definition.status === "ready" ? (
        <ActivationRows
          definition={definition.definition}
          openStepsInNewTab={version > workflow.latestVersion}
          stepLink={(stepId) => ({
            search: `?${withVersionLink(withTab(params, "steps"), version, stepId).toString()}`,
          })}
        />
      ) : (
        <ShownVersionState shown={version} definition={definition} />
      )}
    </section>
  );
}

/** The version on screen while it is read, or why it could not be; nothing once it is read. */
function ShownVersionState({ shown, definition }: { shown: number; definition: ShownDefinition }) {
  if (definition.status === "loading") return <LoadingState label={`Loading version ${shown}`} />;
  if (definition.status === "error") {
    return (
      <ErrorState title={`Could not load version ${shown}`} onRetry={definition.retry}>
        {readRefusal(definition.code)}
      </ErrorState>
    );
  }
  return null;
}

/**
 * The version on screen in short, on Overview (DESIGN.md, "Workflows and Workflow", In short),
 * with the note Steps has on what it is to the live one. It is read with the flow on Steps, so its
 * rows wait and fail with it, under the heading and the note.
 */
function OverviewInShort({
  workflow,
  shown,
  definition,
  onShow,
  headingRef,
  stepLink,
}: {
  workflow: Workflow;
  shown: number;
  definition: ShownDefinition;
  /** Shows another version, staying on Overview. */
  onShow: (version: number) => void;
  headingRef: Ref<HTMLHeadingElement>;
  stepLink: (stepId: string) => To;
}) {
  return (
    <InShort
      version={versionHeading(workflow, shown)}
      headingRef={headingRef}
      note={<VersionNote workflow={workflow} shown={shown} onShow={onShow} />}
    >
      {definition.status === "ready" ? (
        <InShortRows definition={definition.definition} stepLink={stepLink} />
      ) : (
        <ShownVersionState shown={shown} definition={definition} />
      )}
    </InShort>
  );
}

/** Which version is on screen next to the live one, and a way to the one a reader most likely wants. */
function VersionNote({
  workflow,
  shown,
  onShow,
}: {
  workflow: Workflow;
  shown: number;
  onShow: (version: number) => void;
}) {
  const { liveVersion: live, latestVersion: latest } = workflow;
  const stopped = workflow.status === "stopped";
  if (live === shown && live === latest) {
    return stopped ? (
      <div className="version-note">
        <p>This is the live version, but the workflow is stopped: no run starts.</p>
      </div>
    ) : null;
  }
  // A stopped workflow keeps its live version, but starts no runs on it.
  const runs = stopped ? "the workflow is stopped" : `new runs start on v${live}`;
  let message: string;
  let target: { version: number; label: string } | null = null;
  if (live === null) {
    message = "No version is live: the workflow has not been activated, so nothing runs or sends.";
    if (shown !== latest)
      target = { version: latest, label: `Show the latest version (v${latest})` };
  } else if (shown === latest) {
    message = `This is the latest version. It is not live: ${runs}.`;
    target = { version: live, label: `Show the live version (v${live})` };
  } else if (shown === live) {
    message = stopped
      ? `This is the live version, but the workflow is stopped. v${latest}, saved since, is not live.`
      : `This is the live version: new runs start on it. v${latest}, saved since, is not live.`;
    target = { version: latest, label: `Show the latest version (v${latest})` };
  } else {
    message = `This is v${shown}, an earlier version. It is not live: ${runs}.`;
    target = { version: latest, label: `Show the latest version (v${latest})` };
  }
  return (
    <div className="version-note">
      <p>{message}</p>
      {target === null ? null : (
        <Button size="small" onClick={() => onShow(target.version)}>
          {target.label}
        </Button>
      )}
    </div>
  );
}

type ShownDefinition =
  | { status: "loading" }
  | { status: "error"; code: WorkspacesErrorCode | null; retry: () => void }
  | { status: "ready"; definition: Workflow["definition"] };

/**
 * The definition of `version`, or nothing for null: the latest one comes with the workflow; any
 * other is read when this hook is first asked for it, and kept while the page is open, as a
 * version never changes. Its two uses, the page's for the version on screen and Steps' for the
 * live one it is compared with, keep their own: going between them may read a version once more.
 */
function useVersionDefinition(
  projectId: string,
  workflow: Workflow,
  version: number,
): ShownDefinition;
function useVersionDefinition(
  projectId: string,
  workflow: Workflow,
  version: number | null,
): ShownDefinition | null;
function useVersionDefinition(
  projectId: string,
  workflow: Workflow,
  version: number | null,
): ShownDefinition | null {
  const client = useProjectClient();
  const reread = useRereadAfterRefusal();
  const [loaded, setLoaded] = useState<ReadonlyMap<number, Workflow["definition"]>>(
    () => new Map([[workflow.latestVersion, workflow.definition]]),
  );
  const [failure, setFailure] = useState<{
    version: number;
    code: WorkspacesErrorCode | null;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (version === null || loaded.has(version)) return;
    let current = true;
    // Coming back to a version whose read failed reads it again.
    setFailure((shown) => (shown?.version === version ? null : shown));
    client.getWorkflowVersion(projectId, workflow.id, version).then(
      (read) => {
        if (current) setLoaded((map) => new Map(map).set(version, read.definition));
      },
      (error: unknown) => {
        if (!current) return;
        setFailure({ version, code: workspacesErrorCode(error) });
        reread(error);
      },
    );
    return () => {
      current = false;
    };
  }, [client, reread, projectId, workflow.id, version, loaded, attempt]);

  if (version === null) return null;
  const definition = loaded.get(version);
  if (definition !== undefined) return { status: "ready", definition };
  if (failure?.version === version) {
    return {
      status: "error",
      code: failure.code,
      retry: () => {
        setFailure(null);
        setAttempt((n) => n + 1);
      },
    };
  }
  return { status: "loading" };
}
