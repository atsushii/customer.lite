// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * Whether the component is still mounted, to ask after an `await`: a write that answers after
 * the page was left, or after the workspace changed (which mounts the page anew), must not
 * navigate the user away from where they went. Kept in a layout effect, whose cleanup runs in the
 * commit that removes the component (or hides it, under Suspense or Activity): after a transition,
 * such as a navigation, a passive effect's cleanup runs in a later task, so an answer landing in
 * between would still find the page mounted after it left the screen. Every navigation or
 * redirect that follows an `await` in the dashboard asks it first.
 */
export function useMounted(): () => boolean {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return useCallback(() => mounted.current, []);
}
