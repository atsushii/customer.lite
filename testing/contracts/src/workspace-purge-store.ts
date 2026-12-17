// SPDX-License-Identifier: AGPL-3.0-only
import type {
  SenderSetupStore,
  SendingDomainStatus,
  WorkspacePurgeStore,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// The control plane's part of a workspace's purge (ADR 0064). Every control-plane adapter runs
// this suite: the purge starts once, only after the grace period, and a reopen cannot pass it; it
// waits for the provider setup that holds a claim; and its deletion removes every row of the
// workspace and of the members it leaves with no membership, and nothing else.

/**
 * Every control-plane row, by table, with the table and column names of D1's control schema
 * (ADR 0079 decision 5); values may differ in type but must serialize to JSON. Row order is free.
 */
export type ControlPlaneRows = Record<string, Record<string, unknown>[]>;

/**
 * The IDs of the fixture `seed` writes: two workspaces, `purged` and `kept`, each with one project,
 * its own organization, a provisioning job of the workspace and one of a domain, an alert, and a
 * workspace change. `leaver` belongs only to `purged` and created it, but created an API key in
 * `kept`, invited someone there, and holds an ended grant there; `shared` belongs to both and is
 * the admin of `purged`'s organization; `outsider` belongs only to `kept`, created it, invited
 * someone there, and is the admin of its organization. Every user has a session, a sign-in
 * account, an accepted version of the Terms, and an OAuth client registered as theirs.
 */
export interface PurgeFixture {
  purged: string;
  kept: string;
  users: { leaver: string; shared: string; outsider: string };
  projects: { purged: string; kept: string };
  /** `purged`'s organization; its ID names neither workspace nor project. */
  organization: string;
  /** Each with an OAuth access token, refresh token, and consent that reference it. */
  grants: {
    /** `shared`'s standing grant on `purged`. */
    purgedShared: string;
    /** `leaver`'s ended grant on `kept`. */
    keptLeaver: string;
    /** `shared`'s standing grant on `kept`. */
    keptShared: string;
  };
  invitations: { purged: string; keptByLeaver: string };
  /** `purged`'s provider tenant; `kept` has none. */
  providerTenant: string;
  /** `purged`'s sending domains, one in each status. */
  sendingDomains: Record<SendingDomainStatus, string>;
  /** `kept`'s one sending domain, verified. */
  keptSendingDomain: string;
}

export interface WorkspacePurgeStoreHarness {
  purgeStore: WorkspacePurgeStore;
  senderSetupStore: SenderSetupStore;
  /**
   * Writes a new `PurgeFixture`, with unique IDs, as the control plane's own rows, with `purged`
   * closed at `closedAt` and `kept` open.
   */
  seed(closedAt: number): Promise<PurgeFixture>;
  /** Every row of the control plane; nothing else writes to it while a case runs. */
  rows(): Promise<ControlPlaneRows>;
  /** Makes the user a member of the workspace. */
  addMembership(workspaceId: string, userId: string): Promise<void>;
  /** Makes the user an admin of the organization. */
  addOrganizationAdmin(organizationId: string, userId: string): Promise<void>;
  /** Records the user as the workspace's creator (`workspaces.created_by`). */
  setWorkspaceCreator(workspaceId: string, userId: string): Promise<void>;
}

/**
 * The tables the fixture must reach through each ID, so that "deletes every row" covers them:
 * every store-neutral table the purge deletes from.
 */
const SEEDED_TABLES = {
  purged: [
    "invitations",
    "mcp_grants",
    "memberships",
    "organization_workspaces",
    "projects",
    "provisioning_alerts",
    "provisioning_jobs",
    "sending_domains",
    "workspace_changes",
    "workspaces",
  ],
  project: ["api_keys", "projects", "workspace_changes"],
  leaver: ["accounts", "oauth_clients", "sessions", "terms_acceptances", "users"],
  grant: ["mcp_grants", "oauth_access_tokens", "oauth_consents", "oauth_refresh_tokens"],
};

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 20);
const CLOSED_AT = NOW - 30 * DAY_MS;

const json = (value: unknown) => JSON.stringify(value);
const sortedRows = (rows: Record<string, unknown>[]) =>
  [...rows].sort((a, b) => (json(a) < json(b) ? -1 : json(a) > json(b) ? 1 : 0));
/** The rows with each table's rows in one order, to compare two reads. */
const normalized = (rows: ControlPlaneRows): ControlPlaneRows =>
  Object.fromEntries(Object.entries(rows).map(([table, r]) => [table, sortedRows(r)]));

/** The tables with a row that names the ID. */
const tablesNaming = (rows: ControlPlaneRows, id: string) =>
  Object.entries(rows)
    .filter(([, tableRows]) => json(tableRows).includes(id))
    .map(([table]) => table)
    .sort();

/** The table's rows whose column holds the value, in one order. */
const rowsWhere = (rows: ControlPlaneRows, table: string, column: string, value: unknown) =>
  sortedRows((rows[table] ?? []).filter((row) => row[column] === value));

export function describeWorkspacePurgeStore(
  name: string,
  harness: () => WorkspacePurgeStoreHarness,
): void {
  describe(`WorkspacePurgeStore contract: ${name}`, () => {
    const seed = () => harness().seed(CLOSED_AT);
    const snapshot = async () => normalized(await harness().rows());

    /** Starts the workspace's purge, as the purge's step 3 finds it, then deletes it. */
    async function startedThenDeleted(workspaceId: string): Promise<void> {
      const { purgeStore } = harness();
      expect((await purgeStore.startPurge(workspaceId, NOW, NOW)).outcome).toBe("started");
      await purgeStore.deleteWorkspace(workspaceId);
    }

    it("refuses to delete a workspace whose purge has not started, deleting nothing", async () => {
      const { purged, kept } = await seed();
      const { purgeStore } = harness();
      const before = await snapshot();
      for (const id of [purged, kept]) {
        await expect(purgeStore.deleteWorkspace(id)).rejects.toThrow();
      }
      expect(await snapshot()).toEqual(before);
    });

    it("starts a purge only once the workspace is closed and its grace period has passed", async () => {
      const { purged, kept } = await seed();
      const { purgeStore, senderSetupStore } = harness();
      // Each refusal is at a time of its own, so a start it wrote would show below.
      expect(await purgeStore.startPurge(kept, NOW - 2, NOW)).toEqual({ outcome: "not_closed" });
      // The boundary: a cutoff a millisecond before the closure is still inside the grace period.
      expect(await purgeStore.startPurge(purged, NOW - 1, CLOSED_AT - 1)).toEqual({
        outcome: "in_grace_period",
        closedAt: CLOSED_AT,
      });
      expect(await purgeStore.startPurge(`wsp_unknown_${purged}`, NOW, NOW)).toEqual({
        outcome: "not_found",
      });
      expect(await purgeStore.startPurge(purged, NOW, CLOSED_AT)).toEqual({
        outcome: "started",
        purgeStartedAt: NOW,
      });
      // A rerun keeps the first start, whatever the grace period now says.
      expect(await purgeStore.startPurge(purged, NOW + 1, CLOSED_AT - 30 * DAY_MS)).toEqual({
        outcome: "started",
        purgeStartedAt: NOW,
      });
      // The refused start of the open workspace wrote nothing, so a reopen is not refused.
      expect(await senderSetupStore.reopenWorkspace(kept)).toBe("reopened");
    });

    it("leaves one of a reopen and a purge refused, whichever comes second", async () => {
      const { purgeStore, senderSetupStore } = harness();
      const first = await seed();
      expect((await purgeStore.startPurge(first.purged, NOW, NOW)).outcome).toBe("started");
      expect(await senderSetupStore.reopenWorkspace(first.purged)).toBe("purge_started");

      const second = await seed();
      expect(await senderSetupStore.reopenWorkspace(second.purged)).toBe("reopened");
      expect(await purgeStore.startPurge(second.purged, NOW, NOW)).toEqual({
        outcome: "not_closed",
      });
    });

    // ADR 0039's 2026-11-28 amendment: a row that holds no claim has nothing at the provider, and
    // the deletion removes it.
    it("answers the provider tenant and the sending domains that hold a claim", async () => {
      const { purged, kept, providerTenant, sendingDomains, keptSendingDomain } = await seed();
      const { purgeStore } = harness();
      const setupOf = async (workspaceId: string) => {
        const setup = await purgeStore.providerSetupOf(workspaceId);
        return setup && { ...setup, sendingDomains: [...setup.sendingDomains].sort() };
      };
      expect(await setupOf(purged)).toEqual({
        providerTenant,
        sendingDomains: [
          sendingDomains.provisioning,
          sendingDomains.pending_dns,
          sendingDomains.verified,
          sendingDomains.removing,
        ].sort(),
      });
      expect(await setupOf(kept)).toEqual({
        providerTenant: null,
        sendingDomains: [keptSendingDomain],
      });
      expect(await setupOf(`wsp_unknown_${purged}`)).toBeNull();
    });

    it("deletes every row of the workspace, and its members left with no membership", async () => {
      const { purged, users, projects, grants, invitations } = await seed();
      const before = await snapshot();
      await startedThenDeleted(purged);
      const after = await snapshot();

      const reached = [
        [purged, SEEDED_TABLES.purged],
        [projects.purged, SEEDED_TABLES.project],
        [users.leaver, SEEDED_TABLES.leaver],
        [grants.purgedShared, SEEDED_TABLES.grant],
        [invitations.purged, ["invitations"]],
      ] as const;
      for (const [id, tables] of reached) {
        // The fixture reaches every table the purge deletes from, so each is checked.
        expect(tablesNaming(before, id), id).toEqual(expect.arrayContaining([...tables]));
        expect(tablesNaming(after, id), id).toEqual([]);
      }
    });

    it("changes no row that names none of the workspace, its project, its leaving member, or its grant", async () => {
      const { purged, users, projects, grants } = await seed();
      const before = await snapshot();
      await startedThenDeleted(purged);
      const after = await snapshot();

      const gone = [purged, projects.purged, users.leaver, grants.purgedShared];
      for (const [table, rows] of Object.entries(before)) {
        const untouched = rows.filter((row) => !gone.some((id) => json(row).includes(id)));
        expect(after[table], table).toEqual(expect.arrayContaining(untouched));
      }
    });

    it("deletes the leaver's ended grant in the other workspace and nulls created_by and invited_by there", async () => {
      const { purged, kept, users, projects, grants } = await seed();
      const keptRows = (rows: ControlPlaneRows) => ({
        workspace: rowsWhere(rows, "workspaces", "id", kept),
        keys: rowsWhere(rows, "api_keys", "project_id", projects.kept),
        grants: rowsWhere(rows, "mcp_grants", "workspace_id", kept),
        members: rowsWhere(rows, "memberships", "workspace_id", kept),
        invitations: rowsWhere(rows, "invitations", "workspace_id", kept),
      });
      const before = keptRows(await snapshot());
      await startedThenDeleted(purged);
      const after = keptRows(await snapshot());

      expect(before.keys.some((k) => k.created_by === users.leaver)).toBe(true);
      expect(before.invitations.some((i) => i.invited_by === users.leaver)).toBe(true);
      expect(before.grants.some((g) => g.id === grants.keptLeaver)).toBe(true);
      expect(after.workspace).toEqual(before.workspace);
      expect(after.members).toEqual(before.members);
      expect(after.grants).toEqual(before.grants.filter((g) => g.id !== grants.keptLeaver));
      expect(after.keys).toEqual(
        sortedRows(
          before.keys.map((k) => (k.created_by === users.leaver ? { ...k, created_by: null } : k)),
        ),
      );
      expect(after.invitations).toEqual(
        sortedRows(
          before.invitations.map((i) =>
            i.invited_by === users.leaver ? { ...i, invited_by: null } : i,
          ),
        ),
      );
    });

    it("nulls created_by of another workspace the leaver created, keeping the rest of its row", async () => {
      const { purged, kept, users } = await seed();
      // In place of the fixture's creator, `outsider`: the leaver created `kept` and left it.
      await harness().setWorkspaceCreator(kept, users.leaver);
      const keptWorkspace = (rows: ControlPlaneRows) => rowsWhere(rows, "workspaces", "id", kept);
      const before = keptWorkspace(await snapshot());
      expect(before).toMatchObject([{ created_by: users.leaver }]);
      await startedThenDeleted(purged);
      const after = await snapshot();
      // The leaver is gone, so the row no longer names them.
      expect(rowsWhere(after, "users", "id", users.leaver)).toEqual([]);
      expect(keptWorkspace(after)).toEqual([{ ...before[0], created_by: null }]);
    });

    it("keeps the workspace's organization and its admins, deleting only its link", async () => {
      const { purged, organization } = await seed();
      const organizationRows = (rows: ControlPlaneRows) => ({
        organization: rowsWhere(rows, "organizations", "id", organization),
        admins: rowsWhere(rows, "organization_admins", "organization_id", organization),
        workspaces: rowsWhere(rows, "organization_workspaces", "organization_id", organization),
      });
      const before = organizationRows(await snapshot());
      await startedThenDeleted(purged);
      const after = organizationRows(await snapshot());

      expect(before.organization).toHaveLength(1);
      expect(before.admins).toHaveLength(1);
      expect(before.workspaces).toHaveLength(1);
      expect(after).toEqual({ ...before, workspaces: [] });
    });

    it("keeps a user who is an organization's admin, with no workspace left, and the invitations they issued (ADR 0068)", async () => {
      const { purged, users, organization, invitations } = await seed();
      await harness().addOrganizationAdmin(organization, users.leaver);
      await startedThenDeleted(purged);
      const after = await snapshot();
      expect(rowsWhere(after, "users", "id", users.leaver)).toHaveLength(1);
      expect(rowsWhere(after, "invitations", "id", invitations.keptByLeaver)).toMatchObject([
        { invited_by: users.leaver },
      ]);
    });

    it("keeps a user given a membership elsewhere before it runs", async () => {
      const { purged, kept, users } = await seed();
      await harness().addMembership(kept, users.leaver);
      await startedThenDeleted(purged);
      expect(rowsWhere(await snapshot(), "users", "id", users.leaver)).toHaveLength(1);
    });

    it("changes nothing when run again", async () => {
      const { purged } = await seed();
      const { purgeStore } = harness();
      await startedThenDeleted(purged);
      const once = await snapshot();
      // Once deleted, the workspace is unknown to the purge's start too.
      expect(await purgeStore.startPurge(purged, NOW, NOW)).toEqual({ outcome: "not_found" });
      await purgeStore.deleteWorkspace(purged);
      expect(await snapshot()).toEqual(once);
    });

    it("changes nothing for a workspace that does not exist, without refusing", async () => {
      const { purged } = await seed();
      const { purgeStore } = harness();
      const before = await snapshot();
      await expect(purgeStore.deleteWorkspace(`wsp_unknown_${purged}`)).resolves.toBeUndefined();
      expect(await snapshot()).toEqual(before);
    });
  });
}
