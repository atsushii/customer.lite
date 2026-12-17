// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { RawJson } from "./AuthorText";
import type { Live, RawObject, StepProps } from "./definition";
import { InLive } from "./InLive";
import type { ContentProps } from "./nodes/contract";
import {
  knownLabel,
  readStep,
  stepTypeLabel,
  WORKFLOW_NODES,
  type WorkflowNodes,
} from "./nodes/registry";

// A trigger or step drawn by its node type, whichever type it is (ADR 0065): the views draw
// steps through these and never name a node type. A step the dashboard cannot read is drawn
// by the unknown node.

/** The trigger's one line: on its node, and at the top of its content. */
export function TriggerSummary({ trigger }: { trigger: RawObject }) {
  const { Summary } = WORKFLOW_NODES.trigger;
  return <Summary trigger={trigger} />;
}

/** The trigger in full. */
export function TriggerStep(props: StepProps<RawObject>) {
  const { Content } = WORKFLOW_NODES.trigger;
  return <Content {...props} />;
}

/** A step's one line on its node: the wait, the condition, the subject, or what it is. */
export function StepSummary({
  step,
  nodes = WORKFLOW_NODES,
}: {
  step: RawObject;
  nodes?: WorkflowNodes;
}): ReactNode {
  const read = readStep(step, nodes);
  if (read === null) {
    const { Summary } = nodes.unknown;
    return <Summary step={step} knownLabel={knownLabel(step, nodes)} />;
  }
  const { Summary } = read.node;
  return <Summary step={read.step} />;
}

/** A step as its node names it: "Delay. Wait 3 days". */
export function StepLine({
  step,
  nodes = WORKFLOW_NODES,
}: {
  step: RawObject;
  nodes?: WorkflowNodes;
}) {
  return (
    <>
      {stepTypeLabel(step, nodes)}. <StepSummary step={step} nodes={nodes} />
    </>
  );
}

/** The line under a step's node name that its type adds, such as a send step's sender. */
export function stepDetail(step: RawObject, nodes: WorkflowNodes = WORKFLOW_NODES): ReactNode {
  const read = readStep(step, nodes);
  return read?.node.detail?.(read.step) ?? null;
}

/** A step the dashboard cannot read, shown raw. */
export function UnknownStep(props: StepProps<RawObject>) {
  const { Content } = WORKFLOW_NODES.unknown;
  return <Content {...props} knownLabel={knownLabel(props.step, WORKFLOW_NODES)} />;
}

/**
 * The step's content by its type: the unknown node's for one this dashboard cannot read. A
 * live step of the same readable type is compared value by value; any other is shown whole
 * above it.
 */
export function StepContent({
  step,
  fullBody,
  live,
  nodes = WORKFLOW_NODES,
  ...props
}: ContentProps<RawObject> & { nodes?: WorkflowNodes }) {
  const read = readStep(step, nodes);
  const liveRead = live === undefined ? null : readStep(live.step, nodes);
  if (live !== undefined && (read === null || liveRead?.node !== read.node)) {
    return (
      <>
        <InLive version={live.version}>
          <StepLine step={live.step} nodes={nodes} />
        </InLive>
        {liveRead === null ? (
          <RawJson summary={`Raw step in live v${live.version}`} value={live.step} />
        ) : null}
        <StepContent step={step} fullBody={fullBody} nodes={nodes} {...props} />
      </>
    );
  }
  if (read === null) {
    const { Content } = nodes.unknown;
    return <Content step={step} knownLabel={knownLabel(step, nodes)} {...props} />;
  }
  const { Content } = read.node;
  const sameTypeLive: Live<RawObject> | undefined =
    live === undefined || liveRead === null
      ? undefined
      : { version: live.version, step: liveRead.step };
  return <Content step={read.step} fullBody={fullBody} live={sameTypeLive} {...props} />;
}
