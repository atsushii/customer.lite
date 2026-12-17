// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  ActionError,
  purgedStoreAnswer,
  purgeWorkspace,
  type PurgeStart,
  type WorkspacePurgeDeps,
} from "../src/index";

// The purge's order, refusals, and resumption (ADR 0064), over fakes of each step that fail on
// request. The adapters' own tests show what each step deletes.

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 20);

function setUp(state: { closedAt: number | null; purgeStartedAt?: number | null }) {
  const workspace = {
    exists: true,
    closedAt: state.closedAt,
    purgeStartedAt: state.purgeStartedAt ?? null,
    providerTenant: "tenant-a" as string | null,
    sendingDomains: ["example.test"],
  };
  const tombstoned = new Map<string, number>();
  const failing = new Set<string>();
  const calls: string[] = [];
  let budgetPurged = false;
  let budgetFails = false;
  let alertsFail = false;
  let workspaceAlertsFail = false;
  const deps: WorkspacePurgeDeps = {
    senderSetup: {
      listProjects: async (id) =>
        workspace.exists && id === "wsp_a"
          ? [
              { workspaceId: "wsp_a", projectId: "prj_1" },
              { workspaceId: "wsp_a", projectId: "prj_2" },
            ]
          : [],
    },
    purgeStore: {
      async startPurge(id, at, closedBefore): Promise<PurgeStart> {
        if (!workspace.exists || id !== "wsp_a") return { outcome: "not_found" };
        if (workspace.closedAt === null) return { outcome: "not_closed" };
        if (workspace.purgeStartedAt === null && workspace.closedAt > closedBefore) {
          return { outcome: "in_grace_period", closedAt: workspace.closedAt };
        }
        workspace.purgeStartedAt ??= at;
        calls.push("start");
        return { outcome: "started", purgeStartedAt: workspace.purgeStartedAt };
      },
      providerSetupOf: async () =>
        workspace.exists
          ? { providerTenant: workspace.providerTenant, sendingDomains: workspace.sendingDomains }
          : null,
      async deleteWorkspace() {
        calls.push("control_plane");
        workspace.exists = false;
      },
    },
    projectStores: {
      async purge(scope, purgedAt) {
        if (failing.has(scope.projectId)) throw new Error("store unavailable");
        calls.push(`store ${scope.projectId}`);
        if (!tombstoned.has(scope.projectId)) tombstoned.set(scope.projectId, purgedAt);
      },
    },
    budget: {
      async purge() {
        if (budgetFails) throw new Error("budget unavailable");
        calls.push("budget");
        budgetPurged = true;
      },
    },
    operatorAlerts: {
      async forgetProjects(ids) {
        if (alertsFail) throw new Error("alerts unavailable");
        calls.push(`alerts ${ids.join(",")}`);
      },
      async forgetWorkspace(id) {
        if (workspaceAlertsFail) throw new Error("alerts unavailable");
        calls.push(`alerts ${id}`);
      },
    },
    clock: { now: () => NOW },
    purgeGraceDays: 7,
  };
  return {
    deps,
    workspace,
    tombstoned,
    failing,
    calls,
    budgetPurged: () => budgetPurged,
    failBudget: (fails: boolean) => (budgetFails = fails),
    failAlerts: (fails: boolean) => (alertsFail = fails),
    failWorkspaceAlerts: (fails: boolean) => (workspaceAlertsFail = fails),
  };
}

const clearProvider = (w: { providerTenant: string | null; sendingDomains: string[] }) => {
  w.providerTenant = null;
  w.sendingDomains = [];
};

async function refusal(promise: Promise<unknown>): Promise<ActionError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ActionError);
  return error as ActionError;
}

describe("purgeWorkspace", () => {
  it("refuses an open workspace, starting nothing", async () => {
    const open = setUp({ closedAt: null });
    expect((await refusal(purgeWorkspace(open.deps, "wsp_a"))).code).toBe("conflict");
    expect(open.workspace.purgeStartedAt).toBeNull();
    expect(open.calls).toEqual([]);
  });

  it("refuses a workspace inside its grace period, naming its end, and starts nothing", async () => {
    const recent = setUp({ closedAt: NOW - 7 * DAY_MS + 1 });
    const error = await refusal(purgeWorkspace(recent.deps, "wsp_a"));
    expect(error.code).toBe("conflict");
    expect(error.message).toContain(new Date(NOW + 1).toISOString());
    expect(recent.workspace.purgeStartedAt).toBeNull();
    expect(recent.calls).toEqual([]);
  });

  it("answers not_found for an unknown workspace", async () => {
    const t = setUp({ closedAt: NOW - 7 * DAY_MS });
    expect((await refusal(purgeWorkspace(t.deps, "wsp_unknown"))).code).toBe("not_found");
  });

  it("answers not_found for a workspace whose purge completed", async () => {
    const t = setUp({ closedAt: NOW - 7 * DAY_MS });
    clearProvider(t.workspace);
    expect((await purgeWorkspace(t.deps, "wsp_a")).purged).toBe(true);
    expect((await refusal(purgeWorkspace(t.deps, "wsp_a"))).code).toBe("not_found");
  });

  it("answers not_found when another run completed the purge after its stores step", async () => {
    const t = setUp({ closedAt: NOW - 7 * DAY_MS });
    t.deps.purgeStore.providerSetupOf = async () => null;
    expect((await refusal(purgeWorkspace(t.deps, "wsp_a"))).code).toBe("not_found");
    expect(t.calls).not.toContain("control_plane");
  });

  it("purges the stores and the budget first, and the control plane last", async () => {
    const t = setUp({ closedAt: NOW - 7 * DAY_MS });
    clearProvider(t.workspace);
    const result = await purgeWorkspace(t.deps, "wsp_a");
    expect(result).toEqual({
      workspaceId: "wsp_a",
      purgeStartedAt: NOW,
      purged: true,
      stoppedAt: null,
      projectIds: ["prj_1", "prj_2"],
      failedProjectIds: [],
      budgetRemains: false,
      remainingProviderTenant: null,
      remainingSendingDomains: [],
    });
    expect(t.calls).toEqual([
      "start",
      "store prj_1",
      "store prj_2",
      "budget",
      "alerts prj_1,prj_2",
      "alerts wsp_a",
      "control_plane",
    ]);
  });

  it("stops after the stores while one fails, and a rerun completes it", async () => {
    const t = setUp({ closedAt: NOW - 30 * DAY_MS });
    clearProvider(t.workspace);
    t.failing.add("prj_2");
    const stopped = await purgeWorkspace(t.deps, "wsp_a");
    expect(stopped).toMatchObject({
      purged: false,
      stoppedAt: "project_stores",
      failedProjectIds: ["prj_2"],
    });
    expect(t.workspace.exists).toBe(true);
    expect([...t.tombstoned.keys()]).toEqual(["prj_1"]);

    t.failing.clear();
    expect(await purgeWorkspace(t.deps, "wsp_a")).toMatchObject({ purged: true });
    expect([...t.tombstoned.keys()].sort()).toEqual(["prj_1", "prj_2"]);
  });

  it("stops after the stores while the budget fails", async () => {
    const t = setUp({ closedAt: NOW - 30 * DAY_MS });
    clearProvider(t.workspace);
    t.failBudget(true);
    expect(await purgeWorkspace(t.deps, "wsp_a")).toMatchObject({
      purged: false,
      stoppedAt: "project_stores",
      failedProjectIds: [],
      budgetRemains: true,
    });
    expect(t.workspace.exists).toBe(true);
    t.failBudget(false);
    expect(await purgeWorkspace(t.deps, "wsp_a")).toMatchObject({ purged: true });
    expect(t.budgetPurged()).toBe(true);
  });

  it("refuses the control-plane step while a sending domain or the provider tenant remains", async () => {
    const t = setUp({ closedAt: NOW - 30 * DAY_MS });
    expect(await purgeWorkspace(t.deps, "wsp_a")).toMatchObject({
      purged: false,
      stoppedAt: "provider_setup",
      remainingProviderTenant: "tenant-a",
      remainingSendingDomains: ["example.test"],
    });
    t.workspace.providerTenant = null;
    expect(await purgeWorkspace(t.deps, "wsp_a")).toMatchObject({
      purged: false,
      remainingProviderTenant: null,
      remainingSendingDomains: ["example.test"],
    });
    expect(t.workspace.exists).toBe(true);
    t.workspace.sendingDomains = [];
    expect(await purgeWorkspace(t.deps, "wsp_a")).toMatchObject({ purged: true });
  });

  it("keeps its first start time and ignores the grace period once started, so a rerun continues", async () => {
    // A purge started earlier; the clock or the grace setting changed since.
    const t = setUp({ closedAt: NOW - DAY_MS, purgeStartedAt: NOW - 1_000 });
    clearProvider(t.workspace);
    expect(await purgeWorkspace(t.deps, "wsp_a")).toMatchObject({
      purgeStartedAt: NOW - 1_000,
      purged: true,
    });
    // The stores' tombstones carry the purge's start, whichever run wrote them.
    expect(Object.fromEntries(t.tombstoned)).toEqual({ prj_1: NOW - 1_000, prj_2: NOW - 1_000 });
  });

  it("stops before the control plane while the cloud's records of the projects remain", async () => {
    const t = setUp({ closedAt: NOW - 30 * DAY_MS });
    clearProvider(t.workspace);
    t.failAlerts(true);
    expect(await purgeWorkspace(t.deps, "wsp_a")).toMatchObject({
      purged: false,
      stoppedAt: "control_plane",
    });
    expect(t.workspace.exists).toBe(true);
    t.failAlerts(false);
    expect(await purgeWorkspace(t.deps, "wsp_a")).toMatchObject({ purged: true });
  });

  it("stops before the control plane while the cloud's records of the workspace remain (ADR 0039)", async () => {
    const t = setUp({ closedAt: NOW - 30 * DAY_MS });
    clearProvider(t.workspace);
    t.failWorkspaceAlerts(true);
    expect(await purgeWorkspace(t.deps, "wsp_a")).toMatchObject({
      purged: false,
      stoppedAt: "control_plane",
    });
    expect(t.workspace.exists).toBe(true);
    t.failWorkspaceAlerts(false);
    expect(await purgeWorkspace(t.deps, "wsp_a")).toMatchObject({ purged: true });
  });

  it("purges without a budget where the installation binds none", async () => {
    const t = setUp({ closedAt: NOW - 30 * DAY_MS });
    clearProvider(t.workspace);
    expect(await purgeWorkspace({ ...t.deps, budget: null }, "wsp_a")).toMatchObject({
      purged: true,
    });
    expect(t.budgetPurged()).toBe(false);
  });
});

describe("purgedStoreAnswer", () => {
  it("applies a sender replica and refuses every other command", () => {
    expect(purgedStoreAnswer("replaceSenderReplica")).toEqual({ output: { applied: true } });
    for (const command of ["claimSend", "applyProviderEvents", "listDueWork", "upsertCustomer"]) {
      expect(purgedStoreAnswer(command), command).toBeNull();
    }
  });
});
