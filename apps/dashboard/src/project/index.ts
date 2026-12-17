// SPDX-License-Identifier: AGPL-3.0-only
import { createApiProjectClient } from "./api-project-client";
import { createFakeProjectClient } from "./fake-project-client";
import type { WorkspacesClient } from "../workspaces/workspaces-client";
import type { ProjectClient } from "./project-client";

// The one place that chooses how the dashboard reads a project, as workspaces/index.ts
// does for workspaces: `vite` development uses the fake, whose projects have no
// workflows; a production build calls the API on its own origin. The fake reads send approval
// from the workspace of the project, so the Sending safety switch changes what activation does.

export function createProjectClient(workspaces: WorkspacesClient): ProjectClient {
  return import.meta.env.DEV
    ? createFakeProjectClient({
        activation: {
          sendApprovalRequired: async (projectId) => {
            for (const workspace of await workspaces.listWorkspaces()) {
              const projects = await workspaces.listProjects(workspace.id);
              if (projects.some((project) => project.id === projectId))
                return workspace.sendApprovalRequired;
            }
            return false;
          },
        },
      })
    : createApiProjectClient();
}
