// SPDX-License-Identifier: AGPL-3.0-only
import { render } from "@testing-library/react";
import { StrictMode, useEffect } from "react";
import { createMemoryRouter, createPath, Outlet, RouterProvider, useLocation } from "react-router";
import { SessionProvider } from "../src/auth/session";
import type { BillingClient } from "../src/billing/billing-client";
import { BillingError } from "../src/billing/fake-billing-client";
import { BillingClientContext } from "../src/billing/context";
import { createFakeProjectClient } from "../src/project/fake-project-client";
import type { ProjectClient } from "../src/project/project-client";
import { ProjectClientContext } from "../src/project/project-read";
import type { Session, SignInClient } from "../src/auth/sign-in-client";
import { SendingDomainsClientContext } from "../src/sending-domains/context";
import { createFakeSendingDomainsClient } from "../src/sending-domains/fake-sending-domains-client";
import type { SendingDomainsClient } from "../src/sending-domains/sending-domains-client";
import { routes } from "../src/routes";
import { SignUpTermsContext, type SignUpTerms } from "../src/terms/sign-up-terms";
import { GoogleSignInContext } from "../src/auth/google-sign-in";
import { TurnstileSiteKeyContext } from "../src/auth/turnstile";
import { WorkspacesClientContext } from "../src/workspaces/current-workspace";
import type { Workspace, WorkspacesClient } from "../src/workspaces/workspaces-client";

export const TEST_SESSION: Session = { user: { id: "user-1", email: "dev@example.test" } };
export const TEST_WORKSPACE: Workspace = {
  id: "ws_1",
  name: "Acme",
  createdAt: 0,
  role: "admin",
  sendApprovalRequired: false,
};

/** Workspace actions where the user has `TEST_WORKSPACE` alone; every other action is refused unless overridden. */
export function stubWorkspaces(overrides: Partial<WorkspacesClient> = {}): WorkspacesClient {
  const refused = () => Promise.reject(new Error("not stubbed"));
  return {
    listWorkspaces: () => Promise.resolve([TEST_WORKSPACE]),
    createWorkspace: refused,
    listMembers: () =>
      Promise.resolve([
        {
          userId: TEST_SESSION.user.id,
          email: TEST_SESSION.user.email,
          role: "admin",
          createdAt: 0,
        },
      ]),
    setMemberRole: refused,
    removeMember: refused,
    listInvitations: () => Promise.resolve([]),
    inviteMember: refused,
    revokeInvitation: refused,
    acceptInvitation: refused,
    setSendApproval: refused,
    listProjects: () => Promise.resolve([]),
    createProject: refused,
    listApiKeys: () => Promise.resolve([]),
    createApiKey: refused,
    revokeApiKey: refused,
    listGrants: () => Promise.resolve([]),
    revokeGrant: refused,
    listOrganizations: () => Promise.resolve([]),
    renameOrganization: refused,
    ...overrides,
  };
}

/**
 * Billing actions where the user is an admin of no organization, so the subscribe gate opens
 * (ADR 0068); every other action is refused unless overridden.
 */
export function stubBilling(overrides: Partial<BillingClient> = {}): BillingClient {
  const refused = () => Promise.reject(new Error("not stubbed"));
  return {
    // As where nothing is sold, so the gate opens unless a test says otherwise.
    getBilling: () => Promise.reject(new BillingError("payments_unavailable")),
    listPlans: refused,
    startCheckout: refused,
    previewUpgrade: refused,
    confirmUpgrade: refused,
    schedulePlanChange: refused,
    cancelPlanChange: refused,
    openPortal: refused,
    listHistory: refused,
    startCreditCheckout: refused,
    ...overrides,
  };
}

/** A client whose session read answers `session`; every other step is refused unless overridden. */
export function stubClient(
  session: Session | null,
  overrides: Partial<SignInClient> = {},
): SignInClient {
  const refused = () => Promise.reject(new Error("not stubbed"));
  return {
    requestCode: refused,
    verifyCode: refused,
    startGoogle: refused,
    getSession: () => Promise.resolve(session),
    signOut: () => Promise.resolve(),
    ...overrides,
  };
}

/** Renders the dashboard at `path`, as the browser router would after a full page load there. */
export function renderAt(
  path: string,
  {
    client = stubClient(TEST_SESSION),
    workspaces = stubWorkspaces(),
    project = createFakeProjectClient(),
    terms = null,
    turnstileSiteKey = null,
    googleSignIn = false,
    billing = stubBilling(),
    sendingDomains,
    settings,
    strict = false,
  }: {
    client?: SignInClient;
    workspaces?: WorkspacesClient;
    project?: ProjectClient;
    /** The Terms a sign-up accepts (ADR 0071); none, as where the installation asks for none. */
    terms?: SignUpTerms | null;
    /** The site key of the sign-in page's Turnstile widget (ADR 0040); none, as where it is not configured. */
    turnstileSiteKey?: string | null;
    /** Whether the installation offers Google sign-in (ADR 0040); not, as where its Google client is not configured. */
    googleSignIn?: boolean;
    billing?: BillingClient;
    /** The sending domain actions; by default the fake's, with no domain, over `workspaces`' roles. */
    sendingDomains?: SendingDomainsClient;
    /** The send approval setting of every workspace `workspaces` lists, in place of their own. */
    settings?: Pick<Workspace, "sendApprovalRequired">;
    /** Renders in React's StrictMode, as `vite` development does, which runs each effect twice. */
    strict?: boolean;
  } = {},
): {
  unmount: () => void;
  /** The router's address, which a navigation changes before the page is rendered at it. */
  location: () => string;
  /**
   * The address of the routes' last committed render, once the effects of that commit have run.
   * The router renders each navigation as a React transition, so this can trail `location()`:
   * wait on this one, not `location()`, before acting on a page whose address just changed.
   * It does not tell that the page has loaded: the first render at an address can be a loading
   * state, and the effects of a later render at the same address come after it.
   */
  renderedLocation: () => string;
  /**
   * The state of the router's history entry, as a page passes it with a navigation. A page that
   * clears it does so in an effect, with a navigation of its own: wait for that before navigating
   * on, or the page's navigation can land after the test's and undo it.
   */
  historyState: () => unknown;
  navigate: (path: string) => Promise<void>;
  /** Back, as the browser's button goes. */
  back: () => Promise<void>;
  /** Goes back or forward in the history by a number of entries, as Back and Forward do. */
  go: (delta: number) => Promise<void>;
} {
  let rendered = "";
  // The dashboard's routes, under one that notes the address each render is made from. A
  // parent's effects run after its children's, so those of the commit have run when it notes
  // it. It stays transparent (no path, loader or errorElement), so the routes behave as in the
  // app.
  function RenderedLocation() {
    const address = createPath(useLocation());
    useEffect(() => {
      rendered = address;
    }, [address]);
    return <Outlet />;
  }
  const router = createMemoryRouter([{ Component: RenderedLocation, children: routes }], {
    initialEntries: [path],
  });
  const listed: WorkspacesClient =
    settings === undefined
      ? workspaces
      : {
          ...workspaces,
          listWorkspaces: async () =>
            (await workspaces.listWorkspaces()).map((workspace) => ({
              ...workspace,
              sendApprovalRequired: settings.sendApprovalRequired,
            })),
        };
  const domains =
    sendingDomains ??
    createFakeSendingDomainsClient({
      roleOf: async (workspaceId) =>
        (await listed.listWorkspaces()).find((w) => w.id === workspaceId)?.role ?? null,
      domains: {},
    });
  const tree = (
    <SessionProvider client={client}>
      <SignUpTermsContext value={terms}>
        <TurnstileSiteKeyContext value={turnstileSiteKey}>
          <GoogleSignInContext value={googleSignIn}>
            <WorkspacesClientContext value={listed}>
              <BillingClientContext value={billing}>
                <ProjectClientContext value={project}>
                  <SendingDomainsClientContext value={domains}>
                    <RouterProvider router={router} />
                  </SendingDomainsClientContext>
                </ProjectClientContext>
              </BillingClientContext>
            </WorkspacesClientContext>
          </GoogleSignInContext>
        </TurnstileSiteKeyContext>
      </SignUpTermsContext>
    </SessionProvider>
  );
  const view = render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  return {
    unmount: view.unmount,
    navigate: (path) => router.navigate(path),
    back: () => router.navigate(-1),
    go: (delta) => router.navigate(delta),
    location: () => createPath(router.state.location),
    renderedLocation: () => rendered,
    historyState: () => router.state.location.state,
  };
}

/**
 * A promise and the functions that settle it, for a test that looks at a page while it waits.
 * Reject it only once the page has asked for it, such as after
 * `await waitFor(() => expect(read).toHaveBeenCalled())`: a page shows loading before it
 * reads, and a rejection nothing holds yet is reported as unhandled.
 */
export function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Leaves a page while a request it made is pending, and answers the request in the gap between
 * the commit that takes the page off the screen and that commit's passive effects: the latest
 * moment a guard kept in a passive effect would still say the page is mounted. `leave` runs
 * outside act(), as in a browser: the router renders the navigation as a transition, and React
 * runs a transition commit's passive effects in a later task. The helper checks that it reached
 * the gap, through `view.renderedLocation()`, which a passive effect of that commit sets, and
 * fails rather than answer if React ran them first. That takes `leave` to change the address in
 * the commit that takes `left` off, as a navigation does; the helper fails on a leave that keeps
 * the address. It returns after at least one more task, once those effects have run, by when the
 * page has done whatever it does on the answer, such as navigating or redirecting.
 *
 * `passiveEffects: "in-commit"` is for a page with no such gap: one that sets state as it is
 * taken off, such as through a callback ref, makes React run the commit's passive effects within
 * the commit. The helper then checks that they ran before it answers, so that the test fails,
 * rather than goes on proving less than it could, if the gap opens.
 */
export async function leaveThenAnswer(
  view: Pick<ReturnType<typeof renderAt>, "location" | "renderedLocation">,
  left: Element,
  leave: () => unknown,
  answer: () => void,
  { passiveEffects = "deferred" }: { passiveEffects?: "deferred" | "in-commit" } = {},
): Promise<void> {
  if (!left.isConnected) throw new Error("leaveThenAnswer: the page was left before leave()");
  const from = view.renderedLocation();
  if (from !== view.location()) {
    throw new Error(
      "leaveThenAnswer: the page had not finished rendering its address before leave()",
    );
  }
  const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  let observer: MutationObserver | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answered = new Promise<void>((resolve, reject) => {
      observer = new MutationObserver(() => {
        if (left.isConnected) return;
        observer?.disconnect();
        if (view.location() === from) {
          reject(new Error("leaveThenAnswer: the page was taken off without leaving its address"));
          return;
        }
        const effectsRan = view.renderedLocation() !== from;
        if (passiveEffects === "deferred" && effectsRan) {
          reject(
            new Error(
              "leaveThenAnswer: the effects of the commit that left the page ran before the answer could land, so this test no longer tells a guard kept in a layout effect from one kept in a passive effect",
            ),
          );
          return;
        }
        if (passiveEffects === "in-commit" && !effectsRan) {
          reject(
            new Error(
              'leaveThenAnswer: the effects of the commit that left the page had not run when the answer landed: the page has a gap now, so leave out `passiveEffects: "in-commit"`',
            ),
          );
          return;
        }
        try {
          answer();
          resolve();
        } catch (error) {
          reject(error as Error);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      timer = setTimeout(() => reject(new Error("leaveThenAnswer: the page was not left")), 5_000);
    });
    // Together, so that a failure while `leave` is still running is held, not unhandled.
    await Promise.all([leave(), answered]);
    // The answer's follow-up runs in the microtasks after it, so a task later it has run; the
    // leave's passive effects, and those of any navigation the follow-up made, also take a task.
    const deadline = Date.now() + 5_000;
    do {
      if (Date.now() > deadline) {
        throw new Error("leaveThenAnswer: the page it went to did not finish rendering");
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    } while (view.renderedLocation() !== view.location());
  } finally {
    observer?.disconnect();
    clearTimeout(timer);
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = previous;
  }
}

/** Whether `first` comes before `second` in the document, which is also the order of focus. */
export function precedes(first: Element, second: Element): boolean {
  return (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/**
 * Adds a meta element to the page's head, as the Worker does for what the dashboard cannot
 * tell by itself, such as MCP's URL. `removePageMeta` in an `afterEach` takes them out.
 */
export function addPageMeta(name: string, content: string): void {
  const meta = document.createElement("meta");
  meta.name = name;
  meta.content = content;
  document.head.append(meta);
}

/** Removes every meta element `addPageMeta` added. */
export function removePageMeta(): void {
  for (const meta of document.head.querySelectorAll('meta[name^="customer-lite-"]')) meta.remove();
}
