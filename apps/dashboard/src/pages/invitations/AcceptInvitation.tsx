// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState, type Ref } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useSession } from "../../auth/session";
import { SessionErrorState } from "../../auth/SessionErrorState";
import { signInPath } from "../../auth/sign-in-path";
import { Button } from "../../ui/Button";
import { TwoPartPage } from "../../ui/layout";
import { LoadingState } from "../../ui/states";
import { useMounted } from "../../ui/use-mounted";
import {
  rememberWorkspace,
  useSignOut,
  useWorkspacesClient,
} from "../../workspaces/current-workspace";
import { SESSION_ENDED, STILL_SIGNED_IN } from "../../workspaces/reread";
import {
  isAnswered,
  refusalReason,
  SERVER_BUSY_UNCHANGED,
  workspacesErrorCode,
} from "../../workspaces/workspaces-client";
import { forgetToken, keepToken, keptToken, tokenFromFragment } from "./invitation-token";
import { ACCEPT_INVITATION_PATH } from "./paths";

const TITLE = "Join a workspace";

/**
 * The words core's accept refusals end with when they ask for a new invitation (`ASK_AGAIN` in
 * core/src/actions/invitations.ts); test/invitation-path.test.ts keeps the two equal.
 */
export const CORE_ASK_AGAIN = "ask an admin of the workspace to invite you again";

/**
 * Why joining did not work. `wrong-address` keeps the invitation, for after signing in with the
 * invited address; `unusable` has forgotten it, since it can no longer be used; `failed` keeps it,
 * to try again.
 */
type Refusal =
  | { kind: "wrong-address" }
  | { kind: "unusable"; message: string }
  | { kind: "failed"; message: string };

/**
 * The page an invitation's link opens (ADR 0070), outside the shell and the workspace gate, so
 * someone with no workspace yet, or not signed in, can use it. It keeps the token from the link
 * through sign-in and joins only when the person presses Join: never on load, since the link may
 * have been opened by a mail scanner, or by someone signed in with another address. On joining it
 * forgets the token and opens the workspace joined.
 */
export function AcceptInvitation() {
  const location = useLocation();
  const navigate = useNavigate();
  const mounted = useMounted();
  const { state, recheck, reload } = useSession();
  const client = useWorkspacesClient();
  const signOut = useSignOut();
  const fromLink = tokenFromFragment(location.hash);
  const [token, setToken] = useState<string | null>(() => fromLink ?? keptToken());
  const [joining, setJoining] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const signInLink = useRef<HTMLAnchorElement>(null);
  const refusalLine = useRef<HTMLParagraphElement>(null);
  // Where the focus goes once the page shows what Join or Sign out led to, since the control
  // that had it may be gone: the refusal, or Sign in to join once signed out.
  const focusRefusal = useRef(false);
  const focusSignIn = useRef(false);
  // The token a Join's answer belongs to must still be the page's: a link opened meanwhile
  // replaces it, and the earlier answer then neither forgets nor leaves it.
  const currentToken = useRef(token);

  // Keep the token for the trip through sign-in, and take it out of the address bar and history.
  // A link opened in this tab after an earlier one starts afresh.
  useEffect(() => {
    if (fromLink === null) return;
    keepToken(fromLink);
    currentToken.current = fromLink;
    setToken(fromLink);
    setRefusal(null);
    void navigate({ pathname: location.pathname, search: location.search }, { replace: true });
  }, [fromLink, location.pathname, location.search, navigate]);

  useEffect(() => {
    if (state.status === "signed-out" && focusSignIn.current) {
      focusSignIn.current = false;
      focusRefusal.current = false;
      signInLink.current?.focus();
    }
  }, [state.status]);

  useEffect(() => {
    if (refusal !== null && focusRefusal.current) {
      focusRefusal.current = false;
      refusalLine.current?.focus();
    }
  }, [refusal]);

  async function join(withToken: string) {
    setJoining(true);
    setRefusal(null);
    try {
      const workspace = await client.acceptInvitation(withToken);
      if (currentToken.current !== withToken) return;
      forgetToken();
      rememberWorkspace(workspace.id);
      if (mounted()) void navigate("/", { replace: true });
    } catch (caught) {
      if (currentToken.current !== withToken) return;
      const refused = refusalOf(caught);
      if (refused.kind === "unusable") {
        forgetToken();
        currentToken.current = null;
        setToken(null);
      }
      focusRefusal.current = true;
      setRefusal(refused);
      if (workspacesErrorCode(caught) === "unauthorized") {
        focusSignIn.current = true;
        // If the session has ended, sign-in's prompt follows; if not, say so.
        void recheck().then((signedIn) => {
          if (!signedIn) return;
          focusSignIn.current = false;
          setRefusal((shown) =>
            shown?.kind === "failed" && shown.message === SESSION_ENDED
              ? { kind: "failed", message: STILL_SIGNED_IN }
              : shown,
          );
        });
      }
    } finally {
      setJoining(false);
    }
  }

  function signOutHere() {
    setRefusal(null);
    focusSignIn.current = true;
    void signOut();
  }

  function content() {
    if (refusal?.kind === "unusable") {
      return (
        <>
          <p ref={refusalLine} tabIndex={-1} className="form-error" role="alert">
            {refusal.message}
          </p>
          {state.status === "signed-in" ? (
            // An admin who adds the invitee directly revokes the invitation (ADR 0070), so a
            // link that cannot be used may mean they are in.
            <p>
              If an admin added you to the workspace, it is already in your workspaces.{" "}
              <Link to="/">Go to the dashboard</Link>
            </p>
          ) : (
            <ToTheDashboard signedIn={false} />
          )}
        </>
      );
    }
    if (token === null) {
      return (
        <>
          <p>
            This page needs the link from your invitation. Open that link again, or ask an admin of
            the workspace to invite you.
          </p>
          <ToTheDashboard signedIn={state.status === "signed-in"} />
        </>
      );
    }
    switch (state.status) {
      case "loading":
        return <LoadingState label="Checking your session" />;
      case "error":
        return <SessionErrorState failure={state.failure} onRetry={reload} />;
      case "signed-out":
        return (
          <>
            <p>
              You have been invited to a workspace on Customer.lite. Sign in with the address the
              invitation was sent to; if you have no account yet, signing in with it creates one.
              You come back here to join.
            </p>
            <div>
              <Link
                ref={signInLink}
                className="button button-primary"
                to={signInPath(ACCEPT_INVITATION_PATH)}
              >
                Sign in to join
              </Link>
            </div>
          </>
        );
      case "signed-in":
        return (
          <SignedIn
            email={state.session.user.email}
            refusal={refusal}
            joining={joining}
            onJoin={() => void join(token)}
            onSignOut={signOutHere}
            refusalRef={refusalLine}
          />
        );
    }
  }

  return (
    <TwoPartPage title={TITLE} side={{ title: "About invitations", content: <AboutInvitations /> }}>
      {content()}
    </TwoPartPage>
  );
}

/**
 * Who is signed in, and Join. After a refusal for another address, Sign out is the way on, so it
 * becomes the primary action.
 */
function SignedIn({
  email,
  refusal,
  joining,
  onJoin,
  onSignOut,
  refusalRef,
}: {
  email: string;
  refusal: Refusal | null;
  joining: boolean;
  onJoin: () => void;
  onSignOut: () => void;
  refusalRef: Ref<HTMLParagraphElement>;
}) {
  const wrongAddress = refusal?.kind === "wrong-address";
  return (
    <>
      {refusal === null ? null : (
        <p ref={refusalRef} tabIndex={-1} className="form-error" role="alert">
          {wrongAddress
            ? `This invitation was sent to another address than ${email}. Sign out, then sign in with the address the invitation was sent to.`
            : refusal.kind === "failed"
              ? refusal.message
              : null}
        </p>
      )}
      <p>
        You are signed in as <strong>{email}</strong>. The invitation works only for the address it
        was sent to, and you join with the role the admin chose.
      </p>
      <div className="accept-actions">
        <Button variant={wrongAddress ? "default" : "primary"} disabled={joining} onClick={onJoin}>
          {joining ? "Joining…" : "Join the workspace"}
        </Button>
        <Button
          variant={wrongAddress ? "primary" : "default"}
          disabled={joining}
          onClick={onSignOut}
        >
          Sign out
        </Button>
      </div>
    </>
  );
}

function refusalOf(error: unknown): Refusal {
  switch (workspacesErrorCode(error)) {
    case "forbidden":
      return { kind: "wrong-address" };
    case "conflict": {
      // One code for four causes (used, revoked, expired, inviter no longer an admin), which
      // only the server's reason tells apart; the page names them all when it gave none. Each
      // needs a new invitation. The API's reason already asks for one for all but a used link,
      // and no code says which, so only here the page reads the reason's words.
      const reason =
        refusalReason(error) ??
        "This invitation can no longer be used: it was already used, revoked, or it expired, or the admin who sent it is no longer an admin.";
      return {
        kind: "unusable",
        message: reason.toLowerCase().includes(CORE_ASK_AGAIN)
          ? reason
          : `${reason} To join, ask an admin of the workspace for a new invitation.`,
      };
    }
    case "not_found":
    case "validation_error":
      return {
        kind: "unusable",
        message:
          "This invitation link does not work. A newer invitation may have replaced it, you may have been removed from the workspace since you joined, or the workspace may be closed: use the link in the latest invitation, or ask an admin of the workspace to invite you again.",
      };
    case "unauthorized":
      return { kind: "failed", message: SESSION_ENDED };
    case "temporarily_unavailable":
      return { kind: "failed", message: SERVER_BUSY_UNCHANGED };
    default:
      return {
        kind: "failed",
        message: isAnswered(error)
          ? "Could not join: the server could not answer. Try again."
          : "Could not join: the dashboard could not reach the server. Try again.",
      };
  }
}

/** A way on from a link that cannot be used, or from no link: the dashboard, or sign-in. */
function ToTheDashboard({ signedIn }: { signedIn: boolean }) {
  return (
    <p>
      <Link to="/">{signedIn ? "Go to the dashboard" : "Sign in to Customer.lite"}</Link>
    </p>
  );
}

function AboutInvitations() {
  return (
    <>
      <p className="muted">
        An admin of a workspace invited you. The link works once, for 7 days, and only for someone
        who signs in with the address it was sent to.
      </p>
      <p className="muted">
        A workspace holds a team&apos;s sending setup and the workflows their AI assistant creates.
        Once you join, it is in the workspace switcher with any others you are in.
      </p>
    </>
  );
}
