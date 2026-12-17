// SPDX-License-Identifier: AGPL-3.0-only
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useSession } from "../auth/session";
import {
  workspacesErrorCode,
  type Workspace,
  type WorkspacesClient,
  type WorkspacesErrorCode,
} from "./workspaces-client";

const REMEMBERED_KEY = "customer-lite.workspace";

/**
 * The workspace the dashboard shows: the one chosen last in this browser while
 * the user is still a member of it, else their first.
 */
export function chooseWorkspace(
  workspaces: readonly Workspace[],
  rememberedId: string | null,
): Workspace | null {
  return workspaces.find((workspace) => workspace.id === rememberedId) ?? workspaces[0] ?? null;
}

function recall(): string | null {
  try {
    return localStorage.getItem(REMEMBERED_KEY);
  } catch {
    return null;
  }
}

/**
 * Remembers the workspace to show in this browser, as choosing it does: the next read of the
 * workspaces shows it while the user is a member, as after joining one by an invitation.
 */
export function rememberWorkspace(workspaceId: string): void {
  try {
    localStorage.setItem(REMEMBERED_KEY, workspaceId);
  } catch {
    // The choice then lasts until the page is reloaded.
  }
}

/** Forgets the workspace chosen in this browser, so the next user to sign in here starts from their own first. */
function forget(): void {
  try {
    localStorage.removeItem(REMEMBERED_KEY);
  } catch {
    // Nothing was remembered.
  }
}

export type WorkspacesState =
  | { status: "loading" }
  /** The list could not be read, so the dashboard does not know which workspace to show. */
  | { status: "error"; code: WorkspacesErrorCode | null }
  /**
   * `current` is null only when the user has no workspace yet. `refreshFailed` is set
   * when a later read failed, so the list and the roles shown may be out of date.
   */
  | {
      status: "ready";
      workspaces: Workspace[];
      current: Workspace | null;
      refreshFailed: boolean;
    };

interface WorkspacesValue {
  state: WorkspacesState;
  reload: () => void;
  /** Shows another of the user's workspaces. */
  select: (workspaceId: string) => void;
  /**
   * Adds a workspace the user just created, and shows it unless `show` is false, as for one
   * whose page was left before it answered.
   */
  created: (workspace: Workspace, options?: { show: boolean }) => void;
  /** Shows what a write answered for one of the user's workspaces, keeping their role in it. */
  updated: (workspace: Omit<Workspace, "role">) => void;
}

/**
 * The workspace actions the dashboard calls; main.tsx and the tests provide them, and
 * the pages read them with `useWorkspacesClient()`.
 */
export const WorkspacesClientContext = createContext<WorkspacesClient | null>(null);

const WorkspacesContext = createContext<WorkspacesValue | null>(null);

/**
 * Reads the signed-in user's workspaces when it mounts, behind the session
 * check, and holds which one the dashboard shows.
 */
export function WorkspacesProvider({ children }: { children: ReactNode }) {
  const client = useWorkspacesClient();
  const [state, setState] = useState<WorkspacesState>({ status: "loading" });
  const generation = useRef(0);
  // Workspaces created while a read is in flight, which its answer may not list yet.
  const createdDuringRead = useRef<Workspace[]>([]);
  // What writes answered while a read is in flight, which its answer may predate.
  const updatedDuringRead = useRef<Omit<Workspace, "role">[]>([]);
  // An unauthorized answer checks the session again in the background.
  const { recheck } = useSession();
  const recheckSession = useRef(recheck);
  useEffect(() => {
    recheckSession.current = recheck;
  });

  const read = useCallback(() => {
    const started = ++generation.current;
    createdDuringRead.current = [];
    updatedDuringRead.current = [];
    // A refresh of a shown list keeps it on screen; only the first read, or one after an error, loads.
    setState((current) => (current.status === "ready" ? current : { status: "loading" }));
    client.listWorkspaces().then(
      (listed) => {
        if (started !== generation.current) return;
        const unlisted = createdDuringRead.current.filter(
          (workspace) => !listed.some((candidate) => candidate.id === workspace.id),
        );
        const workspaces = [...listed, ...unlisted].map((workspace) =>
          updatedDuringRead.current.reduce<Workspace>(
            (shown, written) => (written.id === shown.id ? { ...shown, ...written } : shown),
            workspace,
          ),
        );
        // A refresh keeps the workspace on screen while the user is still in it, even when
        // another tab has since remembered a different one.
        setState((shown) => {
          const shownId = shown.status === "ready" ? shown.current?.id : undefined;
          const current =
            workspaces.find((workspace) => workspace.id === shownId) ??
            chooseWorkspace(workspaces, recall());
          return { status: "ready", workspaces, current, refreshFailed: false };
        });
      },
      (error: unknown) => {
        if (started !== generation.current) return;
        const code = workspacesErrorCode(error);
        if (code === "unauthorized") void recheckSession.current();
        setState((current) =>
          current.status === "ready"
            ? { ...current, refreshFailed: true }
            : { status: "error", code },
        );
      },
    );
  }, [client]);

  useEffect(read, [read]);

  const value = useMemo<WorkspacesValue>(
    () => ({
      state,
      reload: read,
      select: (workspaceId) => {
        if (state.status !== "ready") return;
        const chosen = state.workspaces.find((workspace) => workspace.id === workspaceId);
        if (chosen === undefined) return;
        rememberWorkspace(chosen.id);
        setState({ ...state, current: chosen });
      },
      created: (workspace, { show } = { show: true }) => {
        // A read in flight still lands, and keeps this workspace when it does not list it yet.
        createdDuringRead.current.push(workspace);
        if (show) rememberWorkspace(workspace.id);
        setState((current) => {
          const known = current.status === "ready" ? current.workspaces : [];
          const others = known.filter((candidate) => candidate.id !== workspace.id);
          return {
            status: "ready",
            workspaces: [...others, workspace],
            current: show || current.status !== "ready" ? workspace : current.current,
            refreshFailed: current.status === "ready" && current.refreshFailed,
          };
        });
      },
      updated: (workspace) => {
        // A read in flight still lands, and keeps what this write answered when it does.
        updatedDuringRead.current.push(workspace);
        setState((current) => {
          if (current.status !== "ready") return current;
          const merge = (shown: Workspace) =>
            shown.id === workspace.id ? { ...shown, ...workspace } : shown;
          return {
            ...current,
            workspaces: current.workspaces.map(merge),
            current: current.current && merge(current.current),
          };
        });
      },
    }),
    [state, read],
  );

  return <WorkspacesContext value={value}>{children}</WorkspacesContext>;
}

export function useWorkspacesClient(): WorkspacesClient {
  const client = useContext(WorkspacesClientContext);
  if (client === null)
    throw new Error("useWorkspacesClient is used outside WorkspacesClientContext");
  return client;
}

/** Signs out, and forgets the workspace chosen in this browser. */
export function useSignOut(): () => Promise<void> {
  const { signOut } = useSession();
  return async () => {
    forget();
    await signOut();
  };
}

export function useWorkspaces(): WorkspacesValue {
  const value = useContext(WorkspacesContext);
  if (value === null) throw new Error("useWorkspaces is used outside WorkspacesProvider");
  return value;
}

/** The workspace the dashboard shows, for the pages inside the shell, which renders only once there is one. */
export function useCurrentWorkspace(): Workspace {
  const { state } = useWorkspaces();
  if (state.status !== "ready" || state.current === null) {
    throw new Error("useCurrentWorkspace is used outside a chosen workspace");
  }
  return state.current;
}
