// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback } from "react";
import type { Invitation, WorkspacesClient } from "../../workspaces/workspaces-client";
import { useWorkspaceList, type WorkspaceList } from "./use-workspace-list";

export type InvitationList = WorkspaceList<Invitation>;

/**
 * A workspace's pending invitations (ADR 0070), as `useWorkspaceList` reads a list. Only an
 * admin may read them, so nothing is read unless `admin`.
 */
export function useInvitationList(workspaceId: string, admin: boolean) {
  const read = useCallback(
    (client: WorkspacesClient) => client.listInvitations(workspaceId),
    [workspaceId],
  );
  return useWorkspaceList(read, admin);
}
