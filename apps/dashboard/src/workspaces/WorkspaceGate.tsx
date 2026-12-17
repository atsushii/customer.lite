// SPDX-License-Identifier: AGPL-3.0-only
import { Outlet } from "react-router";
import { useSession } from "../auth/session";
import { Button } from "../ui/Button";
import { useDocumentTitle } from "../ui/layout";
import { ErrorState, LoadingState } from "../ui/states";
import { useSignOut, useWorkspaces, WorkspacesProvider } from "./current-workspace";
import { CreateWorkspaceForm } from "./CreateWorkspaceForm";
import { LegalNotices } from "../ui/LegalNotices";
import { SERVER_BUSY } from "./workspaces-client";

/**
 * Renders its child routes once the signed-in user's workspace is known. A user
 * with no workspace creates one first (ADR 0041), whatever page they asked for.
 */
export function WorkspaceGate() {
  const { state } = useSession();
  // Another user signing in, in this tab, starts from their own workspaces.
  const userId = state.status === "signed-in" ? state.session.user.id : null;
  return (
    <WorkspacesProvider key={userId}>
      <ChosenWorkspace />
    </WorkspacesProvider>
  );
}

function ChosenWorkspace() {
  const { state, reload } = useWorkspaces();
  switch (state.status) {
    case "loading":
      return <LoadingState label="Loading your workspaces" />;
    case "error":
      return (
        <ErrorState title="Could not load your workspaces" onRetry={reload}>
          {state.code === "temporarily_unavailable"
            ? SERVER_BUSY
            : "The dashboard could not reach the server."}
        </ErrorState>
      );
    case "ready":
      return state.current === null ? <FirstWorkspace /> : <Outlet />;
  }
}

function FirstWorkspace() {
  useDocumentTitle("Create your workspace");
  return (
    <main className="centered-page">
      <div className="centered-card panel">
        <div className="panel-body stack">
          <p className="brand">
            <span className="brand-mark" aria-hidden="true" />
            Customer.lite
          </p>
          <div className="stack-tight">
            <h1>Create your workspace</h1>
            <p className="muted">
              A workspace holds your sending setup, your team, and the workflows your AI assistant
              creates. You are its admin.
            </p>
          </div>
          <CreateWorkspaceForm />
          <SignedInAs />
          <LegalNotices />
        </div>
      </div>
    </main>
  );
}

/** Who is signed in, and a way out for someone who signed in with the wrong address. */
export function SignedInAs() {
  const { state } = useSession();
  const signOut = useSignOut();
  if (state.status !== "signed-in") return null;
  return (
    <p className="signed-in-as muted">
      Signed in as {state.session.user.email}.{" "}
      <Button size="small" onClick={() => void signOut()}>
        Sign out
      </Button>
    </p>
  );
}
