// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/Button";
import { useRereadAfterRefusal } from "../workspaces/reread";
import { workspacesErrorCode, type WorkspacesErrorCode } from "../workspaces/workspaces-client";
import type { Page } from "./project-client";
import { readRefusal } from "./refusals";

export interface PagedList<T> {
  /** The first page's rows, then each page's read since, in order. */
  items: T[];
  /** Whether the list has rows after these. */
  hasMore: boolean;
  /**
   * How many rows the last page Load more read added, null before it answers. A list the API
   * filters a page at a time can read a page with none.
   */
  added: number | null;
  status: "idle" | "loading" | "error";
  /** The refusal of the failed page, or null for a failure such as the network's. */
  code: WorkspacesErrorCode | null;
  loadMore: () => void;
}

interface ListState<T> {
  /** The first page the rows start with; another one starts the list afresh. */
  first: Page<T>;
  items: T[];
  nextCursor: string | null;
  added: number | null;
  status: PagedList<T>["status"];
  code: WorkspacesErrorCode | null;
}

function startFrom<T>(first: Page<T>): ListState<T> {
  return {
    first,
    items: first.items,
    nextCursor: first.nextCursor,
    added: null,
    status: "idle",
    code: null,
  };
}

/**
 * A list read a page at a time: `first`, then each page `readNext` answers for the
 * cursor of the page before. A new `first`, such as the first page read again, starts
 * the list afresh, and a page that answers for the list before it is dropped; another
 * workspace mounts the page afresh (the shell keys it by workspace), so pages read for
 * one project never join another's. A refusal reads again what it may have changed,
 * as the first read does.
 */
export function usePagedList<T>(
  first: Page<T>,
  readNext: (cursor: string) => Promise<Page<T>>,
): PagedList<T> {
  const reread = useRereadAfterRefusal();
  const [stored, setList] = useState(() => startFrom(first));
  // A new first page replaces the rows during this render (React's "adjusting state when a prop changes").
  let list = stored;
  if (stored.first !== first) {
    list = startFrom(first);
    setList(list);
  }

  function loadMore() {
    const cursor = list.nextCursor;
    if (cursor === null || list.status === "loading") return;
    setList({ ...list, added: null, status: "loading", code: null });
    // Each answer applies only to the list it was read for.
    const forList = (change: (shown: ListState<T>) => ListState<T>) =>
      setList((shown) => (shown.first === first ? change(shown) : shown));
    readNext(cursor).then(
      (page) =>
        forList((shown) => ({
          ...shown,
          items: [...shown.items, ...page.items],
          nextCursor: page.nextCursor,
          added: page.items.length,
          status: "idle",
          code: null,
        })),
      (error: unknown) => {
        forList((shown) => ({ ...shown, status: "error", code: workspacesErrorCode(error) }));
        reread(error);
      },
    );
  }

  return {
    items: list.items,
    hasMore: list.nextCursor !== null,
    added: list.added,
    status: list.status,
    code: list.code,
    loadMore,
  };
}

/**
 * Under a list read a page at a time: how many rows it shows, and Load more while
 * there are more. A list whose API filters each page it reads can get a page with no rows; it
 * says what such a page means with `afterEmptyPage`. A failed page keeps the rows and says why
 * above Load more, which reads it again. The one button keeps the focus while it reads and after
 * a failure, and hands it to the status line once the last page is in.
 */
export function LoadMore<T>({
  list,
  noun,
  afterEmptyPage,
}: {
  list: PagedList<T>;
  /** What the list holds, one and many, such as ["customer", "customers"]. */
  noun: readonly [string, string];
  /** What the status line says after a page that added no rows, with the rows shown then. */
  afterEmptyPage?: (state: { shown: number; hasMore: boolean }) => string;
}) {
  const count = useRef<HTMLParagraphElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const hadFocus = useRef(false);
  const shown = list.items.length;
  const loading = list.status === "loading";

  useEffect(() => {
    // The button the focus was on is gone after the last page: the focus would fall to the page.
    const dropped = document.activeElement === null || document.activeElement === document.body;
    if (!list.hasMore && hadFocus.current && dropped) count.current?.focus();
    hadFocus.current = false;
  }, [list.hasMore, shown]);

  const words = shown === 1 ? noun[0] : noun[1];
  const line = [
    shown === 0
      ? null
      : list.hasMore
        ? `Showing ${shown} ${words}.`
        : `All ${shown} ${words} shown.`,
    list.added === 0 && afterEmptyPage !== undefined
      ? afterEmptyPage({ shown, hasMore: list.hasMore })
      : null,
  ]
    .filter((part) => part !== null)
    .join(" ");
  if (line === "" && !list.hasMore) return null;
  return (
    <div className="load-more">
      {/* Kept while empty: a live region must be in the page before its words change, or a
          screen reader may not say them. */}
      <p className="muted numeric load-more-status" role="status" tabIndex={-1} ref={count}>
        {line}
      </p>
      {list.status === "error" ? (
        <p className="form-error" role="alert">
          {`Could not load more ${noun[1]}. ${readRefusal(list.code)}`}
        </p>
      ) : null}
      {list.hasMore ? (
        <Button
          ref={button}
          // Not `disabled`: a disabled button would drop the focus while the page reads.
          aria-disabled={loading}
          onClick={() => {
            hadFocus.current = document.activeElement === button.current;
            list.loadMore();
          }}
        >
          {loading ? "Loading more…" : `Load more ${noun[1]}`}
        </Button>
      ) : null}
    </div>
  );
}
