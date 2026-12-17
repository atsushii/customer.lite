// SPDX-License-Identifier: AGPL-3.0-only
import { useRef } from "react";
import { Chain, ChainItem } from "./chain";
import { COMPLETES_KEY } from "./graph/graph";
import { useViewSelection, viewItems, type ViewProps } from "./view-items";

export type { Comparison, StepRequest } from "./view-items";

/**
 * View mode of the chain (DESIGN.md, "Workflow steps", view mode): the items of `viewItems` as
 * one vertical chain, each node's panel under or beside it.
 */
export function ChainView({ label, openStep, ...props }: ViewProps) {
  const container = useRef<HTMLDivElement>(null);
  const items = viewItems(props);
  const selection = useViewSelection(
    container,
    items.steps.map((step) => step.key),
    openStep,
  );
  return (
    <Chain
      container={container}
      mode="view"
      label={label}
      stepCount={items.steps.length}
      open={selection.selected !== null}
      above={items.above}
      summary={items.summary}
      completes={
        !items.unsupportedPaths && items.graph.nodes.some((node) => node.key === COMPLETES_KEY)
      }
    >
      {[items.trigger, ...items.steps].map((shown) => (
        <ChainItem
          key={shown.key}
          itemKey={shown.key}
          {...shown.item}
          {...selection.of(shown.key)}
          connector={shown.connectorLabel}
          disconnected={items.unsupportedPaths}
          aside={shown.aside}
        >
          {shown.content}
        </ChainItem>
      ))}
    </Chain>
  );
}
