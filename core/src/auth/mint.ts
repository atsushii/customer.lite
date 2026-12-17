// SPDX-License-Identifier: AGPL-3.0-only
import type { ProjectRef } from "../ports";
import type {
  ActorScope,
  OrganizationScope,
  ProjectKeyWorkspaceScope,
  ProjectScope,
  WorkspaceScope,
} from "./scope";

// The only place scopes are created. Import it only from `core/src/auth`.

export function mintProjectScope(project: ProjectRef): ProjectScope {
  return { workspaceId: project.workspaceId, projectId: project.projectId } as ProjectScope;
}

export function mintWorkspaceScope(workspaceId: string, userId: string): WorkspaceScope {
  return { workspaceId, userId } as WorkspaceScope;
}

export function mintProjectKeyWorkspaceScope(workspaceId: string): ProjectKeyWorkspaceScope {
  return { workspaceId, userId: null } as ProjectKeyWorkspaceScope;
}

export function mintActorScope(userId: string): ActorScope {
  return { userId } as ActorScope;
}

export function mintOrganizationScope(organizationId: string, userId: string): OrganizationScope {
  return { organizationId, userId } as OrganizationScope;
}
