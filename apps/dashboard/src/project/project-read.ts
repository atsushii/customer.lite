// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useCurrentWorkspace, useWorkspacesClient } from "../workspaces/current-workspace";
import { useRereadAfterRefusal } from "../workspaces/reread";
import { workspacesErrorCode, type WorkspacesErrorCode } from "../workspaces/workspaces-client";
import type { ProjectClient } from "./project-client";

/**
 * The project actions the dashboard calls; main.tsx and the tests provide them, and
 * the pages read them with `useProjectClient()`.
 */
export const ProjectClientContext = createContext<ProjectClient | null>(null);

export function useProjectClient(): ProjectClient {
  const client = useContext(ProjectClientContext);
  if (client === null) throw new Error("useProjectClient is used outside ProjectClientContext");
  return client;
}

export type ProjectRead<T> =
  | { status: "loading" }
  /** `code`: the refusal the API answered, or null for a failure such as the network's. */
  | { status: "error"; code: WorkspacesErrorCode | null }
  /** The workspace has no project yet, so there is nothing in it to read. */
  | { status: "no-project" }
  | ProjectAnswer<T>;

/** A read as a section is handed it: what it shows, and how to read it again. */
export interface ProjectReadHandle<T> {
  state: ProjectRead<T>;
  reload: () => void;
}

/** What the read answered for the project, and when. */
export interface ProjectAnswer<T> {
  status: "ready";
  projectId: string;
  data: T;
  /** When the answer on screen arrived, in milliseconds since the Unix epoch. */
  readAt: number;
  /**
   * When the read that answered it started: a change made after this may be missing from
   * `data`, so a page that keeps its own changes applies those over it.
   */
  startedAt: number;
  /** The read `refresh` started over this data: under way, or failed with `code`, as an error's. */
  refresh: { status: "idle" | "loading" | "error"; code: WorkspacesErrorCode | null };
}

/**
 * What `read` answers for the project of the workspace on screen, read when the page
 * mounts, when `key` changes, and on `reload` or `refresh`. `key` names what `read` reads, such as
 * `workflow:wf_1`: a read of something else must have a new key. The project is looked
 * up from the workspace each time, so a page never reads with another workspace's project; the
 * shell starts the page afresh when the workspace changes. Either keeps shown data
 * on screen until its answer arrives. They differ when the read fails: `reload` shows
 * the error in place of the data, for a page that must not go on with what it had; after
 * `refresh` the data stays, with the time it was read at, and says so in its `refresh`.
 * A refusal reads again what it may have changed: the workspaces, or the session.
 * With `keepShownOnNewKey`, a new key reads as `refresh` does, over the data on screen: for a read
 * of the same thing in another way, such as the figures of another period.
 */
export function useProjectRead<T>(
  key: string,
  read: (client: ProjectClient, projectId: string) => Promise<T>,
  { keepShownOnNewKey = false }: { keepShownOnNewKey?: boolean } = {},
): { state: ProjectRead<T>; reload: () => void; refresh: () => void } {
  const workspace = useCurrentWorkspace();
  const workspaces = useWorkspacesClient();
  const client = useProjectClient();
  const reread = useRereadAfterRefusal();
  const [state, setState] = useState<ProjectRead<T>>({ status: "loading" });
  const generation = useRef(0);
  const latestRead = useRef(read);
  useEffect(() => {
    latestRead.current = read;
  });

  const readAgain = useCallback(
    (keepOnFailure: boolean) => {
      const started = ++generation.current;
      const startedAt = Date.now();
      const current = () => started === generation.current;
      setState((shown) => {
        if (shown.status !== "ready") return { status: "loading" };
        return keepOnFailure ? { ...shown, refresh: { status: "loading", code: null } } : shown;
      });
      void (async () => {
        try {
          const [project] = await workspaces.listProjects(workspace.id);
          if (!current()) return;
          if (project === undefined) {
            setState({ status: "no-project" });
            return;
          }
          const data = await latestRead.current(client, project.id);
          if (!current()) return;
          setState({
            status: "ready",
            projectId: project.id,
            data,
            readAt: Date.now(),
            startedAt,
            refresh: { status: "idle", code: null },
          });
        } catch (error) {
          if (!current()) return;
          const code = workspacesErrorCode(error);
          setState((shown) =>
            keepOnFailure && shown.status === "ready"
              ? { ...shown, refresh: { status: "error", code } }
              : { status: "error", code },
          );
          reread(error);
        }
      })();
    },
    // `key` names what is read, so a new one reads again.
    [workspaces, client, workspace.id, reread, key],
  );
  const reload = useCallback(() => readAgain(false), [readAgain]);
  const refresh = useCallback(() => readAgain(true), [readAgain]);

  useEffect(() => {
    if (keepShownOnNewKey) {
      refresh();
    } else {
      // A new key shows loading, not the data of the key before it.
      setState({ status: "loading" });
      reload();
    }
    // An answer that lands after the page is gone changes nothing.
    return () => void generation.current++;
  }, [reload, refresh, keepShownOnNewKey]);

  return { state, reload, refresh };
}
