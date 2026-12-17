// SPDX-License-Identifier: AGPL-3.0-only
import { Fragment, useId, type ReactNode, type Ref } from "react";
import { Link, type To } from "react-router";
import { listParts, listWords } from "../metrics/share";
import { StepContent, StepSummary } from "./step-views";
import { AuthorText } from "./AuthorText";
import {
  asEventTrigger,
  asOnceTrigger,
  audienceWords,
  isObject,
  stepId,
  stepKeyOfId,
  stepKeys,
  type FlowDefinition,
  type KnownStep,
  type RawObject,
  type StepOf,
  type StepType,
} from "./definition";
import {
  branchPaths,
  outgoing,
  readDefinitionGraph,
  type DefinitionGraph,
} from "./graph/definition-graph";
import { asKnownStep, ConditionCheck, needsValue, stepInWords } from "./nodes/registry";

/** The steps the Steps row names one by one; a longer chain names one fewer and counts the rest. */
const MAX_NAMED_STEPS = 5;

/** The emails the Sends row names one by one; more are counted. */
const MAX_NAMED_SENDS = 3;

/**
 * A step of the definition as read: it comes from the API, so it may be any value. `type` is
 * what the engine acts on (core/src/engine/run.ts), even for a step the dashboard cannot read.
 */
type ListedStep = { index: number; raw: RawObject; known: KnownStep | null; type: string | null };

/** What every row needs to know of the version: its steps, and the first exit among them. */
interface Chain {
  steps: readonly ListedStep[];
  /** An exit ends the run: the steps after it never run. */
  exit: ListedStep | undefined;
}

/** A row of "In short": its title, one or two sentences, and the step its link shows. */
interface Row {
  title: string;
  says: ReactNode;
  /** The step's position, 0-based, which the row's link shows; none for a row with no step. */
  step?: number | undefined;
}

/**
 * "In short" of one version of a workflow (DESIGN.md, "Workflows and Workflow", In short): its
 * heading, which version it is, and a note on it, over `children`, its rows (`InShortRows`), or
 * what stands in for them while the version is read. So the heading and the note, with its
 * button, stay while another version is read.
 */
export function InShort({
  version,
  note,
  headingRef,
  children,
}: {
  /** The heading, which takes the focus when another version is shown here. */
  headingRef?: Ref<HTMLHeadingElement>;
  /** Which version this is, under the heading. */
  version: string;
  /** What the version is to the live one, and a way to another, under that. */
  note?: ReactNode;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section className="stack-tight in-short" aria-labelledby={headingId}>
      <div>
        {/* Described by the version, which a screen reader hears when the heading takes the focus. */}
        <h2 id={headingId} tabIndex={-1} ref={headingRef} aria-describedby={`${headingId}-version`}>
          In short
        </h2>
        <p className="muted" id={`${headingId}-version`}>
          {version}
        </p>
      </div>
      {note}
      {children}
    </section>
  );
}

/**
 * A version in plain sentences, a row for each of what it starts on, its steps, its conditions,
 * how a run exits and what it sends. A row with nothing to say says None. A row about a step ends
 * with a link that shows the step on Steps: `stepLink` is its address.
 */
export function InShortRows({
  definition,
  stepLink,
}: {
  definition: FlowDefinition;
  stepLink: (stepId: string) => To;
}) {
  const steps = definition.steps.map(listStep);
  const chain = { steps, exit: steps.find((step) => step.type === "exit") };
  const rows = [triggerRow(definition.trigger)];
  if (definition.graph === undefined) {
    rows.push(stepsRow(chain), conditionsRow(chain), exitRow(chain), sendsRow(chain));
  } else {
    const graph = readDefinitionGraph(definition);
    if (graph) {
      rows.push(...graphRows(graph, steps));
    } else {
      rows.push({ title: "Steps", says: "This dashboard cannot read the workflow paths." });
    }
  }

  return <LinkedRows rows={rows} definition={definition} stepLink={stepLink} />;
}

/** A path summary for the version about to be activated. Every step links to that version. */
export function ActivationRows({
  definition,
  stepLink,
  openStepsInNewTab,
}: {
  definition: FlowDefinition;
  stepLink: (stepId: string) => To;
  openStepsInNewTab: boolean;
}) {
  const rows = [triggerRow(definition.trigger)];
  const steps = definition.steps.map(listStep);
  const graph = definition.graph === undefined ? null : readDefinitionGraph(definition);
  if (definition.graph !== undefined && !graph) {
    rows.push({ title: "Steps", says: "This dashboard cannot read the workflow paths." });
  } else {
    if (graph) {
      const first = steps.find((s) => stepId(s.raw) === graph.entryStepId)!;
      rows.push({
        title: "Path",
        says: `Each run follows one path, starting at step ${first.index + 1}.`,
      });
    }
    const indices = new Map(steps.map((s) => [stepId(s.raw), s.index + 1]));
    const exit = steps.find((s) => s.type === "exit");
    for (const step of steps) {
      const id = stepId(step.raw);
      const transition = graph && id !== undefined ? outgoing(graph, id) : undefined;
      let next = "";
      if (transition && "yes" in transition)
        next = branchPaths(graph!, id!, definition.steps) ?? "";
      else if (transition && "next" in transition)
        next =
          transition.next === null
            ? "The run completes."
            : `Next: step ${indices.get(transition.next)}.`;
      else if (!graph && exit && step.index > exit.index)
        next = "This step follows an exit and never runs.";
      rows.push({
        title: `Step ${step.index + 1}`,
        step: step.index,
        says: (
          <>
            {step.known?.type === "send_email" ? (
              <>
                Send email to the customer (send step <AuthorText mono>{step.known.id}</AuthorText>
                ).
              </>
            ) : step.known?.type === "if_else" ? (
              <StepContent step={step.raw} mode="view" />
            ) : (
              <StepSummary step={step.raw} />
            )}
            {step.known?.type === "condition" && " The run exits if the condition is not met."}
            {next && ` ${next}`}
          </>
        ),
      });
    }
    if (!steps.length) rows.push({ title: "Steps", says: "This version has no steps." });
  }
  const linked = (items: readonly Row[]) => (
    <LinkedRows
      rows={items}
      definition={definition}
      stepLink={stepLink}
      openStepsInNewTab={openStepsInNewTab}
    />
  );
  const firstStep = rows.findIndex((row) => row.step !== undefined);
  return (
    <>
      {openStepsInNewTab && (
        <p>Step links open the saved version in a new tab so you can return to this preview.</p>
      )}
      {steps.length > MAX_NAMED_STEPS && firstStep >= 0 ? (
        <>
          {linked(rows.slice(0, firstStep))}
          <details>
            <summary>Review all {steps.length} steps</summary>
            {linked(rows.slice(firstStep))}
          </details>
        </>
      ) : (
        linked(rows)
      )}
    </>
  );
}

function LinkedRows({
  rows,
  definition,
  stepLink,
  openStepsInNewTab = false,
}: {
  rows: readonly Row[];
  definition: FlowDefinition;
  stepLink: (stepId: string) => To;
  openStepsInNewTab?: boolean;
}) {
  const rowsId = useId();
  const keys = stepKeys(definition.steps);
  /**
   * The link that shows the step at `index`, described by its row's title, so two links to one
   * step differ; none when the address could not open it.
   */
  function showStep(index: number | undefined, titleId: string): ReactNode {
    if (index === undefined) return null;
    const id = stepId(definition.steps[index]);
    if (id === undefined || stepKeyOfId(keys, id) === null) return null;
    return (
      <Link
        target={openStepsInNewTab ? "_blank" : undefined}
        rel={openStepsInNewTab ? "noreferrer" : undefined}
        to={stepLink(id)}
        aria-describedby={titleId}
      >{`Show step ${index + 1}`}</Link>
    );
  }

  return (
    <dl className="in-short-rows">
      {rows.map((row, index) => {
        const titleId = `${rowsId}-${index}`;
        const link = showStep(row.step, titleId);
        return (
          <div className="in-short-row" key={row.title}>
            <dt id={titleId}>{row.title}</dt>
            <dd>{row.says}</dd>
            {link === null ? null : <dd className="in-short-link">{link}</dd>}
          </div>
        );
      })}
    </dl>
  );
}

function graphRows(graph: DefinitionGraph, steps: readonly ListedStep[]): Row[] {
  const raw = steps.map((step) => step.raw);
  const forks = steps.filter((step) => step.type === "if_else");
  const [firstFork] = forks;
  const exits = steps.filter((step) => step.type === "exit");
  const [firstExit] = exits;
  const rows: Row[] = [
    {
      title: "Steps",
      says: `${steps.length} steps across the workflow. Each run follows one path.`,
    },
  ];
  if (firstFork) {
    const paths = branchPaths(graph, stepId(firstFork.raw)!, raw);
    rows.push({
      title: "If/Else",
      says: `Step ${firstFork.index + 1}. ${paths}${forks.length > 1 ? ` There are ${forks.length - 1} more If/Else steps.` : ""}`,
      step: firstFork.index,
    });
  }
  const chain: Chain = { steps, exit: undefined };
  if (ofType(chain, "condition").length > 0) rows.push(conditionsRow(chain));
  if (firstExit) {
    rows.push({
      title: "Exit",
      says:
        exits.length === 1
          ? "One path has an Exit step."
          : `${exits.length} paths have Exit steps.`,
      step: firstExit.index,
    });
  }
  rows.push(sendsRow(chain));
  return rows;
}

function listStep(raw: unknown, index: number): ListedStep {
  if (!isObject(raw)) return { index, raw: {}, known: null, type: null };
  return {
    index,
    raw,
    known: asKnownStep(raw),
    type: typeof raw.type === "string" ? raw.type : null,
  };
}

function ofType({ steps }: Chain, type: StepType): ListedStep[] {
  return steps.filter((step) => step.type === type);
}

/** How many of `steps` come after the exit, so never run. */
function afterExit({ exit }: Chain, steps: readonly ListedStep[]): number {
  return exit === undefined ? 0 : steps.filter((step) => step.index > exit.index).length;
}

function triggerRow(trigger: FlowDefinition["trigger"]): Row {
  const event = isObject(trigger) ? asEventTrigger(trigger) : null;
  if (event !== null) {
    // core/src/commands/events.ts: a customer whose run is still going is not entered again.
    return {
      title: "Trigger",
      says: (
        <>
          A run starts each time <AuthorText mono>{event.event}</AuthorText> is received, except for
          a customer whose earlier run of this workflow is still going.
        </>
      ),
    };
  }
  const once = asOnceTrigger(trigger);
  if (once)
    return {
      title: "Trigger",
      says: (
        <>
          Once at <AuthorText>{once.at}</AuthorText> (<AuthorText mono>{once.timezone}</AuthorText>)
          for <AuthorText>{audienceWords(once.recipients)}</AuthorText>.
        </>
      ),
    };
  const type = isObject(trigger) && typeof trigger.type === "string" ? trigger.type : null;
  return {
    title: "Trigger",
    says:
      type === null ? (
        "A trigger this dashboard cannot read, with no type."
      ) : (
        <>
          A trigger this dashboard cannot read, of type <AuthorText mono>{type}</AuthorText>.
        </>
      ),
  };
}

function stepsRow({ steps }: Chain): Row {
  if (steps.length === 0) return { title: "Steps", says: "None." };
  const named = steps.length <= MAX_NAMED_STEPS ? steps : steps.slice(0, MAX_NAMED_STEPS - 1);
  const words = named.map((step) => stepInWords(step.raw));
  if (named.length < steps.length) words.push(`${steps.length - named.length} more`);
  const says =
    steps.length === 1
      ? `1 step: ${words[0]!}.`
      : `${steps.length} steps, in order: ${listWords(words)}.`;
  return { title: "Steps", says, step: 0 };
}

function conditionsRow(chain: Chain): Row {
  const conditions = ofType(chain, "condition");
  const [first, ...more] = conditions;
  if (first === undefined) return { title: "Conditions", says: "None." };
  const at = `Step ${first.index + 1}`;
  const check =
    first.known?.type === "condition" ? (
      <>
        {at} goes on only if <ConditionValue step={first.known} />; otherwise the run exits.
      </>
    ) : (
      `${at} is a condition this dashboard cannot read.`
    );
  const others = more.map((step) => String(step.index + 1));
  const unrun = afterExit(chain, conditions);
  return {
    title: "Conditions",
    says: (
      <>
        {check}
        {others.length === 0
          ? null
          : others.length === 1
            ? ` Step ${others[0]!} is a condition too; the run exits if it does not hold.`
            : ` Steps ${listWords(others)} are conditions too; the run exits at any that does not hold.`}
        {neverRuns(unrun, conditions.length, "runs", "run")}
      </>
    ),
    step: first.index,
  };
}

/**
 * That `count` of `total` steps come after the exit: " It is after the exit, so it never runs."
 * with the verb `one` or `many`, or nothing when none do.
 */
function neverRuns(count: number, total: number, one: string, many: string): string {
  if (count === 0) return "";
  if (total === 1) return ` It is after the exit, so it never ${one}.`;
  return count === 1
    ? ` 1 of them is after the exit, so it never ${one}.`
    : ` ${count} of them are after the exit, so they never ${many}.`;
}

/** What a condition checks; an equals with no value set says so rather than end mid-sentence. */
function ConditionValue({ step }: { step: StepOf<"condition"> }) {
  if (step.value === undefined && needsValue(step.operator)) {
    return (
      <>
        <ConditionCheck step={step} /> no value
      </>
    );
  }
  return <ConditionCheck step={step} />;
}

function exitRow(chain: Chain): Row {
  const { steps, exit } = chain;
  if (exit === undefined) {
    return {
      title: "Exit",
      says:
        ofType(chain, "condition").length === 0
          ? "None: a run ends after its last step."
          : "None: a run ends after its last step, or at a condition that does not hold.",
    };
  }
  const after = steps.length - exit.index - 1;
  const conditionBefore = ofType(chain, "condition").some((step) => step.index < exit.index);
  const neverRun =
    after === 0
      ? ""
      : after === 1
        ? " The step after it never runs."
        : ` The ${after} steps after it never run.`;
  return {
    title: "Exit",
    says: conditionBefore
      ? `The run exits at step ${exit.index + 1}, or earlier at a condition that does not hold.${neverRun}`
      : `The run exits at step ${exit.index + 1}.${neverRun}`,
    step: exit.index,
  };
}

/** A send step in the Sends row: its subject and its sender, both the author's. */
function SendWords({ step }: { step: ListedStep }) {
  if (step.known?.type !== "send_email") return "one this dashboard cannot read";
  const { subject, from } = step.known;
  return (
    <>
      {subject === "" ? (
        "one with no subject"
      ) : (
        <>
          {/* The tint marks the subject on screen; the quotes do for a screen reader and a copy. */}
          <span className="visually-hidden">“</span>
          <AuthorText>{subject}</AuthorText>
          <span className="visually-hidden">”</span>
        </>
      )}
      {from === "" ? (
        " with no sender"
      ) : (
        <>
          {" "}
          from <AuthorText mono>{from}</AuthorText>
        </>
      )}
    </>
  );
}

function sendsRow(chain: Chain): Row {
  // Every send step counts, as for "sends email" and approval (isSendingDefinition), including
  // one this dashboard cannot read, which may still send.
  const sends = ofType(chain, "send_email");
  const [first] = sends;
  if (first === undefined) return { title: "Sends", says: "None: this version sends no email." };
  const named = sends.slice(0, MAX_NAMED_SENDS);
  const items: ReactNode[] = named.map((step) => <SendWords step={step} />);
  if (named.length < sends.length) items.push(`${sends.length - named.length} more`);
  return {
    title: "Sends",
    says: (
      <>
        {sends.length === 1 ? "1 email: " : `${sends.length} emails: `}
        <ListOf items={items} />.{neverRuns(afterExit(chain, sends), sends.length, "sends", "send")}
      </>
    ),
    step: first.index,
  };
}

/**
 * Items in a sentence, as `listWords` writes names: "a, b, and c". The formatter lists their
 * positions, and each position is replaced by its item.
 */
function ListOf({ items }: { items: readonly ReactNode[] }) {
  return listParts(items.map((_, index) => String(index))).map((part, index) => (
    <Fragment key={index}>
      {part.type === "element" ? items[Number(part.value)] : part.value}
    </Fragment>
  ));
}
