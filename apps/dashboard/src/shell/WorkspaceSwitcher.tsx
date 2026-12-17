// SPDX-License-Identifier: AGPL-3.0-only
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from "react";
import { Link } from "react-router";
import { Button } from "../ui/Button";
import { hasUnsavedEdits } from "../ui/leave-guard";
import { ROLE_LABEL } from "../ui/roles";
import {
  useCurrentWorkspace,
  useWorkspaces,
  useWorkspacesClient,
} from "../workspaces/current-workspace";
import { organizationOf, type Organization, type Workspace } from "../workspaces/workspaces-client";

/** A heading of the panel and the workspaces under it. */
interface Group {
  /** Unique among the groups: an organization's is prefixed, so no ID can match "others". */
  key: string;
  heading: string;
  workspaces: Workspace[];
}

/** Whether naming the organizations says anything: one of them is more than its one workspace. */
function groupingSays(workspaces: Workspace[], organizations: readonly Organization[]): boolean {
  return organizations.some((organization) => {
    const open = organization.workspaces.filter((w) => !w.closed);
    return (
      workspaces.some((w) => open.some((o) => o.id === w.id)) &&
      (open.length !== 1 || open[0]!.name !== organization.name)
    );
  });
}

/**
 * The user's workspaces under the name of each organization they administer, then the others
 * under "Other workspaces". One "Your workspaces" list when that says nothing more: they
 * administer none, or each holds one workspace and still has its name, so no one sees
 * "Acme" above "Acme".
 */
function groupsOf(workspaces: Workspace[], organizations: readonly Organization[]): Group[] {
  if (!groupingSays(workspaces, organizations)) {
    return [{ key: "all", heading: "Your workspaces", workspaces }];
  }
  const groups: Group[] = [];
  const grouped = new Set<string>();
  for (const organization of organizations) {
    const inIt = workspaces.filter((w) => organization.workspaces.some((o) => o.id === w.id));
    if (inIt.length === 0) continue;
    groups.push({
      key: `organization:${organization.id}`,
      heading: organization.name,
      workspaces: inIt,
    });
    for (const w of inIt) grouped.add(w.id);
  }
  const others = workspaces.filter((w) => !grouped.has(w.id));
  if (others.length > 0) {
    groups.push({ key: "others", heading: "Other workspaces", workspaces: others });
  }
  return groups;
}

/**
 * The organizations the user administers. They are read as the switcher mounts and whenever
 * the user's workspaces change, so the panel is grouped before it opens, and again each time it
 * opens, for a rename. Until a read answers, and after one fails, the last answer stands (none
 * at first), so the panel never waits on it. Only the latest read lands.
 */
function useOrganizations(open: boolean, workspaces: Workspace[]): readonly Organization[] {
  const client = useWorkspacesClient();
  const [organizations, setOrganizations] = useState<readonly Organization[]>([]);
  const latest = useRef(0);
  const read = useCallback(() => {
    const mine = ++latest.current;
    client.listOrganizations().then(
      (listed) => {
        if (mine === latest.current) setOrganizations(listed);
      },
      () => undefined,
    );
  }, [client]);
  const workspaceIds = workspaces
    .map((w) => w.id)
    .sort()
    .join(" ");

  useEffect(() => {
    read();
    // Unmounted, nothing in flight lands.
    return () => {
      latest.current += 1;
    };
  }, [read, workspaceIds]);

  useEffect(() => {
    if (open) read();
  }, [read, open]);

  return organizations;
}

/**
 * The workspace the dashboard shows, and the others the user is in. A disclosure,
 * not a menu: it holds ordinary buttons and a link, Tab moves through them, and
 * Escape, a click outside, or tabbing out closes it.
 */
export function WorkspaceSwitcher() {
  const current = useCurrentWorkspace();
  const { state, select } = useWorkspaces();
  const workspaces = state.status === "ready" ? state.workspaces : [];
  const [open, setOpen] = useState(false);
  const organizations = useOrganizations(open, workspaces);
  const groups = groupsOf(workspaces, organizations);
  const currentOrganization = organizationOf(organizations, current.id);
  /** The workspace to switch to once the person agrees to lose their unsaved edits. */
  const [leavingFor, setLeavingFor] = useState<string | null>(null);
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const pressedInside = useRef(false);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) {
        setOpen(false);
        setLeavingFor(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  // A press that started inside may end anywhere, open or not.
  useEffect(() => {
    const onPointerUp = () => (pressedInside.current = false);
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("pointercancel", onPointerUp);
    return () => {
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("pointercancel", onPointerUp);
    };
  }, []);

  function close() {
    setOpen(false);
    setLeavingFor(null);
    toggle.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (open && event.key === "Escape") {
      event.stopPropagation();
      close();
    }
  }

  // Focus leaving the open panel closes it: by Tab, or to nothing (relatedTarget null),
  // as when the window loses focus. A press inside the switcher is exempt, because
  // Safari does not focus a clicked button, and closing then would swallow the click
  // on an option; a press outside is the pointerdown listener's to handle.
  function onBlur(event: FocusEvent) {
    const next = event.relatedTarget as Node | null;
    if (!open || pressedInside.current) return;
    if (next === null || !root.current?.contains(next)) {
      setOpen(false);
      setLeavingFor(null);
    }
  }

  return (
    <div
      className="switcher"
      ref={root}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      onPointerDown={() => (pressedInside.current = true)}
    >
      <button
        ref={toggle}
        type="button"
        className="switcher-toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setOpen(!open);
          setLeavingFor(null);
        }}
      >
        <span className="switcher-text">
          <span className="switcher-name">{current.name}</span>
          <span className="switcher-role">{ROLE_LABEL[current.role]}</span>
        </span>
        <svg className="switcher-chevron" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M5 6l3-3 3 3M5 10l3 3 3-3" />
        </svg>
      </button>
      <div id={panelId} className="switcher-panel" hidden={!open}>
        {groups.map((group, index) => (
          <div key={group.key} className="switcher-group">
            <p className="switcher-heading" id={`${panelId}-group-${index}`}>
              {group.heading}
            </p>
            <ul aria-labelledby={`${panelId}-group-${index}`}>
              {group.workspaces.map((workspace) => (
                <li key={workspace.id}>
                  <button
                    type="button"
                    className="switcher-option"
                    aria-current={workspace.id === current.id ? "true" : undefined}
                    onClick={() => {
                      if (workspace.id !== current.id && hasUnsavedEdits()) {
                        setLeavingFor(workspace.id);
                        return;
                      }
                      select(workspace.id);
                      close();
                    }}
                  >
                    {workspace.name}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {leavingFor === null ? null : (
          <div className="switcher-leave" role="alert">
            <p>You have edits that are not saved. Switch workspace and lose them?</p>
            <Button size="small" onClick={() => setLeavingFor(null)}>
              Stay
            </Button>
            <Button
              size="small"
              variant="danger"
              onClick={() => {
                select(leavingFor);
                close();
              }}
            >
              Switch without saving
            </Button>
          </div>
        )}
        <Link className="switcher-new" to="/workspaces/new" onClick={() => setOpen(false)}>
          {currentOrganization === null
            ? "New workspace"
            : `New workspace in ${currentOrganization.name}`}
        </Link>
      </div>
    </div>
  );
}
