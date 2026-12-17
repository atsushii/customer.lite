// SPDX-License-Identifier: AGPL-3.0-only
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { awaitingApproval } from "../project/awaiting-approval";
import type { ProjectClient, WorkflowSummary } from "../project/project-client";
import { useProjectClient } from "../project/project-read";
import { useCurrentWorkspace } from "../workspaces/current-workspace";

/** The newest `workflows.list` answer a page got, with the workspace it lists. */
export interface WorkflowListAnswer {
  workspaceId: string;
  workflows: WorkflowSummary[];
}

/**
 * The project client for the pages, with the answer to the newest `workflows.list` read any of them started in
 * the workspace on screen as `latest`, such as the Overview's or Workflows': the sidebar's count
 * is read from it, so it adds no read of its own. A read that fails is not an answer, and changes
 * nothing. An answer for another workspace than the one on screen when it arrives, such as one
 * that lands after a switch, is dropped, so a workspace switched back to shows no count until a
 * page reads its workflows again. It takes every answer as the newest page of the project's
 * workflows, as `workflows.list` answers with no filter and no cursor; a filtered read of it
 * would need its own action, not this one.
 */
export function useWorkflowListWatch(): {
  client: ProjectClient;
  latest: WorkflowListAnswer | null;
} {
  const client = useProjectClient();
  const workspaceId = useCurrentWorkspace().id;
  const [latest, setLatest] = useState<WorkflowListAnswer | null>(null);
  // Another workspace starts with no answer: the one before's is never kept for a switch back.
  const [answersFor, setAnswersFor] = useState(workspaceId);
  if (answersFor !== workspaceId) {
    setAnswersFor(workspaceId);
    setLatest(null);
  }
  // Set before the browser paints the switch, so no answer for the workspace before is kept.
  const onScreen = useRef(workspaceId);
  useLayoutEffect(() => {
    onScreen.current = workspaceId;
  }, [workspaceId]);
  // Reads are numbered as they start, so an older one that lands after a newer one is dropped.
  const reads = useRef({ started: 0, accepted: 0 });
  const watched = useMemo(() => {
    // The other actions are looked up on the client when called, not copied, so a test's spy
    // on the client sees them.
    return Object.assign(Object.create(client) as ProjectClient, {
      listWorkflows: async (projectId: string) => {
        const read = ++reads.current.started;
        const workflows = await client.listWorkflows(projectId);
        if (onScreen.current === workspaceId && read > reads.current.accepted) {
          reads.current.accepted = read;
          setLatest({ workspaceId, workflows });
        }
        return workflows;
      },
    });
  }, [client, workspaceId]);
  return { client: watched, latest };
}

/**
 * How many versions wait for approval, beside Overview in the sidebar: the amber of what waits
 * on a person, as a figure for the eye and words for a screen reader. Nothing while none waits,
 * or while it is not known: until a page of this workspace has read the workflows. It does not
 * poll.
 */
export function AwaitingApprovalCount({ latest }: { latest: WorkflowListAnswer | null }) {
  const workspaceId = useCurrentWorkspace().id;
  if (latest === null || latest.workspaceId !== workspaceId) return null;
  const { waiting, readAll } = awaitingApproval(latest.workflows);
  const count = waiting.length;
  if (count === 0) return null;
  const words = `${readAll ? "" : "at least "}${count} ${count === 1 ? "version" : "versions"} waiting for approval`;
  return (
    <span className="nav-count">
      <span aria-hidden="true">{readAll ? count : `${count}+`}</span>
      <span className="visually-hidden">, {words}</span>
    </span>
  );
}
