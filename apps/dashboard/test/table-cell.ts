// SPDX-License-Identifier: AGPL-3.0-only
/** The cell of `row` under the column headed `header`, so a test reads its own column only. */
export function cellUnder(row: HTMLElement, header: string): HTMLElement {
  const headers = [...row.closest("table")!.querySelectorAll("thead th")].map(
    (th) => th.textContent,
  );
  const at = headers.indexOf(header);
  if (at < 0) throw new Error(`No column headed ${header}.`);
  return row.querySelectorAll<HTMLElement>(":scope > td")[at]!;
}
