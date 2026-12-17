// SPDX-License-Identifier: AGPL-3.0-only
import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type KeyboardEventHandler,
  type ReactNode,
} from "react";
import type { GraphNode, WorkflowGraph } from "../graph/graph";
import type { Layout } from "../graph/layout";
import { linesBetween, type Box, type Line } from "./lines";

// The diagram's renderer (ADR 0065): it draws a laid-out graph and knows no node type, registry
// or definition. The nodes are an ordered list in run order, each item placed in its cell of a
// CSS grid; the edges are one SVG behind them, drawn from the measured boxes of the items, and
// decoration only. Zoom scales the grid; panning is the canvas's own scroll. Only this
// directory would change if a diagram library replaced it.

/** The zoom levels, from the smallest. */
export const ZOOM_LEVELS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5] as const;

export interface CanvasProps {
  /** The list's accessible name. */
  label: string;
  graph: WorkflowGraph;
  layout: Layout;
  /** The content of a trigger's or step's item: its node, and what stands under it. */
  renderNode: (key: string) => ReactNode;
  /** Attributes of a trigger's or step's item, such as data attributes a view reads. */
  itemProps?: (key: string) => HTMLAttributes<HTMLLIElement> & Record<`data-${string}`, unknown>;
  /** What an end says: "The run completes." or "Exits". */
  endWords: Record<"completes" | "exits", string>;
  /** What stands at the start of the toolbar, before the zoom controls. */
  toolbarStart?: ReactNode;
  onKeyDown?: KeyboardEventHandler<HTMLOListElement>;
}

export function Canvas({
  label,
  graph,
  layout,
  renderNode,
  itemProps,
  endWords,
  toolbarStart,
  onKeyDown,
}: CanvasProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLOListElement>(null);
  const [zoom, setZoom] = useState(1);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [lines, setLines] = useState<Line[]>([]);

  // Measure after each render, as a node's counts arrive, and whenever the grid's size changes,
  // as when fonts load or the canvas narrows. The grid's size is its own, never the zoomed
  // stage's (components.css), and state changes only when what is drawn changes, so measuring
  // never feeds itself.
  const measure = useRef(() => {});
  measure.current = () => {
    const element = grid.current;
    if (element === null) return;
    const next = edgeLines(element, graph, layout);
    setLines((current) => (sameLines(current, next) ? current : next));
    const natural = { width: element.offsetWidth, height: element.offsetHeight };
    setSize((current) =>
      current?.width === natural.width && current.height === natural.height ? current : natural,
    );
  };
  useLayoutEffect(() => measure.current());
  useLayoutEffect(() => {
    const element = grid.current;
    if (element === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure.current());
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const at = ZOOM_LEVELS.indexOf(zoom as (typeof ZOOM_LEVELS)[number]);
  const fit = () => {
    const element = viewport.current;
    // The viewport's width less its padding: the room the diagram has.
    const style = element === null ? null : getComputedStyle(element);
    const available =
      element === null || style === null
        ? 0
        : element.clientWidth -
          (parseFloat(style.paddingLeft) || 0) -
          (parseFloat(style.paddingRight) || 0);
    const natural = grid.current?.offsetWidth ?? 0;
    setZoom(
      available === 0 || natural === 0
        ? 1
        : Math.max(ZOOM_LEVELS[0], Math.min(1, available / natural)),
    );
  };
  const step = (by: 1 | -1) => {
    const next =
      at >= 0
        ? ZOOM_LEVELS[at + by]
        : by > 0
          ? ZOOM_LEVELS.find((level) => level > zoom)
          : ZOOM_LEVELS.findLast((level) => level < zoom);
    if (next !== undefined) setZoom(next);
  };

  const columns = layout.columns
    .map((column) => (column.endsOnly ? "var(--diagram-end-width)" : "var(--diagram-node-width)"))
    .join(" ");
  const zoomed = zoom !== 1 && size !== null;
  // Custom properties the style sheet reads (CSSOM, so the CSP allows them): a narrow canvas
  // ignores them, as it has nothing to zoom.
  const stage = (
    zoomed
      ? {
          "--diagram-zoom": zoom,
          "--diagram-stage-width": `${size.width * zoom}px`,
          "--diagram-stage-height": `${size.height * zoom}px`,
        }
      : undefined
  ) as CSSProperties | undefined;

  return (
    <div className="diagram-canvas" data-branched={graph.branched ? "" : undefined}>
      <div className="flow-toolbar" role="toolbar" aria-label="Diagram">
        {toolbarStart}
        <div className="diagram-zoom">
          <button
            type="button"
            className="diagram-zoom-button"
            aria-label="Zoom out"
            disabled={zoom <= ZOOM_LEVELS[0]}
            onClick={() => step(-1)}
          >
            <span aria-hidden="true">−</span>
          </button>
          <span className="diagram-zoom-level" role="status">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="diagram-zoom-button"
            aria-label="Zoom in"
            disabled={zoom >= ZOOM_LEVELS[ZOOM_LEVELS.length - 1]!}
            onClick={() => step(1)}
          >
            <span aria-hidden="true">+</span>
          </button>
          <button type="button" className="diagram-zoom-button diagram-fit" onClick={fit}>
            <span aria-hidden="true">Fit</span>
            <span className="visually-hidden">Fit to width</span>
          </button>
        </div>
      </div>
      <div className="diagram-viewport" ref={viewport}>
        <div className="diagram-stage" data-zoomed={zoomed ? "" : undefined} style={stage}>
          <div className="diagram-scaled">
            <ol
              className="diagram-grid"
              ref={grid}
              aria-label={label}
              onKeyDown={onKeyDown}
              style={{ gridTemplateColumns: columns }}
            >
              {graph.nodes.map((node) => (
                <GridItem
                  key={node.key}
                  node={node}
                  cell={layout.cells.get(node.key)}
                  endWords={endWords}
                  itemProps={itemProps}
                >
                  {node.kind === "end" ? null : renderNode(node.key)}
                </GridItem>
              ))}
            </ol>
            <div className="diagram-edges" aria-hidden="true">
              <svg className="diagram-lines" width={size?.width ?? 0} height={size?.height ?? 0}>
                {lines.map((line) => (
                  <path key={line.key} d={line.path} />
                ))}
              </svg>
              {lines.map((line) =>
                line.label === undefined ? null : (
                  <span
                    key={line.key}
                    className="diagram-edge-label"
                    style={{ left: line.label.x, top: line.label.y }}
                  >
                    {line.label.text}
                  </span>
                ),
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function GridItem({
  node,
  cell,
  endWords,
  itemProps,
  children,
}: {
  node: GraphNode;
  cell: { column: number; row: number } | undefined;
  endWords: CanvasProps["endWords"];
  itemProps: CanvasProps["itemProps"];
  children: ReactNode;
}) {
  const place = {
    gridColumn: (cell?.column ?? 0) + 1,
    gridRow: (cell?.row ?? 0) + 1,
  };
  if (node.kind === "end") {
    // An exit at a split is decoration: its node already says where not met goes. The run's
    // completion is the list's last item, as in the chain.
    return (
      <li
        className="diagram-end"
        data-diagram-key={node.key}
        data-end={node.end}
        aria-hidden={node.end === "exits" ? true : undefined}
        style={place}
      >
        <span className="diagram-end-pill">{endWords[node.end]}</span>
      </li>
    );
  }
  return (
    <li
      className="diagram-item"
      data-diagram-key={node.key}
      style={place}
      {...itemProps?.(node.key)}
    >
      {children}
    </li>
  );
}

/** The lines of the drawn edges, between the boxes of the items shown. */
function edgeLines(grid: HTMLElement, graph: WorkflowGraph, layout: Layout): Line[] {
  const boxes = new Map<string, Box>();
  for (const item of grid.querySelectorAll<HTMLElement>(":scope > [data-diagram-key]")) {
    // An item the style sheet hides, as the ends beside a narrow diagram, has no line.
    if (getComputedStyle(item).display === "none") continue;
    // An end's line meets its pill, not the whole width of its cell.
    const target = item.querySelector<HTMLElement>(".diagram-end-pill") ?? item;
    // The pill's offsets are from its item, which is positioned (components.css).
    const left = item.offsetLeft + (target === item ? 0 : target.offsetLeft);
    const top = item.offsetTop + (target === item ? 0 : target.offsetTop);
    const width = target.offsetWidth;
    const height = target.offsetHeight;
    boxes.set(item.dataset.diagramKey!, {
      left,
      right: left + width,
      x: left + width / 2,
      top,
      bottom: top + height,
      y: top + height / 2,
    });
  }
  return linesBetween(boxes, graph.edges, layout);
}

function sameLines(a: readonly Line[], b: readonly Line[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
