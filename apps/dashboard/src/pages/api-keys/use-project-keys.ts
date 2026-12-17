// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspacesClient } from "../../workspaces/current-workspace";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import {
  workspacesErrorCode,
  type ApiKey,
  type Project,
  type WorkspacesErrorCode,
} from "../../workspaces/workspaces-client";

export type ProjectKeys =
  | { status: "loading" }
  /** `code`: the refusal the API answered, or null for a failure such as the network's. */
  | { status: "error"; code: WorkspacesErrorCode | null }
  /** The workspace has no project yet, so it has no keys. */
  | { status: "no-project" }
  | { status: "ready"; project: Project; keys: ApiKey[] };

type Change = (keys: ApiKey[]) => ApiKey[];

/**
 * The workspace's project and its API keys, read when it mounts and on `reload`. A
 * reload keeps a shown list on screen until its answer arrives, and resolves with the
 * keys it read, or null when the read failed or a later one replaced it. A refusal
 * reads again what it may have changed: the workspaces, or the session.
 */
export function useProjectKeys(workspaceId: string): {
  state: ProjectKeys;
  reload: () => Promise<ApiKey[] | null>;
  /**
   * Applies a change the page made to the keys on screen. A change made while a read
   * is in flight is also applied to that read's answer, which may not include it.
   */
  update: (change: Change) => void;
  /** Shows the project the page just created, which has no keys yet. */
  showCreatedProject: (project: Project) => void;
} {
  const client = useWorkspacesClient();
  const reread = useRereadAfterRefusal();
  const [state, setState] = useState<ProjectKeys>({ status: "loading" });
  const generation = useRef(0);
  const changesDuringRead = useRef<Change[]>([]);

  const reload = useCallback(async () => {
    const started = ++generation.current;
    const current = () => started === generation.current;
    changesDuringRead.current = [];
    setState((shown) => (shown.status === "ready" ? shown : { status: "loading" }));
    try {
      const [project] = await client.listProjects(workspaceId);
      if (!current()) return null;
      if (project === undefined) {
        setState({ status: "no-project" });
        return [];
      }
      const listed = await client.listApiKeys(project.id);
      if (!current()) return null;
      const keys = changesDuringRead.current.reduce((list, change) => change(list), listed);
      setState({ status: "ready", project, keys });
      return keys;
    } catch (error) {
      if (!current()) return null;
      setState({ status: "error", code: workspacesErrorCode(error) });
      reread(error);
      return null;
    }
  }, [client, workspaceId, reread]);

  useEffect(() => {
    void reload();
    // An answer that lands after the page is gone changes nothing.
    return () => void generation.current++;
  }, [reload]);

  const update = useCallback((change: Change) => {
    changesDuringRead.current.push(change);
    setState((shown) =>
      shown.status === "ready" ? { ...shown, keys: change(shown.keys) } : shown,
    );
  }, []);

  const showCreatedProject = useCallback((project: Project) => {
    generation.current++;
    setState({ status: "ready", project, keys: [] });
  }, []);

  return { state, reload, update, showCreatedProject };
}

/** The keys with `key` in place of the entry with its ID, or added at the end. */
export function withKey(key: ApiKey): Change {
  return (keys) =>
    keys.some((k) => k.id === key.id)
      ? keys.map((k) => (k.id === key.id ? key : k))
      : [...keys, key];
}
