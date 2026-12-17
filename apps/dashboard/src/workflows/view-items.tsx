// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type ReactNode, type RefObject } from "react";
import { RawJson } from "./AuthorText";
import { InLive } from "./InLive";
import {
  ChainSummary,
  stepItem,
  TRIGGER_KEY,
  triggerItem,
  useSelection,
  type ItemContent,
  type Selection,
} from "./chain";
import {
  asEventTrigger,
  baseStepOf,
  isObject,
  otherFields,
  sameDefinition,
  stepChanges,
  stepId,
  stepKeyOfId,
  stepKeys,
  triggerChanged,
  type FlowDefinition,
  type RawObject,
} from "./definition";
import {
  branchPaths,
  outgoing,
  readDefinitionGraph,
  workflowPathsChanged,
} from "./graph/definition-graph";
import { toGraph, type WorkflowGraph } from "./graph/graph";
import { nodeOfType, WORKFLOW_NODES, type WorkflowNodes } from "./nodes/registry";
import { StepContent, StepLine } from "./step-views";

// What view mode shows of each trigger and step, whichever way it is drawn: as the chain
// (`ChainView`) or as the diagram (`DiagramView`). Each view places the same items, so the two
// never differ in what a node says or what its panel holds (DESIGN.md, "Workflow steps").

/** What a step no run reaches says on its node. */
export const NEVER_RUNS = "Never runs: an exit comes before it.";

/**
 * A request to open a step's panel, such as a link to the step makes: each new `key` opens it
 * afresh, which moves the focus to it, also when the flow is already on screen.
 */
export type StepRequest = { id: string; key: string } | { trigger: true; key: string };

/** The version on screen and another, live one it is compared with. */
export interface Comparison {
  /** The number of the version on screen, which a changed node names. */
  version: number;
  live: { version: number; definition: FlowDefinition };
}

/** What view mode takes, in either view. */
export interface ViewProps {
  definition: FlowDefinition;
  /** Content beside a step, such as its counts. */
  stepAside?: ((stepId: string, canWait: boolean) => ReactNode) | undefined;
  /** The list's accessible name. */
  label: string;
  /** The version on screen and the live one, when it is another version. */
  compare?: Comparison | undefined;
  /** The step whose panel to open, such as the one a link names. */
  openStep?: StepRequest | undefined;
  /** The node types to draw with; a test may add one. */
  nodes?: WorkflowNodes | undefined;
}

/** One trigger or step as view mode shows it. */
export interface ViewItem {
  key: string;
  item: ItemContent;
  /** The panel's content: the trigger or step in full. */
  content: ReactNode;
  /** Content beside the node, such as its counts. */
  aside: ReactNode;
  /** What going on from the node means, where it needs saying. */
  connectorLabel?: string | undefined;
}

export interface ViewItems {
  trigger: ViewItem;
  steps: ViewItem[];
  /** What stands above the flow: the definition's fields the dashboard does not know. */
  above: ReactNode;
  /** What the panel's place shows while no node is selected. */
  summary: ReactNode;
  unsupportedPaths: boolean;
  /** The run as a graph, from which each view says which steps no run reaches. */
  graph: WorkflowGraph;
}

/**
 * Each item of view mode (DESIGN.md, "Workflow steps", view mode): each node's panel shows its
 * step in full. Given a live version to compare with, nodes read "Changed in v5" or "New in v5",
 * panels show live values under changed ones, and the live steps removed are named in the
 * summary.
 */
export function viewItems({
  definition,
  stepAside,
  compare,
  nodes = WORKFLOW_NODES,
}: Omit<ViewProps, "label" | "openStep">): ViewItems {
  const { trigger, steps } = definition;
  const keys = stepKeys(steps);
  const explicit = readDefinitionGraph(definition);
  const unsupportedPaths = definition.graph !== undefined && explicit === null;
  const definitionExtra = otherFields(
    definition,
    explicit ? ["trigger", "steps", "graph"] : ["trigger", "steps"],
  );
  const shownTrigger = triggerItem(trigger, nodes);
  const live = compare?.live;
  const liveGraph = live ? readDefinitionGraph(live.definition) : null;
  const flags =
    compare === undefined
      ? undefined
      : { new: `New in v${compare.version}`, edited: `Changed in v${compare.version}` };
  // Steps are matched by ID, as in the editor: "new" here reads "Not in live v4".
  const changes = live === undefined ? null : stepChanges(live.definition.steps, steps);
  // Live steps with no step on screen to match, one for one by ID (two live steps with one ID
  // need two on screen): the version on screen removed them.
  const removed = live === undefined ? [] : unmatched(live.definition.steps, steps);
  const liveTrigger =
    live === undefined || !triggerChanged(live.definition, trigger)
      ? undefined
      : { version: live.version, step: live.definition.trigger };
  const { Content: TriggerContent } = nodes.trigger;
  const graph = toGraph(definition, (step) =>
    isObject(step) ? nodeOfType(step.type, nodes) : undefined,
  );
  const unreached = new Set(
    (unsupportedPaths ? [] : graph.nodes).flatMap((node) =>
      node.kind === "step" && !node.reached ? [node.key] : [],
    ),
  );

  return {
    graph,
    unsupportedPaths,
    above: (
      <>
        {unsupportedPaths && (
          <p className="field-hint">This dashboard cannot display the workflow paths.</p>
        )}
        {live && workflowPathsChanged(live.definition, definition) && (
          <p className="field-hint">Workflow paths changed from live v{live.version}.</p>
        )}
        {definitionExtra !== null && (
          <RawJson summary="Other fields of the workflow" value={definitionExtra} />
        )}
      </>
    ),
    summary: (
      <ChainSummary definition={definition}>
        {live === undefined || removed.length === 0 ? null : (
          <RemovedSteps version={live.version} steps={removed} nodes={nodes} />
        )}
        <p className="muted">Select a step to read it in full.</p>
      </ChainSummary>
    ),
    trigger: {
      key: TRIGGER_KEY,
      item: {
        ...shownTrigger.item,
        node: {
          ...shownTrigger.item.node,
          flag: liveTrigger === undefined ? undefined : flags?.edited,
        },
      },
      aside: null,
      content: (
        <>
          <TriggerContent step={trigger} mode="view" live={liveTrigger} />
          {shownTrigger.extra === null ? null : (
            <RawJson summary="Other fields" value={shownTrigger.extra} />
          )}
          {/* Other fields are compared only between two event triggers; any other is shown raw. */}
          {liveTrigger === undefined ||
          asEventTrigger(trigger) === null ||
          asEventTrigger(liveTrigger.step) === null ? null : (
            <OtherFieldsInLive
              version={liveTrigger.version}
              shown={shownTrigger.extra}
              live={triggerItem(liveTrigger.step, nodes).extra}
            />
          )}
        </>
      ),
    },
    steps: steps.map((step, index) => {
      const shown = stepItem(step, index, nodes);
      const id = shown.item.stepId;
      const bodyChange = changes?.[index] ?? null;
      const paths = explicit && id !== undefined ? branchPaths(explicit, id, steps) : undefined;
      const previousPaths =
        live &&
        liveGraph &&
        explicit &&
        id !== undefined &&
        paths !== undefined &&
        !sameDefinition(outgoing(liveGraph, id), outgoing(explicit, id))
          ? branchPaths(liveGraph, id, live.definition.steps)
          : undefined;
      const change = bodyChange ?? (previousPaths === undefined ? null : "edited");
      const liveStep =
        live === undefined || bodyChange !== "edited"
          ? undefined
          : { version: live.version, step: baseStepOf(live.definition.steps, step)! };
      const liveShown = liveStep === undefined ? null : stepItem(liveStep.step, index, nodes);
      return {
        key: keys[index]!,
        item: {
          ...shown.item,
          node: {
            ...shown.item.node,
            flag: change === null ? undefined : flags?.[change],
            branchPaths: paths,
            unreached: unreached.has(keys[index]!) ? NEVER_RUNS : undefined,
          },
        },
        connectorLabel: shown.connectorLabel,
        aside:
          stepAside === undefined || id === undefined
            ? null
            : stepAside(id, nodeOfType(step.type, nodes)?.waits === true),
        content: (
          <>
            {change === "new" && live !== undefined ? (
              <p className="flow-in-live">Not in live v{live.version}.</p>
            ) : null}
            <StepContent step={step} mode="view" fullBody live={liveStep} nodes={nodes} />
            {live && previousPaths && <InLive version={live.version}>{previousPaths}</InLive>}
            {shown.extra === null ? null : <RawJson summary="Other fields" value={shown.extra} />}
            {liveStep === undefined ||
            shown.known === null ||
            liveShown?.known?.node !== shown.known.node ? null : (
              <OtherFieldsInLive
                version={liveStep.version}
                shown={shown.extra}
                live={liveShown.extra}
              />
            )}
          </>
        ),
      };
    }),
  };
}

/**
 * Which node of the flow in `container` is selected: at first the step `openStep` names, and
 * afresh each time a new request names one.
 */
export function useViewSelection(
  container: RefObject<HTMLElement | null>,
  keys: readonly string[],
  openStep: StepRequest | undefined,
): Selection {
  // An ID two steps share opens neither.
  const requested =
    openStep === undefined
      ? null
      : "trigger" in openStep
        ? TRIGGER_KEY
        : stepKeyOfId(keys, openStep.id);
  const selection = useSelection(container, [TRIGGER_KEY, ...keys], requested);
  // A request made while the flow is on screen opens its step too, even one already open; one
  // for a step the version does not have leaves the flow as it is.
  const [request, setRequest] = useState(openStep?.key);
  if (openStep !== undefined && openStep.key !== request) {
    setRequest(openStep.key);
    if (requested !== null) selection.open(requested);
  }
  return selection;
}

/** The steps of `base` left over once each of `steps` takes one with its ID. */
function unmatched(base: readonly RawObject[], steps: readonly RawObject[]): RawObject[] {
  const left = new Map<string | undefined, number>();
  for (const step of steps) left.set(stepId(step), (left.get(stepId(step)) ?? 0) + 1);
  return base.filter((step) => {
    const count = left.get(stepId(step)) ?? 0;
    left.set(stepId(step), count - 1);
    return count <= 0;
  });
}

/** The live version's steps that the version on screen does not have, as their nodes name them. */
function RemovedSteps({
  version,
  steps,
  nodes,
}: {
  version: number;
  steps: readonly RawObject[];
  nodes: WorkflowNodes;
}) {
  const label = `Removed from live v${version}`;
  return (
    <div className="flow-removed">
      <p className="flow-in-live-label">{label}:</p>
      <ul aria-label={label}>
        {steps.map((step, index) => (
          <li key={index}>
            <StepLine step={step} nodes={nodes} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The live version's other fields of a trigger or step, where they differ from those on screen. */
function OtherFieldsInLive({
  version,
  shown,
  live,
}: {
  version: number;
  shown: RawObject | null;
  live: RawObject | null;
}) {
  if (sameDefinition(shown, live)) return null;
  return live === null ? (
    <p className="flow-in-live">In live v{version}: no other fields.</p>
  ) : (
    <RawJson summary={`Other fields in live v${version}`} value={live} />
  );
}
