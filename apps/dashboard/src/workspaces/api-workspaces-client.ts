// SPDX-License-Identifier: AGPL-3.0-only
import { createApiClient, type ClientOptions } from "@customer-lite/api-client";
import { ORGANIZATION_HEADER } from "../organization-header";
import { PROJECT_HEADER } from "../project-header";
import { WORKSPACE_HEADER } from "../workspace-header";
import type { WorkspacesClient } from "./workspaces-client";

/**
 * The workspace actions on the API of this origin, with the session cookie. `fetch`
 * replaces the browser's, for tests.
 */
export function createApiWorkspacesClient({
  fetch,
}: Pick<ClientOptions, "fetch"> = {}): WorkspacesClient {
  const api = createApiClient({ fetch });
  const inWorkspace = (workspaceId: string) =>
    createApiClient({ fetch, headers: () => ({ [WORKSPACE_HEADER]: workspaceId }) });
  const inOrganization = (organizationId: string) =>
    createApiClient({ fetch, headers: () => ({ [ORGANIZATION_HEADER]: organizationId }) });
  const inProject = (projectId: string) =>
    createApiClient({ fetch, headers: () => ({ [PROJECT_HEADER]: projectId }) });

  return {
    async listWorkspaces() {
      return (await api.call("workspaces.list")).workspaces;
    },
    createWorkspace(name, idempotencyKey, organizationId) {
      return api.call("workspaces.create", {
        name,
        idempotencyKey,
        ...(organizationId === undefined ? {} : { organizationId }),
      });
    },
    async listOrganizations() {
      return (await api.call("organizations.list")).organizations;
    },
    renameOrganization(organizationId, name) {
      return inOrganization(organizationId).call("organizations.rename", { name });
    },
    async listMembers(workspaceId) {
      return (await inWorkspace(workspaceId).call("members.list")).members;
    },
    setMemberRole(workspaceId, userId, role) {
      return inWorkspace(workspaceId).call("members.setRole", { userId, role });
    },
    async removeMember(workspaceId, userId) {
      await inWorkspace(workspaceId).call("members.remove", { userId });
    },
    async listInvitations(workspaceId) {
      return (await inWorkspace(workspaceId).call("invitations.list")).invitations;
    },
    async inviteMember(workspaceId, email, role) {
      const { invitation, delivery, link } = await inWorkspace(workspaceId).call(
        "invitations.create",
        { email, role },
      );
      if (delivery === "email") return { invitation, delivery };
      // The API answers the link exactly when it delivers by link.
      if (link === null)
        throw new Error("invitations.create answered link delivery without a link");
      return { invitation, delivery, link };
    },
    async revokeInvitation(workspaceId, invitationId) {
      await inWorkspace(workspaceId).call("invitations.revoke", { invitationId });
    },
    acceptInvitation(token) {
      return api.call("invitations.accept", { token });
    },
    setSendApproval(workspaceId, required) {
      return inWorkspace(workspaceId).call("workspaces.setSendApproval", { required });
    },
    async listProjects(workspaceId) {
      return (await inWorkspace(workspaceId).call("projects.list")).projects;
    },
    createProject(workspaceId, idempotencyKey) {
      return inWorkspace(workspaceId).call("projects.create", { idempotencyKey });
    },
    async listApiKeys(projectId) {
      return (await inProject(projectId).call("apiKeys.list")).keys;
    },
    createApiKey(projectId, { name, idempotencyKey }) {
      return inProject(projectId).call("apiKeys.create", {
        ...(name === null ? {} : { name }),
        idempotencyKey,
      });
    },
    revokeApiKey(projectId, id) {
      return inProject(projectId).call("apiKeys.revoke", { id });
    },
    async listGrants() {
      return (await api.call("grants.list")).grants;
    },
    async revokeGrant(id) {
      await api.call("grants.revoke", { id });
    },
  };
}
