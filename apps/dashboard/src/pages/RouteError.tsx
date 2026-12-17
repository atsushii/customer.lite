// SPDX-License-Identifier: AGPL-3.0-only
import { ErrorState } from "../ui/states";

/** Shown in place of a page that failed to render; never shows the error itself, which may hold data. */
export function RouteError() {
  return (
    <ErrorState title="This page failed to load" onRetry={() => window.location.reload()}>
      Reload the page. If it keeps failing, the problem is on our side.
    </ErrorState>
  );
}
