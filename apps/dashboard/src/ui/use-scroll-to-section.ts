// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router";

/**
 * The history state of a replace that only tidies the address of the entry the page opened at,
 * such as dropping a link's version: `useScrollToSection` takes it as that entry, not as a link
 * followed on the page.
 */
export const SAME_ENTRY = { sameEntry: true } as const;

function isSameEntry(state: unknown): boolean {
  return typeof state === "object" && state !== null && "sameEntry" in state;
}

/** How long, at most, a section scrolled to is kept in place while the page settles. */
const SETTLE_MS = 10_000;

/**
 * Scrolls to the section of the page that the location's fragment names, when it is one of
 * `ids`:
 * - When the page opens at it, including by Back or Forward from another page: the page renders
 *   after its read, so the browser has no place of the reader's to restore. The focus stays.
 * - Each time a link on the page is followed to it, even to the fragment the page already has.
 *   The focus moves to the section's heading, when it can take it (`tabIndex={-1}`).
 * Back and Forward between entries of the page itself leave the scroll to the browser. A replace
 * with `SAME_ENTRY` as its state tidies the address of the entry the page opened at, so it is no
 * link followed: the section is scrolled to again, as on opening, and the focus stays.
 *
 * Parts of the page above the section, read on their own, can grow after the scroll and push it
 * down. So for SETTLE_MS at most, each time the page's size changes, the section is scrolled to
 * again, until the reader scrolls, by any means. A scroll is the reader's when, as the page
 * reports it, both the page and the section have moved from where the last scroll to it left
 * them. The browser reports a scroll before the frame's layout, and reading where the section is
 * lays the page out, so a part that grew since is counted in. Grown without scroll anchoring,
 * the section has moved but the page has not; held by scroll anchoring, the page has moved but
 * the section has not. Either way the size change then scrolls to the section again.
 * The one other scroll that is not the reader's is the place the browser restores on Back or
 * Forward, after the popstate in which the router opens the page, also once a leave guard lets
 * Back go: the section is scrolled to again a frame after it.
 */
export function useScrollToSection(ids: readonly string[]): void {
  const { hash, key, state } = useLocation();
  const navigationType = useNavigationType();
  // The entry the page opened at, and whether it has been at another since.
  const opened = useRef(key);
  const moved = useRef(false);
  const known = ids.join(" ");
  useEffect(() => {
    if (key !== opened.current) {
      if (!moved.current && navigationType === "REPLACE" && isSameEntry(state))
        opened.current = key;
      else moved.current = true;
    }
    const id = hash.slice(1);
    if (id === "" || !known.split(" ").includes(id)) return;
    const onPage = moved.current;
    if (onPage && navigationType === "POP") return;
    const section = () => document.getElementById(id);
    // Where the last scroll to the section left the page, and the section's top in the viewport.
    let left = { scrollY: 0, top: 0 };
    const top = () => section()?.getBoundingClientRect().top ?? 0;
    const scroll = () => {
      section()?.scrollIntoView?.();
      left = { scrollY: window.scrollY, top: top() };
    };
    scroll();
    if (onPage) {
      section()?.querySelector<HTMLElement>("h2[tabindex='-1']")?.focus({ preventScroll: true });
    }
    if (typeof ResizeObserver === "undefined") return;
    let settling = true;
    // Between a popstate and the frame after it, while the browser restores a place.
    let restoring = false;
    let frame = 0;
    const afterRestoring = () => {
      restoring = true;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        restoring = false;
        if (settling) scroll();
      });
    };
    // A size change can be reported after the observer is disconnected; scrolling to where the
    // section already is does nothing.
    const observer = new ResizeObserver(() => {
      if (settling) scroll();
    });
    const onScroll = () => {
      if (restoring) return;
      const pageMoved = Math.abs(window.scrollY - left.scrollY) >= 1;
      if (pageMoved && Math.abs(top() - left.top) >= 1) stop();
    };
    const stop = () => {
      settling = false;
      observer.disconnect();
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("popstate", afterRestoring);
    };
    const timer = setTimeout(stop, SETTLE_MS);
    observer.observe(document.body);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("popstate", afterRestoring);
    // Opened by Back or Forward: within its popstate, so the restoring to come is this one's.
    if (navigationType === "POP") afterRestoring();
    return stop;
  }, [hash, key, state, navigationType, known]);
}
