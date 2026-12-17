// SPDX-License-Identifier: AGPL-3.0-only
import type {
  ControlPlaneAlert,
  BudgetSourceDeps,
  BudgetSourceStore,
  ProjectCommands,
  ProjectExecutor,
  NoWorkspaceMailStore,
  ProvisioningStore,
  SenderSetupStore,
  SystemMail,
} from "@customer-lite/core";
import {
  creditGrantIdOf,
  MAX_BUDGET_UNITS,
  noOperatorAlerts,
  StoreBusyError,
} from "@customer-lite/core";
import { createMemoryBudgetSourceStore } from "@customer-lite/core/testing";
import type { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  createOperatorApp,
  type OperatorDeps,
  type RetireWorkspaceBudgetObjects,
} from "../src/index";

// The operator endpoints' answers (ADR 0035) over a control plane with one
// workspace of two projects, and a project store that fails on request.

const token = "cl_op_test_operator_token_0123456789abcdef";

/** The closing time `wsp_a` keeps. */
const CLOSED_AT = Date.UTC(2026, 10, 1);
const DAY_MS = 24 * 60 * 60 * 1000;

function setUp(
  failingProjectIds: string[] = [],
  setup = operatorSetup(),
  budgetSources: BudgetSourceDeps | null = null,
  extra: Partial<OperatorDeps> = {},
) {
  const workspace = {
    closedAt: null as number | null,
    purgeStarted: false,
    mailClaimed: false,
  };
  const senderSetup: SenderSetupStore = {
    replicaOf: async (id) =>
      id === "wsp_a"
        ? {
            version: 3,
            providerTenant: null,
            providerRegion: null,
            verifiedDomains: ["example.test"],
            workspaceState: workspace.closedAt === null ? "open" : "closed",
          }
        : null,
    listProjects: async (id) =>
      id === "wsp_a"
        ? [
            { workspaceId: "wsp_a", projectId: "prj_1" },
            { workspaceId: "wsp_a", projectId: "prj_2" },
          ]
        : [],
    listWorkspaceIds: async () => ["wsp_a"],
    putOperatorSendingDomain: async (id) => (id === "wsp_a" ? "written" : "not_found"),
    deleteOperatorSendingDomain: async (id) => id === "wsp_a",
    setProviderTenant: async (id) => (id === "wsp_a" ? "written" : "not_found"),
    assignProviderRegion: async () => {},
    closeWorkspace: async (id, at) => {
      if (id !== "wsp_a") return null;
      workspace.closedAt ??= at;
      return { closedAt: workspace.closedAt, name: "Acme" };
    },
    reopenWorkspace: async (id) => {
      if (id !== "wsp_a") return "not_found";
      if (workspace.purgeStarted) return "purge_started";
      workspace.closedAt = null;
      workspace.mailClaimed = false;
      return "reopened";
    },
    claimClosureMail: async (id) => {
      if (id !== "wsp_a" || workspace.closedAt === null || workspace.mailClaimed) return false;
      workspace.mailClaimed = true;
      return true;
    },
    releaseClosureMail: async () => {
      workspace.mailClaimed = false;
    },
  };
  const executor = {
    execute: async (scope) => {
      if (failingProjectIds.includes(scope.projectId)) throw new Error("store unavailable");
      return { applied: true };
    },
  } as ProjectExecutor<ProjectCommands>;
  const purge = {
    deleted: false,
    providerTenant: "tenant-a" as string | null,
    purgedStores: [] as string[],
  };
  const deps: OperatorDeps = {
    senderSetup,
    executor,
    providerRegions: { defaultRegion: "eu-west-1", allowedRegions: ["eu-west-1"] },
    ...setup.deps,
    budgetSources,
    // `wsp_a`'s part of the purge: started like D1's, its stores failing as the executor's do.
    purgeStore: {
      async startPurge(id, at, closedBefore) {
        if (id !== "wsp_a" || purge.deleted) return { outcome: "not_found" };
        if (workspace.closedAt === null) return { outcome: "not_closed" };
        if (!workspace.purgeStarted && workspace.closedAt > closedBefore) {
          return { outcome: "in_grace_period", closedAt: workspace.closedAt };
        }
        workspace.purgeStarted = true;
        return { outcome: "started", purgeStartedAt: at };
      },
      providerSetupOf: async () =>
        purge.deleted ? null : { providerTenant: purge.providerTenant, sendingDomains: [] },
      async deleteWorkspace() {
        purge.deleted = true;
      },
    },
    projectStores: {
      async purge(scope) {
        if (failingProjectIds.includes(scope.projectId)) throw new Error("store unavailable");
        purge.purgedStores.push(scope.projectId);
      },
    },
  };
  return Object.assign(createOperatorApp({ ...deps, ...extra }, token), { workspace, purge });
}

/** A control plane whose workspace `wsp_a` has admins to mail, and the mail it sent. */
function operatorSetup() {
  const mails: SystemMail[] = [];
  /** The addresses whose mail the provider refuses. */
  const refused = new Set(["bounces@admins.test"]);
  // The organization's no-workspace mark, as the D1 store keeps it for its latest closure.
  let noWorkspaceMark: number | null = null;
  const noWorkspaceMail: NoWorkspaceMailStore = {
    organizationWithNoOpenWorkspace: async (id) => (id === "wsp_a" ? "org_a" : null),
    claimNoWorkspaceMail: async (id) => {
      if (id !== "org_a" || noWorkspaceMark !== null) return null;
      return (noWorkspaceMark = CLOSED_AT);
    },
    releaseNoWorkspaceMail: async (id, mark) => {
      if (id === "org_a" && noWorkspaceMark === mark) noWorkspaceMark = null;
    },
  };
  const deps: Omit<OperatorDeps, "senderSetup" | "executor" | "providerRegions"> = {
    // No runtime rows here: the runner's side is tested on the Worker (apps/workers).
    provisioning: {
      store: { runtimeDomainOf: async () => null } as unknown as ProvisioningStore,
      wakeOf: () => null,
    },
    controlStore: {
      adminAddressesOf: async (id) =>
        id === "wsp_a" ? ["ada@admins.test", "bounces@admins.test"] : [],
    },
    ids: { next: (prefix) => `${prefix}_1`, secret: () => "unused" },
    clock: { now: () => CLOSED_AT },
    mailer: {
      send: async (mail) => {
        mails.push(mail);
        return refused.has(mail.to)
          ? { status: "rejected", providerReason: "refused" }
          : { status: "accepted", providerMessageId: `m_${mails.length}` };
      },
    },
    purgeGraceDays: 7,
    checkoutExpiry: null,
    contactUrl: "https://example.test/contact",
    budgetSources: null,
    purgeStore: {
      startPurge: async () => ({ outcome: "not_found" }),
      providerSetupOf: async () => null,
      deleteWorkspace: async () => {},
    },
    projectStores: { purge: async () => {} },
    operatorAlerts: noOperatorAlerts,
    organizationNotices: null,
  };
  return { deps, mails, refused, noWorkspaceMail };
}

const routes: Array<[method: string, path: string, body: unknown]> = [
  ["PUT", "/operator/workspaces/wsp_a/sending-domains/example.test", { status: "verified" }],
  ["DELETE", "/operator/workspaces/wsp_a/sending-domains/example.test", undefined],
  ["PUT", "/operator/workspaces/wsp_a/provider-tenant", { providerTenant: "tenant-a" }],
  [
    "PUT",
    "/operator/workspaces/wsp_a/provider-tenant",
    { providerTenant: "tenant-a", providerRegion: "eu-west-1" },
  ],
  ["POST", "/operator/sender-replicas/resync", {}],
  ["POST", "/operator/workspaces/wsp_a/close", undefined],
  ["POST", "/operator/workspaces/wsp_a/reopen", undefined],
];

const call = (
  app: Hono,
  [method, path, body]: (typeof routes)[number],
  authorization = `Bearer ${token}`,
) =>
  app.request(path, {
    method,
    headers: { authorization },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe("operator endpoints", () => {
  it.each(routes)(
    "%s %s answers 200 when every project store took the replica",
    async (...route) => {
      const response = await call(setUp(), route);
      expect(response.status).toBe(200);
    },
  );

  it.each(routes)(
    "%s %s answers 503 with the failed project when a store did not take it",
    async (...route) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await call(setUp(["prj_2"]), route);
      expect(response.status).toBe(503);
      const body = await response.json();
      const result = "results" in body ? body.results[0] : body;
      expect(result).toMatchObject({
        workspaceId: "wsp_a",
        version: 3,
        projectIds: ["prj_1", "prj_2"],
        failedProjectIds: ["prj_2"],
      });
    },
  );

  it.each(routes)("%s %s accepts the Bearer scheme in any case", async (...route) => {
    expect((await call(setUp(), route, `bearer ${token}`)).status).toBe(200);
  });

  it("answers 503 when a workspace's setup cannot be read during a resync", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const app = createOperatorApp(
      {
        senderSetup: {
          listWorkspaceIds: async () => ["wsp_a"],
          replicaOf: async () => Promise.reject(new Error("control plane unavailable")),
        } as unknown as SenderSetupStore,
        executor: {} as ProjectExecutor<ProjectCommands>,
        providerRegions: null,
        ...operatorSetup().deps,
      },
      token,
    );
    const response = await call(app, ["POST", "/operator/sender-replicas/resync", {}]);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ results: [], failedWorkspaceIds: ["wsp_a"] });
  });

  // ADR 0079, decision 15, as REST answers it: the operator endpoints exist on any installation
  // with an operator token, so a busy store answers 503 with Retry-After here too.
  it("answers temporarily_unavailable with 503 and Retry-After when a store is busy", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = createOperatorApp(
      {
        senderSetup: {
          putOperatorSendingDomain: () => Promise.reject(new StoreBusyError()),
        } as unknown as SenderSetupStore,
        executor: {} as ProjectExecutor<ProjectCommands>,
        providerRegions: null,
        ...operatorSetup().deps,
      },
      token,
    );
    const response = await call(app, routes[0]!);
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(await response.json()).toEqual({
      error: { code: "temporarily_unavailable", message: "the service is busy; try again shortly" },
    });
    expect(log).toHaveBeenCalledWith("answered temporarily_unavailable: StoreBusyError");
    log.mockRestore();
  });

  it("refuses a provider Region outside the allowlist with a validation error naming the field", async () => {
    for (const body of [
      { providerTenant: "tenant-a", providerRegion: "us-west-2" },
      { providerTenant: "tenant-a", providerRegion: 1 },
    ]) {
      const response = await call(setUp(), [
        "PUT",
        "/operator/workspaces/wsp_a/provider-tenant",
        body,
      ]);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { code: "validation_error", issues: [{ path: "providerRegion" }] },
      });
    }
  });

  it("answers conflict when the workspace's recorded Region has left the allowlist", async () => {
    const app = createOperatorApp(
      {
        senderSetup: {
          setProviderTenant: async () => "region_not_allowed",
        } as unknown as SenderSetupStore,
        executor: {} as ProjectExecutor<ProjectCommands>,
        providerRegions: { defaultRegion: "eu-west-1", allowedRegions: ["eu-west-1"] },
        ...operatorSetup().deps,
      },
      token,
    );
    const response = await call(app, [
      "PUT",
      "/operator/workspaces/wsp_a/provider-tenant",
      { providerTenant: "tenant-a" },
    ]);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "conflict" } });
  });
});

describe("purging a workspace (ADR 0064)", () => {
  const purgePath = "/operator/workspaces/wsp_a";
  const del = (app: Hono, path = purgePath) => call(app, ["DELETE", path, undefined]);
  const close = (app: Hono) => call(app, ["POST", "/operator/workspaces/wsp_a/close", undefined]);

  it("is refused with conflict before the closure and inside the grace period", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const app = setUp();
    expect(await (await del(app)).json()).toMatchObject({ error: { code: "conflict" } });
    await close(app);
    const refused = await del(app);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      error: {
        code: "conflict",
        message: expect.stringContaining(new Date(CLOSED_AT + 7 * DAY_MS).toISOString()),
      },
    });
    expect(app.workspace.purgeStarted).toBe(false);
    expect(app.purge.purgedStores).toEqual([]);
  });

  it("answers 503 with what remains until every step is done, then 200, then not_found", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = ["prj_2"];
    const app = setUp(failing);
    app.workspace.closedAt = CLOSED_AT - 7 * DAY_MS;
    const stores = await del(app);
    expect(stores.status).toBe(503);
    expect(await stores.json()).toMatchObject({
      workspaceId: "wsp_a",
      purged: false,
      stoppedAt: "project_stores",
      projectIds: ["prj_1", "prj_2"],
      failedProjectIds: ["prj_2"],
    });
    // A reopen is refused once the purge has started.
    expect((await call(app, ["POST", "/operator/workspaces/wsp_a/reopen", undefined])).status).toBe(
      409,
    );

    failing.length = 0;
    const provider = await del(app);
    expect(provider.status).toBe(503);
    expect(await provider.json()).toMatchObject({
      stoppedAt: "provider_setup",
      remainingProviderTenant: "tenant-a",
    });

    app.purge.providerTenant = null;
    const done = await del(app);
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ purged: true, stoppedAt: null });
    expect(await (await del(app)).json()).toMatchObject({
      error: { code: "not_found" },
    });
  });

  it("needs the operator token", async () => {
    expect((await call(setUp(), ["DELETE", purgePath, undefined], "Bearer wrong")).status).toBe(
      401,
    );
  });
});

describe("closing and reopening a workspace (ADR 0064)", () => {
  const post = (app: Hono, path: string) => call(app, ["POST", path, undefined]);

  it("closes: records the time, answers the purge date, and mails each admin once every store took it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const setup = operatorSetup();
    const app = setUp([], setup);
    const response = await post(app, "/operator/workspaces/wsp_a/close");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      workspaceId: "wsp_a",
      version: 3,
      projectIds: ["prj_1", "prj_2"],
      failedProjectIds: [],
      closedAt: CLOSED_AT,
      purgeAfter: CLOSED_AT + 7 * DAY_MS,
      adminMail: { mailed: 1, failed: 1 },
      organizationMail: null,
    });
    expect(app.workspace.closedAt).toBe(CLOSED_AT);
    expect(setup.mails.map((m) => m.to)).toEqual(["ada@admins.test", "bounces@admins.test"]);
    const [mail] = setup.mails;
    expect(mail!.subject).toBe('Your workspace "Acme" has been closed');
    expect(mail!.text).toContain("after 8 Nov 2026, 00:00 UTC");
    expect(mail!.text).toContain("https://example.test/contact");
    expect(mail!.text).toContain('"Acme"');
  });

  it("mails no admin while a store has not taken the state, and does once a repeat succeeds", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const setup = operatorSetup();
    const failing = setUp(["prj_2"], setup);
    const refused = await post(failing, "/operator/workspaces/wsp_a/close");
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({ failedProjectIds: ["prj_2"], adminMail: null });
    expect(setup.mails).toEqual([]);
    const repeated = await post(setUp([], setup), "/operator/workspaces/wsp_a/close");
    expect(repeated.status).toBe(200);
    expect(setup.mails).toHaveLength(2);
  });

  it("mails again at a repeat while an admin's mail failed, until every admin's was accepted", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const setup = operatorSetup();
    const app = setUp([], setup);
    const first = await post(app, "/operator/workspaces/wsp_a/close");
    expect(await first.json()).toMatchObject({ adminMail: { mailed: 1, failed: 1 } });
    const second = await post(app, "/operator/workspaces/wsp_a/close");
    expect(await second.json()).toMatchObject({ adminMail: { mailed: 1, failed: 1 } });
    setup.refused.clear();
    const third = await post(app, "/operator/workspaces/wsp_a/close");
    expect(await third.json()).toMatchObject({ adminMail: { mailed: 2, failed: 0 } });
    const fourth = await post(app, "/operator/workspaces/wsp_a/close");
    expect(await fourth.json()).toMatchObject({ adminMail: null });
    expect(setup.mails).toHaveLength(6);
  });

  it("mails the admins once a closure: not at a repeat, nor once the purge has started", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const setup = operatorSetup();
    setup.refused.clear();
    const app = setUp([], setup);
    await post(app, "/operator/workspaces/wsp_a/close");
    expect(setup.mails).toHaveLength(2);
    const repeated = await post(app, "/operator/workspaces/wsp_a/close");
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({ adminMail: null });
    app.workspace.purgeStarted = true;
    expect((await post(app, "/operator/workspaces/wsp_a/close")).status).toBe(200);
    expect(setup.mails).toHaveLength(2);
    // A new closure after a reopen mails again.
    app.workspace.purgeStarted = false;
    await post(app, "/operator/workspaces/wsp_a/reopen");
    await post(app, "/operator/workspaces/wsp_a/close");
    expect(setup.mails).toHaveLength(4);
  });

  describe("the organization left with no open workspace (ADR 0068)", () => {
    /** Organization notices whose organization `org_a` has a subscription in force when `subscribed`. */
    function withNotices(subscribed = true, admins: string[] = ["olga@org.test"]) {
      const setup = operatorSetup();
      setup.refused.clear();
      const alerts: ControlPlaneAlert[] = [];
      const extra: Partial<OperatorDeps> = {
        organizationNotices: {
          notices: {
            controlStore: {
              organizationAdminAddressesOf: async (id) => (id === "org_a" ? admins : []),
            },
            mailer: setup.deps.mailer,
            appOrigin: "https://app.example.test",
            alerts: { raise: async (alert) => void alerts.push(alert) },
          },
          subscriptions: {
            subscriptionOf: async (id) =>
              subscribed && id === "org_a"
                ? { organizationId: "org_a", customerId: "cus_a", subscriptionId: "sub_a" }
                : null,
          },
          noWorkspaceMail: setup.noWorkspaceMail,
        },
      };
      return {
        setup,
        alerts,
        app: Object.assign(setUp([], setup, null, extra), {
          notices: extra.organizationNotices!.notices,
        }),
      };
    }

    it("mails its admins once that the subscription continues, with the billing page", async () => {
      const { setup, app } = withNotices();
      const first = await post(app, "/operator/workspaces/wsp_a/close");
      expect(await first.json()).toMatchObject({
        organizationMail: { accepted: 1, unknown: 0, rejected: 0 },
      });
      const toOrganization = setup.mails.filter((m) => m.to === "olga@org.test");
      expect(toOrganization).toHaveLength(1);
      expect(toOrganization[0]!.subject).toBe(
        "Your organization has no workspaces left, but its subscription continues",
      );
      expect(toOrganization[0]!.text).toContain(
        "https://app.example.test/organizations/org_a/billing",
      );
      const repeat = await post(app, "/operator/workspaces/wsp_a/close");
      expect(await repeat.json()).toMatchObject({ organizationMail: null });
      expect(setup.mails.filter((m) => m.to === "olga@org.test")).toHaveLength(1);
    });

    it("mails the organization once although a workspace admin's mail failed and a repeat mails them", async () => {
      const { setup, app } = withNotices();
      setup.refused.add("bounces@admins.test");
      await post(app, "/operator/workspaces/wsp_a/close");
      await post(app, "/operator/workspaces/wsp_a/close");
      expect(setup.mails.filter((m) => m.to === "ada@admins.test")).toHaveLength(2);
      expect(setup.mails.filter((m) => m.to === "olga@org.test")).toHaveLength(1);
    });

    it("mails no one about the organization without a subscription in force", async () => {
      const { setup, app } = withNotices(false);
      const response = await post(app, "/operator/workspaces/wsp_a/close");
      expect(await response.json()).toMatchObject({ organizationMail: null });
      expect(setup.mails.map((m) => m.to)).not.toContain("olga@org.test");
    });

    it("closes and alerts the operator when the organization has no admin to mail", async () => {
      const { alerts, app } = withNotices(true, []);
      const response = await post(app, "/operator/workspaces/wsp_a/close");
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ organizationMail: "no_admin" });
      expect(alerts.map((a) => [a.incident.condition, a.incident.organizationId])).toEqual([
        ["billing_mail_no_admin", "org_a"],
      ]);
    });

    it("closes when the organization's mail reached no admin, and mails only it again at a repeat", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const { setup, app } = withNotices();
      setup.refused.add("olga@org.test");
      const first = await post(app, "/operator/workspaces/wsp_a/close");
      expect(first.status).toBe(200);
      expect(await first.json()).toMatchObject({
        organizationMail: { accepted: 0, unknown: 0, rejected: 1 },
      });
      setup.refused.clear();
      await post(app, "/operator/workspaces/wsp_a/close");
      expect(setup.mails.filter((m) => m.to === "olga@org.test")).toHaveLength(2);
      expect(setup.mails.filter((m) => m.to === "ada@admins.test")).toHaveLength(1);
      expect(JSON.stringify(log.mock.calls)).not.toContain("olga@");
    });

    it("closes when the subscription cannot be read, logging no address, and mails at a repeat", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const { setup, app } = withNotices();
      let unreadable = true;
      const subscriptions = {
        subscriptionOf: async () => {
          if (unreadable) throw new Error("no subscription for olga@org.test");
          return { organizationId: "org_a", customerId: "cus_a", subscriptionId: "sub_a" };
        },
      };
      const failing = setUp([], setup, null, {
        organizationNotices: {
          notices: app.notices,
          subscriptions,
          noWorkspaceMail: setup.noWorkspaceMail,
        },
      });
      const first = await post(failing, "/operator/workspaces/wsp_a/close");
      expect(first.status).toBe(200);
      expect(await first.json()).toMatchObject({ organizationMail: "not_sent" });
      unreadable = false;
      await post(failing, "/operator/workspaces/wsp_a/close");
      expect(setup.mails.filter((m) => m.to === "olga@org.test")).toHaveLength(1);
      expect(setup.mails.filter((m) => m.to === "ada@admins.test")).toHaveLength(1);
      expect(JSON.stringify(log.mock.calls)).not.toContain("olga@");
    });
  });

  it("reopens, and refuses with conflict once the purge has started", async () => {
    const app = setUp();
    await post(app, "/operator/workspaces/wsp_a/close");
    expect((await post(app, "/operator/workspaces/wsp_a/reopen")).status).toBe(200);
    expect(app.workspace.closedAt).toBeNull();
    await post(app, "/operator/workspaces/wsp_a/close");
    app.workspace.purgeStarted = true;
    const refused = await post(app, "/operator/workspaces/wsp_a/reopen");
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: "conflict" } });
    expect(app.workspace.closedAt).toBe(CLOSED_AT);
  });

  it("answers not_found for an unknown workspace, and refuses a call without the operator token", async () => {
    const app = setUp();
    for (const action of ["close", "reopen"]) {
      const unknown = await post(app, `/operator/workspaces/wsp_unknown/${action}`);
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).toMatchObject({ error: { code: "not_found" } });
      const path = `/operator/workspaces/wsp_a/${action}`;
      expect((await call(app, ["POST", path, undefined], "Bearer cl_op_wrong")).status).toBe(401);
    }
    expect(app.workspace.closedAt).toBeNull();
  });
});

/** A control plane whose workspace `wsp_a` takes allowances and grants, over a budget that fails on request. */
function budgetSetUp(
  options: {
    budgetFails?: boolean;
    noBudget?: boolean;
    store?: BudgetSourceStore;
    retire?: RetireWorkspaceBudgetObjects | null;
  } = {},
) {
  const store = options.store ?? createMemoryBudgetSourceStore(["wsp_a"]).store;
  const fail = async () => {
    if (options.budgetFails) throw new Error("budget unavailable");
  };
  const deps: BudgetSourceDeps = {
    budgetSources: store,
    budget: options.noBudget
      ? null
      : {
          pushAllowance: async () => {
            await fail();
            return { outcome: "applied" };
          },
          pushCreditGrant: async () => {
            await fail();
            return { applied: true };
          },
          capCreditGrant: async () => {
            await fail();
            return { applied: true, withdrawn: 0 };
          },
          balance: async () => ({ allowance: null, credits: { left: 0 } }),
          purge: async () => {},
        },
    clock: { now: () => 1_000 },
  };
  return setUp([], operatorSetup(), deps, { retireWorkspaceBudgetObjects: options.retire });
}

describe("the send budget's operator endpoints", () => {
  const send = (app: ReturnType<typeof setUp>, method: string, path: string, body?: unknown) =>
    call(app, [method, path, body]);

  it("sets the allowance at a new version and answers what was pushed", async () => {
    const response = await send(
      budgetSetUp(),
      "PUT",
      "/operator/organizations/org_wsp_a/email-allowance",
      {
        allowance: 10_000,
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      organizationId: "org_wsp_a",
      workspaceIds: ["wsp_a"],
      version: 1,
      allowance: 10_000,
      push: "pushed",
    });
  });

  it("reads the allowance with its changes", async () => {
    const app = budgetSetUp();
    await send(app, "PUT", "/operator/organizations/org_wsp_a/email-allowance", { allowance: 10 });
    await send(app, "PUT", "/operator/organizations/org_wsp_a/email-allowance", {
      allowance: null,
    });
    const response = await send(app, "GET", "/operator/organizations/org_wsp_a/email-allowance");
    expect(await response.json()).toEqual({
      organizationId: "org_wsp_a",
      workspaceIds: ["wsp_a"],
      version: 2,
      allowance: null,
      changes: [
        { version: 1, allowance: 10, changedAt: 1_000 },
        { version: 2, allowance: null, changedAt: 1_000 },
      ],
    });
  });

  it("no longer grants credits to a workspace: the route is gone", async () => {
    const response = await send(budgetSetUp(), "POST", "/operator/workspaces/wsp_a/credits", {
      idempotencyKey: "k",
      amount: 1,
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { message: "no such route" } });
  });

  it("grants credits by hand to an organization, once per key, and answers the grant", async () => {
    const app = budgetSetUp();
    const body = { idempotencyKey: "early-access-1", amount: 5000 };
    const first = await send(app, "POST", "/operator/organizations/org_wsp_a/credits", body);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      outcome: "granted",
      creditGrant: {
        id: creditGrantIdOf("org_wsp_a", "operator:early-access-1"),
        organizationId: "org_wsp_a",
        amount: 5000,
        grantedAt: 1_000,
        expiresAt: 1_000 + 180 * 86_400_000,
      },
      push: "pushed",
    });
    const again = await send(app, "POST", "/operator/organizations/org_wsp_a/credits", body);
    expect(await again.json()).toMatchObject({
      outcome: "duplicate",
      creditGrant: { id: creditGrantIdOf("org_wsp_a", "operator:early-access-1") },
    });
    const other = await send(app, "POST", "/operator/organizations/org_wsp_a/credits", {
      ...body,
      amount: 1,
    });
    expect(other.status).toBe(409);
  });

  it("grants to the organization the path names only, which every workspace of it shares", async () => {
    const memory = createMemoryBudgetSourceStore();
    memory.addWorkspace("wsp_a", "org_shared");
    memory.addWorkspace("wsp_b", "org_shared");
    memory.addWorkspace("wsp_other");
    const app = budgetSetUp({ store: memory.store });
    const granted = await send(app, "POST", "/operator/organizations/org_shared/credits", {
      idempotencyKey: "k",
      amount: 5,
    });
    expect(await granted.json()).toMatchObject({ creditGrant: { organizationId: "org_shared" } });
    expect(await memory.store.creditGrantsOf("org_shared", 0)).toHaveLength(1);
    expect(await memory.store.creditGrantsOf("org_wsp_other", 0)).toEqual([]);
  });

  it("answers 503 when the budget did not take the write, which stays recorded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const app = budgetSetUp({ budgetFails: true });
    const put = await send(app, "PUT", "/operator/organizations/org_wsp_a/email-allowance", {
      allowance: 1,
    });
    expect(put.status).toBe(503);
    expect(await put.json()).toMatchObject({ version: 1, push: "failed" });
    const credits = await send(app, "POST", "/operator/organizations/org_wsp_a/credits", {
      idempotencyKey: "k",
      amount: 1,
    });
    expect(credits.status).toBe(503);
    expect(await credits.json()).toMatchObject({ outcome: "granted", push: "failed" });
    for (const body of [{}, { workspaceId: "wsp_a" }]) {
      const resync = await send(app, "POST", "/operator/budget-sources/resync", body);
      expect(resync.status).toBe(503);
    }
  });

  it("answers 503 when a full resync could not read an organization", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { store } = createMemoryBudgetSourceStore(["wsp_a"]);
    const app = budgetSetUp({
      store: {
        ...store,
        creditGrantsOf: async () => {
          throw new Error("control plane unavailable");
        },
      },
    });
    const resync = await send(app, "POST", "/operator/budget-sources/resync", {});
    expect(resync.status).toBe(503);
    expect(await resync.json()).toEqual({ results: [], failedOrganizationIds: ["org_wsp_a"] });
  });

  it("resyncs an organization named directly or by one of its workspaces, and its version", async () => {
    const app = budgetSetUp();
    await send(app, "PUT", "/operator/organizations/org_wsp_a/email-allowance", { allowance: 1 });
    for (const [body, version] of [
      [{ organizationId: "org_wsp_a" }, 1_001],
      [{ workspaceId: "wsp_a" }, 1_002],
    ] as const) {
      const resync = await send(app, "POST", "/operator/budget-sources/resync", body);
      expect(resync.status).toBe(200);
      expect(await resync.json()).toEqual({
        results: [
          {
            organizationId: "org_wsp_a",
            allowanceVersion: version,
            creditGrantIds: [],
            push: "pushed",
          },
        ],
        failedOrganizationIds: [],
      });
    }
  });

  it("answers 200 with no push where no budget is wired yet, and resyncs later", async () => {
    const app = budgetSetUp({ noBudget: true });
    const put = await send(app, "PUT", "/operator/organizations/org_wsp_a/email-allowance", {
      allowance: 1,
    });
    expect(await put.json()).toMatchObject({ push: "no_budget" });
    const resync = await send(app, "POST", "/operator/budget-sources/resync", {
      workspaceId: "wsp_a",
    });
    expect(resync.status).toBe(200);
    expect(await resync.json()).toEqual({
      results: [
        {
          organizationId: "org_wsp_a",
          allowanceVersion: null,
          creditGrantIds: [],
          push: "no_budget",
        },
      ],
      failedOrganizationIds: [],
    });
  });

  it.each([
    ["PUT", "/operator/organizations/org_wsp_a/email-allowance", { allowance: -1 }],
    ["PUT", "/operator/organizations/org_wsp_a/email-allowance", { allowance: 1.5 }],
    ["PUT", "/operator/organizations/org_wsp_a/email-allowance", {}],
    [
      "PUT",
      "/operator/organizations/org_wsp_a/email-allowance",
      { allowance: MAX_BUDGET_UNITS + 1 },
    ],
    [
      "POST",
      "/operator/organizations/org_wsp_a/credits",
      { idempotencyKey: "k", amount: MAX_BUDGET_UNITS + 1 },
    ],
    [
      "POST",
      "/operator/organizations/org_wsp_a/credits",
      { idempotencyKey: "k".repeat(129), amount: 1 },
    ],
    ["POST", "/operator/organizations/org_wsp_a/credits", { idempotencyKey: "k", amount: 0 }],
    ["POST", "/operator/organizations/org_wsp_a/credits", { idempotencyKey: "", amount: 1 }],
    ["POST", "/operator/organizations/org_wsp_a/credits", { idempotencyKey: "a b", amount: 1 }],
    ["POST", "/operator/organizations/org_wsp_a/credits", { amount: 1 }],
    [
      "POST",
      "/operator/budget-sources/resync",
      { organizationId: "org_wsp_a", workspaceId: "wsp_a" },
    ],
  ])("refuses %s %s with %o as a validation error", async (method, path, body) => {
    expect((await send(budgetSetUp(), method, path, body)).status).toBe(400);
  });

  it.each([
    ["GET", "/operator/organizations/org_x/email-allowance", undefined],
    ["GET", "/operator/workspaces/wsp_x/organization", undefined],
    ["PUT", "/operator/organizations/org_x/email-allowance", { allowance: 1 }],
    ["POST", "/operator/organizations/org_x/credits", { idempotencyKey: "k", amount: 1 }],
    ["POST", "/operator/budget-sources/resync", { workspaceId: "wsp_x" }],
    ["POST", "/operator/budget-sources/resync", { organizationId: "org_x" }],
  ])(
    "answers not_found for %s %s of an unknown workspace or organization",
    async (method, path, body) => {
      expect((await send(budgetSetUp(), method, path, body)).status).toBe(404);
    },
  );

  it("answers conflict for a new grant to an organization with no open workspace, and still sets and reads its allowance", async () => {
    const memory = createMemoryBudgetSourceStore(["wsp_a"]);
    memory.closeWorkspace("wsp_a");
    const app = budgetSetUp({ store: memory.store });
    const credits = { idempotencyKey: "k", amount: 1 };
    const refused = await send(app, "POST", "/operator/organizations/org_wsp_a/credits", credits);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      error: {
        code: "conflict",
        message:
          "the organization has no open workspace: each is closed or being purged, or none is left",
      },
    });
    const path = "/operator/organizations/org_wsp_a/email-allowance";
    expect((await send(app, "PUT", path, { allowance: 1 })).status).toBe(200);
    expect((await send(app, "GET", path)).status).toBe(200);
  });

  it("changes the allowance of every workspace of the organization, and names each of them", async () => {
    const memory = createMemoryBudgetSourceStore();
    memory.addOrganization("org_shared");
    memory.addWorkspace("wsp_a", "org_shared");
    memory.addWorkspace("wsp_b", "org_shared");
    memory.addWorkspace("wsp_other");
    const app = budgetSetUp({ store: memory.store });
    const path = "/operator/organizations/org_shared/email-allowance";
    const put = await send(app, "PUT", path, { allowance: 30 });
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual({
      organizationId: "org_shared",
      workspaceIds: ["wsp_a", "wsp_b"],
      version: 1,
      allowance: 30,
      push: "pushed",
    });
    expect(await (await send(app, "GET", path)).json()).toMatchObject({
      organizationId: "org_shared",
      workspaceIds: ["wsp_a", "wsp_b"],
      allowance: 30,
    });
    const other = await send(app, "GET", "/operator/organizations/org_wsp_other/email-allowance");
    expect(await other.json()).toMatchObject({ workspaceIds: ["wsp_other"], allowance: null });
  });

  it("sets an allowance once a workspace's purge has started, as the organization outlives it", async () => {
    const memory = createMemoryBudgetSourceStore(["wsp_a"]);
    memory.closeWorkspace("wsp_a");
    memory.startPurge("wsp_a");
    const app = budgetSetUp({ store: memory.store });
    const put = await send(app, "PUT", "/operator/organizations/org_wsp_a/email-allowance", {
      allowance: 1,
    });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ workspaceIds: ["wsp_a"], version: 1 });
  });

  it("reads a workspace's organization, and changes nothing", async () => {
    const memory = createMemoryBudgetSourceStore();
    memory.addOrganization("org_shared");
    memory.addWorkspace("wsp_b", "org_shared");
    const app = budgetSetUp({ store: memory.store });
    const read = await send(app, "GET", "/operator/workspaces/wsp_b/organization");
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ workspaceId: "wsp_b", organizationId: "org_shared" });
    expect(await memory.store.emailAllowanceOf("org_shared")).toMatchObject({
      current: { version: 0 },
      changes: [],
    });
    expect(await memory.store.dueAllowancePushes(Number.MAX_SAFE_INTEGER, 10)).toEqual([]);
  });

  it.each([
    ["GET", "/operator/workspaces/wsp_a/email-allowance", undefined],
    ["PUT", "/operator/workspaces/wsp_a/email-allowance", { allowance: 1 }],
  ])("no longer routes %s %s, the allowance addressed by workspace", async (method, path, body) => {
    const response = await send(budgetSetUp(), method, path, body);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { message: "no such route" } });
  });

  it("answers not_found for a workspace's ID in place of its organization's", async () => {
    const response = await send(
      budgetSetUp(),
      "PUT",
      "/operator/organizations/wsp_a/email-allowance",
      { allowance: 1 },
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { message: "organization not found" } });
  });

  it.each([
    ["GET", "/operator/organizations/org_wsp_a/email-allowance", undefined],
    ["PUT", "/operator/organizations/org_wsp_a/email-allowance", { allowance: 1 }],
    ["GET", "/operator/workspaces/wsp_a/organization", undefined],
    ["POST", "/operator/organizations/org_wsp_a/credits", { idempotencyKey: "k", amount: 1 }],
    ["POST", "/operator/budget-sources/resync", {}],
    ["POST", "/operator/budget/retire-workspace-objects", {}],
    ["PUT", "/operator/organizations/org_wsp_a/email-allowance", { allowance: "malformed" }],
  ])(
    "answers %s %s with not_found where the installation has no budget",
    async (method, path, body) => {
      const response = await send(setUp(), method, path, body);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({
        error: { message: "this installation has no send budget" },
      });
    },
  );

  describe("retiring the per-workspace budget objects", () => {
    const workspaces = Array.from({ length: 52 }, (_, i) => `wsp_${String(i).padStart(2, "0")}`);
    const retireSetUp = (failing: string[] = []) => {
      const asked: string[][] = [];
      const app = budgetSetUp({
        store: createMemoryBudgetSourceStore(workspaces).store,
        retire: async (ids) => {
          asked.push([...ids]);
          return {
            retired: ids.filter((id) => !failing.includes(id)),
            failed: ids.filter((id) => failing.includes(id)),
          };
        },
      });
      return { app, asked };
    };
    const path = "/operator/budget/retire-workspace-objects";

    it("goes through every workspace a bounded page at a time", async () => {
      const { app, asked } = retireSetUp();
      const first = await send(app, "POST", path, {});
      expect(first.status).toBe(200);
      expect(await first.json()).toEqual({
        retired: workspaces.slice(0, 50),
        failed: [],
        next: "wsp_49",
      });
      const second = await send(app, "POST", path, { after: "wsp_49" });
      expect(await second.json()).toEqual({
        retired: ["wsp_50", "wsp_51"],
        failed: [],
        next: null,
      });
      expect(asked.map((page) => page.length)).toEqual([50, 2]);
    });

    it("answers 503 naming the workspaces whose object was not retired", async () => {
      const { app } = retireSetUp(["wsp_51"]);
      const response = await send(app, "POST", path, { after: "wsp_49" });
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        retired: ["wsp_50"],
        failed: ["wsp_51"],
        next: null,
      });
    });

    it("answers not_found where no per-workspace build ran", async () => {
      const response = await send(budgetSetUp({ retire: null }), "POST", path, {});
      expect(response.status).toBe(404);
    });
  });

  it("needs the operator token", async () => {
    const response = await call(
      budgetSetUp(),
      ["PUT", "/operator/organizations/org_wsp_a/email-allowance", { allowance: 1 }],
      "Bearer cl_op_wrong",
    );
    expect(response.status).toBe(401);
  });
});
