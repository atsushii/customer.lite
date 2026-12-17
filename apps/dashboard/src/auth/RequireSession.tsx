// SPDX-License-Identifier: AGPL-3.0-only
import { Navigate, Outlet, useLocation } from "react-router";
import { LoadingState } from "../ui/states";
import { useSession } from "./session";
import { SessionErrorState } from "./SessionErrorState";
import { signInPath } from "./sign-in-path";

/** Renders its child routes for a signed-in viewer; sends anyone else to sign-in, and back afterwards. */
export function RequireSession() {
  const { state, reload } = useSession();
  const location = useLocation();
  switch (state.status) {
    case "loading":
      return <LoadingState label="Checking your session" />;
    case "error":
      return <SessionErrorState failure={state.failure} onRetry={reload} />;
    case "signed-out":
      return (
        <Navigate
          to={signInPath(`${location.pathname}${location.search}${location.hash}`)}
          replace
        />
      );
    case "signed-in":
      return <Outlet />;
  }
}
