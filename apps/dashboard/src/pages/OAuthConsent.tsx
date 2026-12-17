// SPDX-License-Identifier: AGPL-3.0-only
import { API_SCOPES, GRANT_SCOPES_OF_ROLE, type ApiScope } from "@customer-lite/api-client";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useSession } from "../auth/session";
import { PERMISSIONS } from "../permissions";
import { Button } from "../ui/Button";
import { TwoPartPage, useDocumentTitle } from "../ui/layout";
import { EmptyState, ErrorState, LoadingState } from "../ui/states";
import { useMounted } from "../ui/use-mounted";
import { rememberWorkspace, useWorkspacesClient } from "../workspaces/current-workspace";
import {
  SERVER_BUSY,
  SERVER_BUSY_UNCHANGED,
  workspacesErrorCode,
  type Role,
  type WorkspacesErrorCode,
} from "../workspaces/workspaces-client";

// The consent page of MCP OAuth (ADR 0051), minimal for S1: the account, the
// redirect host, one project, and the scopes the client asked for that the
// user's role there allows. The authorize endpoint sends the browser here with
// its signed query, which the page posts back unchanged; S2 brings the full
// page, with the client's name.

/** ADR 0051, amendment of 2026-11-29: `read`, `write` and `admin` preselected, `send` never. */
const PRESELECTED: readonly ApiScope[] = ["read", "write", "admin"];

/** What is offered before a project is chosen: the preselected scopes every role allows. */
const OFFERED_BEFORE_A_PROJECT: readonly ApiScope[] = PRESELECTED.filter((s) =>
  Object.values(GRANT_SCOPES_OF_ROLE).every((scopes) => scopes.includes(s)),
);

const TITLE = "Connect an app";

const CONSENT_PATH = "/api/auth/oauth2/consent";

/** What a refusal of the consent POST tells the user; never the code itself. */
const REFUSALS: Record<string, string> = {
  request_expired: "This request has ended. Start connecting again from the app.",
  login_required: "You are signed out. Sign in, then start connecting again from the app.",
  not_found: "That project is not one of yours. Choose another.",
  scope_not_allowed: "Your role in that workspace does not allow one of these permissions.",
  scope_not_requested: "Choose at least one permission the app asked for.",
  invalid_scopes: "Choose at least one permission.",
  rate_limited: "Too many connections in a short time. Wait a while, then try again.",
  api_access_unavailable:
    "The organization's subscription could not be checked. Wait a moment, then try again.",
  temporarily_unavailable: SERVER_BUSY_UNCHANGED,
};

/** ADR 0076: what `subscription_required` says first, to an admin of the organization or not. */
export const SUBSCRIPTION_REQUIRED =
  "A paid subscription for the selected organization is required.";
const REFUSED = "The connection could not be made. Start connecting again from the app.";

/**
 * How the page names a loopback address: its own words, not a host. No hostname can equal
 * it, since a hostname has no spaces.
 */
const ON_THIS_COMPUTER = "an app on this computer";

/** Who the browser goes back to, as the page names it. */
export function redirectHostOf(redirectUri: string | null): string | null {
  if (redirectUri === null) return null;
  try {
    const url = new URL(redirectUri);
    if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      return ON_THIS_COMPUTER;
    }
    return url.hostname;
  } catch {
    return null;
  }
}

/**
 * The redirect host inside a sentence. A host comes from the request, so it is in medium mono
 * and isolated, apart from the page's own words; "an app on this computer" is the page's.
 */
function RedirectHost({ host }: { host: string }) {
  return host === ON_THIS_COMPUTER ? host : <bdi className="mono redirect-host">{host}</bdi>;
}

/** The scopes to offer: those the client asked for, in the page's order. */
export function requestedScopes(oauthQuery: string): ApiScope[] {
  const asked = (new URLSearchParams(oauthQuery).get("scope") ?? "").split(" ");
  return API_SCOPES.filter((scope) => scope !== "send" && asked.includes(scope));
}

/** A choice kept while the request is signed again, or a denial to send once it is. */
type Saved = { decision: "allow"; projectId: string; scopes: ApiScope[] } | { decision: "deny" };

/**
 * One authorization request, however often it is signed: its client, state, and
 * PKCE challenge, which is new for every request the client makes.
 */
function requestKey(oauthQuery: string): string {
  const query = new URLSearchParams(oauthQuery);
  return `oauth-consent:${["client_id", "state", "code_challenge"].map((n) => query.get(n)).join("|")}`;
}

/** The saved choice, taken once: its presence means the request was signed again already. */
function takeSaved(oauthQuery: string): Saved | null {
  try {
    const key = requestKey(oauthQuery);
    const saved = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    return saved === null ? null : (JSON.parse(saved) as Saved);
  } catch {
    return null;
  }
}

/** Whether the choice was saved: without storage the request is not signed again. */
function save(oauthQuery: string, choice: Saved): boolean {
  try {
    sessionStorage.setItem(requestKey(oauthQuery), JSON.stringify(choice));
    return true;
  } catch {
    return false;
  }
}

interface ProjectChoice {
  projectId: string;
  workspaceId: string;
  workspaceName: string;
  role: Role;
}

class Refusal extends Error {
  constructor(
    readonly code: string,
    readonly restart: string | null,
    /** The organization to subscribe, named only to one of its admins (ADR 0076). */
    readonly organizationId: string | null = null,
  ) {
    super(code);
  }
}

/** Posts the decision with the signed query; the authorization server answers the URL to go to. */
async function decide(body: Record<string, unknown>): Promise<string> {
  const response = await fetch(CONSENT_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body),
  });
  const answer = (await response.json().catch(() => ({}))) as {
    url?: string;
    // The consent's own refusals name a code; a busy store answers with REST's envelope (ADR 0079).
    error?: string | { code?: string };
    restart?: string;
    organization_id?: string;
  };
  if (!response.ok || answer.url === undefined) {
    const code = typeof answer.error === "string" ? answer.error : answer.error?.code;
    throw new Refusal(code ?? "unexpected", answer.restart ?? null, answer.organization_id ?? null);
  }
  return answer.url;
}

/**
 * The refusal of a project whose organization is in no paid period (ADR 0076). Its admin gets
 * the organization's billing page in a new tab, with the project's workspace remembered as the
 * one to show, so the dashboard's paywall there is that organization's; this tab keeps the
 * request. Anyone else asks an admin.
 */
function SubscriptionRequired({
  organizationId,
  workspaceId,
}: {
  organizationId: string | null;
  workspaceId: string | undefined;
}) {
  if (organizationId === null) {
    return (
      <>
        {SUBSCRIPTION_REQUIRED} Ask an admin of the organization to subscribe, then choose Allow
        again.
      </>
    );
  }
  return (
    <>
      {SUBSCRIPTION_REQUIRED}{" "}
      <a
        href={`/billing?organization=${encodeURIComponent(organizationId)}`}
        target="_blank"
        rel="noopener"
        onClick={() => workspaceId !== undefined && rememberWorkspace(workspaceId)}
      >
        Subscribe in a new tab
      </a>
      , then come back to this tab and choose Allow again. A payment can take a minute to show here.
    </>
  );
}

export function OAuthConsent() {
  useDocumentTitle(TITLE);
  const { search } = useLocation();
  const { state } = useSession();
  const client = useWorkspacesClient();
  const oauthQuery = search.replace(/^\?/, "");
  const host = redirectHostOf(new URLSearchParams(oauthQuery).get("redirect_uri"));
  const offered = requestedScopes(oauthQuery);
  const [choices, setChoices] = useState<ProjectChoice[] | null>(null);
  const [hasWorkspace, setHasWorkspace] = useState(false);
  // Why the projects could not be read: the refusal's code, or null with no answer.
  const [loadFailure, setLoadFailure] = useState<{ code: WorkspacesErrorCode | null } | null>(null);
  // Read again by "Check again", after a workspace is created in another tab.
  const [reads, setReads] = useState(0);
  const [saved] = useState(() => takeSaved(oauthQuery));
  const restored = saved?.decision === "allow" ? saved : null;
  const [projectId, setProjectId] = useState(restored?.projectId ?? "");
  const [scopes, setScopes] = useState<ApiScope[]>(
    restored?.scopes ?? PRESELECTED.filter((s) => offered.includes(s)),
  );
  const [error, setError] = useState<ReactNode>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useMounted();

  useEffect(() => {
    let current = true;
    (async () => {
      const workspaces = await client.listWorkspaces();
      const lists = await Promise.all(
        workspaces.map(async (w) =>
          (await client.listProjects(w.id)).map((p) => ({
            projectId: p.id,
            workspaceId: w.id,
            workspaceName: w.name,
            role: w.role,
          })),
        ),
      );
      if (current) {
        setHasWorkspace(workspaces.length > 0);
        setChoices(lists.flat());
      }
    })().catch((error: unknown) => {
      if (current) setLoadFailure({ code: workspacesErrorCode(error) });
    });
    return () => {
      current = false;
    };
  }, [client, reads]);

  const go = async (
    body: { accept: true; project_id: string; scopes: ApiScope[] } | { accept: false },
  ) => {
    setBusy(true);
    setError(null);
    try {
      const url = await decide({ oauth_query: oauthQuery, ...body });
      if (mounted()) window.location.assign(url);
    } catch (refusal) {
      // An answer after the page was left takes the person nowhere, a restart included.
      if (!mounted()) return;
      // Only the server says a signature ended. The request is signed again once: back from
      // it, the choice is restored for the user to confirm, and a denial is sent.
      if (
        refusal instanceof Refusal &&
        refusal.code === "request_expired" &&
        refusal.restart !== null &&
        saved === null &&
        save(
          oauthQuery,
          body.accept
            ? { decision: "allow", projectId: body.project_id, scopes: body.scopes }
            : { decision: "deny" },
        )
      ) {
        window.location.replace(refusal.restart);
        return;
      }
      const code = refusal instanceof Refusal ? refusal.code : "unexpected";
      setError(
        code === "subscription_required" && body.accept ? (
          <SubscriptionRequired
            organizationId={(refusal as Refusal).organizationId}
            workspaceId={choices?.find((c) => c.projectId === body.project_id)?.workspaceId}
          />
        ) : (
          (REFUSALS[code] ?? REFUSED)
        ),
      );
      setBusy(false);
    }
  };

  // A denial made before the request was signed again goes out at once.
  const denied = useRef(false);
  useEffect(() => {
    if (saved?.decision === "deny" && !denied.current) {
      denied.current = true;
      void go({ accept: false });
    }
  });

  /** The page's two parts, as sign-in's; the side part names the host once the link has one. */
  const page = (body: ReactNode) => (
    <TwoPartPage
      title={TITLE}
      side={
        host === null
          ? undefined
          : {
              title: "An app asked to connect",
              content: (
                <p className="muted">
                  After you allow or deny, your browser returns to <RedirectHost host={host} />.
                </p>
              ),
            }
      }
    >
      {body}
    </TwoPartPage>
  );

  if (host === null) {
    return page(
      <ErrorState title="This link cannot connect an app">
        Start connecting again from the app.
      </ErrorState>,
    );
  }
  if (loadFailure !== null) {
    return page(
      <ErrorState
        title="Could not load your projects"
        onRetry={() => {
          setLoadFailure(null);
          setReads((n) => n + 1);
        }}
      >
        {loadFailure.code === "temporarily_unavailable"
          ? SERVER_BUSY
          : "The dashboard could not reach the server."}
      </ErrorState>,
    );
  }
  if (choices === null) return page(<LoadingState label="Loading your projects" />);
  // A workspace comes with its project (ADR 0041), so a user with none creates one. Only a
  // workspace created before that can have no project, which an admin creates on API keys.
  // In a new tab, so this request is not lost on the way through the organization's payment.
  if (choices.length === 0 && !hasWorkspace) {
    return page(
      <EmptyState
        title="You have no workspace yet"
        action={
          <>
            <a href="/" target="_blank" rel="noopener">
              Create a workspace
            </a>{" "}
            <Button onClick={() => setReads((n) => n + 1)}>Check again</Button>
          </>
        }
      >
        Create one in a new tab, with its organization's paid subscription, which the app needs.
        Then come back to this tab and choose Check again.
      </EmptyState>,
    );
  }
  if (choices.length === 0) {
    return page(
      <EmptyState
        title="You have no projects to connect"
        action={<Link to="/settings/api-keys">Create a project</Link>}
      >
        Create a project in the dashboard, then start connecting again from the app.
      </EmptyState>,
    );
  }

  const chosen = choices.find((c) => c.projectId === projectId);
  const allowed = offered.filter((s) =>
    chosen === undefined
      ? OFFERED_BEFORE_A_PROJECT.includes(s)
      : GRANT_SCOPES_OF_ROLE[chosen.role].includes(s),
  );
  const selectedScopes = scopes.filter((s) => allowed.includes(s));
  const email = state.status === "signed-in" ? state.session.user.email : "";

  // `scopes` holds the ticks across projects, `admin` included on a member's; only what the
  // chosen project's role offers is sent, so a choice survives a switch and a hidden one never goes.
  const allow = (event: FormEvent) => {
    event.preventDefault();
    void go({
      accept: true,
      project_id: projectId,
      scopes: selectedScopes,
    });
  };

  return page(
    <>
      <div className="stack-tight">
        <p>
          Signed in as <strong>{email}</strong>.
        </p>
        <p>
          Continue only if you just started connecting from <RedirectHost host={host} /> yourself.
        </p>
      </div>
      <form className="stack" onSubmit={allow} aria-busy={busy}>
        <div className="field">
          <label htmlFor="oauth-project">Project</label>
          <select
            id="oauth-project"
            className="input"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            required
          >
            <option value="">Choose a project</option>
            {choices.map((c) => (
              <option key={c.projectId} value={c.projectId}>
                {c.workspaceName} / {c.projectId}
              </option>
            ))}
          </select>
        </div>
        <fieldset className="field field-set">
          <legend>What the app may do</legend>
          {allowed.length === 0 && <p>No supported permissions are available for this request.</p>}
          {allowed.map((scope) => (
            <label key={scope} className="check permission">
              <input
                type="checkbox"
                checked={scopes.includes(scope)}
                onChange={(e) =>
                  setScopes(
                    e.target.checked
                      ? [...scopes, scope]
                      : scopes.filter((other) => other !== scope),
                  )
                }
              />
              <span className="permission-text">
                <span className="permission-name">{PERMISSIONS[scope].name}</span>{" "}
                <span className="permission-description">{PERMISSIONS[scope].description}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {error !== null && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <Button
          type="submit"
          variant="primary"
          disabled={busy || projectId === "" || selectedScopes.length === 0}
        >
          Allow
        </Button>
        <Button disabled={busy} onClick={() => void go({ accept: false })}>
          Deny
        </Button>
      </form>
    </>,
  );
}
