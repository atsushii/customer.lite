// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { LabelledValues } from "./labelled-values";

/**
 * A dense table with a caption for screen readers. With no rows it keeps its
 * header, so the reader sees what the list will hold, and shows `empty` below.
 * `rowKeys` names each row, so a row keeps its elements, and the focus in them,
 * when a row above it is removed. `currentRow`, one of `rowKeys`, marks the row
 * whose item the page shows, such as the version on screen. Every cell is under its
 * column's header, so the cells are `LabelledValues`.
 *
 * `stackWhenNarrow` is for a table whose columns do not fit a phone: where its frame is narrow
 * it shows each row as a block, the first cell over the others and each of them after its
 * column's name (`data-label`, shown by CSS), instead of scrolling sideways. Some browsers
 * drop a table's semantics when CSS lays its elements out as blocks, so a stacking table's
 * elements carry their roles explicitly, at every width.
 */
export function Table({
  caption,
  columns,
  rows,
  empty,
  rowKeys,
  currentRow,
  stackWhenNarrow = false,
}: {
  caption: string;
  columns: readonly string[];
  rows: readonly ReactNode[][];
  empty: ReactNode;
  rowKeys?: readonly string[];
  currentRow?: string;
  stackWhenNarrow?: boolean;
}) {
  const explicitRole = (name: string) => (stackWhenNarrow ? name : undefined);
  return (
    <div className={stackWhenNarrow ? "table-wrap table-stack" : "table-wrap"}>
      <table className="table" role={explicitRole("table")}>
        <caption className="visually-hidden">{caption}</caption>
        <thead role={explicitRole("rowgroup")}>
          <tr role={explicitRole("row")}>
            {columns.map((column) => (
              <th key={column} scope="col" role={explicitRole("columnheader")}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role={explicitRole("rowgroup")}>
          <LabelledValues>
            {rows.map((cells, row) => (
              <tr
                key={rowKeys?.[row] ?? row}
                role={explicitRole("row")}
                aria-current={
                  currentRow !== undefined && rowKeys?.[row] === currentRow ? "true" : undefined
                }
              >
                {cells.map((cell, column) => {
                  // The first cell names the row, over the others, so it has no label.
                  const labelled = stackWhenNarrow && column > 0;
                  return (
                    <td
                      key={column}
                      role={explicitRole("cell")}
                      data-label={labelled ? columns[column] : undefined}
                    >
                      {/* Beside its label where the table stacks; a cell with nothing stays empty. */}
                      {labelled && cell != null ? (
                        <div className="table-cell-value">{cell}</div>
                      ) : (
                        cell
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </LabelledValues>
        </tbody>
      </table>
      {rows.length === 0 ? empty : null}
    </div>
  );
}
