// SPDX-License-Identifier: AGPL-3.0-only
import {
  buildFakeWebhook,
  fakeProviderEvent,
  fakeProviderMessageId,
} from "@customer-lite/adapter-email-fake";
import type { AcceptanceHarness } from "@customer-lite/testing-acceptance";
import { env, listDurableObjectIds, runDurableObjectAlarm, SELF } from "cloudflare:test";
import { recordedSystemMailEnv, systemMail } from "./session";
import {
  clientDocuments,
  clock,
  envOverrides,
  sentEmails,
  waitForRunningDeliveries,
  webhookRequests,
} from "./worker";

/**
 * The acceptance suite's harness on workerd (ADR 0079, decision 27): requests go through the
 * test Worker's entry, control-plane rows go into D1, a project store is the project's Durable
 * Object, and a wake is its alarm, run as the platform would. The recorders read the test
 * Worker's records; `reset-env-overrides.ts` clears the settings overrides after every test.
 * Overriding settings also binds the recording system mail, which a sign-in needs and no
 * binding of the test Worker gives.
 */
if (env.OPERATOR_TOKEN === undefined) throw new Error("the test bindings set OPERATOR_TOKEN");

export const workerdHarness: AcceptanceHarness = {
  fetch: (request) => SELF.fetch(request),
  clock,
  settings: {
    operatorToken: env.OPERATOR_TOKEN,
    override: (values) => void Object.assign(envOverrides, recordedSystemMailEnv, values),
  },
  async seedControlPlane({
    workspaces = [],
    projects = [],
    apiKeys = [],
    memberships = [],
    pendingSendingDomains = [],
  }) {
    const statements = [
      ...workspaces.map((w) =>
        env.CONTROL_DB.prepare(
          "INSERT INTO workspaces (id, created_at, send_approval_required) VALUES (?, ?, ?)",
        ).bind(w.id, w.createdAt, w.sendApprovalRequired ? 1 : 0),
      ),
      ...projects.map((p) =>
        env.CONTROL_DB.prepare(
          "INSERT INTO projects (id, workspace_id, created_at) VALUES (?, ?, ?)",
        ).bind(p.id, p.workspaceId, p.createdAt),
      ),
      ...apiKeys.map((k) =>
        env.CONTROL_DB.prepare(
          "INSERT INTO api_keys (id, key_hash, project_id, prefix, last4, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        ).bind(k.id, k.keyHash, k.projectId, k.prefix, k.last4, k.createdAt),
      ),
      ...memberships.map((m) =>
        env.CONTROL_DB.prepare(
          "INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)",
        ).bind(m.workspaceId, m.userId, m.role, m.createdAt),
      ),
      ...pendingSendingDomains.map((d) =>
        env.CONTROL_DB.prepare(
          `INSERT INTO sending_domains (id, workspace_id, domain, status, managed_by, ownership_token,
             mail_from_domain, expires_at, created_at, updated_at)
           VALUES (?, ?, ?, 'pending_ownership', 'runtime', ?, ?, ?, 0, 0)`,
        ).bind(d.id, d.workspaceId, d.domain, d.ownershipToken, d.mailFromDomain, d.expiresAt),
      ),
    ];
    if (statements.length > 0) await env.CONTROL_DB.batch(statements);
  },
  oauthClients: {
    publish: (clientId, metadata) => void clientDocuments.set(clientId, metadata),
  },
  async hasProjectStore(projectId) {
    const wanted = env.PROJECTS.idFromName(projectId);
    return (await listDurableObjectIds(env.PROJECTS)).some((id) => id.equals(wanted));
  },
  async hasGrant(userId, projectId) {
    const row = await env.CONTROL_DB.prepare(
      "SELECT 1 FROM mcp_grants WHERE user_id = ? AND project_id = ?",
    )
      .bind(userId, projectId)
      .first();
    return row !== null;
  },
  driver: {
    finishStartedDeliveries: waitForRunningDeliveries,
    async fireDueWake(projectId) {
      await runDurableObjectAlarm(env.PROJECTS.get(env.PROJECTS.idFromName(projectId)));
    },
  },
  recorders: {
    sentMail: () => sentEmails.map(({ email, tags }) => ({ email, tags })),
    systemMail,
    outboundRequests: () =>
      webhookRequests.map(({ url, headers, body }) => ({ url, headers, body })),
  },
  fakeProvider: {
    webhook: (events, { signedWith = env.FAKE_EMAIL_WEBHOOK_SECRET } = {}) =>
      buildFakeWebhook(signedWith, {
        events: events.map(({ type, tags }) =>
          fakeProviderEvent(type, fakeProviderMessageId(tags.attemptId), tags, clock.now()),
        ),
      }),
  },
  capabilities: new Set(["fake-provider-provisioning"]),
};
