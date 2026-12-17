// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from "react";
import { useFocusAfterRender } from "../ui/use-focus-after-render";
import { ChainView } from "./ChainView";
import { readDefinitionGraph } from "./graph/definition-graph";
import { DiagramView } from "./DiagramView";
import type { ViewProps } from "./view-items";

/** Where a viewer's choice of view is kept: a convenience, safe to lose. */
export const WORKFLOW_VIEW_STORAGE_KEY = "customer-lite.workflow-view";

type View = "diagram" | "list";

function storedView(): View {
  try {
    return localStorage.getItem(WORKFLOW_VIEW_STORAGE_KEY) === "list" ? "list" : "diagram";
  } catch {
    return "diagram";
  }
}

function storeView(view: View) {
  try {
    localStorage.setItem(WORKFLOW_VIEW_STORAGE_KEY, view);
  } catch {
    // Not kept: the view still changes for now.
  }
}

/**
 * A workflow version's steps, read-only, as a diagram or as a list (DESIGN.md, "Workflow
 * steps"). The diagram comes first; the list is the same nodes as one chain, and the text
 * alternative. The choice is kept per viewer.
 */
export function WorkflowViews({ openStep, ...props }: ViewProps) {
  const [view, setView] = useState<View>(storedView);
  // A step a link opened opens once: the other view, once chosen, does not open it again.
  const [handled, setHandled] = useState<string | undefined>(undefined);
  const request = openStep?.key === handled ? undefined : openStep;
  // The buttons move with the view they stand over, so the one pressed keeps the focus.
  const { control, focusAfterRender } = useFocusAfterRender();
  const choose = (next: View) => {
    setView(next);
    setHandled(openStep?.key);
    storeView(next);
    focusAfterRender(next);
  };
  if (props.definition.graph !== undefined) {
    return readDefinitionGraph(props.definition) ? (
      <DiagramView {...props} openStep={request} />
    ) : (
      <ChainView {...props} openStep={request} />
    );
  }

  const switcher = (
    <div className="flow-view-switch" role="group" aria-label="View">
      {(["diagram", "list"] as const).map((option) => (
        <button
          key={option}
          ref={control(option)}
          type="button"
          className="flow-view-option"
          aria-pressed={view === option}
          onClick={() => choose(option)}
        >
          {option === "diagram" ? "Diagram" : "List"}
        </button>
      ))}
    </div>
  );
  return view === "diagram" ? (
    <DiagramView {...props} openStep={request} toolbarStart={switcher} />
  ) : (
    <div className="flow-views">
      <div className="flow-toolbar">{switcher}</div>
      <ChainView {...props} openStep={request} />
    </div>
  );
}
