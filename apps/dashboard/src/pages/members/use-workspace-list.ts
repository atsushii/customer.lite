// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspacesClient } from "../../workspaces/current-workspace";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import {
  workspacesErrorCode,
  type WorkspacesClient,
  type WorkspacesErrorCode,
} from "../../workspaces/workspaces-client";

export type WorkspaceList<T> =
  | { status: "loading" }
  /** `code`: the refusal's, or null with no answer; not_found means the user may have left the workspace. */
  | { status: "error"; code: WorkspacesErrorCode | null }
  | { status: "ready"; items: T[] };

type Change<T> = (list: T[]) => T[];

/**
 * A list a workspace page reads, such as its members or its pending invitations: read when it
 * mounts while `enabled`, and on `reload`. A reload keeps a shown list on screen until its answer
 * arrives. `reload` resolves with the list it read, or null when the read failed; a read that a
 * later one replaced resolves with the later one's answer, so each caller sees the latest list.
 * A refusal that may mean the user's access changed reads the workspaces again.
 */
export function useWorkspaceList<T>(
  read: (client: WorkspacesClient) => Promise<T[]>,
  enabled = true,
): {
  list: WorkspaceList<T>;
  reload: () => Promise<T[] | null>;
  /**
   * Applies a change the page made to the list on screen. A change made while a read is in
   * flight is also applied to that read's answer, which may not include it.
   */
  update: (change: Change<T>) => void;
} {
  const client = useWorkspacesClient();
  const reread = useRereadAfterRefusal();
  const [list, setList] = useState<WorkspaceList<T>>({ status: "loading" });
  // Replaces the read in flight: it then resolves with what `next` resolves.
  const supersede = useRef<(next: Promise<T[] | null> | null) => void>(() => undefined);
  const changesDuringRead = useRef<Change<T>[]>([]);

  const reload = useCallback(() => {
    // undefined: this read is the latest. A promise: a later read replaced it, and it
    // resolves with that read's answer. null: the page unmounted, so it resolves null.
    let replacedBy: Promise<T[] | null> | null | undefined;
    const answer = read(client).then(
      (listed) => {
        if (replacedBy !== undefined) return replacedBy;
        const changed = changesDuringRead.current.reduce((acc, change) => change(acc), listed);
        changesDuringRead.current = [];
        setList({ status: "ready", items: changed });
        return changed;
      },
      (error: unknown) => {
        if (replacedBy !== undefined) return replacedBy;
        setList({ status: "error", code: workspacesErrorCode(error) });
        reread(error);
        return null;
      },
    );
    supersede.current(answer);
    supersede.current = (next) => {
      replacedBy = next;
    };
    changesDuringRead.current = [];
    setList((shown) => (shown.status === "ready" ? shown : { status: "loading" }));
    return answer;
  }, [client, read, reread]);

  useEffect(() => {
    if (enabled) void reload();
    return () => supersede.current(null);
  }, [enabled, reload]);

  const update = useCallback((change: Change<T>) => {
    changesDuringRead.current.push(change);
    setList((state) =>
      state.status === "ready" ? { status: "ready", items: change(state.items) } : state,
    );
  }, []);

  return { list, reload, update };
}

/** The list with `entry` in place of the entry with the same key, or added at the end. */
export function withEntry<T>(key: (entry: T) => string) {
  return (entry: T) =>
    (list: T[]): T[] =>
      list.some((e) => key(e) === key(entry))
        ? list.map((e) => (key(e) === key(entry) ? entry : e))
        : [...list, entry];
}
