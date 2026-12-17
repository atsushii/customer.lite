// SPDX-License-Identifier: AGPL-3.0-only
import type { ProjectClient } from "../../project/project-client";
import { useProjectRead } from "../../project/project-read";

const listWorkflows = (client: ProjectClient, projectId: string) => client.listWorkflows(projectId);

/**
 * The workflows of the project of the workspace on screen, as `workflows.list` answers them:
 * the most recently updated first, `MAX_PAGE` at most. It never reads with another
 * workspace's project (project/project-read.ts).
 */
export function useWorkflowList() {
  return useProjectRead("workflows", listWorkflows);
}
