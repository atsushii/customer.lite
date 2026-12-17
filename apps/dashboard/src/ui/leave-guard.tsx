// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { useBlocker } from "react-router";
import { Button } from "./Button";

// The pages that hold unsaved edits now. Switching workspace remounts the page without a
// navigation, so the workspace switcher asks this instead of the router's blocker.
const unsaved = new Set<symbol>();

/** Whether a page shown holds edits that are not saved. */
export function hasUnsavedEdits(): boolean {
  return unsaved.size > 0;
}

/**
 * Keeps a page with unsaved edits from being left by accident. While `dirty`, a navigation
 * to another page is held, and `banner` asks, in place, whether to stay or leave (there are no
 * modal dialogs); closing or reloading the tab asks the browser to warn, and the workspace switcher asks too. `release()` lets the
 * next navigation through, for a page that leaves right after it saved.
 */
export function useLeaveGuard(dirty: boolean): { banner: ReactNode; release: () => void } {
  const held = useRef(dirty);
  useEffect(() => {
    held.current = dirty;
  }, [dirty]);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      held.current && currentLocation.pathname !== nextLocation.pathname,
  );
  const stay = useRef<HTMLButtonElement>(null);
  const blocked = blocker.state === "blocked";

  useEffect(() => {
    if (blocked) stay.current?.focus();
  }, [blocked]);

  useEffect(() => {
    if (!dirty) return;
    const hold = Symbol("unsaved edits");
    unsaved.add(hold);
    return () => {
      unsaved.delete(hold);
    };
  }, [dirty]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const release = useCallback(() => {
    held.current = false;
  }, []);

  const banner = blocked ? (
    <div
      className="banner banner-leave"
      role="alert"
      onKeyDown={(event) => {
        if (event.key === "Escape") blocker.reset?.();
      }}
    >
      <p>You have edits that are not saved. Leave this page and lose them?</p>
      <Button ref={stay} onClick={() => blocker.reset?.()}>
        Stay on this page
      </Button>
      <Button variant="danger" onClick={() => blocker.proceed?.()}>
        Leave without saving
      </Button>
    </div>
  ) : null;
  return { banner, release };
}
