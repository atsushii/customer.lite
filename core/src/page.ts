// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A place in a newest-first list: the time and ID of the last row a page
 * returned. The next page holds the rows before it, older first by time, then
 * by ID descending. Rows keep their time, so rows added later never move it.
 */
export interface PagePosition {
  at: number;
  id: string;
}

/** A page of a newest-first list, and where the next page starts, or null after the last. */
export interface Page<T> {
  items: T[];
  next: PagePosition | null;
}

/**
 * What a list's read returns: its rows, and, for a read that stops after a fixed number of rows
 * whether they match or not (ADR 0056's scan limit), where it stopped; null when it read the
 * list to its end.
 */
export interface PageRead<T> {
  rows: T[];
  stoppedAt: PagePosition | null;
}

/**
 * A page of at most `limit` rows. It reads one row more than it returns, so
 * the extra row tells whether a next page exists without reading an empty one.
 * A full page goes on after its last row. A read that stopped before it filled
 * the page goes on where it stopped, so the page can be short, or empty, and
 * still have a next one.
 */
export async function readPage<T>(
  limit: number,
  read: (limit: number) => Promise<T[] | PageRead<T>>,
  positionOf: (row: T) => PagePosition,
): Promise<Page<T>> {
  const answer = await read(limit + 1);
  const { rows, stoppedAt } = Array.isArray(answer) ? { rows: answer, stoppedAt: null } : answer;
  const items = rows.slice(0, limit);
  return { items, next: rows.length > limit ? positionOf(rows[limit - 1]!) : stoppedAt };
}
