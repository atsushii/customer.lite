// SPDX-License-Identifier: AGPL-3.0-only
import type { ProjectClient, WebhookEndpoint } from "./project-client";
import { ProjectError } from "./project-error";
import { MESSAGE_EVENT_TYPES } from "../webhooks/event-types";
import { MAX_ENDPOINTS, SECRET_OVERLAP_HOURS, TEST_INTERVAL_SECONDS } from "../webhooks/limits";

// The fake's webhook endpoints (ADR 0059), answered as `webhookEndpoints.*` answers: at most
// 10 a project, a create's idempotency key replayed as conflict, a secret answered only by
// create and rotate, and not_found for an endpoint the project does not have. It checks only
// that a URL is https:, a name is not empty and at least one event type is chosen, not the rest
// of core's rules. A test sends nothing: it answers as the endpoint's last failure did, or 204,
// at most once every 10 seconds a project.

const OVERLAP_MS = SECRET_OVERLAP_HOURS * 3_600_000;

type WebhookEndpointActions = Pick<
  ProjectClient,
  | "listWebhookEndpoints"
  | "createWebhookEndpoint"
  | "updateWebhookEndpoint"
  | "deleteWebhookEndpoint"
  | "rotateWebhookEndpointSecret"
  | "testWebhookEndpoint"
>;

export function createFakeWebhookEndpoints(
  initial: Readonly<Record<string, readonly WebhookEndpoint[]>>,
  now: () => number,
): WebhookEndpointActions {
  const endpoints: Record<string, WebhookEndpoint[]> = Object.fromEntries(
    Object.entries(initial).map(([projectId, list]) => [projectId, list.map(copy)]),
  );
  const created = new Map<string, string>();
  const lastTestAt = new Map<string, number>();
  let issued = 0;
  let tests = 0;

  function find(projectId: string, id: string): WebhookEndpoint {
    const endpoint = endpoints[projectId]?.find((candidate) => candidate.id === id);
    if (endpoint === undefined) throw new ProjectError("not_found");
    return endpoint;
  }

  function newSecret(): string {
    issued += 1;
    return `cl_whsec_ZmFrZS1zZWNyZXQtZm9yLWRldmVsb3BtZW50LW9ubHkt${String(issued).padStart(4, "0")}=`;
  }

  const last4 = (secret: string) => secret.replace(/=+$/, "").slice(-4);

  function check(input: { name?: string; url?: string; eventTypes?: readonly string[] }) {
    const issues = [
      ...(input.name === "" ? [{ path: "name", message: "must not be empty" }] : []),
      ...(input.url !== undefined && !input.url.startsWith("https://")
        ? [{ path: "url", message: "must be an https: URL" }]
        : []),
      ...(input.eventTypes?.length === 0
        ? [{ path: "eventTypes", message: "must list at least one event type" }]
        : []),
    ];
    if (issues.length > 0) throw new ProjectError("validation_error", { issues });
  }

  return {
    async listWebhookEndpoints(projectId) {
      return (endpoints[projectId] ?? []).map(copy);
    },
    async createWebhookEndpoint(projectId, input) {
      const key =
        input.idempotencyKey === undefined ? null : `${projectId} ${input.idempotencyKey}`;
      const earlier = key === null ? undefined : created.get(key);
      if (earlier !== undefined) {
        throw new ProjectError("conflict");
      }
      check(input);
      const list = (endpoints[projectId] ??= []);
      if (list.length >= MAX_ENDPOINTS) throw new ProjectError("endpoint_limit_reached");
      const secret = newSecret();
      const at = now();
      const endpoint: WebhookEndpoint = {
        id: `whk_fake_${issued}`,
        name: input.name,
        url: input.url,
        eventTypes: MESSAGE_EVENT_TYPES.filter((type) =>
          (input.eventTypes ?? MESSAGE_EVENT_TYPES).includes(type),
        ),
        frequency: input.frequency ?? "every",
        enabled: input.enabled ?? true,
        signing: { prefix: "cl_whsec_", last4: last4(secret), earlier: [] },
        lastFailure: null,
        lastGivenUpAt: null,
        lastDeliveredAt: null,
        status: "no_recent_events",
        createdAt: at,
        updatedAt: at,
      };
      list.push(endpoint);
      if (key !== null) created.set(key, endpoint.id);
      return { endpoint: copy(endpoint), secret };
    },
    async updateWebhookEndpoint(projectId, id, changes) {
      const endpoint = find(projectId, id);
      check(changes);
      Object.assign(endpoint, changes, { updatedAt: now() });
      if (changes.eventTypes !== undefined) {
        endpoint.eventTypes = MESSAGE_EVENT_TYPES.filter((type) =>
          changes.eventTypes!.includes(type),
        );
      }
      return copy(endpoint);
    },
    async deleteWebhookEndpoint(projectId, id) {
      find(projectId, id);
      endpoints[projectId] = endpoints[projectId]!.filter((candidate) => candidate.id !== id);
    },
    async rotateWebhookEndpointSecret(projectId, id) {
      const endpoint = find(projectId, id);
      const secret = newSecret();
      const at = now();
      endpoint.signing = {
        prefix: "cl_whsec_",
        last4: last4(secret),
        earlier: [
          { prefix: "cl_whsec_", last4: endpoint.signing.last4, expiresAt: at + OVERLAP_MS },
          ...endpoint.signing.earlier.filter((s) => s.expiresAt > at),
        ].slice(0, 2),
      };
      endpoint.updatedAt = at;
      return { endpoint: copy(endpoint), secret };
    },
    async testWebhookEndpoint(projectId, id) {
      const { lastFailure } = find(projectId, id);
      const at = now();
      const last = lastTestAt.get(projectId);
      if (last !== undefined && at - last < TEST_INTERVAL_SECONDS * 1000) {
        throw new ProjectError("rate_limited");
      }
      lastTestAt.set(projectId, at);
      tests += 1;
      const eventId = `mev_fake_test_${tests}`;
      return lastFailure === null
        ? { eventId, status: 204, errorClass: null }
        : { eventId, status: lastFailure.status, errorClass: lastFailure.errorClass };
    },
  };
}

function copy(endpoint: WebhookEndpoint): WebhookEndpoint {
  return {
    ...endpoint,
    eventTypes: [...endpoint.eventTypes],
    signing: { ...endpoint.signing, earlier: endpoint.signing.earlier.map((s) => ({ ...s })) },
  };
}
