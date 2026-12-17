// SPDX-License-Identifier: AGPL-3.0-only
import {
  Fragment,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Button } from "../ui/Button";
import { AuthorId } from "./AuthorText";
import {
  isObject,
  otherFields,
  stepId,
  type FlowDefinition,
  type Issue,
  type Mode,
  type RawObject,
} from "./definition";
import { EmailPreviewContext, InitialEmailPreviewContext, type StepNode } from "./nodes/contract";
import {
  nodeOfType,
  readStep,
  stepTypeLabel,
  WORKFLOW_NODES,
  type WorkflowNodes,
} from "./nodes/registry";
import { stepDetail, StepSummary, TriggerSummary } from "./step-views";

// The pieces of the chain of nodes (DESIGN.md, "Workflow steps"), for both modes: an ordered
// list of the trigger, each step in run order, and the end of the run. A node is a button;
// selecting it opens its panel, which shows the step in full. `Chain` is the list and what
// stands around it, `ChainItem` one item (`ChainNode`, the button, `NodePanel`, the selected
// node's panel, and `ChainConnector`, the line to the next node), and `useSelection` holds
// which node is selected. `triggerItem` and `stepItem` say what an item shows. `ChainView`
// (ChainView.tsx) puts them together read-only; `ChainEditor` (ChainEditor.tsx) to edit.

export { TRIGGER_KEY } from "./definition";

/**
 * The grid rows of the chain where it has room for the panel beside it (components.css):
 * two for each item, the node's and its connector's. They follow from the order alone.
 */
const ROWS_PER_ITEM = 2;

function gridRow(position: number): CSSProperties {
  return { "--flow-row": position * ROWS_PER_ITEM + 1 } as CSSProperties;
}

/** What an item shows of its trigger or step, in either mode. */
export interface ItemContent {
  /** The item's place in the chain, from 0 for the trigger; a step's number in the run order. */
  position: number;
  stepId?: string | undefined;
  stepType?: string | undefined;
  /** Whether the dashboard cannot read the trigger or step, so it shows it raw. */
  unreadable: boolean;
  node: NodeContent;
  panel: PanelHead;
}

/** The trigger's item. */
export function triggerItem(
  trigger: RawObject,
  nodes: WorkflowNodes = WORKFLOW_NODES,
): {
  /** The fields the dashboard does not know, which it shows folded and keeps. */
  extra: RawObject | null;
  item: ItemContent;
} {
  const known = nodes.trigger.readable(trigger);
  const { Summary } = nodes.trigger;
  return {
    extra: known ? otherFields(trigger, nodes.trigger.fields) : null,
    item: {
      position: 0,
      unreadable: !known,
      node: { type: "Trigger", summary: <Summary trigger={trigger} /> },
      panel: { title: "Trigger", closeLabel: "Close the trigger" },
    },
  };
}

/** The item of the step at `index`. */
export function stepItem(
  step: RawObject,
  index: number,
  nodes: WorkflowNodes = WORKFLOW_NODES,
): {
  /** The step and its node type, if the dashboard can read it, or null: it then shows it raw. */
  known: { node: StepNode<RawObject>; step: RawObject } | null;
  /** The fields the dashboard does not know, which it shows folded and keeps. */
  extra: RawObject | null;
  /** What going down the line to the next node means, where it needs saying. */
  connectorLabel: string | undefined;
  item: ItemContent;
} {
  const known = readStep(step, nodes);
  const id = stepId(step);
  const typeLabel = stepTypeLabel(step, nodes);
  const number = index + 1;
  const split = known?.node.split;
  return {
    known,
    extra: known === null ? null : otherFields(step, known.node.fields),
    connectorLabel: split?.continues.words,
    item: {
      position: number,
      stepId: id,
      stepType: known?.node.type,
      unreadable: known === null,
      node: {
        number,
        type: typeLabel,
        summary: <StepSummary step={step} nodes={nodes} />,
        detail: stepDetail(step, nodes),
        stepId: id,
        stub: split?.ends.words,
      },
      panel: {
        title: (
          <>
            Step {number}
            <span className="visually-hidden">:</span>{" "}
            <span className="flow-panel-type">{typeLabel}</span>
          </>
        ),
        closeLabel: `Close step ${number}`,
      },
    },
  };
}

/**
 * The chain and what stands around it: `above` it, the `summary` in the panel's place, the
 * items (`children`) in an ordered list that ends with "The run completes", and `below` it.
 */
export function Chain({
  container,
  mode,
  label,
  stepCount,
  open,
  above,
  summary,
  below,
  completes = true,
  children,
}: {
  container: RefObject<HTMLDivElement | null>;
  mode: Mode;
  /** The list's accessible name. */
  label: string;
  stepCount: number;
  /** Whether a node is selected, so its panel is open. */
  open: boolean;
  above?: ReactNode;
  summary: ReactNode;
  below?: ReactNode;
  /** Whether a run reaches the end, which the chain's last line says; not past an exit step. */
  completes?: boolean;
  /** A `ChainItem` for the trigger and for each step. */
  children: ReactNode;
}) {
  // The trigger, the steps and the end of the run.
  const items = stepCount + 2;
  return (
    <div className="flow" ref={container} data-mode={mode}>
      {above}
      {/* The summary stays in the document while a node is selected: where the panel is under
          its node, taking the summary away would move the node just pressed. Beside the chain,
          the style sheet hides it, since the panel takes its place. */}
      <div className="flow-columns" data-open={open ? "" : undefined}>
        {summary}
        <ol
          className="flow-chain"
          aria-label={label}
          style={{ "--flow-rows": items * ROWS_PER_ITEM } as CSSProperties}
          onKeyDown={(event) => moveBetweenNodes(event, container)}
        >
          {children}
          {completes ? (
            <li className="flow-end" style={gridRow(stepCount + 1)}>
              <span className="flow-marker" aria-hidden="true" />
              <span>The run completes.</span>
            </li>
          ) : null}
        </ol>
      </div>
      {below}
    </div>
  );
}

/** What `ChainItem` needs to know about its selection. */
interface ItemSelection {
  selected: boolean;
  /** How many times the panel was opened afresh (`Selection.open`); a new count remounts it. */
  opened: number;
  onToggle: () => void;
  onClose: () => void;
}

export interface Selection {
  /** The key of the selected node, whose panel is open; one at most. */
  selected: string | null;
  /** Selects the node with this key, whose panel then opens, or none for null. */
  select: (key: string | null) => void;
  /** Which initial view to show in the selected panel. */
  initialView: "content" | "preview";
  /**
   * Selects the node with this key and opens its panel afresh, so it takes the focus even when it
   * is open already, as a link to the step does.
   */
  open: (key: string, view?: "content" | "preview") => void;
  /** What the item with this key needs to know. */
  of: (key: string) => ItemSelection;
}

/**
 * Which node of the chain in `container` is selected, among the nodes `keys` names: at first
 * `initial`, such as the step a link names, or none.
 */
export function useSelection(
  container: RefObject<HTMLElement | null>,
  keys: readonly string[],
  initial: string | null = null,
): Selection {
  const [panel, setPanel] = useState<{ key: string | null; view: "content" | "preview" }>({
    key: initial,
    view: "content",
  });
  const selected = panel.key;
  const select = (key: string | null) => setPanel({ key, view: "content" });
  const [opened, setOpened] = useState(0);
  // A node the definition no longer has cannot stay selected, as after a removal in edit
  // mode. A step keyed by its position keeps its key when another step takes its place, so
  // a caller that removes a step deselects it itself.
  if (selected !== null && !keys.includes(selected)) select(null);

  /** Closes the open panel and returns focus to its node. */
  const close = () => {
    if (selected === null) return;
    select(null);
    nodeOf(container, selected)?.focus();
  };

  return {
    selected,
    initialView: panel.view,
    select,
    open: (key, view = "content") => {
      setPanel({ key, view });
      setOpened((count) => count + 1);
    },
    of: (key) => ({
      selected: key === selected,
      opened,
      // On the selected node, a press closes its panel.
      onToggle: () => (key === selected ? close() : select(key)),
      onClose: close,
    }),
  };
}

/** The item with this key in the chain in `container`. */
export function itemOf(container: RefObject<HTMLElement | null>, key: string): HTMLElement | null {
  return (
    container.current?.querySelector<HTMLElement>(`[data-flow-key="${CSS.escape(key)}"]`) ?? null
  );
}

function nodeOf(container: RefObject<HTMLElement | null>, key: string): HTMLElement | null {
  return itemOf(container, key)?.querySelector<HTMLElement>("[data-flow-node]") ?? null;
}

/** While focus is on a node, the Up and Down arrow keys move it to the node before or after. */
export function moveBetweenNodes(
  event: KeyboardEvent<HTMLElement>,
  container: RefObject<HTMLElement | null>,
) {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  if (!(event.target instanceof HTMLElement) || !event.target.matches("[data-flow-node]")) return;
  const nodes = [...(container.current?.querySelectorAll<HTMLElement>("[data-flow-node]") ?? [])];
  const next = nodes[nodes.indexOf(event.target) + (event.key === "ArrowUp" ? -1 : 1)];
  if (next === undefined) return;
  // The key moved the focus, so it does not also scroll the page.
  event.preventDefault();
  next.focus();
}

/**
 * What the panel's place shows while no node is selected: the trigger and the counts, then
 * `children`, which say what selecting a step does.
 */
export function ChainSummary({
  definition,
  children,
}: {
  definition: FlowDefinition;
  children: ReactNode;
}) {
  const steps = definition.steps.length;
  const emails = definition.steps.filter(
    (step) => isObject(step) && nodeOfType(step.type)?.sends === true,
  ).length;
  // A step the dashboard cannot read may send email too, so the count says they are there.
  const unreadable = definition.steps.filter((step) => readStep(step) === null).length;
  return (
    <div className="flow-summary" role="group" aria-label="Summary of these steps">
      <p>
        <TriggerSummary trigger={definition.trigger} />
      </p>
      <p>
        {`${steps} ${steps === 1 ? "step" : "steps"}`}
        {unreadable === 0 ? ". " : `, ${unreadable} of which this dashboard cannot read. `}
        {emails === 0 ? "Sends no email." : `Sends ${emails} ${emails === 1 ? "email" : "emails"}.`}
      </p>
      {children}
    </div>
  );
}

/** The attributes of a trigger's or step's item, in either view, which the styles and pages read. */
export function itemAttributes(
  key: string,
  { stepId, stepType, unreadable, node }: ItemContent,
  selected: boolean,
) {
  return {
    "data-flow-key": key,
    "data-step-id": stepId,
    "data-step-type": unreadable ? "unknown" : stepType,
    "data-selected": selected ? "" : undefined,
    "data-issues": node.issues === undefined || node.issues.length === 0 ? undefined : "",
  };
}

/**
 * Whether a key press closes the panel of the node with `key`: Escape on that node or in a
 * panel, not on other controls. An Escape that ends a composition, as in an input method, is
 * the field's.
 */
export function closesPanel(event: KeyboardEvent, key: string): boolean {
  const { target } = event;
  return (
    event.key === "Escape" &&
    !event.nativeEvent.isComposing &&
    target instanceof Element &&
    (target.closest("[data-flow-panel]") !== null ||
      (target.closest("[data-flow-node]") !== null &&
        target.closest("[data-flow-key]")?.getAttribute("data-flow-key") === key))
  );
}

/** One item of the chain: a node, its panel while it is selected, and the line to the next node. */
export function ChainItem({
  itemKey,
  selected,
  opened,
  onToggle,
  onClose,
  node,
  panel,
  connector,
  disconnected,
  aside,
  children,
  ...item
}: ItemContent & {
  itemKey: string;
  /**
   * What stands on the line to the next node: what going down it means, where that needs
   * saying, and in edit mode the control that adds a step there.
   */
  connector?: ReactNode;
  disconnected?: boolean;
  aside?: ReactNode;
  /** The panel's content: the trigger or step in full. */
  children: ReactNode;
} & ItemSelection) {
  const panelId = useId();
  return (
    <li
      className="flow-chain-item"
      style={gridRow(item.position)}
      {...itemAttributes(itemKey, { ...item, node, panel }, selected)}
      onKeyDown={(event) => {
        // On the node or in its panel, not on the connector's controls.
        if (selected && closesPanel(event, itemKey)) onClose();
      }}
    >
      <ChainNode {...node} panelId={selected ? panelId : undefined} onToggle={onToggle} />
      {selected ? (
        <NodePanel key={opened} id={panelId} {...panel} onClose={onClose}>
          {children}
        </NodePanel>
      ) : null}
      {aside == null ? null : <div className="flow-aside">{aside}</div>}
      {!disconnected && <ChainConnector>{connector}</ChainConnector>}
    </li>
  );
}

/** What a node shows. */
export interface NodeContent {
  /** The step's place in the run order; the trigger has none. */
  number?: number;
  /** The step type in the dashboard's words. */
  type: string;
  /** The one line that says what the step does. */
  summary: ReactNode;
  /** A line its step type adds under the node's name, such as a send step's sender. */
  detail?: ReactNode;
  stepId?: string | undefined;
  /** Where a run that does not go on down the chain ends. */
  stub?: string | undefined;
  branchPaths?: string | undefined;
  /** Why no run reaches the node, where none does. */
  unreached?: string | undefined;
  /** How the step differs from the version it is compared with, in a word such as "Edited". */
  flag?: string | undefined;
  /** The issues of a refused save about this trigger or step. */
  issues?: readonly Issue[] | undefined;
}

/**
 * A node: a button named "Step 1. Send email. Welcome" and described by its sender, ID, stub,
 * flag and issues, with whether its panel is open. The number in the marker repeats the
 * name's for the eye.
 */
export function ChainNode({
  number,
  type,
  summary,
  detail,
  stepId: id,
  stub,
  branchPaths,
  unreached,
  flag,
  issues = [],
  panelId,
  onToggle,
}: NodeContent & {
  /** The open panel's ID, while this node is selected. */
  panelId: string | undefined;
  onToggle: () => void;
}) {
  const nameId = useId();
  const detailId = useId();
  const detailed =
    detail != null ||
    id !== undefined ||
    stub !== undefined ||
    branchPaths !== undefined ||
    unreached !== undefined ||
    flag !== undefined ||
    issues.length > 0;
  return (
    <button
      type="button"
      className="flow-node"
      data-flow-node=""
      aria-labelledby={nameId}
      aria-describedby={detailed ? detailId : undefined}
      aria-expanded={panelId !== undefined}
      aria-controls={panelId}
      onClick={onToggle}
    >
      <span className="flow-marker" aria-hidden="true">
        {number}
      </span>
      <span className="flow-node-text">
        <span className="flow-node-name" id={nameId}>
          <span className="flow-node-type">
            {number === undefined ? null : (
              <>
                <span className="visually-hidden">Step {number}.</span>{" "}
              </>
            )}
            {type}
            <span className="visually-hidden">.</span>
          </span>{" "}
          <span className="flow-node-summary">{summary}</span>
        </span>
        {detailed ? (
          <span className="flow-node-detail" id={detailId}>
            {detail ?? null}{" "}
            {id === undefined ? null : (
              <span>
                <span className="visually-hidden">ID</span> <AuthorId>{id}</AuthorId>
              </span>
            )}{" "}
            {flag === undefined ? null : <span className="flow-node-flag">{flag}</span>}{" "}
            {stub === undefined ? null : (
              <span className="flow-node-stub" data-stub="split">
                {stub}
              </span>
            )}{" "}
            {branchPaths === undefined ? null : <span>{branchPaths}</span>}{" "}
            {unreached === undefined ? null : (
              <span className="flow-node-stub" data-stub="unreached">
                {unreached}
              </span>
            )}{" "}
            {issues.length === 0 ? null : (
              <span className="flow-node-issues">
                <span className="flow-node-issue-count">
                  {issues.length === 1 ? "1 issue" : `${issues.length} issues`}
                </span>
                {issues.map((issue, index) => (
                  <Fragment key={`${index} ${issue.path}`}>
                    {" "}
                    <span className="flow-node-issue">{issue.message}</span>
                  </Fragment>
                ))}
              </span>
            )}
          </span>
        ) : null}
      </span>
    </button>
  );
}

/** The line from a node to the next one, which is decoration, and what stands on it. */
function ChainConnector({ children }: { children: ReactNode }) {
  return <div className="flow-connector">{children}</div>;
}

/** The head of a node's panel. */
/** A separate button keeps opening the fields and previewing the message distinct. */
export function DiagramEmailPreviewButton({
  item,
  selected,
  onOpen,
}: {
  item: ItemContent;
  selected: boolean;
  onOpen: () => void;
}) {
  const source = useContext(EmailPreviewContext);
  if (source === null || item.stepType !== "send_email") return null;
  return (
    <Button
      size="small"
      className="diagram-email-preview"
      data-selected={selected || undefined}
      aria-label={`Preview email in step ${item.position}`}
      onClick={onOpen}
    >
      Preview
    </Button>
  );
}

export interface PanelHead {
  title: ReactNode;
  /** Close's accessible name, which says what it closes. */
  closeLabel: string;
}

/** The selected node's panel: its heading, which takes the focus when it opens, Close, and the content. */
export function NodePanel({
  id,
  title,
  closeLabel,
  onClose,
  initialView = "content",
  children,
}: PanelHead & {
  id: string;
  initialView?: "content" | "preview";
  onClose: () => void;
  children: ReactNode;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLElement>(null);
  // A panel is rendered when its node is selected, so opening it is its mount. Focus already
  // in it, such as in a new step's first field, stays: StrictMode runs this effect again
  // after the editor has moved focus on.
  useEffect(() => {
    if (!panel.current?.contains(document.activeElement)) heading.current?.focus();
  }, []);
  return (
    <section
      className="flow-panel"
      data-flow-panel=""
      id={id}
      aria-labelledby={headingId}
      ref={panel}
    >
      <div className="flow-panel-head">
        <h3 id={headingId} tabIndex={-1} ref={heading} data-flow-heading="">
          {title}
        </h3>
        <Button size="small" aria-label={closeLabel} onClick={onClose}>
          Close
        </Button>
      </div>
      <div className="flow-panel-body">
        <InitialEmailPreviewContext value={initialView === "preview"}>
          {children}
        </InitialEmailPreviewContext>
      </div>
    </section>
  );
}
