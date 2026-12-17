// SPDX-License-Identifier: AGPL-3.0-only
import {
  allTimeCount,
  projectCommands,
  definitionHash,
  TOTAL_FIGURE_FACTS,
  type MessageCountQuery,
  type MessageListQuery,
  type ProjectTx,
  type PagePosition,
  type RunListQuery,
  type RunListStatus,
  type WorkflowReportQuery,
  type WorkflowDefinition,
} from "@customer-lite/core";
import { scopeForTest } from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";

// The project-store migrations, checked on each target's own SQL engine from a
// store that holds data written under an earlier schema version.

/** A project store being migrated, opened at an earlier schema version. */
export interface MigratingStore {
  /** Runs one SQL statement against the store as it is now. */
  exec(sql: string, ...parameters: unknown[]): Promise<void>;
  /** Applies every pending migration, as the target does when it opens the store. */
  migrate(): Promise<void>;
  /** Reads the migrated store through the target's repositories. */
  read<T>(query: (tx: ProjectTx) => Promise<T>): Promise<T>;
  /** The store's query plan, one line per step, of the count a report reads with `query`. */
  planOfMessageCount(query: MessageCountQuery): Promise<string[]>;
  /** The query plans of metrics.workflow's reads for `query`, and of one version's first run. */
  planOfWorkflowReport(
    query: WorkflowReportQuery,
    version: number,
  ): Promise<{
    started: string[];
    reached: string[];
    ended: string[];
    firstRun: string[];
    messages: string[];
  }>;
  /**
   * The store's query plans, one line per step, of the queries a page of messages reads with
   * `query`: the one finding where the page's read stops, or null when it reads none, and the rows.
   */
  planOfMessageList(query: MessageListQuery): Promise<{ stop: string[] | null; rows: string[] }>;
  /**
   * The store's query plans, one line per step, of the queries a page of runs reads with `query`:
   * the one finding where the page's read stops, or null when it reads none, and the rows.
   */
  planOfRunList(query: RunListQuery): Promise<{ stop: string[] | null; rows: string[] }>;
  /** The store's query plan, one line per step, of the customer lookup by `email` (normal form). */
  planOfCustomerByEmail(email: string): Promise<string[]>;
  /**
   * The store's query plans, one line per step, of a resume's reads of waiting messages (migration
   * 29): the count of one workflow's held messages, and a batch of those to release.
   */
  planOfWaitingMessages(): Promise<{
    count: string[];
    release: string[];
    releaseCount: string[];
    planLimitedRelease: string[];
    leasesToReport: string[];
  }>;
}

export interface StoreMigrationHarness {
  /** A new, empty project store migrated only to schema `version`, for project `projectId`. */
  open(projectId: string, version: number): Promise<MigratingStore>;
}

const definition = (subject: string): WorkflowDefinition => ({
  trigger: { type: "event", event: "signup" },
  steps: [{ id: "mail", type: "send_email", from: "team@example.test", subject, body: "Hello" }],
});

export function describeStoreMigrations(name: string, harness: () => StoreMigrationHarness): void {
  describe(`project-store migrations: ${name}`, () => {
    it("preserves a selected legacy batch and scopes selection chunks and bounded cleanup to one project/occurrence", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 35);
      await store.exec(
        "INSERT INTO schedule_occurrences (project_id,id,workflow_id,version,activation_epoch,fire_at,due_at,status,cursor,remaining,selected,wake_failures) VALUES (?,'occ','wf',1,1,1,1,'sending',NULL,'[\"legacy\"]',1,0)",
        projectId,
      );
      await store.migrate();
      await store.read(async (tx) => {
        expect(await tx.occurrences.get("occ")).toMatchObject({
          remaining: ["legacy"],
          cleanupOnly: false,
        });
        await tx.occurrences.addChunk("occ", 1, ["first"]);
        await tx.occurrences.addChunk("occ", 2, ["second"]);
        expect(await tx.occurrences.takeChunk("occ")).toEqual(["first"]);
        await tx.occurrences.addChunk("occ", 3, ["last"]);
        expect(await tx.occurrences.discardChunks("occ", 1)).toBe(true);
        expect(await tx.occurrences.takeChunk("occ")).toEqual(["last"]);
        expect(await tx.occurrences.takeChunk("occ")).toEqual([]);
      });
      await store.exec(
        "INSERT INTO schedule_occurrences (project_id,id,workflow_id,version,activation_epoch,fire_at,due_at,status,cursor,remaining,selected,wake_failures) VALUES ('other','occ','wf',1,1,1,1,'sending',NULL,'[]',1,0)",
      );
      await store.exec(
        "INSERT INTO schedule_recipient_chunks (project_id,occurrence_id,position,recipients) VALUES ('other','occ',0,'[\"foreign\"]')",
      );
      expect(await store.read((tx) => tx.occurrences.takeChunk("occ"))).toEqual([]);
      expect(await store.read((tx) => tx.occurrences.discardChunks("occ", 1))).toBe(false);
      await store.read(async (tx) => {
        await tx.occurrences.addChunk("occ", 0, ["own"]);
        expect(await tx.occurrences.discardChunks("occ", 1)).toBe(true);
      });
      // A second insert can only conflict if the other project's chunk survived the sweep.
      await expect(
        store.exec(
          "INSERT INTO schedule_recipient_chunks (project_id,occurrence_id,position,recipients) VALUES ('other','occ',0,'[]')",
        ),
      ).rejects.toThrow();
    });

    it.each(["republished", "cancelled", "quarantined"] as const)(
      "erases a %s occurrence over bounded wakes",
      async (reason) => {
        const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
        const store = await harness().open(projectId, 35);
        await store.migrate();
        const env = {
          scope: scopeForTest("workspace", projectId),
          clock: { now: () => 10 },
          ids: { next: () => "unused", secret: () => "unused" },
        };
        const item = { item: { kind: "once" as const, id: "occ" } };
        await store.read(async (tx) => {
          await tx.occurrences.put({
            id: "occ",
            workflowId: "wf",
            version: 1,
            activationEpoch: 1,
            fireAt: 1,
            dueAt: 1,
            status: reason === "cancelled" ? "cancelled" : "selecting",
            cursor: null,
            remaining: [],
            selected: 900,
            cleanupOnly: false,
            wakeFailures: 4,
          });
          for (let index = 0; index < 9; index++)
            await tx.occurrences.addChunk("occ", index, [String(index)]);
          if (reason === "republished") await tx.occurrences.cancelPending("wf", "new", 10);
          if (reason === "quarantined")
            expect(await projectCommands.deferDueItem(tx, item, env)).toEqual({
              quarantined: true,
            });
        });
        const terminal = reason === "quarantined" ? "failed" : "cancelled";
        const wake = () => store.read((tx) => projectCommands.processDueItem(tx, item, env));
        await wake();
        expect(await store.read((tx) => tx.occurrences.get("occ"))).toMatchObject({
          status: terminal,
          cleanupOnly: true,
          dueAt: 10,
        });
        await wake();
        expect(await store.read((tx) => tx.occurrences.get("occ"))).toMatchObject({
          status: terminal,
          cleanupOnly: false,
          dueAt: null,
        });
        expect(await store.read((tx) => tx.occurrences.takeChunk("occ"))).toEqual([]);
      },
    );

    it("gives existing and recreated customer profiles independent audience membership keys", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 33);
      const insert = () =>
        store.exec(
          "INSERT INTO customers (project_id, id, email, attributes, created_at, updated_at) VALUES (?, 'member', NULL, '{}', 0, 0)",
          projectId,
        );
      await insert();
      await store.migrate();
      const readKey = () => store.read((tx) => tx.audiences.customerKey("member"));
      const oldKey = await readKey();
      expect(oldKey).toMatch(/^cus_[a-f0-9]{32}$/);
      await store.migrate();
      expect(await readKey()).toBe(oldKey);
      await store.exec("DELETE FROM customers WHERE project_id = ? AND id = 'member'", projectId);
      expect(await readKey()).toBeNull();
      await insert();
      expect(await readKey()).toMatch(/^cus_[a-f0-9]{32}$/);
      expect(await readKey()).not.toBe(oldKey);
    });

    it("gives active workflows live = latest version and drafts null, and hashes saved versions", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 1);
      const workflows: Array<[id: string, status: string, versions: number]> = [
        ["running", "active", 2],
        ["unpublished", "draft", 1],
      ];
      for (const [id, status, versions] of workflows) {
        await store.exec(
          `INSERT INTO workflows (project_id, id, name, status, current_version, activation_epoch,
            reentry_policy, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'no-while-active', 1, 1)`,
          projectId,
          id,
          id,
          status,
          versions,
          status === "active" ? 1 : 0,
        );
        for (let version = 1; version <= versions; version += 1) {
          await store.exec(
            `INSERT INTO workflow_versions (project_id, workflow_id, version, definition, created_at)
              VALUES (?, ?, ?, ?, 1)`,
            projectId,
            id,
            version,
            JSON.stringify(definition(`${id} v${version}`)),
          );
        }
      }

      await store.migrate();

      const migrated = await store.read(async (tx) => ({
        running: await tx.workflows.get("running"),
        unpublished: await tx.workflows.get("unpublished"),
        hashes: [
          (await tx.workflows.getVersion("running", 1))?.definitionHash,
          (await tx.workflows.getVersion("running", 2))?.definitionHash,
          (await tx.workflows.getVersion("unpublished", 1))?.definitionHash,
        ],
      }));
      expect(migrated.running).toMatchObject({
        status: "active",
        latestVersion: 2,
        liveVersion: 2,
        activationEpoch: 1,
      });
      expect(migrated.unpublished).toMatchObject({
        status: "draft",
        latestVersion: 1,
        liveVersion: null,
      });
      expect(migrated.hashes).toEqual([
        definitionHash(definition("running v1")),
        definitionHash(definition("running v2")),
        definitionHash(definition("unpublished v1")),
      ]);
    });

    it("moves an adapter's unknown label to providerReason and backfills firstAttemptedAt", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 2);
      const messages: Array<
        [id: string, state: string, reason: string | null, attemptedAt: number | null]
      > = [
        ["msg_reset", "unknown", "fake_connection_reset", 1_000],
        ["msg_lease", "unknown", "lease_expired", 2_000],
        ["msg_thrown", "unknown", "adapter_error", 3_000],
        ["msg_queued", "queued", null, null],
      ];
      for (const [id, state, reason, attemptedAt] of messages) {
        await store.exec(
          `INSERT INTO messages (project_id, id, run_id, step_id, customer_id, to_address, from_address,
            subject, body, state, reason, attempt_id, attempt_count, attempted_at, deadline_at, not_before,
            provider_message_id, delivery_status, wake_failures, quarantined_at, created_at, updated_at)
           VALUES (?, ?, 'run_1', ?, 'ada', 'ada@example.test', 'team@example.test', 'Hi', 'Hello', ?, ?,
            'att_1', 1, ?, NULL, NULL, NULL, NULL, 0, NULL, 0, 0)`,
          projectId,
          id,
          `step_${id}`,
          state,
          reason,
          attemptedAt,
        );
      }

      await store.migrate();

      const migrated = await store.read(async (tx) => ({
        reset: await tx.messages.get("msg_reset"),
        lease: await tx.messages.get("msg_lease"),
        thrown: await tx.messages.get("msg_thrown"),
        queued: await tx.messages.get("msg_queued"),
      }));
      expect(migrated.reset).toMatchObject({
        state: "unknown",
        reason: "provider",
        providerReason: "fake_connection_reset",
        unsubscribeTokenHash: null,
        firstAttemptedAt: 1_000,
      });
      expect(migrated.lease).toMatchObject({
        reason: "lease_expired",
        providerReason: null,
        firstAttemptedAt: 2_000,
      });
      expect(migrated.thrown).toMatchObject({ reason: "adapter_error", providerReason: null });
      expect(migrated.queued).toMatchObject({
        state: "queued",
        firstAttemptedAt: null,
        unavailableAttemptCount: 0,
        trackedClicks: false,
        trackedOpens: false,
      });
    });

    it("adds changes (20): a store migrated from 19 has none, and lists them newest first", async () => {
      const store = await harness().open(
        `prj_migration_${Math.random().toString(36).slice(2)}`,
        19,
      );
      // Migration 20 adds the table: the store at 19 has none to read.
      await expect(
        store.read((tx) => tx.changes.list({ limit: 10, after: null })),
      ).rejects.toThrow();
      await store.migrate();
      expect(await store.read((tx) => tx.changes.list({ limit: 10, after: null }))).toEqual({
        rows: [],
        stoppedAt: null,
      });
      const by = { kind: "grant" as const, id: "grt_1", userId: "usr_1" };
      const saved = { kind: "version_saved" as const, workflowId: "welcome", version: 1 };
      await store.read((tx) => tx.changes.insert({ ...saved, id: "chg_1", createdAt: 10, by }));
      await store.read((tx) =>
        tx.changes.insert({
          kind: "tracking_changed",
          workflowId: null,
          tracking: { opens: false, clicks: true },
          id: "chg_2",
          createdAt: 20,
          by: { kind: "user", id: "usr_1" },
        }),
      );
      const listed = (await store.read((tx) => tx.changes.list({ limit: 10, after: null }))).rows;
      expect(listed.map((c) => c.id)).toEqual(["chg_2", "chg_1"]);
      expect(listed[1]).toEqual({ ...saved, id: "chg_1", createdAt: 10, by });
      expect(
        await store.read((tx) => tx.changes.list({ limit: 10, after: { at: 20, id: "chg_2" } })),
      ).toEqual({ rows: [listed[1]], stoppedAt: null });
    });

    it("keeps a replica written before versions, at version -1", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 5);
      await store.exec(
        "INSERT INTO sender_replica (project_id, provider_tenant) VALUES (?, 'tenant-a')",
        projectId,
      );
      await store.exec(
        "INSERT INTO verified_sending_domains (project_id, domain) VALUES (?, 'example.test')",
        projectId,
      );

      await store.migrate();

      // Version -1: core's replaceSenderReplica lets any control-plane write (version 0 or more) replace it.
      expect(await store.read((tx) => tx.senderReplica.get())).toEqual({
        version: -1,
        providerTenant: "tenant-a",
        providerRegion: null,
        verifiedDomains: ["example.test"],
        workspaceState: "open",
      });
    });

    it("keeps a replica written before Regions (7), with no Region until the resync gives it one", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 7);
      await store.exec(
        "INSERT INTO sender_replica (project_id, provider_tenant, version) VALUES (?, 'tenant-a', 4)",
        projectId,
      );

      await store.migrate();

      // No Region: the adapter sends through its default Region, as before (ADR 0037).
      expect(await store.read((tx) => tx.senderReplica.get())).toEqual({
        version: 4,
        providerTenant: "tenant-a",
        providerRegion: null,
        verifiedDomains: [],
        workspaceState: "open",
      });
      await store.read((tx) =>
        tx.senderReplica.replace({
          version: 5,
          providerTenant: "tenant-a",
          providerRegion: "eu-west-1",
          verifiedDomains: [],
          workspaceState: "open",
        }),
      );
      expect(await store.read((tx) => tx.senderReplica.get())).toMatchObject({
        version: 5,
        providerRegion: "eu-west-1",
      });
    });

    it("upgrades a store with send approvals (4) through the replica (5) and its version (6)", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 4);
      await store.exec(
        `INSERT INTO send_approvals (project_id, id, workflow_id, version, definition_hash,
          reentry_policy, status, requested_at, expires_at, decided_link_id, decided_by, decided_at)
         VALUES (?, 'apr_1', 'welcome', 1, 'hash', 'no-while-active', 'pending', 10, 20, NULL, NULL, NULL)`,
        projectId,
      );

      await store.migrate();

      const migrated = await store.read(async (tx) => ({
        approval: await tx.sendApprovals.get("apr_1"),
        replica: await tx.senderReplica.get(),
      }));
      expect(migrated.approval).toMatchObject({
        id: "apr_1",
        workflowId: "welcome",
        version: 1,
        status: "pending",
      });
      // No replica yet: it fails closed until the resync writes one (ADR 0035).
      expect(migrated.replica).toEqual({
        version: -1,
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: [],
        workspaceState: "open",
      });
      await store.read((tx) =>
        tx.senderReplica.replace({
          version: 0,
          providerTenant: "tenant-a",
          providerRegion: "eu-west-1",
          verifiedDomains: ["example.test"],
          workspaceState: "open",
        }),
      );
      expect(await store.read((tx) => tx.senderReplica.get())).toEqual({
        version: 0,
        providerTenant: "tenant-a",
        providerRegion: "eu-west-1",
        verifiedDomains: ["example.test"],
        workspaceState: "open",
      });
    });

    it("adds send confirmations (10) to a store with events, and counts its customers by event", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 9);
      const events: Array<[id: string, customer: string, name: string, at: number]> = [
        ["evt_1", "cus_a", "signup", 100],
        ["evt_2", "cus_a", "signup", 200],
        ["evt_3", "cus_b", "signup", 300],
        ["evt_4", "cus_c", "signup", 50],
        ["evt_5", "cus_d", "login", 300],
      ];
      for (const [id, customer, name, at] of events) {
        await store.exec(
          `INSERT INTO events (project_id, id, customer_id, name, properties, idempotency_key, received_at)
           VALUES (?, ?, ?, ?, '{}', NULL, ?)`,
          projectId,
          id,
          customer,
          name,
          at,
        );
      }

      await store.migrate();

      const migrated = await store.read(async (tx) => ({
        customers: await tx.events.countCustomersSince("signup", 60),
        issued: await tx.sendConfirmations.countIssuedAfter(0),
      }));
      expect(migrated).toEqual({ customers: 2, issued: 0 });
      await store.read((tx) =>
        tx.sendConfirmations.put({
          tokenHash: "a".repeat(64),
          requestHash: "b".repeat(64),
          bindingHash: "c".repeat(64),
          createdAt: 1,
          expiresAt: 2,
          usedAt: null,
          resultReference: null,
        }),
      );
      expect(await store.read((tx) => tx.sendConfirmations.markUsed("a".repeat(64), 1))).toBe(true);
    });

    it("puts the run's workflow and version on its messages (13), and backfills first-time facts from stored provider events", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const otherProject = `${projectId}_other`;
      const store = await harness().open(projectId, 12);
      const run = (project: string, workflowId: string, version: number) =>
        store.exec(
          `INSERT INTO runs (project_id, id, workflow_id, version, activation_epoch, customer_id, event_id,
            status, reason, current_step_id, wake_at, wake_failures, quarantined_at, created_at, updated_at)
           VALUES (?, 'run_1', ?, ?, 1, 'ada', 'evt_1', 'completed', NULL, NULL, NULL, 0, NULL, 0, 0)`,
          project,
          workflowId,
          version,
        );
      const message = (project: string, id: string, runId: string) =>
        store.exec(
          `INSERT INTO messages (project_id, id, run_id, step_id, customer_id, to_address, from_address,
            subject, body, state, reason, attempt_id, attempt_count, attempted_at, deadline_at, not_before,
            provider_message_id, delivery_status, wake_failures, quarantined_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'ada', 'ada@example.test', 'team@example.test', 'Hi', 'Hello', 'accepted', NULL,
            'att_1', 1, 10, NULL, NULL, NULL, NULL, 0, NULL, 0, 0)`,
          project,
          id,
          runId,
          `step_${id}`,
        );
      const providerEvent = (project: string, messageId: string, type: string, at: number) =>
        store.exec(
          `INSERT INTO provider_events (project_id, provider_event_id, message_id, type, received_at)
           VALUES (?, ?, ?, ?, ?)`,
          project,
          `ev_${messageId}_${type}_${at}`,
          messageId,
          type,
          at,
        );
      await run(projectId, "welcome", 3);
      await message(projectId, "msg_engaged", "run_1");
      await message(projectId, "msg_bounced", "run_1");
      await message(projectId, "msg_quiet", "run_1");
      await message(projectId, "msg_orphan", "run_gone");
      const applied: Array<[messageId: string, type: string, at: number]> = [
        // Reported twice under two event IDs: the first time is the fact.
        ["msg_engaged", "send", 150],
        ["msg_engaged", "send", 100],
        ["msg_engaged", "delivered", 200],
        ["msg_engaged", "complaint", 300],
        ["msg_engaged", "rendering_failure", 350],
        ["msg_bounced", "delayed", 400],
        ["msg_bounced", "soft_bounce", 500],
        ["msg_bounced", "hard_bounce", 600],
        ["msg_bounced", "reject", 700],
      ];
      for (const [messageId, type, at] of applied) {
        await providerEvent(projectId, messageId, type, at);
      }
      const stepLog = (project: string, messageId: string, outcome: string, at: number) =>
        store.exec(
          `INSERT INTO step_logs (project_id, run_id, step_id, outcome, message_id, at)
           VALUES (?, 'run_1', 'mail', ?, ?, ?)`,
          project,
          outcome,
          messageId,
          at,
        );
      await stepLog(projectId, "msg_engaged", "queued", 10);
      await stepLog(projectId, "msg_engaged", "sending", 20);
      await stepLog(projectId, "msg_engaged", "accepted", 30);
      // A Send event after 72 hours is logged, and is not an acceptance.
      await stepLog(projectId, "msg_quiet", "accepted:late", 40);
      await stepLog(otherProject, "msg_engaged", "accepted", 5);
      // Another project's rows under the same IDs: the backfill must not read them.
      await run(otherProject, "theirs", 9);
      await message(otherProject, "msg_engaged", "run_1");
      await message(otherProject, "msg_quiet", "run_1");
      await providerEvent(otherProject, "msg_engaged", "send", 5);
      await providerEvent(otherProject, "msg_quiet", "delivered", 5);

      await store.migrate();

      const migrated = await store.read(async (tx) => ({
        engaged: await tx.messages.get("msg_engaged"),
        bounced: await tx.messages.get("msg_bounced"),
        quiet: await tx.messages.get("msg_quiet"),
        orphan: await tx.messages.get("msg_orphan"),
      }));
      const noFacts = {
        acceptedAt: null,
        sentAt: null,
        deliveredAt: null,
        delayedAt: null,
        softBouncedAt: null,
        bouncedAt: null,
        complainedAt: null,
        rejectedAt: null,
        unsubscribedAt: null,
      };
      expect(migrated.engaged).toMatchObject({
        workflowId: "welcome",
        workflowVersion: 3,
        ...noFacts,
        acceptedAt: 30,
        sentAt: 100,
        deliveredAt: 200,
        complainedAt: 300,
      });
      expect(migrated.bounced).toMatchObject({
        workflowId: "welcome",
        workflowVersion: 3,
        ...noFacts,
        delayedAt: 400,
        softBouncedAt: 500,
        bouncedAt: 600,
        rejectedAt: 700,
      });
      expect(migrated.quiet).toMatchObject({
        workflowId: "welcome",
        workflowVersion: 3,
        ...noFacts,
      });
      // A message whose run row is gone keeps the placeholder, so reports count it for no known workflow.
      expect(migrated.orphan).toMatchObject({ workflowId: "", workflowVersion: 0, ...noFacts });
    });

    it("indexes messages by cohort time and for the totals (14), and the counts read through the indexes", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 13);
      const message = (
        id: string,
        workflowId: string,
        firstAttemptedAt: number | null,
        createdAt: number,
      ) =>
        store.exec(
          `INSERT INTO messages (project_id, id, run_id, workflow_id, workflow_version, step_id, customer_id,
            to_address, from_address, subject, body, state, reason, attempt_id, attempt_count, first_attempted_at,
            attempted_at, deadline_at, not_before, provider_message_id, delivery_status, sent_at, wake_failures,
            quarantined_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, 'mail', 'ada', 'ada@example.test', 'team@example.test', 'Hi', 'Hello',
            ?, NULL, NULL, 0, ?, ?, NULL, NULL, NULL, NULL, ?, 0, NULL, ?, ?)`,
          projectId,
          id,
          `run_${id}`,
          workflowId,
          firstAttemptedAt === null ? "queued" : "accepted",
          firstAttemptedAt,
          firstAttemptedAt,
          firstAttemptedAt,
          createdAt,
          createdAt,
        );
      // Created before the period and claimed in it; created in it and never claimed; created in it and
      // claimed after it; another workflow's.
      await message("msg_claimed_in", "welcome", 1_500, 500);
      await message("msg_unclaimed", "welcome", null, 1_200);
      await message("msg_claimed_after", "welcome", 2_500, 1_100);
      await message("msg_other", "other", 1_300, 1_300);

      await store.migrate();

      const query: MessageCountQuery = {
        period: { by: "cohort", from: 1_000, to: 2_000 },
        intervalStarts: [1_400],
        groupBy: null,
        workflowId: null,
        version: null,
        stepId: null,
        facts: ["sentAt"],
      };
      const counted = await store.read((tx) => tx.messages.count(query));
      expect(
        counted
          .map((c) => [c.interval, c.state, c.has.sentAt, c.count])
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      ).toEqual([
        [0, "accepted", true, 1],
        [0, "queued", false, 1],
        [1, "accepted", true, 1],
      ]);

      const project = await store.planOfMessageCount(query);
      expect(project.join("\n")).toMatch(/USING INDEX messages_cohort\b/);
      expect(project.join("\n")).not.toMatch(/SCAN messages\b/);
      const workflow = await store.planOfMessageCount({
        ...query,
        workflowId: "welcome",
        groupBy: "version",
      });
      expect(workflow.join("\n")).toMatch(/USING INDEX messages_workflow_cohort\b/);
      expect(workflow.join("\n")).not.toMatch(/SCAN messages\b/);

      // The all-time totals, read on every Overview visit, read the covering index alone.
      const allTime = await store.planOfMessageCount(allTimeCount(TOTAL_FIGURE_FACTS));
      expect(allTime.join("\n")).toMatch(
        /SEARCH messages USING COVERING INDEX messages_totals \(project_id=\?\)/,
      );
      expect(
        (await store.read((tx) => tx.messages.count(allTimeCount(["sentAt"]))))
          .map((c) => [c.interval, c.state, c.has.sentAt, c.count])
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      ).toEqual([
        [0, "accepted", true, 3],
        [0, "queued", false, 1],
      ]);
    });

    it("indexes the orders of messages.list (17), and a page reads through them, never the whole table", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 16);
      const rows = [
        // id, workflow, step, customer, state, created
        ["msg_a", "welcome", "mail", "ada", "queued", 1_000],
        ["msg_b", "welcome", "mail", "bob", "skipped", 2_000],
        ["msg_c", "drip", "first", "ada", "queued", 2_000],
        ["msg_d", "drip", "second", "ada", "queued", 3_000],
      ] as const;
      for (const [id, workflowId, stepId, customerId, state, createdAt] of rows) {
        await store.exec(
          `INSERT INTO messages (project_id, id, run_id, workflow_id, workflow_version, step_id, customer_id,
            to_address, from_address, subject, body, state, reason, attempt_id, attempt_count, first_attempted_at,
            attempted_at, deadline_at, not_before, provider_message_id, delivery_status, sent_at, wake_failures,
            quarantined_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?, 'ada@example.test', 'team@example.test', 'Hi', 'Hello',
            ?, NULL, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 0, NULL, ?, ?)`,
          projectId,
          id,
          `run_${id}`,
          workflowId,
          stepId,
          customerId,
          state,
          createdAt,
          createdAt,
        );
      }

      await store.migrate();

      const query: MessageListQuery = {
        customerId: null,
        workflowId: null,
        version: null,
        stepId: null,
        state: null,
        reasons: null,
        fact: null,
        period: null,
        limit: 10,
        after: null,
        scanLimit: 1_000,
      };
      const listed = async (filter: Partial<MessageListQuery>) =>
        (await store.read((tx) => tx.messages.list({ ...query, ...filter }))).rows.map((m) => m.id);
      expect(await listed({})).toEqual(["msg_d", "msg_c", "msg_b", "msg_a"]);
      expect(await listed({ customerId: "ada" })).toEqual(["msg_d", "msg_c", "msg_a"]);
      expect(await listed({ workflowId: "welcome" })).toEqual(["msg_b", "msg_a"]);
      expect(await listed({ workflowId: "drip", stepId: "first" })).toEqual(["msg_c"]);
      expect(await listed({ after: { at: 2_000, id: "msg_c" } })).toEqual(["msg_b", "msg_a"]);

      // Each order reads its own index, with no sort, in both of a page's queries; any other filter
      // is checked on the rows the index reads, and then the first query finds where the read stops.
      const after = { at: 2_000, id: "msg_c" };
      const period = { from: 0, to: 2_500 };
      for (const [filter, index, stops] of [
        [{}, "messages_created", false],
        [{ after }, "messages_created", false],
        [
          { state: "queued", reasons: ["provider_retryable", "provider_unavailable"], version: 1 },
          "messages_created",
          true,
        ],
        [{ fact: "bouncedAt", after }, "messages_created", true],
        [{ period }, "messages_created", true],
        [{ customerId: "ada" }, "messages_customer_created", false],
        [{ customerId: "ada", workflowId: "drip" }, "messages_customer_created", true],
        [
          { customerId: "ada", workflowId: "drip", stepId: "first" },
          "messages_customer_created",
          true,
        ],
        [
          { customerId: "ada", workflowId: "drip", stepId: "first", state: "queued" },
          "messages_customer_created",
          true,
        ],
        [{ workflowId: "welcome" }, "messages_workflow_created", false],
        [
          { workflowId: "welcome", version: 1, state: "skipped", after },
          "messages_workflow_created",
          true,
        ],
        [{ workflowId: "welcome", period }, "messages_workflow_created", true],
        [{ workflowId: "drip", stepId: "first" }, "messages_step_created", false],
        [{ workflowId: "drip", stepId: "first", fact: "sentAt" }, "messages_step_created", true],
      ] as const) {
        const label = JSON.stringify(filter);
        const plans = await store.planOfMessageList({ ...query, ...filter });
        expect(plans.stop !== null, label).toBe(stops);
        for (const plan of [plans.rows, plans.stop ?? []].map((lines) => lines.join("\n"))) {
          if (plan === "") continue;
          expect(plan, label).toMatch(new RegExp(`USING (COVERING )?INDEX ${index}\\b`));
          expect(plan, label).not.toMatch(/SCAN messages\b/);
          expect(plan, label).not.toMatch(/TEMP B-TREE/);
          // The cursor bounds the index range, not only the rows the range reads.
          if ("after" in filter) expect(plan, label).toMatch(/\(created_at,id\)<\(\?,\?\)/);
        }
        // The page's query reads the index range up to where the read stops, so it never reads on.
        expect(plans.rows.join("\n"), label).toMatch(/\(created_at,id\)>\(\?,\?\)/);
        // The stop is found from the index alone, without reading a message's row.
        if (plans.stop !== null) {
          expect(plans.stop.join("\n"), label).toMatch(
            new RegExp(`USING COVERING INDEX ${index}\\b`),
          );
        }
      }
    });

    it("groups the messages of no known workflow under none, not under an empty workflow", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 14);
      for (const [id, workflowId, version] of [
        ["msg_known", "welcome", 2],
        ["msg_orphan", "", 0],
      ] as const) {
        await store.exec(
          `INSERT INTO messages (project_id, id, run_id, workflow_id, workflow_version, step_id, customer_id,
            to_address, from_address, subject, body, state, reason, attempt_id, attempt_count, first_attempted_at,
            attempted_at, deadline_at, not_before, provider_message_id, delivery_status, sent_at, wake_failures,
            quarantined_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'mail', 'ada', 'ada@example.test', 'team@example.test', 'Hi', 'Hello',
            'queued', NULL, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 0, NULL, 1000, 1000)`,
          projectId,
          id,
          `run_${id}`,
          workflowId,
          version,
        );
      }
      const counted = await store.read((tx) =>
        tx.messages.count({
          period: { by: "cohort", from: 0, to: 2_000 },
          intervalStarts: [],
          groupBy: "version",
          workflowId: null,
          version: null,
          stepId: null,
          facts: [],
        }),
      );
      expect(counted.map((c) => [c.workflowId, c.version, c.count])).toEqual(
        expect.arrayContaining([
          ["welcome", 2, 1],
          [null, null, 1],
        ]),
      );
      expect(counted).toHaveLength(2);
    });

    it("indexes runs by workflow and start (15), and metrics.workflow's counts read through the indexes", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 14);
      const run = (
        id: string,
        workflowId: string,
        version: number,
        status: string,
        createdAt: number,
      ) =>
        store.exec(
          `INSERT INTO runs (project_id, id, workflow_id, version, activation_epoch, customer_id, event_id,
            status, reason, current_step_id, wake_at, wake_failures, quarantined_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, 'ada', ?, ?, NULL, NULL, NULL, 0, NULL, ?, ?)`,
          projectId,
          id,
          workflowId,
          version,
          `evt_${id}`,
          status,
          createdAt,
          createdAt,
        );
      const log = (runId: string, stepId: string, outcome: string) =>
        store.exec(
          `INSERT INTO step_logs (project_id, run_id, step_id, outcome, message_id, at) VALUES (?, ?, ?, ?, NULL, 0)`,
          projectId,
          runId,
          stepId,
          outcome,
        );
      // Before the period (the version's first run), two in it, one after it, and another workflow's.
      await run("run_early", "welcome", 1, "completed", 500);
      await run("run_a", "welcome", 1, "completed", 1_100);
      await run("run_b", "welcome", 1, "waiting", 1_200);
      await run("run_late", "welcome", 1, "completed", 2_500);
      await run("run_other", "other", 1, "completed", 1_100);
      for (const id of ["run_early", "run_a", "run_b", "run_late", "run_other"]) {
        await log(id, "trigger", "started");
        await log(id, "wait", "waiting:delay");
      }
      await log("run_a", "wait", "completed");
      await log("run_a", "mail", "queued");

      await store.migrate();

      const query = { workflowId: "welcome", from: 1_000, to: 2_000 };
      const [started, reached, first] = await store.read(
        async (tx) =>
          [
            await tx.runs.countStarted(query),
            await tx.runs.countReached(query),
            await tx.runs.firstRuns("welcome", [1, 2]),
          ] as const,
      );
      expect(started).toEqual(
        expect.arrayContaining([
          { version: 1, status: "completed", reason: null, waitingAt: null, count: 1 },
          { version: 1, status: "waiting", reason: null, waitingAt: null, count: 1 },
        ]),
      );
      expect(started).toHaveLength(2);
      expect(reached).toEqual(
        expect.arrayContaining([
          { version: 1, stepId: "wait", runs: 2 },
          { version: 1, stepId: "mail", runs: 1 },
        ]),
      );
      expect(reached).toHaveLength(2);
      expect(first).toEqual([{ version: 1, at: 500 }]);

      const plans = await store.planOfWorkflowReport(query, 1);
      // The period's reads name runs_workflow_started; what matters is that each run's logs and
      // messages are read by the run, and that the version's first run is read by its index.
      expect(plans.reached.join("\n")).toMatch(
        /SEARCH l USING INDEX step_logs_run \(project_id=\? AND run_id=\?\)/,
      );
      expect(plans.ended.join("\n")).toMatch(
        /SEARCH l USING INDEX step_logs_run \(project_id=\? AND run_id=\?\)/,
      );
      expect(plans.firstRun.join("\n")).toMatch(/runs_workflow_version_started\b/);
      expect(plans.messages.join("\n")).toMatch(
        /SEARCH messages USING INDEX \w+ \(project_id=\? AND run_id=\?\)/,
      );
      for (const plan of Object.values(plans)) {
        expect(plan.join("\n")).not.toMatch(/SCAN (runs|step_logs|messages)\b/);
      }
    });

    it("adds project settings (16): a store migrated from 15 has none until it sets its tracking", async () => {
      const store = await harness().open(
        `prj_migration_${Math.random().toString(36).slice(2)}`,
        15,
      );
      await store.migrate();
      expect(await store.read((tx) => tx.projectSettings.getTracking())).toBeNull();
      const tracking = { opens: false, clicks: true };
      await store.read((tx) => tx.projectSettings.setTracking(tracking));
      expect(await store.read((tx) => tx.projectSettings.getTracking())).toEqual(tracking);
    });

    it("adds tracked_clicks (18): every message sent before it was sent untracked", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 17);
      await store.exec(
        `INSERT INTO messages (project_id, id, run_id, workflow_id, workflow_version, step_id, customer_id,
          to_address, from_address, subject, body, state, reason, attempt_id, attempt_count, first_attempted_at,
          attempted_at, deadline_at, not_before, provider_message_id, delivery_status, sent_at, wake_failures,
          quarantined_at, created_at, updated_at)
         VALUES (?, 'msg_sent', 'run_1', 'welcome', 1, 'mail', 'ada', 'ada@example.test', 'team@example.test',
          'Hi', 'Hello', 'accepted', NULL, 'att_1', 1, 10, 10, NULL, NULL, 'pm_1', NULL, NULL, 0, NULL, 0, 10)`,
        projectId,
      );
      await store.migrate();
      expect(await store.read((tx) => tx.messages.get("msg_sent"))).toMatchObject({
        state: "accepted",
        trackedClicks: false,
      });
    });

    it("adds recorded clicks and the click facts (19): no message has been clicked yet", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 18);
      await store.exec(
        `INSERT INTO messages (project_id, id, run_id, workflow_id, workflow_version, step_id, customer_id,
          to_address, from_address, subject, body, state, reason, attempt_id, attempt_count, first_attempted_at,
          attempted_at, deadline_at, not_before, provider_message_id, delivery_status, sent_at, wake_failures,
          quarantined_at, created_at, updated_at)
         VALUES (?, 'msg_sent', 'run_1', 'welcome', 1, 'mail', 'ada', 'ada@example.test', 'team@example.test',
          'Hi', 'Hello', 'accepted', NULL, 'att_1', 1, 10, 10, NULL, NULL, 'pm_1', NULL, NULL, 0, NULL, 0, 10)`,
        projectId,
      );
      await store.migrate();
      expect(await store.read((tx) => tx.messages.get("msg_sent"))).toMatchObject({
        state: "accepted",
        firstClickAt: null,
        firstHumanClickAt: null,
      });
      expect(await store.read((tx) => tx.engagements.listByMessage("msg_sent"))).toEqual([]);
    });

    it("adds tracked_opens and the open facts (22): no message was sent with the pixel or opened", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 21);
      await store.exec(
        `INSERT INTO messages (project_id, id, run_id, workflow_id, workflow_version, step_id, customer_id,
          to_address, from_address, subject, body, state, reason, attempt_id, attempt_count, first_attempted_at,
          attempted_at, deadline_at, not_before, provider_message_id, delivery_status, sent_at, wake_failures,
          quarantined_at, created_at, updated_at, tracked_clicks, first_click_at)
         VALUES (?, 'msg_sent', 'run_1', 'welcome', 1, 'mail', 'ada', 'ada@example.test', 'team@example.test',
          'Hi', 'Hello', 'accepted', NULL, 'att_1', 1, 10, 10, NULL, NULL, 'pm_1', NULL, NULL, 0, NULL, 0, 10,
          1, 20)`,
        projectId,
      );
      await store.migrate();
      expect(await store.read((tx) => tx.messages.get("msg_sent"))).toMatchObject({
        state: "accepted",
        trackedClicks: true,
        firstClickAt: 20,
        trackedOpens: false,
        firstOpenAt: null,
        firstHumanOpenAt: null,
      });
    });

    it("indexes customers by email (21): a lookup finds those written before, through the index", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 20);
      for (const [id, email, createdAt] of [
        ["ada", "Ada@Example.test", 1_000],
        ["ada-again", "ada@example.test", 2_000],
        ["bob", "bob@example.test", 3_000],
        ["nobody", null, 4_000],
      ] as const) {
        await store.exec(
          `INSERT INTO customers (project_id, id, email, attributes, unsubscribed_at, created_at, updated_at)
           VALUES (?, ?, ?, '{}', NULL, ?, ?)`,
          projectId,
          id,
          email,
          createdAt,
          createdAt,
        );
      }

      await store.migrate();

      const found = (email: string) =>
        store.read(async (tx) => (await tx.customers.getByEmail(email))?.id ?? null);
      expect(await found("ada@example.test")).toBe("ada-again");
      expect(await found("bob@example.test")).toBe("bob");
      expect(await found("carol@example.test")).toBeNull();

      const plan = (await store.planOfCustomerByEmail("ada@example.test")).join("\n");
      expect(plan).toMatch(/USING INDEX customers_email\b/);
      expect(plan).not.toMatch(/SCAN customers\b/);
      expect(plan).not.toMatch(/TEMP B-TREE/);
    });

    it("adds a workflow's tracking (23): a workflow saved before it follows the project", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 22);
      // At 22 the workflow has no tracking yet, so 23 is the step that adds it, after the opens.
      await expect(
        store.exec(
          `INSERT INTO workflows (project_id, id, name, status, current_version, activation_epoch,
            reentry_policy, created_at, updated_at, tracking_opens) VALUES (?, 'early', 'Early',
            'draft', 1, 0, 'no-while-active', 1, 1, 0)`,
          projectId,
        ),
      ).rejects.toThrow(/tracking_opens/);
      await store.exec(
        `INSERT INTO workflows (project_id, id, name, status, current_version, activation_epoch,
          reentry_policy, created_at, updated_at) VALUES (?, 'welcome', 'Welcome', 'draft', 1, 0,
          'no-while-active', 1, 1)`,
        projectId,
      );
      await store.migrate();
      expect(await store.read((tx) => tx.workflows.get("welcome"))).toMatchObject({
        tracking: { opens: true, clicks: true },
      });
    });

    it("adds webhook endpoints (24): a store migrated from 23 has none, and keeps one with its secrets", async () => {
      const store = await harness().open(
        `prj_migration_${Math.random().toString(36).slice(2)}`,
        23,
      );
      // Migration 24 adds the table: the store at 23 has none to read.
      await expect(store.read((tx) => tx.webhookEndpoints.list())).rejects.toThrow();
      await store.migrate();
      expect(await store.read((tx) => tx.webhookEndpoints.list())).toEqual([]);
      const endpoint = {
        id: "whk_1",
        name: "Warehouse",
        url: "https://hooks.example.test/in",
        eventTypes: ["message.clicked" as const, "message.opened" as const],
        frequency: "first" as const,
        enabled: false,
        secret: { ciphertext: "k1.new", last4: "abc=" },
        earlierSecrets: [
          { ciphertext: "k1.old", last4: "xyz=", expiresAt: 30 },
          { ciphertext: "k1.older", last4: "uvw=", expiresAt: 25 },
        ],
        lastFailure: { at: 20, givenUp: true, status: null, errorClass: "timeout" as const },
        lastGivenUpAt: 20,
        lastDeliveredAt: null,
        createdAt: 10,
        updatedAt: 20,
        idempotencyKey: "create-1",
      };
      await store.read((tx) => tx.webhookEndpoints.put(endpoint));
      expect(await store.read((tx) => tx.webhookEndpoints.get("whk_1"))).toEqual(endpoint);
      expect(await store.read((tx) => tx.webhookEndpoints.getByIdempotencyKey("create-1"))).toEqual(
        endpoint,
      );
      // A status failure that was not given up, and a given-up time kept after the failure cleared.
      const answered = { at: 22, givenUp: false, status: 500, errorClass: null };
      await store.read((tx) => tx.webhookEndpoints.put({ ...endpoint, lastFailure: answered }));
      expect((await store.read((tx) => tx.webhookEndpoints.get("whk_1")))?.lastFailure).toEqual(
        answered,
      );
      await store.read((tx) => tx.webhookEndpoints.put({ ...endpoint, lastFailure: null }));
      expect(await store.read((tx) => tx.webhookEndpoints.get("whk_1"))).toMatchObject({
        lastFailure: null,
        lastGivenUpAt: 20,
      });
      // A key is unique per project: a second endpoint cannot take it.
      await expect(
        store.read((tx) => tx.webhookEndpoints.put({ ...endpoint, id: "whk_2" })),
      ).rejects.toThrow();
    });

    it("indexes the orders of runs.list (25), a page reads through them, and metrics read the same", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 24);
      const rows = [
        // id, workflow, customer, status, step, created
        ["run_a", "welcome", "ada", "completed", "mail", 1_000],
        ["run_b", "welcome", "bob", "waiting", "pause", 2_000],
        ["run_c", "drip", "ada", "waiting", "pause", 2_000],
        ["run_d", "welcome", "ada", "exited", "check", 3_000],
        ["run_e", "welcome", "cat", "waiting", "pause", 3_000],
      ] as const;
      for (const [id, workflowId, customerId, status, stepId, createdAt] of rows) {
        await store.exec(
          `INSERT INTO runs (project_id, id, workflow_id, version, activation_epoch, customer_id, event_id,
            status, reason, current_step_id, wake_at, wake_failures, quarantined_at, created_at, updated_at)
           VALUES (?, ?, ?, 1, 1, ?, ?, ?, NULL, ?, NULL, 0, NULL, ?, ?)`,
          projectId,
          id,
          workflowId,
          customerId,
          `evt_${id}`,
          status,
          stepId,
          createdAt,
          createdAt,
        );
        await store.exec(
          `INSERT INTO step_logs (project_id, run_id, step_id, outcome, message_id, at) VALUES (?, ?, ?, ?, NULL, 0)`,
          projectId,
          id,
          stepId,
          status === "waiting" ? "waiting:delay" : status,
        );
      }
      await store.exec(
        `INSERT INTO messages (project_id, id, run_id, workflow_id, workflow_version, step_id, customer_id,
          to_address, from_address, subject, body, state, reason, attempt_id, attempt_count, first_attempted_at,
          attempted_at, deadline_at, not_before, provider_message_id, delivery_status, sent_at, wake_failures,
          quarantined_at, created_at, updated_at)
         VALUES (?, 'msg_a', 'run_a', 'welcome', 1, 'mail', 'ada', 'ada@example.test', 'team@example.test',
          'Hi', 'Hello', 'accepted', NULL, 'att_1', 1, 1000, 1000, NULL, NULL, 'pm_1', NULL, NULL, 0, NULL, 1000, 1000)`,
        projectId,
      );
      // What metrics.workflow and metrics.get's runs-started period read, before and after.
      const report = { workflowId: "welcome", from: 0, to: 10_000 };
      const metrics = () =>
        store.read(async (tx) => ({
          started: await tx.runs.countStarted(report),
          reached: await tx.runs.countReached(report),
          ended: await tx.runs.countEnded(report),
          first: await tx.runs.firstRuns("welcome", [1]),
          messages: await tx.messages.count({
            period: { by: "runs_started", ...report },
            intervalStarts: [],
            groupBy: "version",
            workflowId: null,
            version: null,
            stepId: null,
            facts: [],
          }),
        }));
      const before = await metrics();
      expect(before.started.reduce((n, c) => n + c.count, 0)).toBe(4);

      await store.migrate();

      expect(await metrics()).toEqual(before);
      const workflowPlans = await store.planOfWorkflowReport(report, 1);
      for (const plan of [workflowPlans.started, workflowPlans.messages]) {
        expect(plan.join("\n")).toMatch(/runs_workflow_started\b/);
        expect(plan.join("\n")).not.toMatch(/SCAN runs\b/);
      }

      /** A page's query for `filter`, which names a customer, a workflow, or both. */
      const query = (filter: {
        customerId?: string;
        workflowId?: string;
        status?: RunListStatus;
        after?: PagePosition;
      }): RunListQuery => {
        const page = {
          status: filter.status ?? null,
          limit: 10,
          after: filter.after ?? null,
          scanLimit: 1_000,
        };
        if (filter.customerId !== undefined) {
          return { ...page, customerId: filter.customerId, workflowId: filter.workflowId ?? null };
        }
        if (filter.workflowId === undefined)
          throw new Error("a customer or a workflow is required");
        return { ...page, customerId: null, workflowId: filter.workflowId };
      };
      const listed = async (filter: Parameters<typeof query>[0]) =>
        (await store.read((tx) => tx.runs.list(query(filter)))).rows.map((r) => r.id);
      expect(await listed({ workflowId: "welcome" })).toEqual(["run_e", "run_d", "run_b", "run_a"]);
      expect(await listed({ workflowId: "welcome", status: "waiting" })).toEqual([
        "run_e",
        "run_b",
      ]);
      expect(await listed({ workflowId: "welcome", status: "exited" })).toEqual(["run_d"]);
      expect(await listed({ customerId: "ada" })).toEqual(["run_d", "run_c", "run_a"]);
      expect(await listed({ customerId: "ada", workflowId: "drip" })).toEqual(["run_c"]);
      expect(await listed({ customerId: "ada", status: "completed" })).toEqual(["run_a"]);
      expect(await listed({ workflowId: "welcome", after: { at: 3_000, id: "run_d" } })).toEqual([
        "run_b",
        "run_a",
      ]);

      // Each order reads its own index, with no sort, in both of a page's queries; any other filter
      // is checked on the rows the index reads, and then the first query finds where the read stops.
      const after = { at: 3_000, id: "run_e" };
      for (const [filter, index, stops] of [
        [{ customerId: "ada" }, "runs_customer_started", false],
        [{ customerId: "ada", after }, "runs_customer_started", false],
        [{ customerId: "ada", workflowId: "drip" }, "runs_customer_started", true],
        [{ customerId: "ada", status: "waiting" }, "runs_customer_started", true],
        [
          { customerId: "ada", workflowId: "drip", status: "exited", after },
          "runs_customer_started",
          true,
        ],
        [{ workflowId: "welcome", status: "waiting" }, "runs_workflow_waiting", false],
        [{ workflowId: "welcome", status: "waiting", after }, "runs_workflow_waiting", false],
        [{ workflowId: "welcome" }, "runs_workflow_started", false],
        [{ workflowId: "welcome", after }, "runs_workflow_started", false],
        [{ workflowId: "welcome", status: "failed" }, "runs_workflow_started", true],
        [{ workflowId: "welcome", status: "completed", after }, "runs_workflow_started", true],
      ] as const) {
        const label = JSON.stringify(filter);
        const plans = await store.planOfRunList(query(filter));
        expect(plans.stop !== null, label).toBe(stops);
        for (const plan of [plans.rows, plans.stop ?? []].map((lines) => lines.join("\n"))) {
          if (plan === "") continue;
          expect(plan, label).toMatch(new RegExp(`USING (COVERING )?INDEX ${index}\\b`));
          expect(plan, label).not.toMatch(/SCAN runs\b/);
          expect(plan, label).not.toMatch(/TEMP B-TREE/);
          // The cursor bounds the index range, not only the rows the range reads.
          if ("after" in filter) expect(plan, label).toMatch(/\(created_at,id\)<\(\?,\?\)/);
        }
        // The page's query reads the index range up to where the read stops, so it never reads on.
        expect(plans.rows.join("\n"), label).toMatch(/\(created_at,id\)>\(\?,\?\)/);
        // The stop is found from the index alone, without reading a run's row.
        if (plans.stop !== null) {
          expect(plans.stop.join("\n"), label).toMatch(
            new RegExp(`USING COVERING INDEX ${index}\\b`),
          );
        }
      }
    });

    it("adds the time of the last webhook test (26): none before the first, then the latest", async () => {
      const store = await harness().open(
        `prj_migration_${Math.random().toString(36).slice(2)}`,
        25,
      );
      await expect(store.read((tx) => tx.webhookEndpoints.lastTestAt())).rejects.toThrow();
      await store.migrate();
      expect(await store.read((tx) => tx.webhookEndpoints.lastTestAt())).toBeNull();
      await store.read((tx) => tx.webhookEndpoints.setLastTestAt(10));
      await store.read((tx) => tx.webhookEndpoints.setLastTestAt(20));
      expect(await store.read((tx) => tx.webhookEndpoints.lastTestAt())).toBe(20);
    });

    it("adds the webhook outbox (27): none before, and a row written after it", async () => {
      const store = await harness().open(
        `prj_migration_${Math.random().toString(36).slice(2)}`,
        26,
      );
      const event = {
        id: "mev_1",
        type: "message.sent" as const,
        at: 1,
        messageId: "msg_1",
        engagement: null,
        linkIndex: null,
        reason: null,
      };
      await expect(
        store.read((tx) => tx.webhookOutbox({ endpointId: "whk_1", event })),
      ).rejects.toThrow();
      await store.migrate();
      await store.read((tx) => tx.webhookOutbox({ endpointId: "whk_1", event }));
      await store.exec(
        "SELECT seq, endpoint_id, event, created_at, not_before FROM webhook_outbox",
      );
    });

    it("adds when an endpoint was last delivered to (28): null for an endpoint made before it", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 27);
      await store.exec(
        `INSERT INTO webhook_endpoints (project_id, id, name, url, event_types, frequency, enabled,
          secret_ciphertext, secret_last4, earlier_secrets, created_at, updated_at)
         VALUES (?, 'whk_1', 'Warehouse', 'https://hooks.example.test/in', '["message.clicked"]',
          'every', 1, 'k1.new', 'abc=', '[]', 10, 10)`,
        projectId,
      );
      await store.migrate();
      const endpoint = await store.read((tx) => tx.webhookEndpoints.get("whk_1"));
      expect(endpoint).toMatchObject({ lastDeliveredAt: null, lastFailure: null });
      await store.read((tx) => tx.webhookEndpoints.put({ ...endpoint!, lastDeliveredAt: 30 }));
      expect((await store.read((tx) => tx.webhookEndpoints.get("whk_1")))?.lastDeliveredAt).toBe(
        30,
      );
    });

    it("adds the user's pause and when a message first waited (29), and a resume reads them through the index", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 28);
      await store.exec(
        `INSERT INTO workflows (project_id, id, name, status, current_version, activation_epoch,
          reentry_policy, created_at, updated_at) VALUES (?, 'welcome', 'Welcome', 'active', 1, 1,
          'no-while-active', 1, 1)`,
        projectId,
      );
      await store.exec(
        `INSERT INTO messages (project_id, id, run_id, workflow_id, workflow_version, step_id,
          customer_id, to_address, from_address, subject, body, state, reason, attempt_count,
          wake_failures, created_at, updated_at)
         VALUES (?, 'msg_1', 'run_1', 'welcome', 1, 'mail', 'ada', NULL, 'team@example.test', 'Hi',
          'Hello', 'queued', NULL, 0, 0, 1, 1)`,
        projectId,
      );
      await store.migrate();
      // Nothing was paused and nothing waited before it.
      const workflow = await store.read((tx) => tx.workflows.get("welcome"));
      expect(workflow).toMatchObject({ paused: null });
      const message = await store.read((tx) => tx.messages.get("msg_1"));
      expect(message).toMatchObject({ state: "queued", firstWaitingAt: null });

      const by = { kind: "grant" as const, id: "grt_1", userId: "usr_ann" };
      await store.read((tx) => tx.workflows.put({ ...workflow!, paused: { at: 5, by } }));
      expect((await store.read((tx) => tx.workflows.get("welcome")))?.paused).toEqual({
        at: 5,
        by,
      });
      await store.read((tx) =>
        tx.messages.put({ ...message!, state: "waiting", reason: "paused", firstWaitingAt: 6 }),
      );
      expect(await store.read((tx) => tx.messages.countWaiting("welcome", "paused"))).toBe(1);
      // Held while its workflow is paused, released once it is not.
      expect(await store.read((tx) => tx.messages.listPausedToRelease(50))).toEqual([]);
      await store.read((tx) => tx.workflows.put({ ...workflow!, paused: null }));
      expect(
        (await store.read((tx) => tx.messages.listPausedToRelease(50))).map((m) => m.id),
      ).toEqual(["msg_1"]);

      // A pause whose caller cannot be read fails the read rather than reading as not paused.
      await store.exec(
        `UPDATE workflows SET paused_at = 7, paused_by_kind = NULL, paused_by_id = NULL
         WHERE project_id = ? AND id = 'welcome'`,
        projectId,
      );
      await expect(store.read((tx) => tx.workflows.get("welcome"))).rejects.toThrow(
        /paused workflow without the caller/,
      );

      const plans = await store.planOfWaitingMessages();
      expect(plans.count.join("\n")).toMatch(/USING (COVERING )?INDEX messages_waiting\b/);
      expect(plans.count.join("\n")).not.toMatch(/SCAN messages\b/);
      const release = plans.release.join("\n");
      expect(release).toMatch(/USING INDEX messages_waiting\b/);
      expect(release).not.toMatch(/SCAN messages\b/);
      expect(release).not.toMatch(/TEMP B-TREE/);
      // The budget's wake releases plan-limited messages through the same index (ADR 0013).
      const planLimited = plans.planLimitedRelease.join("\n");
      expect(planLimited).toMatch(/USING INDEX messages_waiting\b/);
      expect(planLimited).not.toMatch(/SCAN messages\b/);
      expect(planLimited).not.toMatch(/TEMP B-TREE/);
      // The expired leases left to report, through their own partial index.
      const leases = plans.leasesToReport.join("\n");
      expect(leases).toMatch(/USING INDEX send_budget_leases_to_report\b/);
      expect(leases).not.toMatch(/TEMP B-TREE/);
      const releaseCount = plans.releaseCount.join("\n");
      expect(releaseCount).toMatch(/USING (COVERING )?INDEX messages_waiting\b/);
      expect(releaseCount).not.toMatch(/SCAN messages\b/);
    });

    it("adds the workspace's state to the replica (30): open for a replica written before it", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 29);
      await store.exec(
        "INSERT INTO sender_replica (project_id, provider_tenant, version) VALUES (?, 'tenant-a', 4)",
        projectId,
      );
      await store.migrate();
      expect(await store.read((tx) => tx.senderReplica.get())).toMatchObject({
        version: 4,
        workspaceState: "open",
      });
      await store.read((tx) =>
        tx.senderReplica.replace({
          version: 5,
          providerTenant: "tenant-a",
          providerRegion: null,
          verifiedDomains: [],
          workspaceState: "closed",
        }),
      );
      expect(await store.read((tx) => tx.senderReplica.get())).toMatchObject({
        version: 5,
        workspaceState: "closed",
      });
    });

    it("adds the project's sending pause (31): a store migrated from 30 is not paused until it is", async () => {
      const projectId = `prj_migration_${Math.random().toString(36).slice(2)}`;
      const store = await harness().open(projectId, 30);
      await store.migrate();
      expect(await store.read((tx) => tx.sendingPause.get())).toBeNull();

      const by = { kind: "grant" as const, id: "grt_1", userId: "usr_ann" };
      await store.read((tx) => tx.sendingPause.set({ at: 5, by }));
      expect(await store.read((tx) => tx.sendingPause.get())).toEqual({ at: 5, by });
      await store.read((tx) => tx.sendingPause.set({ at: 6, by: { kind: "user", id: "usr_bo" } }));
      expect(await store.read((tx) => tx.sendingPause.get())).toEqual({
        at: 6,
        by: { kind: "user", id: "usr_bo" },
      });
      await store.read((tx) => tx.sendingPause.set(null));
      expect(await store.read((tx) => tx.sendingPause.get())).toBeNull();

      // A pause whose caller cannot be read fails the read rather than reading as not paused.
      await store.exec(
        `INSERT OR REPLACE INTO project_sending (project_id, paused_at, paused_by_kind, paused_by_id)
         VALUES (?, 7, 'nobody', 'x')`,
        projectId,
      );
      await expect(store.read((tx) => tx.sendingPause.get())).rejects.toThrow(
        /paused project without the caller/,
      );
    });
  });
}
