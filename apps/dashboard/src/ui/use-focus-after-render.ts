// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useRef } from "react";

/** The key that names the page's title, which every page marks with `data-page-title`. */
export const PAGE_TITLE = "page-title";

/** Moves the focus to the page's title, as `focusAfterRender(PAGE_TITLE)` does after a render. */
export function focusPageTitle(): void {
  document.querySelector<HTMLElement>("[data-page-title]")?.focus();
}

type RefCallback = (element: HTMLElement | null) => void;

/**
 * Moves keyboard focus to a control that the next render mounts, such as the
 * confirmation that replaces a button. `control(key)` registers an element as a
 * ref, and returns the same callback for a key on every render, so React does not
 * detach and attach it each time; `focusAfterRender(key)` focuses it once the
 * render that a state change causes has run.
 */
export function useFocusAfterRender(): {
  control: (key: string) => RefCallback;
  focusAfterRender: (key: string) => void;
} {
  const controls = useRef(new Map<string, HTMLElement>());
  const callbacks = useRef(new Map<string, RefCallback>());
  const pending = useRef<string | null>(null);

  useEffect(() => {
    if (pending.current === null) return;
    const key = pending.current;
    pending.current = null;
    if (key === PAGE_TITLE) focusPageTitle();
    else controls.current.get(key)?.focus();
  });

  const control = useCallback((key: string) => {
    let callback = callbacks.current.get(key);
    if (callback === undefined) {
      callback = (element) => {
        if (element === null) controls.current.delete(key);
        else controls.current.set(key, element);
      };
      callbacks.current.set(key, callback);
    }
    return callback;
  }, []);

  const focusAfterRender = useCallback((key: string) => {
    pending.current = key;
  }, []);

  return { control, focusAfterRender };
}
