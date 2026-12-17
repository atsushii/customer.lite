// SPDX-License-Identifier: AGPL-3.0-only
import { createApiClient, type ClientOptions } from "@customer-lite/api-client";
import { PROJECT_HEADER } from "../project-header";
import { MAX_PAGE, type ProjectClient } from "./project-client";

/**
 * The project actions on the API of this origin, with the session cookie and the
 * project named in its header on every call. `fetch` replaces the browser's, for tests.
 */
export function createApiProjectClient({
  fetch,
}: Pick<ClientOptions, "fetch"> = {}): ProjectClient {
  const inProject = (projectId: string) =>
    createApiClient({ fetch, headers: () => ({ [PROJECT_HEADER]: projectId }) });

  return {
    searchWorkflows(projectId, query) {
      return inProject(projectId).call("workflows.search", { query });
    },
    async listWorkflowPage(projectId, cursor) {
      const { workflows, nextCursor } = await inProject(projectId).call("workflows.list", {
        limit: MAX_PAGE,
        order: "created",
        ...(cursor ? { cursor } : {}),
      });
      return { items: workflows, nextCursor: nextCursor ?? null };
    },
    async listScheduleFailures(projectId, cursor) {
      const { failures, nextCursor } = await inProject(projectId).call(
        "workflows.listScheduleFailures",
        { cursor },
      );
      return { items: failures, nextCursor };
    },
    async listWorkflows(projectId) {
      return (await inProject(projectId).call("workflows.list", { limit: MAX_PAGE })).workflows;
    },
    getWorkflow(projectId, id) {
      return inProject(projectId).call("workflows.get", { id });
    },
    async listWorkflowVersions(projectId, id) {
      return (await inProject(projectId).call("workflows.listVersions", { id, limit: MAX_PAGE }))
        .versions;
    },
    getWorkflowVersion(projectId, id, version) {
      return inProject(projectId).call("workflows.getVersion", { id, version });
    },
    listAudiences(projectId, query = {}) {
      return inProject(projectId).call("audiences.list", query);
    },
    createAudience(projectId, input) {
      return inProject(projectId).call("audiences.create", input);
    },
    previewAudience(projectId, input) {
      return inProject(projectId).call("audiences.preview", input);
    },
    async listCustomers(projectId, cursor) {
      const { customers, nextCursor } = await inProject(projectId).call("customers.list", {
        cursor,
      });
      return { items: customers, nextCursor };
    },
    getMetrics(projectId, query = {}) {
      return inProject(projectId).call("metrics.get", query);
    },
    getWorkflowMetrics(projectId, query) {
      return inProject(projectId).call("metrics.workflow", query);
    },
    getCustomer(projectId, id) {
      return inProject(projectId).call("customers.get", { id });
    },
    updateCustomerAttributes(projectId, id, attributes) {
      return inProject(projectId).call("customers.upsert", { id, attributes });
    },
    getCustomerByEmail(projectId, email) {
      return inProject(projectId).call("customers.getByEmail", { email });
    },
    async listEvents(projectId, { customerId, cursor, limit } = {}) {
      const { events, nextCursor } = await inProject(projectId).call("events.list", {
        customerId,
        cursor,
        limit,
      });
      return { items: events, nextCursor };
    },
    async listMessages(projectId, query) {
      const { messages, nextCursor } = await inProject(projectId).call("messages.list", query);
      return { items: messages, nextCursor };
    },
    async listRuns(projectId, query) {
      const { runs, nextCursor } = await inProject(projectId).call("runs.list", query);
      return { items: runs, nextCursor };
    },
    listChanges(projectId, limit) {
      return inProject(projectId).call("changes.list", { limit });
    },
    getSending(projectId) {
      return inProject(projectId).call("sending.get");
    },
    async getTracking(projectId) {
      return (await inProject(projectId).call("projects.getTracking")).tracking;
    },
    async setTracking(projectId, tracking) {
      return (await inProject(projectId).call("projects.setTracking", tracking)).tracking;
    },
    async setWorkflowTracking(projectId, id, tracking) {
      return (
        await inProject(projectId).call("workflows.setTracking", {
          id,
          // Only the two settings: the input refuses any other field.
          opens: tracking.opens,
          clicks: tracking.clicks,
        })
      ).tracking;
    },
    getMessage(projectId, id) {
      return inProject(projectId).call("messages.get", { id });
    },
    saveWorkflow(projectId, input) {
      return inProject(projectId).call("workflows.upsert", input);
    },
    cancelSchedule(projectId, input) {
      return inProject(projectId).call("workflows.cancelSchedule", input);
    },
    activateWorkflow(projectId, id, confirmation) {
      return inProject(projectId).call(
        "workflows.activate",
        confirmation === undefined ? { id } : { id, confirmation },
      );
    },
    previewEmail(projectId, input) {
      return inProject(projectId).call("emails.preview", input);
    },
    async listWebhookEndpoints(projectId) {
      return (await inProject(projectId).call("webhookEndpoints.list")).webhookEndpoints;
    },
    createWebhookEndpoint(projectId, input) {
      return inProject(projectId).call("webhookEndpoints.create", input);
    },
    updateWebhookEndpoint(projectId, id, changes) {
      return inProject(projectId).call("webhookEndpoints.update", { id, ...changes });
    },
    async deleteWebhookEndpoint(projectId, id) {
      await inProject(projectId).call("webhookEndpoints.delete", { id });
    },
    rotateWebhookEndpointSecret(projectId, id) {
      return inProject(projectId).call("webhookEndpoints.rotateSecret", { id });
    },
    testWebhookEndpoint(projectId, id) {
      return inProject(projectId).call("webhookEndpoints.test", { id });
    },
  };
}
