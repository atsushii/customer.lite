// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useRef, useState } from "react";
import { useCurrentWorkspace } from "../workspaces/current-workspace";
import { useRereadAfterRefusal } from "../workspaces/reread";
import { workspacesErrorCode, type WorkspacesErrorCode } from "../workspaces/workspaces-client";
import { useSendingDomainsClient } from "./context";
import type { SendingDomainsClient } from "./sending-domains-client";

export type SendingDomainsRead<T> =
  | { status: "loading" }
  /** `code`: the refusal the API answered, or null for a failure such as the network's. */
  | { status: "error"; code: WorkspacesErrorCode | null }
  | SendingDomainsAnswer<T>;

/** What the read answered, when, and how a read again over it is going (as `ProjectAnswer`). */
export interface SendingDomainsAnswer<T> {
  status: "ready";
  data: T;
  readAt: number;
  refresh: { status: "idle" | "loading" | "error"; code: WorkspacesErrorCode | null };
}

/**
 * What `read` answers for the workspace on screen, read when the page mounts, when `key` changes,
 * and on `reload` or `refresh`, as `useProjectRead` reads a project: `reload` shows a failure in
 * place of the data, `refresh` keeps the data with the failure in its `refresh`. A refusal reads
 * again what it may have changed: the workspaces, or the session.
 */
export function useSendingDomainsRead<T>(
  key: string,
  read: (client: SendingDomainsClient, workspaceId: string) => Promise<T>,
): { state: SendingDomainsRead<T>; reload: () => void; refresh: () => void } {
  const workspace = useCurrentWorkspace();
  const client = useSendingDomainsClient();
  const reread = useRereadAfterRefusal();
  const [state, setState] = useState<SendingDomainsRead<T>>({ status: "loading" });
  const generation = useRef(0);
  const latestRead = useRef(read);
  useEffect(() => {
    latestRead.current = read;
  });

  const readAgain = useCallback(
    (keepOnFailure: boolean) => {
      const started = ++generation.current;
      const current = () => started === generation.current;
      setState((shown) => {
        if (shown.status !== "ready") return { status: "loading" };
        return keepOnFailure ? { ...shown, refresh: { status: "loading", code: null } } : shown;
      });
      void (async () => {
        try {
          const data = await latestRead.current(client, workspace.id);
          if (!current()) return;
          setState({
            status: "ready",
            data,
            readAt: Date.now(),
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
    [client, workspace.id, reread, key],
  );
  const reload = useCallback(() => readAgain(false), [readAgain]);
  const refresh = useCallback(() => readAgain(true), [readAgain]);

  useEffect(() => {
    setState({ status: "loading" });
    reload();
    // An answer that lands after the page is gone changes nothing.
    return () => void generation.current++;
  }, [reload]);

  return { state, reload, refresh };
}
