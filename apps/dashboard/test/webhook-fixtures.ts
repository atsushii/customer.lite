// SPDX-License-Identifier: AGPL-3.0-only
import type { WebhookEndpoint } from "../src/project/project-client";
import { stubWorkspaces, TEST_WORKSPACE } from "./render";

export const PROJECT = { id: "prj_1", createdAt: 0 };

/** The workspace actions where TEST_WORKSPACE, with the user's `role`, has PROJECT. */
export function workspaceWithProject(
  role: "admin" | "member" = "admin",
  overrides: Parameters<typeof stubWorkspaces>[0] = {},
) {
  return stubWorkspaces({
    listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role }]),
    listProjects: () => Promise.resolve([PROJECT]),
    ...overrides,
  });
}

/** An enabled endpoint that takes every event type and has never failed, with `overrides`. */
export function endpoint(overrides: Partial<WebhookEndpoint> = {}): WebhookEndpoint {
  return {
    id: "whk_1",
    name: "Orders backend",
    url: "https://hooks.example.com/customer-lite",
    eventTypes: [
      "message.sent",
      "message.delivered",
      "message.delayed",
      "message.soft_bounced",
      "message.bounced",
      "message.complained",
      "message.content_rejected",
      "message.opened",
      "message.clicked",
      "message.unsubscribed",
      "message.failed",
    ],
    frequency: "every",
    enabled: true,
    signing: { prefix: "cl_whsec_", last4: "wXyZ", earlier: [] },
    lastFailure: null,
    lastGivenUpAt: null,
    lastDeliveredAt: null,
    status: "no_recent_events",
    createdAt: Date.UTC(2026, 10, 20),
    updatedAt: Date.UTC(2026, 10, 20),
    ...overrides,
  };
}
