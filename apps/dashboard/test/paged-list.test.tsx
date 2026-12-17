// SPDX-License-Identifier: AGPL-3.0-only
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { SessionProvider } from "../src/auth/session";
import { LoadMore, usePagedList, type PagedList } from "../src/project/paged-list";
import type { Page } from "../src/project/project-client";
import { WorkspacesClientContext, WorkspacesProvider } from "../src/workspaces/current-workspace";
import { deferred, stubClient, stubWorkspaces, TEST_SESSION } from "./render";

function Providers({ children }: { children: ReactNode }) {
  return (
    <SessionProvider client={stubClient(TEST_SESSION)}>
      <WorkspacesClientContext value={stubWorkspaces()}>
        <WorkspacesProvider>{children}</WorkspacesProvider>
      </WorkspacesClientContext>
    </SessionProvider>
  );
}

describe("a list read a page at a time", () => {
  it("starts afresh from a new first page, and drops a page read for the list before", async () => {
    const late = deferred<Page<string>>();
    const before: Page<string> = { items: ["a"], nextCursor: "c1" };
    const after: Page<string> = { items: ["b"], nextCursor: null };
    const { result, rerender } = renderHook(
      ({ first }) => usePagedList(first, () => late.promise),
      { wrapper: Providers, initialProps: { first: before } },
    );
    act(() => result.current.loadMore());
    expect(result.current.status).toBe("loading");

    rerender({ first: after });
    expect(result.current.items).toEqual(["b"]);
    expect(result.current.hasMore).toBe(false);
    expect(result.current.status).toBe("idle");

    await act(async () => late.resolve({ items: ["a2"], nextCursor: null }));
    await waitFor(() => expect(result.current.items).toEqual(["b"]));
  });

  it("counts the rows each page Load more read added, and none while one is read", async () => {
    const next = [deferred<Page<string>>(), deferred<Page<string>>()];
    let call = 0;
    const { result } = renderHook(() => usePagedList(FIRST, () => next[call++]!.promise), {
      wrapper: Providers,
    });
    expect(result.current.added).toBeNull();
    act(() => result.current.loadMore());
    await act(async () => next[0]!.resolve({ items: [], nextCursor: "c2" }));
    expect(result.current.added).toBe(0);
    expect(result.current.hasMore).toBe(true);
    act(() => result.current.loadMore());
    expect(result.current.added).toBeNull();
    await act(async () => next[1]!.resolve({ items: ["b", "c"], nextCursor: null }));
    expect(result.current.added).toBe(2);
    expect(result.current.items).toEqual(["a", "b", "c"]);
  });
});

const FIRST: Page<string> = { items: ["a"], nextCursor: "c1" };

/** A list as Load more sees it. */
function listOf(
  items: string[],
  { hasMore = true, added = null as number | null } = {},
): PagedList<string> {
  return { items, hasMore, added, status: "idle", code: null, loadMore: () => {} };
}

const NOUN = ["row", "rows"] as const;

describe("Load more", () => {
  it("says only the count and the button for a page that added no rows, unless the list has words for it", () => {
    const { rerender } = render(<LoadMore list={listOf(["a"], { added: 0 })} noun={NOUN} />);
    expect(screen.getByRole("status")).toHaveTextContent(/^Showing 1 row\.$/);
    rerender(
      <LoadMore
        list={listOf(["a"], { added: 0 })}
        noun={NOUN}
        afterEmptyPage={({ shown, hasMore }) => `added none of ${shown}, more: ${hasMore}`}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Showing 1 row. added none of 1, more: true",
    );
  });

  // A live region must be in the page before its words change, or a screen reader may miss them.
  it("keeps an empty status line while a first page with no rows has more after it, and while one is read", () => {
    const { rerender } = render(
      <LoadMore list={listOf([], { added: 0 })} noun={NOUN} afterEmptyPage={() => "read on"} />,
    );
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(/^read on$/);
    rerender(
      <LoadMore
        list={{ ...listOf([]), status: "loading" }}
        noun={NOUN}
        afterEmptyPage={() => "read on"}
      />,
    );
    expect(screen.getByRole("status")).toBe(status);
    expect(status).toBeEmptyDOMElement();
    rerender(<LoadMore list={listOf([])} noun={NOUN} afterEmptyPage={() => "none"} />);
    expect(screen.getByRole("status")).toBe(status);
    expect(status).toBeEmptyDOMElement();
    expect(screen.getByRole("button", { name: "Load more rows" })).toBeInTheDocument();
  });

  it("says what the last page did when no row is shown, read to the end", () => {
    render(
      <LoadMore
        list={listOf([], { hasMore: false, added: 0 })}
        noun={NOUN}
        afterEmptyPage={({ hasMore }) => (hasMore ? "more" : "to the end")}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(/^to the end$/);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows nothing for a list with no rows and nothing more to read", () => {
    const { container } = render(<LoadMore list={listOf([], { hasMore: false })} noun={NOUN} />);
    expect(container).toBeEmptyDOMElement();
  });
});
