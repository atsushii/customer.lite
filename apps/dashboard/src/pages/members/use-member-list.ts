// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback } from "react";
import type {
  Member,
  WorkspacesClient,
  WorkspacesErrorCode,
} from "../../workspaces/workspaces-client";
import { useWorkspaceList, withEntry } from "./use-workspace-list";

export type MemberList =
  | { status: "loading" }
  /** `code`: the refusal's, or null with no answer; not_found means the user may have left the workspace. */
  | { status: "error"; code: WorkspacesErrorCode | null }
  | { status: "ready"; members: Member[] };

/** The members of a workspace, as `useWorkspaceList` reads a list. */
export function useMemberList(workspaceId: string): {
  members: MemberList;
  reload: () => Promise<Member[] | null>;
  update: (change: (list: Member[]) => Member[]) => void;
} {
  const read = useCallback(
    (client: WorkspacesClient) => client.listMembers(workspaceId),
    [workspaceId],
  );
  const { list, reload, update } = useWorkspaceList(read);
  const members: MemberList =
    list.status === "ready" ? { status: "ready", members: list.items } : list;
  return { members, reload, update };
}

/** The list with `member` in place of the entry with its user id, or added at the end. */
export const withMember = withEntry<Member>((member) => member.userId);
