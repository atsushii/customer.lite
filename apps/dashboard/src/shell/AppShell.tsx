// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useSession } from "../auth/session";
import { ProjectClientContext } from "../project/project-read";
import { billingOn } from "../billing/billing-on";
import { Button } from "../ui/Button";
import { LegalNotices } from "../ui/LegalNotices";
import { useCurrentWorkspace, useSignOut, useWorkspaces } from "../workspaces/current-workspace";
import { AwaitingApprovalCount, useWorkflowListWatch } from "./AwaitingApprovalCount";
import { Help } from "./Help";
import { ThemeChoice } from "./ThemeChoice";
import { INTEGRATIONS_PATH } from "../pages/integrations/paths";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

interface NavItem {
  to: string;
  label: string;
}

/**
 * The navigation, in the order a reviewer works (DESIGN.md): what to review, what
 * was sent, then sending, connections and workspace administration. Reports and Experiments join Monitor when they exist.
 */
interface NavGroup {
  label: string;
  items: readonly NavItem[];
}

const NAV: readonly NavGroup[] = [
  {
    label: "Review",
    items: [
      { to: "/", label: "Overview" },
      { to: "/workflows", label: "Workflows" },
    ],
  },
  {
    label: "Monitor",
    items: [
      { to: "/messages", label: "Messages" },
      { to: "/customers", label: "Customers" },
      { to: "/audiences", label: "Audiences" },
      { to: "/events", label: "Events" },
    ],
  },
  {
    label: "Sending",
    items: [
      { to: "/settings/sending", label: "Sending safety" },
      { to: "/settings/sending-domains", label: "Sending domains" },
      { to: "/settings/tracking", label: "Tracking" },
    ],
  },
  {
    label: "Connections",
    items: [
      // Its Webhooks page is under it, so the item stays current there.
      { to: INTEGRATIONS_PATH, label: "Integrations" },
      { to: "/settings/api-keys", label: "API keys" },
      { to: "/settings/connected-assistants", label: "Connected assistants" },
    ],
  },
  { label: "Workspace", items: [{ to: "/settings/members", label: "Members" }] },
];

/** The organization's, not the workspace's: its page says who can see it. Only where it is billed. */
const ORGANIZATION_NAV: NavGroup = {
  label: "Organization",
  items: [{ to: "/billing", label: "Billing" }],
};

/** Moves focus to the new page's title after a client-side navigation, as a full page load would reset it. */
function useFocusPageTitleOnNavigation(workspaceId: string) {
  const { pathname } = useLocation();
  // Another workspace is another page too: its content is mounted afresh.
  const page = `${workspaceId} ${pathname}`;
  const shown = useRef(page);
  useEffect(() => {
    if (shown.current === page) return;
    shown.current = page;
    document
      .querySelector<HTMLElement>(
        pathname === "/search" ? "#workspace-search-input" : "[data-page-title]",
      )
      ?.focus();
  }, [page, pathname]);
}

export function AppShell() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (
        (event.target instanceof HTMLElement &&
          (event.target.isContentEditable ||
            event.target.closest("input, textarea, select, [role=textbox]") !== null)) ||
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "k"
      )
        return;
      event.preventDefault();
      if (pathname === "/search") document.getElementById("workspace-search-input")?.focus();
      else void navigate("/search");
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, pathname]);
  const workspace = useCurrentWorkspace();
  useFocusPageTitleOnNavigation(workspace.id);
  // On narrow screens the navigation folds behind Menu; a navigation folds it again.
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [pathname]);
  const workflowLists = useWorkflowListWatch();

  return (
    <ProjectClientContext value={workflowLists.client}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className="shell">
        <aside className="sidebar" data-menu-open={menuOpen}>
          <div className="sidebar-top">
            <NavLink to="/" className="brand" aria-label="Customer.lite, Overview">
              <span className="brand-mark" aria-hidden="true" />
              Customer.lite
            </NavLink>
            <button
              type="button"
              className="menu-toggle"
              aria-expanded={menuOpen}
              aria-controls="sidebar-menu"
              onClick={() => setMenuOpen(!menuOpen)}
            >
              Menu
              <AwaitingApprovalCount latest={workflowLists.latest} />
            </button>
          </div>
          <WorkspaceSwitcher />
          <NavLink
            to="/search"
            className="workspace-search-link"
            aria-keyshortcuts="Meta+K Control+K"
          >
            Search workspace{" "}
            <kbd aria-hidden="true">
              {/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K"}
            </kbd>
          </NavLink>
          <div className="sidebar-menu" id="sidebar-menu">
            <nav className="nav" aria-label="Main">
              {(billingOn() ? [...NAV, ORGANIZATION_NAV] : NAV).map((group) => (
                <div key={group.label} role="group" aria-labelledby={`nav-${group.label}`}>
                  <p id={`nav-${group.label}`} className="nav-group-label">
                    {group.label}
                  </p>
                  <ul>
                    {group.items.map((item) => (
                      <li key={item.to}>
                        <NavLink to={item.to} end={item.to === "/"}>
                          {item.label}
                          {item.to === "/" ? (
                            <AwaitingApprovalCount latest={workflowLists.latest} />
                          ) : null}
                        </NavLink>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </nav>
            <div className="sidebar-footer">
              <Help />
              <ThemeChoice />
              <Account />
              <LegalNotices />
            </div>
          </div>
        </aside>
        <main id="main" className="content">
          {/* Keyed by workspace, so a page starts afresh in another workspace, and an answer
              for the one before cannot reach it. */}
          <div className="content-inner" key={workspace.id}>
            <RefreshFailed />
            <Outlet />
          </div>
        </main>
      </div>
    </ProjectClientContext>
  );
}

/** Who is signed in, and signing out. */
function Account() {
  const { state } = useSession();
  const signOut = useSignOut();
  if (state.status !== "signed-in") return null;
  return (
    <div className="account">
      <span className="account-email">{state.session.user.email}</span>
      <Button size="small" onClick={() => void signOut()}>
        Sign out
      </Button>
    </div>
  );
}

/**
 * Says so when reading the workspaces again failed, as after a role change or a
 * refusal: the roles and workspaces on screen may then be out of date.
 */
function RefreshFailed() {
  const { state, reload } = useWorkspaces();
  if (state.status !== "ready" || !state.refreshFailed) return null;
  return (
    <div className="banner" role="alert">
      <p>
        Could not refresh your workspaces, so your role shown here may be out of date. Nothing else
        changed.
      </p>
      <Button size="small" onClick={reload}>
        Try again
      </Button>
    </div>
  );
}
