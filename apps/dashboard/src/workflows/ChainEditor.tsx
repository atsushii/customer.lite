// SPDX-License-Identifier: AGPL-3.0-only
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "../ui/Button";
import { AuthorId, RawJson } from "./AuthorText";
import { Canvas } from "./canvas/Canvas";
import {
  Chain,
  ChainItem,
  ChainSummary,
  ChainNode,
  DiagramEmailPreviewButton,
  closesPanel,
  itemAttributes,
  moveBetweenNodes,
  NodePanel,
  type ItemContent,
  itemOf,
  stepItem,
  TRIGGER_KEY,
  triggerItem,
  useSelection,
} from "./chain";
import {
  isObject,
  issuesByNode,
  issuesOutside,
  MAX_STEPS,
  otherFields,
  stepChanges,
  triggerChanged,
  stepId,
  stepKeys,
  type FlowDefinition,
  type Issue,
  type RawObject,
  type SaveIssues,
  type StepChange,
  type StepType,
} from "./definition";
import { IssueList } from "./fields";
import {
  branchPaths,
  insertGraphStep,
  insertionPoints,
  insertionTarget,
  linearDefinitionGraph,
  readDefinitionGraph,
  removeGraphStep,
  TRIGGER_POINT,
  workflowPathsChanged,
  type InsertionPoint,
} from "./graph/definition-graph";
import { toGraph } from "./graph/graph";
import { layout } from "./graph/layout";
import { newStep, nodeOfType, STEP_NODES, WORKFLOW_NODES } from "./nodes/registry";
import { STEP_PRESETS, type StepChoice } from "./step-presets";
import { StepContent, TriggerStep } from "./step-views";

// Edit mode of the chain (DESIGN.md, "Workflow steps"): the selected node's panel holds the
// step's fields and the controls that move and remove it, and a plus on each line between
// nodes adds a step there. Each change goes to the page as a whole new definition.

export interface ChainEditing {
  diagram?: boolean;
  toolbarStart?: ReactNode;
  /**
   * The whole new definition after each change. Unknown steps and fields are kept. The page
   * passes that same object back as `definition`: Undo is offered while the definition on
   * screen is the one the removal made, so a copy withdraws it.
   */
  onChange: (definition: FlowDefinition) => void;
  /**
   * The issues of a refused save, with the definition that was sent. The flow shows those
   * under `definition`, each on its node and next to its field wherever that step has moved
   * since; a page shows the others, such as `name`, itself.
   */
  issues?: SaveIssues | undefined;
  /**
   * Step IDs a new step must not take besides those in `definition`, such as the live
   * version's: steps are matched by ID when versions are compared, so a new step must not
   * read as one of them changed.
   */
  reservedIds?: Iterable<string> | undefined;
  /**
   * The version the edit is based on. A node whose step differs from it reads "Edited", and
   * one it does not have reads "New". Without it, as for a workflow not saved yet, no node
   * has such a flag.
   */
  base?: FlowDefinition | undefined;
}

/** The step types the list of a plus offers, in the registry's order. */
const ADDABLE_TYPES = Object.keys(STEP_NODES) as StepType[];

const FLAGS: Record<StepChange, string> = { new: "New", edited: "Edited" };

/**
 * Of a trigger's or step's `fields`, those its component has a control for, which show their
 * issues next to them; the panel shows the rest at its top.
 */
function fieldsWithControl(fields: readonly string[]): readonly string[] {
  return fields.filter((field) => field !== "id" && field !== "type");
}

type FocusTarget = {
  key: string;
  part: "node" | "heading" | "field" | "up" | "down";
  issue?: Issue;
};

/** Where focus goes in an item, first match first. */
const FOCUS_SELECTORS: Record<FocusTarget["part"], readonly string[]> = {
  node: ["[data-flow-node]"],
  heading: ["[data-flow-heading]"],
  field: [":is(input, select, textarea)", "[data-flow-heading]"],
  up: ['[data-flow-move="up"]:not(:disabled)', "[data-flow-move]:not(:disabled)"],
  down: ['[data-flow-move="down"]:not(:disabled)', "[data-flow-move]:not(:disabled)"],
};

/** The latest removal, which Undo takes back while `after` is still the definition on screen. */
interface Removal {
  step: RawObject;
  /** Where the step was among the steps, from 0. */
  index: number;
  before: FlowDefinition;
  /** The definition the removal made. Any other definition withdraws the Undo. */
  after: FlowDefinition;
}

/** "step 3, welcome", or "step 3" for a step without an ID. */
function stepName(step: RawObject, index: number): string {
  const id = stepId(step);
  return `step ${index + 1}${id === undefined ? "" : `, ${id}`}`;
}

/** The step as a sentence's subject: "Step 3, welcome," or "Step 3". */
function stepSubject(step: RawObject, index: number): string {
  return `Step ${index + 1}${stepId(step) === undefined ? "" : `, ${stepId(step)},`}`;
}

export function ChainEditor({
  definition,
  label,
  onChange,
  issues: saveIssues,
  reservedIds,
  base,
  diagram,
  toolbarStart,
}: ChainEditing & {
  definition: FlowDefinition;
  /** The list's accessible name. */
  label: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const limitId = useId();
  const panelId = useId();
  const { trigger, steps } = definition;
  const explicit = readDefinitionGraph(definition);
  const opaqueGraph = definition.graph !== undefined && explicit === null;
  const linear =
    definition.graph === undefined && steps.every((step) => isObject(step) && nodeOfType(step.type))
      ? linearDefinitionGraph(steps)
      : null;
  const keys = stepKeys(steps);
  const selection = useSelection(container, [TRIGGER_KEY, ...keys]);
  const [focus, setFocus] = useState<FocusTarget | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [addingAfter, setAddingAfter] = useState<string | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  // IDs of steps removed while this flow is open: a new step does not take one, since steps
  // are matched by ID against the version the edit is based on, and a new step must not read
  // as the removed one edited. An ID stays here
  // when its removal is undone: the step that is back holds it. IDs of other versions are
  // known only as `reservedIds`.
  const removedIds = useRef(new Set<string>());

  // Runs after the effects of the items it renders, so it moves focus on from where a panel
  // that has just opened put it (its heading).
  useEffect(() => {
    if (focus === null) return;
    setFocus(null);
    const item = itemOf(container, focus.key);
    const scope =
      focus.part === "node" ? item : container.current?.querySelector("[data-flow-panel]");
    if (focus.issue && scope?.contains(document.activeElement)) return;
    for (const selector of FOCUS_SELECTORS[focus.part]) {
      const target = scope?.querySelector<HTMLElement>(selector);
      if (target) return target.focus();
    }
  }, [focus]);

  const change = (next: Partial<FlowDefinition>): FlowDefinition => {
    const changed = { ...definition, ...next };
    onChange(changed);
    return changed;
  };

  const move = (index: number, by: -1 | 1) => {
    const next = [...steps];
    const [step] = next.splice(index, 1);
    next.splice(index + by, 0, step!);
    change({ steps: next });
    setAnnouncement(`${stepSubject(step!, index)} is now step ${index + by + 1}.`);
    // A step without a unique ID is keyed by its position, so its key moved with it.
    const key = stepKeys(next)[index + by]!;
    selection.select(key);
    setFocus({ key, part: by < 0 ? "up" : "down" });
  };

  const remove = (index: number) => {
    const step = steps[index]!;
    const id = stepId(step);
    const graph = explicit && id !== undefined ? removeGraphStep(explicit, id) : null;
    if (opaqueGraph || (explicit && graph === null)) return;
    if (id !== undefined) removedIds.current.add(id);
    const next = steps.filter((_, i) => i !== index);
    setRemoval({
      step,
      index,
      before: definition,
      after: change({ steps: next, ...(graph && { graph }) }),
    });
    setAnnouncement(`Removed ${stepName(step, index)}. ${next.length} left. Undo puts it back.`);
    selection.select(null);
    // Remove is disabled on the only step, so a step is always left to take the focus.
    setFocus({ key: stepKeys(next)[Math.min(index, next.length - 1)]!, part: "node" });
  };

  const undoRemoval = ({ step, index, before }: Removal) => {
    const next = before.steps;
    onChange(before);
    setRemoval(null);
    selection.select(null);
    setAnnouncement(`${stepSubject(step, index)} is back.`);
    setFocus({ key: stepKeys(next)[index]!, part: "node" });
  };

  const add = (
    after: number,
    choice: StepChoice,
    point?: InsertionPoint,
    continuation: "yes" | "no" = "yes",
  ) => {
    const reserved = [...removedIds.current, ...(reservedIds ?? [])];
    const type = typeof choice === "string" ? choice : choice.step.type;
    const fresh = newStep(type, steps, reserved);
    const step = typeof choice === "string" ? fresh : { id: fresh.id, ...choice.step };
    const next = [...steps.slice(0, after), step, ...steps.slice(after)];
    const source = explicit ?? (type === "if_else" ? linear : null);
    const graphPoint =
      point ??
      (after === 0 ? TRIGGER_POINT : { stepId: stepId(steps[after - 1])!, branch: "next" });
    const graph = source && insertGraphStep(source, graphPoint, fresh.id, type, continuation);
    change({ steps: next, ...(graph && { graph }) });
    setAddingAfter(null);
    const label = typeof choice === "string" ? STEP_NODES[type].label : choice.label;
    setAnnouncement(`Added step ${after + 1}: ${label}.`);
    const key = stepKeys(next)[after]!;
    selection.select(key);
    setFocus({ key, part: "field" });
  };

  const openNode = (key: string, issue: Issue) => {
    selection.select(key);
    setFocus({ key, part: "heading", issue });
  };

  const {
    trigger: triggerIssues,
    steps: stepIssues,
    rest: flowIssues,
  } = issuesByNode(saveIssues, steps);
  const nodeIssues: NodeIssue[] = [
    ...triggerIssues.map((issue) => ({ key: TRIGGER_KEY, where: "Trigger", issue })),
    ...stepIssues.flatMap((list, index) =>
      list.map((issue) => ({ key: keys[index]!, where: `Step ${index + 1}`, issue })),
    ),
  ];

  const changes = base === undefined ? null : stepChanges(base.steps, steps);
  const triggerEdited = base !== undefined && triggerChanged(base, trigger);
  const undo = removal !== null && removal.after === definition ? removal : null;
  const full = steps.length >= MAX_STEPS;
  const definitionExtra = otherFields(
    definition,
    explicit ? ["trigger", "steps", "graph"] : ["trigger", "steps"],
  );
  const shownTrigger = triggerItem(trigger);

  /** What stands on the line after the trigger or a step, with one plus for each branch. */
  const connector = (position: number, branch?: string, point?: InsertionPoint) => {
    if (opaqueGraph) return null;
    const key = `${position}:${point?.branch ?? "next"}`;
    const path = point?.branch === "yes" ? "Yes" : point?.branch === "no" ? "No" : undefined;
    const where = path
      ? `on the ${path} path of step ${position}`
      : position === 0
        ? "after the trigger"
        : `after step ${position}`;
    const canBranch =
      explicit !== null || (linear !== null && steps[position - 1]?.type !== "exit");
    // Replacing a link to an existing step with an exit would orphan the rest of that path.
    const canExit = !explicit || !point || insertionTarget(explicit, point) === null;
    const graph = explicit ?? linear;
    const insertionPoint: InsertionPoint =
      point ??
      (position === 0 ? TRIGGER_POINT : { stepId: stepId(steps[position - 1])!, branch: "next" });
    const hasContinuation =
      canBranch && graph !== null && insertionTarget(graph, insertionPoint) !== null;
    const types = ADDABLE_TYPES.filter(
      (type) => (type !== "if_else" || canBranch) && (type !== "exit" || canExit),
    );
    return (
      <div className={path ? "diagram-path-insert" : undefined}>
        {path && <span className="flow-connector-label">{path}</span>}
        <AddStep
          where={where}
          types={types}
          open={addingAfter === key}
          onOpenChange={(isOpen) => setAddingAfter(isOpen ? key : null)}
          onAdd={(choice, continuation) => add(position, choice, point, continuation)}
          hasContinuation={hasContinuation}
          disabled={full}
          describedBy={full ? limitId : undefined}
        />
        {branch === undefined ? null : <span className="flow-connector-label">{branch}</span>}
        {!explicit && undo?.index === position ? (
          <UndoRemoval removal={undo} onUndo={undoRemoval} />
        ) : null}
      </div>
    );
  };

  const above = (
    <>
      {flowIssues.length === 0 ? null : (
        <div className="form-error">
          <IssueList issues={flowIssues} />
        </div>
      )}
      {definitionExtra === null ? null : (
        <RawJson summary="Other fields of the workflow" value={definitionExtra} />
      )}
      {base && workflowPathsChanged(base, definition) && (
        <p className="field-hint">Workflow paths changed since this version was loaded.</p>
      )}
      {opaqueGraph && (
        <p className="field-hint">This workflow uses a graph format this editor cannot change.</p>
      )}
      {explicit && undo && <UndoRemoval removal={undo} onUndo={undoRemoval} />}
      {full ? (
        <p className="field-hint" id={limitId}>
          A workflow has at most {MAX_STEPS} steps. Remove a step to add another.
        </p>
      ) : null}
    </>
  );
  const below = (
    <p className="visually-hidden" role="status">
      {announcement}
    </p>
  );
  const items: {
    key: string;
    item: ItemContent;
    content: ReactNode;
    branch?: string | undefined;
  }[] = [
    {
      key: TRIGGER_KEY,
      item: {
        ...shownTrigger.item,
        node: {
          ...shownTrigger.item.node,
          flag: triggerEdited ? FLAGS.edited : undefined,
          issues: triggerIssues,
        },
      },
      content: (
        <>
          <IssueList
            issues={issuesOutside(
              triggerIssues,
              shownTrigger.item.unreadable ? [] : fieldsWithControl(WORKFLOW_NODES.trigger.fields),
            )}
          />
          <TriggerStep
            step={trigger}
            mode="edit"
            issues={triggerIssues}
            onChange={(next) => change({ trigger: next })}
          />
          {shownTrigger.extra === null ? null : (
            <RawJson summary="Other fields" value={shownTrigger.extra} />
          )}
        </>
      ),
    },
    ...steps.map((step, index) => {
      const shown = stepItem(step, index);
      const stepChange = changes?.[index] ?? null;
      return {
        key: keys[index]!,
        item: {
          ...shown.item,
          node: {
            ...shown.item.node,
            flag: stepChange === null ? undefined : FLAGS[stepChange],
            issues: stepIssues[index],
            branchPaths: explicit ? branchPaths(explicit, stepId(step)!, steps) : undefined,
          },
        },
        branch: shown.connectorLabel,
        content: (
          <>
            <IssueList
              issues={issuesOutside(
                stepIssues[index]!,
                shown.known === null ? [] : fieldsWithControl(shown.known.node.fields),
              )}
            />
            <StepContent
              step={step}
              mode="edit"
              focusIssue={focus?.key === keys[index] ? focus?.issue : undefined}
              issues={stepIssues[index]}
              onChange={(next) =>
                change({ steps: steps.map((current, i) => (i === index ? next : current)) })
              }
            />
            {shown.extra === null ? null : <RawJson summary="Other fields" value={shown.extra} />}
            <StepTools
              first={index === 0}
              last={index === steps.length - 1}
              onMove={explicit || opaqueGraph ? undefined : (by) => move(index, by)}
              onRemove={() => remove(index)}
              removeDisabled={
                opaqueGraph ||
                (!!explicit &&
                  steps.length > 1 &&
                  removeGraphStep(explicit, stepId(step)!) === null)
              }
            />
          </>
        ),
      };
    }),
  ];
  const issues = <IssueJumps issues={nodeIssues} onOpen={openNode} />;
  if ((diagram && !opaqueGraph) || explicit) {
    const byKey = new Map(items.map((entry) => [entry.key, entry]));
    const selected = selection.selected === null ? undefined : byKey.get(selection.selected);
    const graph = toGraph(definition, (step) =>
      isObject(step) ? nodeOfType(step.type) : undefined,
    );
    return (
      <div
        className="flow diagram"
        data-mode="edit"
        ref={container}
        onKeyDown={(event) => {
          if (selected !== undefined && closesPanel(event, selected.key)) {
            selection.of(selected.key).onClose();
          }
        }}
      >
        {above}
        {issues}
        <div className="diagram-columns" data-open={selected === undefined ? undefined : ""}>
          <Canvas
            label={label}
            graph={graph}
            layout={layout(graph)}
            toolbarStart={toolbarStart}
            endWords={{ completes: "The run completes.", exits: "Exits" }}
            onKeyDown={(event) => moveBetweenNodes(event, container)}
            itemProps={(key) =>
              itemAttributes(key, byKey.get(key)!.item, selection.selected === key)
            }
            renderNode={(key) => {
              const { item, branch } = byKey.get(key)!;
              const own = selection.of(key);
              return (
                <>
                  <ChainNode
                    {...item.node}
                    panelId={own.selected ? panelId : undefined}
                    onToggle={own.onToggle}
                  />
                  <DiagramEmailPreviewButton
                    item={item}
                    selected={own.selected}
                    onOpen={() => selection.open(key, "preview")}
                  />
                  {explicit ? (
                    <div className="diagram-insert" data-branched="">
                      {(item.stepId === undefined
                        ? [TRIGGER_POINT]
                        : insertionPoints(explicit, item.stepId)
                      ).map((point) => (
                        <Fragment key={point.branch}>
                          {connector(item.position, branch, point)}
                        </Fragment>
                      ))}
                    </div>
                  ) : (
                    <div className="diagram-insert">{connector(item.position, branch)}</div>
                  )}
                </>
              );
            }}
          />
          {selected === undefined ? null : (
            <NodePanel
              key={selected.key}
              id={panelId}
              {...selected.item.panel}
              initialView={selection.initialView}
              onClose={selection.of(selected.key).onClose}
            >
              {selected.content}
            </NodePanel>
          )}
        </div>
        {below}
      </div>
    );
  }
  return (
    <Chain
      container={container}
      mode="edit"
      label={label}
      stepCount={steps.length}
      open={selection.selected !== null}
      above={above}
      summary={
        <ChainSummary definition={definition}>
          {issues}
          <p className="muted">Select a step to edit it.</p>
        </ChainSummary>
      }
      below={below}
      completes={!opaqueGraph}
    >
      {items.map(({ key, item, branch, content }) => (
        <ChainItem
          key={key}
          itemKey={key}
          {...item}
          {...selection.of(key)}
          connector={connector(item.position, branch)}
          disconnected={opaqueGraph}
        >
          {content}
        </ChainItem>
      ))}
    </Chain>
  );
}

/** An issue of a refused save and the node it is on. */
interface NodeIssue {
  key: string;
  /** The node in words, such as "Step 3". */
  where: string;
  issue: Issue;
}

/** The issues on the nodes, in the summary: each opens its node, where the issue is by its field. */
function IssueJumps({
  issues,
  onOpen,
}: {
  issues: readonly NodeIssue[];
  onOpen: (key: string, issue: Issue) => void;
}) {
  if (issues.length === 0) return null;
  return (
    <>
      <p>
        {issues.length === 1
          ? "The last save found 1 issue in the steps:"
          : `The last save found ${issues.length} issues in the steps:`}
      </p>
      <ul className="flow-issue-jumps">
        {issues.map(({ key, where, issue }, index) => (
          <li key={`${index} ${issue.path}`}>
            <button type="button" className="flow-issue-jump" onClick={() => onOpen(key, issue)}>
              {where}: {issue.message}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Move up, Move down and Remove step, at the end of a step's panel. */
function StepTools({
  first,
  last,
  onMove,
  onRemove,
  removeDisabled,
}: {
  first: boolean;
  last: boolean;
  onMove: ((by: -1 | 1) => void) | undefined;
  onRemove: () => void;
  removeDisabled: boolean;
}) {
  const onlyId = useId();
  const only = first && last;
  return (
    <div className="flow-panel-tools">
      {onMove && (
        <>
          <Button data-flow-move="up" disabled={first} onClick={() => onMove(-1)}>
            Move up
          </Button>
          <Button data-flow-move="down" disabled={last} onClick={() => onMove(1)}>
            Move down
          </Button>
        </>
      )}
      <Button
        variant="danger"
        className="flow-panel-remove"
        disabled={only || removeDisabled}
        aria-describedby={only || removeDisabled ? onlyId : undefined}
        onClick={onRemove}
      >
        Remove step
      </Button>
      {only || removeDisabled ? (
        <p className="field-hint" id={onlyId}>
          {only
            ? "A workflow has at least one step, so its only step cannot be removed."
            : "This step cannot be removed while both paths have steps."}
        </p>
      ) : null}
    </div>
  );
}

/** What says a step was removed, where it was, with the button that puts it back. */
function UndoRemoval({
  removal,
  onUndo,
}: {
  removal: Removal;
  onUndo: (removal: Removal) => void;
}) {
  const noteId = useId();
  const id = stepId(removal.step);
  return (
    <p className="flow-undo">
      <span id={noteId}>
        Removed step {removal.index + 1}
        {id === undefined ? null : (
          <>
            , <AuthorId>{id}</AuthorId>
          </>
        )}
        .
      </span>
      <Button size="small" aria-describedby={noteId} onClick={() => onUndo(removal)}>
        Undo
      </Button>
    </p>
  );
}

/**
 * The plus on the line after a node, and the step types and presets it offers in place.
 * Choosing either adds a step there. At the limit the plus is disabled and described by the
 * line that says why.
 */
function AddStep({
  where,
  types,
  open,
  onOpenChange,
  onAdd,
  disabled,
  hasContinuation,
  describedBy,
}: {
  where: string;
  types: readonly StepType[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: (choice: StepChoice, continuation?: "yes" | "no") => void;
  disabled: boolean;
  hasContinuation: boolean;
  /** The ID of what describes the plus, such as the line that says why it is disabled. */
  describedBy: string | undefined;
}) {
  const listId = useId();
  const plus = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [choosingPath, setChoosingPath] = useState(false);
  // The list is rendered while it is open, so opening it is its mount.
  useEffect(() => {
    if (open) list.current?.querySelector("button")?.focus();
  }, [open, choosingPath]);
  const setOpen = (next: boolean) => {
    setChoosingPath(false);
    onOpenChange(next);
  };
  const option = (key: string, label: string, about: string | undefined, choice: StepChoice) => {
    const name = `${listId}-${key}-name`;
    const description = about === undefined ? undefined : `${listId}-${key}-about`;
    return (
      <button
        key={key}
        type="button"
        className="flow-add-type"
        aria-labelledby={name}
        aria-describedby={description}
        onClick={() =>
          choice === "if_else" && hasContinuation ? setChoosingPath(true) : onAdd(choice)
        }
      >
        <span className="flow-add-type-name" id={name}>
          {label}
        </span>
        {about === undefined ? null : (
          <span className="flow-add-type-about" id={description}>
            {about}
          </span>
        )}
      </button>
    );
  };
  return (
    <div
      className="flow-add"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || !open) return;
        // The list closes, not the panel of the node it is under.
        event.stopPropagation();
        setOpen(false);
        plus.current?.focus();
      }}
      // Focus that moves on, as with Tab, closes the list. Focus that goes nowhere does not:
      // Safari does not focus a clicked button, and closing then would swallow the click.
      onBlur={(event) => {
        if (
          open &&
          event.relatedTarget !== null &&
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        className="flow-add-plus"
        ref={plus}
        aria-label={`Add a step ${where}`}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-describedby={describedBy}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <span aria-hidden="true">+</span>
      </button>
      {open ? (
        <div
          className="flow-add-types"
          id={listId}
          ref={list}
          role="group"
          aria-label={`Step to add ${where}`}
        >
          {choosingPath ? (
            <div className="flow-add-defaults" role="group" aria-label="Existing steps">
              <Button type="button" onClick={() => onAdd("if_else", "yes")}>
                Keep existing steps on Yes
              </Button>
              <Button type="button" onClick={() => onAdd("if_else", "no")}>
                Keep existing steps on No
              </Button>
            </div>
          ) : (
            <>
              <div className="flow-add-defaults" role="group" aria-label="Step types">
                {types.map((type) => {
                  const { label, about } = STEP_NODES[type];
                  return option(type, label, about, type);
                })}
              </div>
              <div className="flow-add-presets" role="group" aria-labelledby={`${listId}-presets`}>
                <p className="flow-add-presets-label" id={`${listId}-presets`}>
                  Presets
                </p>
                <div className="flow-add-preset-options">
                  {STEP_PRESETS.map((preset) =>
                    option(preset.key, preset.label, preset.about, preset),
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
