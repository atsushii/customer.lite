// SPDX-License-Identifier: AGPL-3.0-only
import {
  describeApiKeyStore,
  describeControlStore,
  describeInstallationAdmins,
  describeInvitationStore,
  describeProvisioningStore,
  describeSenderSetupStore,
  describeTermsAcceptanceStore,
  describeWorkspaceChanges,
  describeWorkspaceMembers,
  describeWorkspaceProjects,
  describeWorkspacePurgeStore,
  describeWorkspaceStore,
} from "@customer-lite/testing-contracts";
import pg from "pg";
import {
  DEFAULT_SENDING_DOMAIN_LIMITS,
  parentDomainsOf,
  StoreBusyError,
  type SendingDomainLimits,
} from "@customer-lite/core";
import {
  actorScopeForTest,
  scopeForTest,
  workspaceScopeForTest,
} from "@customer-lite/core/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  connectPostgres,
  createPostgresApiKeyStore,
  createPostgresInvitationStore,
  createPostgresProvisioningStore,
  createPostgresSenderSetupStore,
  createPostgresWorkspaceStore,
  migratePostgres,
  postgresClientConfig,
  postgresControlMigrations,
  type PostgresPool,
  type PostgresSession,
} from "../src/index";
import { controlStoreHarnesses } from "./control-store-fixtures";
import { TestServer } from "./real-postgres";

// The control-plane store contracts on a real Postgres (ADR 0079, decisions 14, 15, and 26): the
// statements shared with D1, each read and each write one SERIALIZABLE transaction on a pool of
// the app role's sessions, so the suites' concurrent writes run on two connections.

let server: TestServer;
let pool: pg.Pool;
const sessionsEnded: Promise<void>[] = [];

beforeAll(async () => {
  server = await TestServer.open();
  const ownerRole = await server.createRole();
  const appRole = await server.createRole();
  const database = await server.createDatabase(ownerRole.name);
  const owner = await connectPostgres(
    "MIGRATION_DATABASE_URL",
    ownerRole.urlFor(database),
    "read committed",
  );
  try {
    await migratePostgres(
      owner,
      [{ schema: "control", migrations: postgresControlMigrations }],
      1,
      appRole.name,
    );
  } finally {
    await owner.end();
  }
  pool = new pg.Pool({
    ...postgresClientConfig("DATABASE_URL", appRole.urlFor(database), "serializable"),
    max: 4,
  });
  pool.on("connect", (client) => {
    sessionsEnded.push(new Promise((resolve) => client.once("end", () => resolve())));
  });
});

afterAll(async () => {
  // `pool.end` answers once it has asked each session to end, not once each has: the forced drop
  // of the database would otherwise end one first, an error no listener is left to take.
  await pool.end();
  await Promise.all(sessionsEnded);
  await server.close();
});

// The pool exists once beforeAll has run, which is before any case asks for a harness.
const lazyPool: PostgresPool = { connect: () => pool.connect() };
const fixtures: PostgresSession = { query: (text, params) => pool.query(text, params) };
const harnesses = controlStoreHarnesses(lazyPool, fixtures);

describeControlStore("postgres 17", harnesses.control);
describeApiKeyStore("postgres 17", harnesses.apiKeys);
describeTermsAcceptanceStore("postgres 17", harnesses.terms);
/** Decision 15's third serialization failure or deadlock, which the runner throws as StoreBusyError. */
const isExhaustedRetry = (error: unknown) => error instanceof StoreBusyError;

describeWorkspaceStore("postgres 17", harnesses.workspaces, { isExhaustedRetry });
describeWorkspaceMembers("postgres 17", harnesses.workspaces);
describeInstallationAdmins("postgres 17", harnesses.workspaces);
describeWorkspaceProjects("postgres 17", harnesses.workspaces);
describeInvitationStore("postgres 17", harnesses.invitations, { isExhaustedRetry });
describeWorkspaceChanges("postgres 17", harnesses.changes);
describeSenderSetupStore("postgres 17", harnesses.senderSetup);
describeWorkspacePurgeStore("postgres 17", harnesses.purge);
describeProvisioningStore("postgres 17", harnesses.provisioning, { isExhaustedRetry });

describe("the conditional API key create, stepped on two connections", () => {
  it("answers duplicate after a concurrent create with the same key commits between its guard's read and its write", async () => {
    const { apiKeyStore, workspaceStore, seedUser } = harnesses.apiKeys();
    const admin = await seedUser();
    const [workspaceId, projectId] = [`wsp_pg_step_${Date.now()}`, `prj_pg_step_${Date.now()}`];
    await workspaceStore.create(
      actorScopeForTest(admin),
      {
        id: workspaceId,
        name: "Team",
        createdAt: 1,
        idempotencyKey: null,
        projectId,
        organization: { kind: "new", id: `org_${workspaceId}` },
      },
      3,
      [],
    );
    const scope = scopeForTest(workspaceId, projectId);
    const key = (id: string) => ({
      id,
      name: null,
      keyHash: `hash_${id}`,
      prefix: "cl_sk_",
      last4: id.slice(-4),
      createdAt: 1,
      idempotencyKey: "same",
    });

    // The late create's session stops after its first statement, the workspace change, whose
    // guard has read that no key holds "same", until the other create has committed.
    const { stepped, atBarrier, resume, sent } = steppedPool("INSERT INTO workspace_changes");
    const late = createPostgresApiKeyStore(stepped).create(scope, admin, key("key_pg_late"), {
      id: `chg_pg_late_${Date.now()}`,
      createdAt: 2,
    });
    await atBarrier;
    const first = await apiKeyStore.create(scope, admin, key("key_pg_first"), {
      id: `chg_pg_first_${Date.now()}`,
      createdAt: 2,
    });
    resume();
    expect(first.status).toBe("created");
    expect(await late).toEqual(
      first.status === "created" ? { status: "duplicate", key: first.key } : null,
    );
    // The late create was tried again: the first attempt failed to serialize.
    expect(sent.filter((s) => s.startsWith("BEGIN"))).toHaveLength(2);
    expect(await apiKeyStore.list(scope)).toEqual([first.status === "created" ? first.key : null]);
  });
});

/**
 * `pool` with its sessions stopped after their first statement that starts with `pausedAt`, until
 * `resume` is called, with each transaction begun at `isolation`, and every statement recorded.
 */
function steppedPool(
  pausedAt: string,
  isolation: "SERIALIZABLE" | "READ COMMITTED" = "SERIALIZABLE",
) {
  let reached!: () => void;
  const atBarrier = new Promise<void>((resolve) => (reached = resolve));
  let resume!: () => void;
  const barrier = new Promise<void>((resolve) => (resume = resolve));
  const sent: string[] = [];
  let paused = false;
  const stepped: PostgresPool = {
    async connect() {
      const client = await pool.connect();
      return {
        async query(text: string, params?: unknown[]) {
          // The runner's own BEGIN, unless the case asks for another isolation level.
          const statement =
            isolation !== "SERIALIZABLE" && text.startsWith("BEGIN")
              ? `BEGIN ISOLATION LEVEL ${isolation}`
              : text;
          sent.push(statement);
          const result = await client.query(statement, params);
          if (!paused && text.startsWith(pausedAt)) {
            paused = true;
            reached();
            await barrier;
          }
          return result;
        },
        release: (error?: Error) => client.release(error),
        on: (event: "error", listener: (error: Error) => void) => client.on(event, listener),
        removeListener: (event: "error", listener: (error: Error) => void) =>
          client.removeListener(event, listener),
      };
    },
  };
  return { stepped, atBarrier, resume, sent };
}

describe("the acting-admin check under a concurrent demotion, stepped on two connections", () => {
  /**
   * An admin creates a key; their session stops after the batch's first statement, the workspace
   * change, whose guard has read that they are an admin, while another connection demotes them
   * and commits; then the batch runs on. Answers what the create said and what it left behind.
   */
  async function createDuringDemotion(isolation: "SERIALIZABLE" | "READ COMMITTED") {
    const { workspaceStore, seedUser } = harnesses.apiKeys();
    const admin = await seedUser();
    const suffix = `${isolation === "SERIALIZABLE" ? "ser" : "rc"}_${Date.now()}`;
    const [workspaceId, projectId] = [`wsp_pg_demote_${suffix}`, `prj_pg_demote_${suffix}`];
    await workspaceStore.create(
      actorScopeForTest(admin),
      {
        id: workspaceId,
        name: "Team",
        createdAt: 1,
        idempotencyKey: null,
        projectId,
        organization: { kind: "new", id: `org_${workspaceId}` },
      },
      3,
      [],
    );
    const { stepped, atBarrier, resume } = steppedPool("INSERT INTO workspace_changes", isolation);
    const created = createPostgresApiKeyStore(stepped).create(
      scopeForTest(workspaceId, projectId),
      admin,
      {
        id: `key_pg_demote_${suffix}`,
        name: null,
        keyHash: `hash_pg_demote_${suffix}`,
        prefix: "cl_sk_",
        last4: "dmte",
        createdAt: 1,
        idempotencyKey: null,
      },
      { id: `chg_pg_demote_${suffix}`, createdAt: 2 },
    );
    await atBarrier;
    await fixtures.query(
      "UPDATE control.memberships SET role = 'member' WHERE workspace_id = $1 AND user_id = $2",
      [workspaceId, admin],
    );
    resume();
    const outcome = await created;
    const count = async (text: string) =>
      Number(((await fixtures.query(text, [workspaceId])).rows[0] as { n: unknown }).n);
    return {
      status: outcome.status,
      keys: await count(
        "SELECT count(*) AS n FROM control.api_keys k JOIN control.projects p ON p.id = k.project_id WHERE p.workspace_id = $1",
      ),
      changes: await count(
        "SELECT count(*) AS n FROM control.workspace_changes WHERE workspace_id = $1 AND kind = 'api_key_created'",
      ),
    };
  }

  it("creates the key with its change, as before the demotion, at SERIALIZABLE", async () => {
    // One snapshot for the whole batch: the create serializes before the demotion.
    expect(await createDuringDemotion("SERIALIZABLE")).toEqual({
      status: "created",
      keys: 1,
      changes: 1,
    });
  });

  it("records a change without its key at READ COMMITTED, which is why the batch is SERIALIZABLE", async () => {
    // Each statement reads the latest commit: the change's guard saw an admin, the key's a member.
    expect(await createDuringDemotion("READ COMMITTED")).toEqual({
      status: "actor_not_admin",
      keys: 0,
      changes: 1,
    });
  });
});

describe("the last-admin rule under two concurrent demotions, stepped on two connections", () => {
  /**
   * Two admins demote each other. Ann's session stops after her demotion of Bob, before it
   * commits, while Bob's demotion of Ann runs on another connection and commits; then Ann's runs
   * on. Answers what each said, how many admins remain, and how often Ann's batch began.
   */
  async function demoteEachOther(isolation: "SERIALIZABLE" | "READ COMMITTED") {
    const { workspaceStore, seedUser } = harnesses.workspaces();
    const [ann, bob] = [await seedUser(), await seedUser()];
    const suffix = `${isolation === "SERIALIZABLE" ? "ser" : "rc"}_${Date.now()}`;
    const workspaceId = `wsp_pg_admins_${suffix}`;
    const created = await workspaceStore.create(
      actorScopeForTest(ann),
      {
        id: workspaceId,
        name: "Team",
        createdAt: 1,
        idempotencyKey: null,
        projectId: `prj_pg_admins_${suffix}`,
        organization: { kind: "new", id: `org_${workspaceId}` },
      },
      3,
      [],
    );
    expect(created.status).toBe("created");
    await fixtures.query(
      "INSERT INTO control.memberships (workspace_id, user_id, role, created_at) VALUES ($1, $2, 'admin', 2)",
      [workspaceId, bob],
    );
    const { stepped, atBarrier, resume, sent } = steppedPool("UPDATE memberships", isolation);
    const annDemotesBob = createPostgresWorkspaceStore(stepped).setMemberRole(
      workspaceScopeForTest(workspaceId, ann),
      bob,
      "member",
      [],
      { id: `chg_pg_ann_${suffix}`, createdAt: 3 },
    );
    await atBarrier;
    const bobDemotesAnn = await workspaceStore.setMemberRole(
      workspaceScopeForTest(workspaceId, bob),
      ann,
      "member",
      [],
      { id: `chg_pg_bob_${suffix}`, createdAt: 3 },
    );
    resume();
    const annStatus = (await annDemotesBob).status;
    const { rows } = await fixtures.query(
      "SELECT count(*) AS n FROM control.memberships WHERE workspace_id = $1 AND role = 'admin'",
      [workspaceId],
    );
    return {
      ann: annStatus,
      bob: bobDemotesAnn.status,
      admins: Number((rows[0] as { n: unknown }).n),
      annBegan: sent.filter((s) => s.startsWith("BEGIN")).length,
    };
  }

  it("leaves one admin at SERIALIZABLE: Ann's demotion fails to serialize, and its retry finds her no longer an admin", async () => {
    expect(await demoteEachOther("SERIALIZABLE")).toEqual({
      ann: "actor_not_admin",
      bob: "updated",
      admins: 1,
      annBegan: 2,
    });
  });

  it("leaves no admin at READ COMMITTED, which is why the batch is SERIALIZABLE", async () => {
    // Each demotion's count of admins read the other's row before the other's write committed.
    expect(await demoteEachOther("READ COMMITTED")).toEqual({
      ann: "updated",
      bob: "updated",
      admins: 0,
      annBegan: 1,
    });
  });
});

describe("the workspace cap under two concurrent creates, stepped on two connections", () => {
  /**
   * One user, whose cap is one workspace, creates two at once. The late create's session stops
   * after its workspace insert, before it commits, while the other create runs on another
   * connection and commits; then the late one runs on. Answers what each said, how many
   * workspaces the user has, and how often the late batch began.
   */
  async function createTwoAtOnce(isolation: "SERIALIZABLE" | "READ COMMITTED") {
    const { workspaceStore, seedUser } = harnesses.workspaces();
    const user = await seedUser();
    const suffix = `${isolation === "SERIALIZABLE" ? "ser" : "rc"}_${Date.now()}`;
    const workspace = (name: string) => ({
      id: `wsp_pg_cap_${name}_${suffix}`,
      name,
      createdAt: 1,
      idempotencyKey: null,
      projectId: `prj_pg_cap_${name}_${suffix}`,
      organization: { kind: "new" as const, id: `org_pg_cap_${name}_${suffix}` },
    });
    const { stepped, atBarrier, resume, sent } = steppedPool("INSERT INTO workspaces", isolation);
    const late = createPostgresWorkspaceStore(stepped).create(
      actorScopeForTest(user),
      workspace("late"),
      1,
      [],
    );
    await atBarrier;
    const first = await workspaceStore.create(actorScopeForTest(user), workspace("first"), 1, []);
    resume();
    const lateStatus = (await late).status;
    const { rows } = await fixtures.query(
      "SELECT count(*) AS n FROM control.workspaces WHERE created_by = $1",
      [user],
    );
    return {
      late: lateStatus,
      first: first.status,
      workspaces: Number((rows[0] as { n: unknown }).n),
      lateBegan: sent.filter((s) => s.startsWith("BEGIN")).length,
    };
  }

  it("creates one workspace at SERIALIZABLE: the late create fails to serialize, and its retry is capped", async () => {
    expect(await createTwoAtOnce("SERIALIZABLE")).toEqual({
      late: "limit_reached",
      first: "created",
      workspaces: 1,
      lateBegan: 2,
    });
  });

  it("creates both at READ COMMITTED, past the cap, which is why the batch is SERIALIZABLE", async () => {
    // Each create's count read no workspace: the other's insert had not committed.
    expect(await createTwoAtOnce("READ COMMITTED")).toEqual({
      late: "created",
      first: "created",
      workspaces: 2,
      lateBegan: 1,
    });
  });
});

describe("the invitation issue limits under two concurrent issues, stepped on two connections", () => {
  /**
   * One admin, whose limit (`workspace` or `user`) is one invitation, issues two at once, to two
   * addresses: in one workspace, or in each of two. The late issue's session stops after its
   * invitation insert, whose condition has counted no issue, before it commits, while the other
   * issue runs on another connection and commits; then the late one runs on. Answers what each
   * said, how many invitations and `invitation_issued` changes the admin has, and how often the
   * late batch began.
   */
  async function issueTwoAtOnce(
    limit: "workspace" | "user",
    isolation: "SERIALIZABLE" | "READ COMMITTED",
  ) {
    const { invitationStore, workspaceStore, seedUser } = harnesses.invitations();
    const admin = await seedUser(`admin-${Date.now()}@example.test`);
    const suffix = `${limit}_${isolation === "SERIALIZABLE" ? "ser" : "rc"}_${Date.now()}`;
    const team = async (name: string) => {
      const workspaceId = `wsp_pg_issue_${name}_${suffix}`;
      const created = await workspaceStore.create(
        actorScopeForTest(admin),
        {
          id: workspaceId,
          name,
          createdAt: 1,
          idempotencyKey: null,
          projectId: `prj_pg_issue_${name}_${suffix}`,
          organization: { kind: "new", id: `org_${workspaceId}` },
        },
        3,
        [],
      );
      expect(created.status).toBe("created");
      return workspaceScopeForTest(workspaceId, admin);
    };
    const first = await team("first");
    const second = limit === "workspace" ? first : await team("second");
    const limits = {
      since: 0,
      perWorkspace: limit === "workspace" ? 1 : 99,
      perUser: limit === "user" ? 1 : 99,
      perAddress: 99,
    };
    const invitation = (name: string) => ({
      id: `inv_pg_issue_${name}_${suffix}`,
      email: `${name}-${suffix}@example.test`,
      role: "member" as const,
      tokenHash: `hash_pg_issue_${name}_${suffix}`,
      issuedAt: 10,
      expiresAt: 20,
    });
    const { stepped, atBarrier, resume, sent } = steppedPool("INSERT INTO invitations", isolation);
    const late = createPostgresInvitationStore(stepped).issue(second, invitation("late"), limits, {
      id: `chg_pg_issue_late_${suffix}`,
      createdAt: 10,
    });
    await atBarrier;
    const issued = await invitationStore.issue(first, invitation("first"), limits, {
      id: `chg_pg_issue_first_${suffix}`,
      createdAt: 10,
    });
    resume();
    const lateOutcome = await late;
    const count = async (text: string) =>
      Number(((await fixtures.query(text, [admin])).rows[0] as { n: unknown }).n);
    return {
      late:
        lateOutcome.status === "rate_limited"
          ? `rate_limited ${lateOutcome.limit}`
          : lateOutcome.status,
      first: issued.status,
      invitations: await count(
        "SELECT count(*) AS n FROM control.invitations WHERE invited_by = $1",
      ),
      changes: await count(
        "SELECT count(*) AS n FROM control.workspace_changes WHERE by_id = $1 AND kind = 'invitation_issued'",
      ),
      lateBegan: sent.filter((s) => s.startsWith("BEGIN")).length,
    };
  }

  for (const limit of ["workspace", "user"] as const) {
    it(`issues one at SERIALIZABLE, by the ${limit}'s limit: the late issue fails to serialize, and its retry is refused`, async () => {
      expect(await issueTwoAtOnce(limit, "SERIALIZABLE")).toEqual({
        late: `rate_limited ${limit}`,
        first: "issued",
        invitations: 1,
        changes: 1,
        lateBegan: 2,
      });
    });

    it(`issues both at READ COMMITTED, past the ${limit}'s limit, which is why the batch is SERIALIZABLE`, async () => {
      // Each issue's count read no change: the other's had not committed.
      expect(await issueTwoAtOnce(limit, "READ COMMITTED")).toEqual({
        late: "issued",
        first: "issued",
        invitations: 2,
        changes: 2,
        lateBegan: 1,
      });
    });
  }
});

describe("a replica read while a domain is removed, stepped on two connections", () => {
  /**
   * A workspace with one verified domain; a replica read stops after its first statement, the
   * workspace's version, while another connection removes the domain and commits; then the read
   * runs on. Answers the replica before the removal, the one after it, and the one read across it.
   */
  async function readAcrossRemoval(isolation: "SERIALIZABLE" | "READ COMMITTED") {
    const { store, seedWorkspace } = harnesses.senderSetup();
    const workspaceId = await seedWorkspace([]);
    const domain = `mail.${workspaceId.replaceAll("_", "-")}.example.test`;
    const write = { id: `sdm_${workspaceId}`, status: "verified" as const, at: 1_000 };
    expect(
      await store.putOperatorSendingDomain(
        workspaceId,
        domain,
        { ...write, parents: parentDomainsOf(domain) },
        null,
      ),
    ).toBe("written");
    const before = await store.replicaOf(workspaceId);
    const { stepped, atBarrier, resume } = steppedPool("SELECT provider_tenant", isolation);
    const delayed = createPostgresSenderSetupStore(stepped).replicaOf(workspaceId);
    await atBarrier;
    expect(await store.deleteOperatorSendingDomain(workspaceId, domain, null)).toBe(true);
    const after = await store.replicaOf(workspaceId);
    resume();
    return { before, after, across: await delayed, domain };
  }

  it("answers the state before the removal, whose older version a project store keeps out once it has the newer", async () => {
    const { before, after, across, domain } = await readAcrossRemoval("SERIALIZABLE");
    expect(before).toMatchObject({ version: 1, verifiedDomains: [domain] });
    expect(after).toMatchObject({ version: 2, verifiedDomains: [] });
    // One snapshot: the replica read across the removal is the one before it, version and
    // domains alike, so the removed domain comes only with the version the removal replaced.
    expect(across).toEqual(before);
  });

  it("mixes the two states at READ COMMITTED, a version with domains it never had, which one transaction rules out", async () => {
    const { before, after, across } = await readAcrossRemoval("READ COMMITTED");
    expect(across).toEqual({ ...before, verifiedDomains: after?.verifiedDomains });
    expect(across).not.toEqual(before);
    expect(across).not.toEqual(after);
  });
});

describe("two claims at once, stepped on two connections", () => {
  let cases = 0;

  /**
   * Two workspaces each prove a domain and claim it at once (or one workspace two, with
   * `limits`): `late` claims `lateDomain`, `first` claims `firstDomain`. The late claim's session stops after its first statement that starts
   * with `pausedAt`, before it commits, while the first claim runs on another connection and
   * commits; then the late one runs on. Answers what each claim said, which of the two domains
   * hold a claim, and how often the late batch began.
   */
  async function claimTogether(
    isolation: "SERIALIZABLE" | "READ COMMITTED",
    pausedAt: string,
    names: (suffix: string) => { lateDomain: string; firstDomain: string },
    oneWorkspace?: { limits: SendingDomainLimits },
    resumeWhileFirstWaits = false,
  ) {
    const { seedWorkspace, seedDomain, seedJob } = harnesses.provisioning();
    const suffix = `${isolation === "SERIALIZABLE" ? "ser" : "rc"}${(cases += 1)}${Date.now()}`;
    const { lateDomain, firstDomain } = names(suffix);
    const workspace = () => seedWorkspace({ region: "eu-west-1", providerTenant: "t" });
    const shared = oneWorkspace === undefined ? null : await workspace();
    const prove = async (domain: string, leaseOwner: string) => {
      const workspaceId = shared ?? (await workspace());
      const domainId = await seedDomain(workspaceId, { domain, status: "pending_ownership" });
      const id = await seedJob(workspaceId, {
        kind: "check_ownership",
        domainId,
        nextAt: 0,
        leaseOwner,
        leaseExpiresAt: 2_000_000_000_000,
      });
      const job = { id, workspaceId, domainId, leaseOwner };
      const claim = {
        domainId,
        at: 1_000,
        mailFromDomain: `bounce.${domain}`,
        parents: parentDomainsOf(domain),
        next: { kind: "create_domain" as const, step: null, nextAt: 1_000 },
        tenantJobId: null,
        alerts: [],
        limits: oneWorkspace?.limits ?? DEFAULT_SENDING_DOMAIN_LIMITS,
      };
      return { job, claim, domainId };
    };
    const late = await prove(lateDomain, "lse_late");
    const first = await prove(firstDomain, "lse_first");
    const { stepped, atBarrier, resume, sent } = steppedPool(pausedAt, isolation);
    const lateClaim = createPostgresProvisioningStore(stepped).claimOwnership(late.job, late.claim);
    await atBarrier;
    // The first claim's session, recording the SQLSTATE of each statement Postgres refused.
    const firstErrors: string[] = [];
    const recording: PostgresPool = {
      async connect() {
        const client = await pool.connect();
        return {
          async query(text: string, params?: unknown[]) {
            try {
              return await client.query(text, params);
            } catch (error) {
              firstErrors.push(String((error as { code?: unknown }).code));
              throw error;
            }
          },
          release: (error?: Error) => client.release(error),
          on: (event: "error", listener: (error: Error) => void) => client.on(event, listener),
          removeListener: (event: "error", listener: (error: Error) => void) =>
            client.removeListener(event, listener),
        };
      },
    };
    const claiming = createPostgresProvisioningStore(recording).claimOwnership(
      first.job,
      first.claim,
    );
    // The first claim's write waits on the late one's uncommitted row; the late one then commits.
    if (resumeWhileFirstWaits) setTimeout(resume, 200);
    const firstClaim = await claiming;
    resume();
    const lateOutcome = (await lateClaim).outcome;
    const { rows } = await fixtures.query(
      "SELECT id FROM control.sending_domains WHERE id IN ($1, $2) AND status = 'provisioning'",
      [late.domainId, first.domainId],
    );
    return {
      late: lateOutcome,
      first: firstClaim.outcome,
      claimed: (rows as { id: string }[])
        .map((r) => (r.id === late.domainId ? "late" : "first"))
        .sort(),
      lateBegan: sent.filter((s) => s.startsWith("BEGIN")).length,
      firstErrors,
    };
  }

  const sameDomain = (suffix: string) => ({
    lateDomain: `claim-${suffix}.example.test`,
    firstDomain: `claim-${suffix}.example.test`,
  });

  // The same name in both: the late claim stops before its write, since the partial unique index
  // would make the first wait on the late one's uncommitted row.
  it("gives the claim to one workspace at SERIALIZABLE: the late claim fails to serialize, and its retry finds the domain held", async () => {
    expect(
      await claimTogether("SERIALIZABLE", "UPDATE provisioning_jobs SET lease_owner", sameDomain),
    ).toEqual({
      late: "held_elsewhere",
      first: "claimed",
      claimed: ["first"],
      lateBegan: 2,
      firstErrors: [],
    });
  });

  it("gives the claim to one workspace at READ COMMITTED too, by the check that reads the committed claim", async () => {
    expect(
      await claimTogether("READ COMMITTED", "UPDATE provisioning_jobs SET lease_owner", sameDomain),
    ).toEqual({
      late: "held_elsewhere",
      first: "claimed",
      claimed: ["first"],
      lateBegan: 1,
      firstErrors: [],
    });
  });

  // The late claim stops after its write instead, holding the domain in the partial unique index:
  // the first claim's write waits for it, and once it commits, the index refuses the first.
  for (const [isolation, firstErrors] of [
    ["SERIALIZABLE", ["40001"]],
    ["READ COMMITTED", ["23505"]],
  ] as const) {
    it(`gives the claim to the one that wrote first at ${isolation}, the other refused by the index`, async () => {
      expect(
        await claimTogether(
          isolation,
          "UPDATE sending_domains SET status = 'provisioning'",
          sameDomain,
          undefined,
          true,
        ),
      ).toEqual({
        late: "claimed",
        first: "held_elsewhere",
        claimed: ["late"],
        lateBegan: 1,
        firstErrors,
      });
    });
  }

  // A domain and the MAIL FROM name of another are one claim (ADR 0039), which no index holds:
  // the late claim stops after its write, and the first one's check cannot see it uncommitted.
  const mailFromName = (suffix: string) => ({
    lateDomain: `bounce.claim-${suffix}.example.test`,
    firstDomain: `claim-${suffix}.example.test`,
  });

  it("gives the claim of a domain and its MAIL FROM name to one workspace at SERIALIZABLE", async () => {
    expect(
      await claimTogether(
        "SERIALIZABLE",
        "UPDATE sending_domains SET status = 'provisioning'",
        mailFromName,
      ),
    ).toEqual({
      late: "held_elsewhere",
      first: "claimed",
      claimed: ["first"],
      lateBegan: 2,
      firstErrors: [],
    });
  });

  it("gives it to both at READ COMMITTED, which is why the batch is SERIALIZABLE", async () => {
    expect(
      await claimTogether(
        "READ COMMITTED",
        "UPDATE sending_domains SET status = 'provisioning'",
        mailFromName,
      ),
    ).toEqual({
      late: "claimed",
      first: "claimed",
      claimed: ["first", "late"],
      lateBegan: 1,
      firstErrors: [],
    });
  });

  // Two domains of one workspace with room for one claim: the limits are counted in the claim's
  // write, and neither count can see the other's uncommitted claim.
  const twoDomains = (suffix: string) => ({
    lateDomain: `late-${suffix}.example.test`,
    firstDomain: `first-${suffix}.example.test`,
  });
  const roomForOne = { limits: { ...DEFAULT_SENDING_DOMAIN_LIMITS, maxClaimHolding: 1 } };

  it("takes one claim within the workspace's limit at SERIALIZABLE: the late claim's retry is at the limit", async () => {
    expect(
      await claimTogether(
        "SERIALIZABLE",
        "UPDATE sending_domains SET status = 'provisioning'",
        twoDomains,
        roomForOne,
      ),
    ).toEqual({
      late: "limit_reached",
      first: "claimed",
      claimed: ["first"],
      lateBegan: 2,
      firstErrors: [],
    });
  });

  it("takes both at READ COMMITTED, past the limit, which is why the batch is SERIALIZABLE", async () => {
    expect(
      await claimTogether(
        "READ COMMITTED",
        "UPDATE sending_domains SET status = 'provisioning'",
        twoDomains,
        roomForOne,
      ),
    ).toEqual({
      late: "claimed",
      first: "claimed",
      claimed: ["first", "late"],
      lateBegan: 1,
      firstErrors: [],
    });
  });
});

describe("two adds at once, stepped on two connections", () => {
  let cases = 0;

  /**
   * A workspace with one add left today adds two domains at once. The late add's write stops
   * after its domain insert, before it commits, while the other add runs on another connection
   * and commits; then the late one runs on. Answers what each add said, how many domains the
   * workspace has, and its count of the day's adds.
   */
  async function addTogether(isolation: "SERIALIZABLE" | "READ COMMITTED") {
    const { store, seedWorkspace } = harnesses.provisioning();
    const workspaceId = await seedWorkspace({ region: "eu-west-1", providerTenant: "t" });
    const suffix = `${isolation === "SERIALIZABLE" ? "ser" : "rc"}${(cases += 1)}${Date.now()}`;
    const add = (name: string) => {
      const domain = `${name}-${suffix}.example.test`;
      return {
        domain,
        mailFromDomain: `bounce.${domain}`,
        id: `sdm_pg_add_${name}_${suffix}`,
        ownershipToken: `tok_${name}`,
        jobId: `pjb_pg_add_${name}_${suffix}`,
        replicateJobId: `pjb_pg_addrep_${name}_${suffix}`,
        at: 1_000,
        expiresAt: 2_000,
        day: 0,
        limits: { ...DEFAULT_SENDING_DOMAIN_LIMITS, maxAddsPerDay: 1 },
        defaultRegion: null,
      };
    };
    const { stepped, atBarrier, resume } = steppedPool("INSERT INTO sending_domains", isolation);
    const late = createPostgresProvisioningStore(stepped).addSendingDomain(
      workspaceId,
      add("late"),
    );
    await atBarrier;
    const first = await store.addSendingDomain(workspaceId, add("first"));
    resume();
    const lateOutcome = (await late).outcome;
    return {
      late: lateOutcome,
      first: first.outcome,
      domains: (await store.sendingDomainsOf(workspaceId)).length,
      addsToday: (await store.sendingDomainCounts(workspaceId, 0))?.addsToday,
    };
  }

  it("adds one at SERIALIZABLE: the late add fails to serialize, and its retry finds the day's adds used", async () => {
    expect(await addTogether("SERIALIZABLE")).toEqual({
      late: "rate_limited",
      first: "added",
      domains: 1,
      addsToday: 1,
    });
  });

  it("adds both at READ COMMITTED, past the day's limit, which is why the batch is SERIALIZABLE", async () => {
    expect(await addTogether("READ COMMITTED")).toEqual({
      late: "added",
      first: "added",
      domains: 2,
      addsToday: 2,
    });
  });
});

describe("two runners leasing one job, stepped on two connections", () => {
  let cases = 0;

  /**
   * Two runners of a Region claim its one due job at once. The late runner's lease write stops
   * after its update, holding the row, while the other runner reads the job as free and tries to
   * lease it; once it waits, the late one commits. Answers who holds the job.
   */
  async function leaseTogether(isolation: "SERIALIZABLE" | "READ COMMITTED") {
    const { store, seedWorkspace, seedJob } = harnesses.provisioning();
    const region = `stepped-${isolation === "SERIALIZABLE" ? "ser" : "rc"}-${(cases += 1)}-${Date.now()}`;
    const workspaceId = await seedWorkspace({ region, providerTenant: "t" });
    const jobId = await seedJob(workspaceId, { kind: "replicate", nextAt: 0, version: 1 });
    const claim = (on: typeof store, leaseOwner: string) =>
      on.claimNextJob({ region, now: 1_000, leaseOwner, leaseUntil: 100_000 });
    const { stepped, atBarrier, resume } = steppedPool(
      "UPDATE provisioning_jobs SET lease_owner",
      isolation,
    );
    const late = claim(createPostgresProvisioningStore(stepped), "lse_late");
    await atBarrier;
    const first = claim(store, "lse_first");
    // The other runner's update waits on the late one's row; the late one then commits.
    setTimeout(resume, 200);
    const [lateJob, firstJob] = await Promise.all([late, first]);
    const { rows } = await fixtures.query(
      "SELECT lease_owner FROM control.provisioning_jobs WHERE id = $1",
      [jobId],
    );
    return {
      late: lateJob?.id === jobId,
      first: firstJob?.id === jobId,
      holder: (rows as { lease_owner: string }[])[0]?.lease_owner,
    };
  }

  for (const isolation of ["SERIALIZABLE", "READ COMMITTED"] as const) {
    it(`leases it to one runner at ${isolation}: the other's conditional update finds it taken`, async () => {
      expect(await leaseTogether(isolation)).toEqual({
        late: true,
        first: false,
        holder: "lse_late",
      });
    });
  }
});
