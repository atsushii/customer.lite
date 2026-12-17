// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useRef, type ReactNode } from "react";
import { Canvas } from "./canvas/Canvas";
import {
  ChainNode,
  DiagramEmailPreviewButton,
  closesPanel,
  itemAttributes,
  moveBetweenNodes,
  NodePanel,
} from "./chain";
import { layout } from "./graph/layout";
import { useViewSelection, viewItems, type ViewProps } from "./view-items";

/**
 * View mode as a diagram (DESIGN.md, "Workflow steps", ADR 0065): the same items as the chain,
 * laid out from the definition as a tree from the trigger, with the selected node's panel
 * beside the diagram, or under it in a narrow flow.
 */
export function DiagramView({
  label,
  openStep,
  toolbarStart,
  ...props
}: ViewProps & {
  /** What stands at the start of the diagram's toolbar, such as the choice of view. */
  toolbarStart?: ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const items = viewItems(props);
  const { graph } = items;
  const byKey = new Map([items.trigger, ...items.steps].map((item) => [item.key, item]));
  const selection = useViewSelection(
    container,
    items.steps.map((step) => step.key),
    openStep,
  );
  // The graph is built afresh each render, and laying out 50 steps takes about a millisecond.
  const placed = layout(graph);
  const panelId = useId();
  const selected = selection.selected === null ? undefined : byKey.get(selection.selected);

  return (
    <div
      className="flow diagram"
      ref={container}
      data-mode="view"
      onKeyDown={(event) => {
        // On the selected node or in its panel.
        if (selected !== undefined && closesPanel(event, selected.key)) {
          selection.of(selected.key).onClose();
        }
      }}
    >
      {items.above}
      <div className="diagram-columns" data-open={selected === undefined ? undefined : ""}>
        {items.summary}
        <Canvas
          label={label}
          graph={graph}
          layout={placed}
          toolbarStart={toolbarStart}
          endWords={{ completes: "The run completes.", exits: "Exits" }}
          onKeyDown={(event) => moveBetweenNodes(event, container)}
          itemProps={(key) => {
            const shown = byKey.get(key);
            return shown === undefined
              ? {}
              : itemAttributes(key, shown.item, selection.selected === key);
          }}
          renderNode={(key) => {
            const shown = byKey.get(key);
            if (shown === undefined) return null;
            const own = selection.of(key);
            return (
              <>
                <ChainNode
                  {...shown.item.node}
                  panelId={own.selected ? panelId : undefined}
                  onToggle={own.onToggle}
                />
                <DiagramEmailPreviewButton
                  item={shown.item}
                  selected={own.selected}
                  onOpen={() => selection.open(key, "preview")}
                />
                {shown.aside == null ? null : <div className="flow-aside">{shown.aside}</div>}
              </>
            );
          }}
        />
        {selected === undefined ? null : (
          <NodePanel
            key={`${selected.key} ${selection.of(selected.key).opened}`}
            id={panelId}
            {...selected.item.panel}
            initialView={selection.initialView}
            onClose={selection.of(selected.key).onClose}
          >
            {selected.content}
          </NodePanel>
        )}
      </div>
    </div>
  );
}
