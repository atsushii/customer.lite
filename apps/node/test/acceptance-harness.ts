// SPDX-License-Identifier: AGPL-3.0-only
import {
  buildFakeWebhook,
  fakeProviderEvent,
  fakeProviderMessageId,
  type FakeSentEmail,
} from "@customer-lite/adapter-email-fake";
import type { SystemMailer } from "@customer-lite/core";
import { ManualClock } from "@customer-lite/core/testing";
import type {
  AcceptanceHarness,
  OutboundRequest,
  SystemMail,
} from "@customer-lite/testing-acceptance";
import type pg from "pg";
import { SERVICES_OF, startServices, type RunningServices } from "../src/services";
import type { Environment } from "../src/environment";
import type { InstallationDatabase } from "./node-postgres";

// The acceptance suite's harness on Node and Postgres (ADR 0079, decision 27): the suite runs
// against `all` as it starts, migrations included: requests go through `api` and `tracker`, the `delivery`
// service's loops consume the queues on their own, and the driver drains them and fires wakes
// through the same services. Control-plane rows go into the `control` schema; a project store is
// the project's binding in `runtime`.

const OPERATOR_TOKEN = "cl_op_test_operator_token_0123456789abcdef";
const FAKE_EMAIL_WEBHOOK_SECRET = "test-webhook-secret";

/** The settings every test starts from, as the Worker's test bindings give them. */
function baseEnvironment(database: InstallationDatabase): Environment {
  return {
    DATABASE_URL: database.databaseUrl,
    MIGRATION_DATABASE_URL: database.migrationDatabaseUrl,
    // The suite names its client in cf-connecting-ip, as a trusted proxy would (decision 19),
    // from 127.0.0.1, where its requests come from.
    CLIENT_IP_HEADER: "cf-connecting-ip",
    TRUSTED_PROXIES: "127.0.0.1",
    FAKE_EMAIL_DUPLICATE_WEBHOOKS: "true",
    FAKE_EMAIL_WEBHOOK_SECRET,
    OPERATOR_TOKEN,
    APP_ORIGIN: "https://api.test",
    SEND_APPROVAL_DELIVERY: "response",
    // A placeholder, not a real secret.
    BETTER_AUTH_SECRET: "test-better-auth-secret-0123456789abcdef",
    // The recorded system mail stands in for SMTP; its sender is a placeholder.
    SYSTEM_MAIL_FROM: "system@system.test",
    // Placeholder Regions (ADR 0037), not an operator's.
    SES_REGION: "eu-west-1",
    SES_REGIONS: "eu-west-1,ap-southeast-2",
    // An obviously fake key of stored secrets (ADR 0021): 32 bytes of 0x07.
    SECRET_KEK_ID: "test",
    SECRET_KEK_test: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
  };
}

/** How long the services wait between polls that find nothing: short, so the suite runs quickly. */
const POLL_INTERVAL_MS = 20;
/** The polls `fireDueWake` makes at most for one project's wake. */
const MAX_FIRE_ROUNDS = 20;

export interface NodeHarness extends AcceptanceHarness {
  /** Starts `all` on the database: its migrations, its start checks, its port, and its loops. */
  start(): Promise<void>;
  /** The port `api` listens on, on 127.0.0.1. */
  port(): number;
  /** The port `tracker` listens on, on 127.0.0.1. */
  trackerPort(): number;
  /** Runs `sql` as an operator's psql would, on the database `all` runs on. */
  adminQuery(sql: string, params?: unknown[]): Promise<pg.QueryResult>;
  /** Clears the settings overrides, as each test ends. */
  resetSettings(): void;
  close(): Promise<void>;
}

/**
 * The harness, made before its database so a test file can describe the suite with it; `start`
 * opens the database with `open` and starts `all` on it.
 */
export function nodeHarness(open: () => Promise<InstallationDatabase>): NodeHarness {
  const clock = new ManualClock(Date.parse("2026-12-01T00:00:00Z"));
  let database: InstallationDatabase | null = null;
  let base: Environment = Object.freeze({});
  let current: Environment = base;
  const sentMail: FakeSentEmail[] = [];
  const systemMail: SystemMail[] = [];
  const outbound: OutboundRequest[] = [];
  const clientDocuments = new Map<string, Readonly<Record<string, unknown>>>();
  let services: RunningServices | null = null;
  let admin: pg.Client | null = null;

  /** The pinned network's stand-in: OAuth clients' documents, and every webhook recorded. */
  const network: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const document = clientDocuments.get(request.url);
    if (request.method === "GET" && document !== undefined) return Response.json(document);
    outbound.push({
      url: request.url,
      headers: Object.fromEntries(request.headers),
      body: await request.text(),
    });
    return new Response(null, { status: 200 });
  };

  const recordingMailer: SystemMailer = {
    async send(mail) {
      systemMail.push({ to: mail.to, text: mail.text });
      return { status: "accepted", providerMessageId: `system-${systemMail.length}` };
    },
  };

  const running = () => {
    if (services === null) throw new Error("the harness has not started all");
    return services;
  };
  const adminSession = async () => {
    if (database === null) throw new Error("the harness has not started all");
    return (admin ??= await database.admin());
  };

  return {
    async start() {
      database = await open();
      base = current = Object.freeze(baseEnvironment(database));
      services = await startServices(base, SERVICES_OF.all!, {
        clock,
        port: 0,
        trackerPort: 0,
        pollIntervalMs: POLL_INTERVAL_MS,
        dashboardDirectory: null,
        environment: () => current,
        network,
        systemMailTransport: () => recordingMailer,
        onFakeEmailSent: (sent) => void sentMail.push(sent),
      });
    },
    port: () => running().api!.port,
    trackerPort: () => running().tracker!.port,
    adminQuery: async (sql, params) => (await adminSession()).query(sql, params),
    resetSettings() {
      current = base;
    },
    async close() {
      await services?.close();
      await admin?.end();
    },
    fetch: (request) => running().api!.fetch(request, "127.0.0.1"),
    clock,
    settings: {
      operatorToken: OPERATOR_TOKEN,
      // A new settings object per override: the settings' identity is the environment's.
      override: (values) => void (current = Object.freeze({ ...current, ...values })),
    },
    async seedControlPlane({
      workspaces = [],
      projects = [],
      apiKeys = [],
      memberships = [],
      pendingSendingDomains = [],
    }) {
      const db = await adminSession();
      await db.query("BEGIN");
      try {
        for (const w of workspaces) {
          await db.query(
            "INSERT INTO control.workspaces (id, created_at, send_approval_required) VALUES ($1, $2, $3)",
            [w.id, w.createdAt, w.sendApprovalRequired ? 1 : 0],
          );
        }
        for (const p of projects) {
          await db.query(
            "INSERT INTO control.projects (id, workspace_id, created_at) VALUES ($1, $2, $3)",
            [p.id, p.workspaceId, p.createdAt],
          );
        }
        for (const k of apiKeys) {
          await db.query(
            "INSERT INTO control.api_keys (id, key_hash, project_id, prefix, last4, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
            [k.id, k.keyHash, k.projectId, k.prefix, k.last4, k.createdAt],
          );
        }
        for (const m of memberships) {
          await db.query(
            "INSERT INTO control.memberships (workspace_id, user_id, role, created_at) VALUES ($1, $2, $3, $4)",
            [m.workspaceId, m.userId, m.role, m.createdAt],
          );
        }
        for (const d of pendingSendingDomains) {
          await db.query(
            `INSERT INTO control.sending_domains (id, workspace_id, domain, status, managed_by,
               ownership_token, mail_from_domain, expires_at, created_at, updated_at)
             VALUES ($1, $2, $3, 'pending_ownership', 'runtime', $4, $5, $6, 0, 0)`,
            [d.id, d.workspaceId, d.domain, d.ownershipToken, d.mailFromDomain, d.expiresAt],
          );
        }
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    },
    oauthClients: {
      publish: (clientId, metadata) => void clientDocuments.set(clientId, metadata),
    },
    async hasProjectStore(projectId) {
      const { rows } = await (
        await adminSession()
      ).query("SELECT 1 FROM runtime.project_bindings WHERE project_id = $1", [projectId]);
      return rows.length > 0;
    },
    async hasGrant(userId, projectId) {
      const { rows } = await (
        await adminSession()
      ).query("SELECT 1 FROM control.mcp_grants WHERE user_id = $1 AND project_id = $2", [
        userId,
        projectId,
      ]);
      return rows.length > 0;
    },
    driver: {
      // Drains every queue, and the provider webhooks the sends hand to the background, until a
      // drain finds nothing more: so the clock never moves under a send.
      async finishStartedDeliveries() {
        const { delivery, background } = running();
        for (;;) {
          const claimed = await delivery!.drain();
          await background.settled();
          if (claimed === 0) return;
        }
      },
      // Fires every due wake, this project's among them, as the scheduler's loop would. A poll
      // claims the earliest-due wakes first, and the clock the suite moves makes other tests'
      // projects due too, so one poll's slots may all go to them: fire until this project's
      // wake is no longer due.
      async fireDueWake(projectId) {
        for (let round = 0; round < MAX_FIRE_ROUNDS; round += 1) {
          await running().scheduler!.fireDueWakes();
          const { rows } = await (
            await adminSession()
          ).query("SELECT 1 FROM runtime.project_wakeups WHERE project_id = $1 AND next_at <= $2", [
            projectId,
            clock.now(),
          ]);
          if (rows.length === 0) return;
        }
        throw new Error(`the wake of ${projectId} was still due after ${MAX_FIRE_ROUNDS} polls`);
      },
    },
    recorders: {
      sentMail: () => sentMail.map(({ email, tags }) => ({ email, tags })),
      systemMail: () => systemMail,
      outboundRequests: () => outbound,
    },
    fakeProvider: {
      webhook: (events, { signedWith = FAKE_EMAIL_WEBHOOK_SECRET } = {}) =>
        buildFakeWebhook(signedWith, {
          events: events.map(({ type, tags }) =>
            fakeProviderEvent(type, fakeProviderMessageId(tags.attemptId), tags, clock.now()),
          ),
        }),
    },
    // No provisioning runner on Node yet: `PROVIDER_PROVISIONING=fake` is refused at start.
    capabilities: new Set(),
  };
}
