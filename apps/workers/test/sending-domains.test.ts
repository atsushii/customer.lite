// SPDX-License-Identifier: AGPL-3.0-only
import {
  createD1SenderSetupStore,
  createDurableObjectProjectExecutor,
} from "@customer-lite/adapter-cloudflare";
import { hashApiKey, type ProjectCommands } from "@customer-lite/core";
import { scopeForTest } from "@customer-lite/core/testing";
import { createExecutionContext, env, SELF, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  activate,
  api,
  makeLive,
  DAY_MS,
  messagesOf,
  operator,
  passTime,
  seedIsolationFixture,
  setUpSignupFlow,
  waitForDelivery,
  type TestProject,
} from "./fixture";
import worker, { sentEmails } from "./worker";

// Sending domains in the control plane and their replication to the project
// stores (ADR 0034, ADR 0035): every operator write replicates the workspace's
// setup at a new version, the resync backfills stores that never got one, and
// the development setup's resync lets the development flow send.

let customers = 0;

/** Saves the workflow that mails from `from`, one per address, and returns it. */
async function saveWorkflowFrom(project: TestProject, from: string) {
  const workflowId = `mail-${from.replace(/[^a-z0-9]/gi, "-")}`.toLowerCase();
  const saved = await api(project, "PUT", `/api/workflows/${workflowId}`, {
    name: "Mail",
    definition: {
      trigger: { type: "event", event: `ping-${workflowId}` },
      steps: [{ id: "mail", type: "send_email", from, subject: "Hi", body: "Hello" }],
    },
  });
  expect(saved.status).toBe(200);
  return { workflowId, saved };
}

/** Queues one message from `from` to a new customer and returns it once it settled. */
async function sendFrom(project: TestProject, from: string) {
  const { workflowId, saved } = await saveWorkflowFrom(project, from);
  // A repeat finds the version live already.
  if (saved.body.liveVersion !== saved.body.latestVersion) await makeLive(project, workflowId);
  const customerId = `c${(customers += 1)}`;
  await api(project, "PUT", `/api/customers/${customerId}`, {
    email: `${customerId}@example.test`,
  });
  await api(project, "POST", "/api/events", { customerId, name: `ping-${workflowId}` });
  return customerId;
}

async function expectSent(project: TestProject, from: string) {
  await waitForDelivery(project, await sendFrom(project, from));
}

/** A new workflow from `from` cannot even request its send approval: the domain is not verified. */
async function expectRefused(project: TestProject, from: string) {
  const { workflowId } = await saveWorkflowFrom(project, from);
  expect(await activate(project, workflowId)).toMatchObject({
    status: 422,
    body: { error: { code: "sender_not_verified" } },
  });
}

/** A workflow from `from` that went live before its domain was removed has its message skipped. */
async function expectSkipped(project: TestProject, from: string) {
  const customerId = await sendFrom(project, from);
  await expect
    .poll(async () => (await messagesOf(project, customerId))[0], { timeout: 10_000 })
    .toMatchObject({ state: "skipped", reason: "sender_not_verified", attemptCount: 0 });
}

const domainPath = (workspaceId: string, domain: string) =>
  `/operator/workspaces/${workspaceId}/sending-domains/${encodeURIComponent(domain)}`;

describe("sending domains: operator writes replicate to the workspace's project stores", () => {
  it("a verified domain reaches every project of its workspace and no other workspace", async () => {
    const { p1, p2, p3 } = await seedIsolationFixture();
    const put = await operator("PUT", domainPath(p1.workspaceId, "mail.example.test"), {
      status: "verified",
    });
    expect(put).toMatchObject({
      status: 200,
      body: {
        workspaceId: p1.workspaceId,
        projectIds: [p1.projectId, p2.projectId],
        failedProjectIds: [],
      },
    });
    await expectSent(p1, "team@mail.example.test");
    await expectSent(p2, "team@mail.example.test");
    await expectRefused(p3, "team@mail.example.test");
  });

  it("normalizes the domain where it enters: case, trailing dot, and IDN", async () => {
    const { p1 } = await seedIsolationFixture();
    expect(
      (await operator("PUT", domainPath(p1.workspaceId, "Bücher.Example."), { status: "verified" }))
        .status,
    ).toBe(200);
    await expectSent(p1, "team@xn--bcher-kva.example");
    // Another spelling of the same domain removes it.
    expect((await operator("DELETE", domainPath(p1.workspaceId, "BÜCHER.example"))).status).toBe(
      200,
    );
    await expectSkipped(p1, "team@xn--bcher-kva.example");
  });

  it("does not replicate a pending domain until it is verified", async () => {
    const { p1 } = await seedIsolationFixture();
    const path = domainPath(p1.workspaceId, "pending.example.test");
    expect((await operator("PUT", path, { status: "pending" })).status).toBe(200);
    await expectRefused(p1, "team@pending.example.test");
    expect((await operator("PUT", path, { status: "verified" })).status).toBe(200);
    await expectSent(p1, "team@pending.example.test");
  });

  it("a removed domain stops sending, and a delayed older replica cannot bring it back", async () => {
    const { p1 } = await seedIsolationFixture();
    const path = domainPath(p1.workspaceId, "mail.example.test");
    const added = await operator("PUT", path, { status: "verified" });
    const removed = await operator("DELETE", path);
    expect(removed.status).toBe(200);
    expect(removed.body.version).toBeGreaterThan(added.body.version);

    // The replication of the earlier write arrives late.
    const executor = createDurableObjectProjectExecutor<ProjectCommands>(env.PROJECTS);
    const late = await executor.execute(
      scopeForTest(p1.workspaceId, p1.projectId),
      "replaceSenderReplica",
      {
        version: added.body.version,
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: ["example.test", "mail.example.test"],
        workspaceState: "open",
      },
    );
    expect(late).toEqual({ applied: false });
    await expectRefused(p1, "team@mail.example.test");
    await expectSent(p1, "team@example.test");
  });

  it("replicates the provider tenant with the domains, and refuses a malformed one", async () => {
    const { p1, p2, p3 } = await seedIsolationFixture();
    const path = `/operator/workspaces/${p1.workspaceId}/provider-tenant`;
    const senderSetup = createD1SenderSetupStore(env.CONTROL_DB);
    const before = (await senderSetup.replicaOf(p1.workspaceId))!.version;
    const set = await operator("PUT", path, { providerTenant: "tenant-a" });
    expect(set).toMatchObject({
      status: 200,
      body: { version: before + 1, failedProjectIds: [] },
    });
    // No Region requested: the default one is recorded with the tenant (ADR 0037).
    expect(await senderSetup.replicaOf(p1.workspaceId)).toEqual({
      version: before + 1,
      providerTenant: "tenant-a",
      providerRegion: "eu-west-1",
      verifiedDomains: ["example.test"],
      workspaceState: "open",
    });
    // The project store holds the tenant write's version: the same version without the tenant is ignored.
    const executor = createDurableObjectProjectExecutor<ProjectCommands>(env.PROJECTS);
    for (const p of [p1, p2]) {
      expect(
        await executor.execute(scopeForTest(p.workspaceId, p.projectId), "replaceSenderReplica", {
          version: before + 1,
          providerTenant: null,
          providerRegion: null,
          verifiedDomains: ["example.test"],
          workspaceState: "open",
        }),
      ).toEqual({ applied: false });
    }
    expect(await senderSetup.replicaOf(p3.workspaceId)).toMatchObject({ providerTenant: null });
    // The tenant write keeps the verified domains.
    await expectSent(p1, "team@example.test");
    expect(await operator("PUT", path, { providerTenant: "tenant a" })).toMatchObject({
      status: 400,
      body: { error: { code: "validation_error" } },
    });
  });
});

// ADR 0037: the tenant's Region comes from the allowlist and reaches the send context.
describe("sending domains: provider Region", () => {
  it("sends with the Region recorded with the tenant, and refuses one outside the allowlist", async () => {
    const { p1 } = await seedIsolationFixture();
    const path = `/operator/workspaces/${p1.workspaceId}/provider-tenant`;
    expect(
      (
        await operator("PUT", path, {
          providerTenant: "tenant-a",
          providerRegion: "ap-southeast-2",
        })
      ).status,
    ).toBe(200);
    const customerId = await sendFrom(p1, "team@example.test");
    await waitForDelivery(p1, customerId);
    expect(
      sentEmails.filter((s) => s.tags.projectId === p1.projectId).at(-1)!.context,
    ).toMatchObject({ providerTenant: "tenant-a", providerRegion: "ap-southeast-2" });

    const senderSetup = createD1SenderSetupStore(env.CONTROL_DB);
    const before = await senderSetup.replicaOf(p1.workspaceId);
    expect(
      await operator("PUT", path, { providerTenant: "tenant-b", providerRegion: "us-west-2" }),
    ).toMatchObject({
      status: 400,
      body: { error: { code: "validation_error", issues: [{ path: "providerRegion" }] } },
    });
    expect(await senderSetup.replicaOf(p1.workspaceId)).toEqual(before);
    expect(before).toMatchObject({ providerRegion: "ap-southeast-2" });
  });

  it.each([
    ["every workspace", (_workspaceId: string) => ({})],
    ["one workspace", (workspaceId: string) => ({ workspaceId })],
  ])(
    "a resync of %s records the default Region of a workspace without one and replicates it",
    async (_name, body) => {
      const { p1 } = await seedIsolationFixture();
      // As a workspace written before Regions, or inserted by SQL.
      await env.CONTROL_DB.prepare(
        "UPDATE workspaces SET provider_region = NULL, provider_tenant = 'tenant-old' WHERE id = ?",
      )
        .bind(p1.workspaceId)
        .run();
      const senderSetup = createD1SenderSetupStore(env.CONTROL_DB);
      const before = (await senderSetup.replicaOf(p1.workspaceId))!.version;
      expect(
        (await operator("POST", "/operator/sender-replicas/resync", body(p1.workspaceId))).status,
      ).toBe(200);
      expect(await senderSetup.replicaOf(p1.workspaceId)).toMatchObject({
        version: before + 1,
        providerRegion: "eu-west-1",
      });
      const customerId = await sendFrom(p1, "team@example.test");
      await waitForDelivery(p1, customerId);
      expect(
        sentEmails.filter((s) => s.tags.projectId === p1.projectId).at(-1)!.context,
      ).toMatchObject({ providerTenant: "tenant-old", providerRegion: "eu-west-1" });
    },
  );
});

describe("sending domains: resync", () => {
  /** A workspace and project inserted by SQL with a verified domain, as before replication existed. */
  async function seedWithoutReplica(): Promise<TestProject> {
    const run = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
    const project = {
      workspaceId: `wsp_r_${run}`,
      projectId: `prj_r_${run}`,
      apiKey: `cl_sk_resync${run}${"x".repeat(16)}`,
      keyId: `key_r_${run}`,
    };
    await env.CONTROL_DB.batch([
      env.CONTROL_DB.prepare("INSERT INTO workspaces (id, created_at) VALUES (?, 0)").bind(
        project.workspaceId,
      ),
      env.CONTROL_DB.prepare(
        "INSERT INTO projects (id, workspace_id, created_at) VALUES (?, ?, 0)",
      ).bind(project.projectId, project.workspaceId),
      env.CONTROL_DB.prepare(
        "INSERT INTO api_keys (id, key_hash, project_id, prefix, last4, created_at) VALUES (?, ?, ?, 'cl_sk_', 'xxxx', 0)",
      ).bind(project.keyId, hashApiKey(project.apiKey), project.projectId),
      env.CONTROL_DB.prepare(
        "INSERT INTO sending_domains (workspace_id, domain, status) VALUES (?, 'example.test', 'verified')",
      ).bind(project.workspaceId),
    ]);
    return project;
  }

  it("backfills an existing project store that never received a replica", async () => {
    const project = await seedWithoutReplica();
    // The store exists and holds data, but has no replica: it fails closed.
    await expectRefused(project, "team@example.test");

    const resync = await operator("POST", "/operator/sender-replicas/resync");
    expect(resync.status).toBe(200);
    expect(resync.body.results).toContainEqual(
      expect.objectContaining({
        workspaceId: project.workspaceId,
        projectIds: [project.projectId],
        failedProjectIds: [],
      }),
    );
    await expectSent(project, "team@example.test");
  });

  it("resyncs one workspace on request, and only that one", async () => {
    const mine = await seedWithoutReplica();
    const other = await seedWithoutReplica();
    const resync = await operator("POST", "/operator/sender-replicas/resync", {
      workspaceId: mine.workspaceId,
    });
    expect(resync.body.results).toEqual([
      expect.objectContaining({ workspaceId: mine.workspaceId, projectIds: [mine.projectId] }),
    ]);
    await expectSent(mine, "team@example.test");
    await expectRefused(other, "team@example.test");
  });

  it("the development seed and the setup's resync let the development flow send", async () => {
    const statements = env.DEV_SEED_SQL.split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n")
      .split(";")
      .map((statement) => statement.trim())
      .filter((statement) => statement !== "")
      .map((statement) => env.CONTROL_DB.prepare(statement));
    await env.CONTROL_DB.batch(statements);
    // What `pnpm dev:setup` runs once the seed is in.
    expect((await operator("POST", "/operator/sender-replicas/resync")).status).toBe(200);

    const local = {
      workspaceId: "wsp_local",
      projectId: "prj_local",
      apiKey: "cl_sk_local_development_only_0001",
      keyId: "key_local",
    };
    await setUpSignupFlow(local, "dev");
    expect(
      (await api(local, "POST", "/api/events", { customerId: "dev", name: "signup" })).status,
    ).toBe(200);
    await passTime(local, DAY_MS + 1_000);
    await waitForDelivery(local, "dev");
  });
});

describe("sending domains: operator endpoint access", () => {
  const anyWorkspace = domainPath("wsp_unknown", "example.test");
  /** Every operator route, with a valid body. */
  const routes: Array<[method: string, path: string, body: unknown]> = [
    ["PUT", anyWorkspace, { status: "verified" }],
    ["DELETE", anyWorkspace, undefined],
    ["PUT", "/operator/workspaces/wsp_unknown/provider-tenant", { providerTenant: "tenant-a" }],
    ["POST", "/operator/sender-replicas/resync", {}],
  ];
  const request = ([method, path, body]: (typeof routes)[number], authorization?: string) =>
    new Request(`https://api.test${path}`, {
      method,
      headers: authorization === undefined ? {} : { authorization },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  // A wrong token of the configured token's length, so only a comparison of the whole token refuses it.
  const sameLength = `cl_op_${"x".repeat(env.OPERATOR_TOKEN!.length - "cl_op_".length)}`;

  it.each(routes)("%s %s refuses a request without the operator token", async (...route) => {
    expect(sameLength).toHaveLength(env.OPERATOR_TOKEN!.length);
    for (const authorization of [
      undefined,
      `Bearer ${sameLength}`,
      "Bearer cl_op_wrong_operator_token_0123456789abcdef_longer",
      "Bearer cl_sk_local_development_only_0001",
      `Basic ${env.OPERATOR_TOKEN}`,
    ]) {
      const response = await SELF.fetch(request(route, authorization));
      expect(response.status).toBe(401);
    }
  });

  it("answers an unknown workspace with not_found and a malformed domain with validation_error", async () => {
    expect(await operator("PUT", anyWorkspace, { status: "verified" })).toMatchObject({
      status: 404,
      body: { error: { code: "not_found" } },
    });
    const { p1 } = await seedIsolationFixture();
    // xn--zzzz does not decode: refused in workerd as in Node.
    for (const domain of ["team@example.test", "example", "ex ample.test", "xn--zzzz.com"]) {
      expect(
        await operator("PUT", domainPath(p1.workspaceId, domain), { status: "verified" }),
      ).toMatchObject({ status: 400, body: { error: { code: "validation_error" } } });
    }
    // The lifecycle's own statuses are not the operator's to write (ADR 0039).
    for (const status of ["active", "pending_dns", "removing"]) {
      expect(
        await operator("PUT", domainPath(p1.workspaceId, "example.test"), { status }),
        status,
      ).toMatchObject({ status: 400, body: { error: { code: "validation_error" } } });
    }
  });

  it.each(routes)(
    "%s %s does not exist without an operator token, and fails closed with a malformed one",
    async (...route) => {
      const call = async (token: string | undefined) => {
        const ctx = createExecutionContext();
        const response = await worker.fetch!(
          request(route, `Bearer ${token ?? env.OPERATOR_TOKEN}`) as Request<
            unknown,
            IncomingRequestCfProperties
          >,
          { ...env, OPERATOR_TOKEN: token },
          ctx,
        );
        await waitOnExecutionContext(ctx);
        return response.status;
      };
      expect(await call(undefined)).toBe(404);
      expect(await call("")).toBe(404);
      expect(await call("not-an-operator-token")).toBe(500);
    },
  );
});
