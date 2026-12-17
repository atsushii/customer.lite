// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspacesClient } from "../../workspaces/current-workspace";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import {
  workspacesErrorCode,
  type Grant,
  type WorkspacesErrorCode,
} from "../../workspaces/workspaces-client";

export type Grants =
  | { status: "loading" }
  /**
   * `code`: the refusal the dashboard explains, or null. `answered`: whether the server answered
   * at all (any error code), so a failure it reported is not mistaken for one of the network.
   */
  | { status: "error"; code: WorkspacesErrorCode | null; answered: boolean }
  | { status: "ready"; grants: Grant[] };

/**
 * The signed-in user's grants, read when the page mounts and on `reload`. A reload keeps a
 * shown list on screen until its answer arrives; an answer that a later read replaced, or
 * that lands after the page is gone, changes nothing. `remove` takes a grant off the list on
 * screen, and off the answer of a read in flight, which may have been taken before the revoke.
 */
export function useGrants(): {
  state: Grants;
  reload: () => Promise<void>;
  remove: (grantId: string) => void;
} {
  const client = useWorkspacesClient();
  const reread = useRereadAfterRefusal();
  const [state, setState] = useState<Grants>({ status: "loading" });
  const generation = useRef(0);
  const removed = useRef(new Set<string>());

  const reload = useCallback(async () => {
    const started = ++generation.current;
    setState((shown) => (shown.status === "ready" ? shown : { status: "loading" }));
    try {
      const grants = await client.listGrants();
      if (started !== generation.current) return;
      setState({
        status: "ready",
        grants: grants.filter((grant) => !removed.current.has(grant.id)),
      });
    } catch (error) {
      if (started !== generation.current) return;
      const answered = typeof (error as { code?: unknown } | null)?.code === "string";
      setState({ status: "error", code: workspacesErrorCode(error), answered });
      reread(error);
    }
  }, [client, reread]);

  useEffect(() => {
    void reload();
    return () => void generation.current++;
  }, [reload]);

  const remove = useCallback((grantId: string) => {
    removed.current.add(grantId);
    setState((shown) =>
      shown.status === "ready"
        ? { ...shown, grants: shown.grants.filter((grant) => grant.id !== grantId) }
        : shown,
    );
  }, []);

  return { state, reload, remove };
}
