// SPDX-License-Identifier: AGPL-3.0-only
import type { PagePosition, PageRead } from "@customer-lite/core";
import type { Kysely, RawBuilder } from "kysely";
import type { DB } from "./schema";

/**
 * The two queries of a page read through a scan limit (message-list.ts, run-list.ts). `stop`
 * reads, from the order's index alone, the last row the page may read and the row after it; it
 * is null when the order serves every filter. `rows` reads the page's matching rows, no further
 * than `end` when it is not null.
 */
export interface ScannedPageQueries<Row> {
  stop: RawBuilder<{ created_at: number; id: string }> | null;
  rows: (end: PagePosition | null) => RawBuilder<Row>;
}

/**
 * Reads a page through `reads`. When `stop` finds a row after the last one the page may read,
 * the order goes on, so the page stops at that last row and says so in `stoppedAt`.
 */
export async function readScannedPage<Row, Item>(
  db: Kysely<DB>,
  reads: ScannedPageQueries<Row>,
  fromRow: (row: Row) => Item,
): Promise<PageRead<Item>> {
  const ends = reads.stop === null ? [] : (await reads.stop.execute(db)).rows;
  const stoppedAt = ends.length === 2 ? { at: ends[0]!.created_at, id: ends[0]!.id } : null;
  const { rows } = await reads.rows(stoppedAt).execute(db);
  return { rows: rows.map(fromRow), stoppedAt };
}
