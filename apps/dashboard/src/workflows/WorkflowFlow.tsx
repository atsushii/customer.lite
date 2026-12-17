// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { ChainEditor, type ChainEditing } from "./ChainEditor";
import { ChainView, type Comparison, type StepRequest } from "./ChainView";
import { DiagramView } from "./DiagramView";
import { readDefinitionGraph } from "./graph/definition-graph";
import type { FlowDefinition } from "./definition";

interface FlowCommon {
  definition: FlowDefinition;
  /** The list's accessible name, for a page that shows more than one flow. */
  label?: string;
}

export type FlowProps = FlowCommon &
  (
    | {
        mode: "view";
        /** Content beside a step, such as its counts. */
        stepAside?: ((stepId: string, canWait: boolean) => ReactNode) | undefined;
        /** The version on screen and the live one, to mark what it changed from the live one. */
        compare?: Comparison | undefined;
        /** The step whose panel to open, such as the one a link names. */
        openStep?: StepRequest | undefined;
      }
    | ({ mode: "edit" } & ChainEditing)
  );

/**
 * A workflow's trigger and steps from top to bottom, as a chain of nodes with the selected
 * node's panel. View mode shows each step in full; edit mode edits it there, with controls to
 * add, remove, and reorder steps.
 */
export function WorkflowFlow(props: FlowProps) {
  const label = props.label ?? "Workflow steps";
  if (props.mode === "view") {
    const { mode: _mode, ...viewing } = props;
    return readDefinitionGraph(props.definition) ? (
      <DiagramView {...viewing} label={label} />
    ) : (
      <ChainView {...viewing} label={label} />
    );
  }
  const { mode: _mode, ...editing } = props;
  return <ChainEditor {...editing} label={label} />;
}
