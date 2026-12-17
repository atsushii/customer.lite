// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import {
  ActionError,
  deleteSendingDomain,
  putSendingDomain,
  replicateSenderSetup,
  resyncSenderReplicas,
  setProviderTenant,
  type ProjectCommands,
  type ProjectExecutor,
  type ProjectRef,
  type ProvisionedDomain,
  type ProviderRegions,
  type ProvisioningStore,
  type SenderSetupStore,
  type SendingDomainStatus,
} from "../src/index";
import { ManualClock } from "../src/testing";

// Replication of a workspace's sender setup (ADR 0035), against an in-memory
// control plane and an executor that records each write.

interface Workspace {
  version: number;
  tenant: string | null;
  region: string | null;
  domains: Map<string, SendingDomainStatus>;
}

function controlPlane(projects: ProjectRef[]) {
  const workspaces = new Map<string, Workspace>();
  for (const { workspaceId } of projects) {
    workspaces.set(workspaceId, { version: 0, tenant: null, region: null, domains: new Map() });
  }
  /** A versioned write, which records the default Region for a workspace without one, as D1 does. */
  const write = (
    workspaceId: string,
    defaultRegion: string | null,
    change: (w: Workspace) => void,
  ) => {
    const workspace = workspaces.get(workspaceId);
    if (workspace === undefined) return false;
    workspace.region ??= defaultRegion;
    change(workspace);
    workspace.version += 1;
    return true;
  };
  const store: SenderSetupStore = {
    replicaOf: async (id) => {
      const w = workspaces.get(id);
      if (w === undefined) return null;
      return {
        version: w.version,
        providerTenant: w.tenant,
        providerRegion: w.region,
        verifiedDomains: [...w.domains].filter(([, s]) => s === "verified").map(([d]) => d),
        workspaceState: "open",
      };
    },
    listProjects: async (id) => projects.filter((p) => p.workspaceId === id),
    listWorkspaceIds: async () => [...workspaces.keys()],
    putOperatorSendingDomain: async (id, domain, { status }, defaultRegion) =>
      write(id, defaultRegion, (w) => w.domains.set(domain, status)) ? "written" : "not_found",
    deleteOperatorSendingDomain: async (id, domain, defaultRegion) =>
      write(id, defaultRegion, (w) => w.domains.delete(domain)),
    setProviderTenant: async (id, tenant, requested, regions) => {
      const w = workspaces.get(id);
      if (w === undefined) return "not_found";
      const region = requested ?? w.region ?? regions?.defaultRegion ?? null;
      if (regions !== null && !regions.allowedRegions.includes(region!)) {
        return "region_not_allowed";
      }
      write(id, null, (x) => {
        x.tenant = tenant;
        x.region = region;
      });
      return "written";
    },
    assignProviderRegion: async (id, region) => {
      if (workspaces.get(id)?.region === null) write(id, region, () => {});
    },
    closeWorkspace: async () => {
      throw new Error("not used by these tests");
    },
    claimClosureMail: async () => false,
    releaseClosureMail: async () => {},
    reopenWorkspace: async () => {
      throw new Error("not used by these tests");
    },
  };
  return store;
}

function recordingExecutor(failFor: string[] = []) {
  const writes: Array<{ projectId: string; workspaceId: string; input: unknown }> = [];
  const executor = {
    execute: async (scope, command, input) => {
      expect(command).toBe("replaceSenderReplica");
      if (failFor.includes(scope.projectId)) throw new Error("store unavailable");
      writes.push({ projectId: scope.projectId, workspaceId: scope.workspaceId, input });
      return { applied: true };
    },
  } as ProjectExecutor<ProjectCommands>;
  return { executor, writes };
}

const projects: ProjectRef[] = [
  { workspaceId: "wsp_a", projectId: "prj_1" },
  { workspaceId: "wsp_a", projectId: "prj_2" },
  { workspaceId: "wsp_b", projectId: "prj_3" },
];

/** A control plane with no runtime rows, where no runner provisions (ADR 0039, `manual`). */
const noRuntimeRows = {
  store: { runtimeDomainOf: async () => null } as unknown as ProvisioningStore,
  wakeOf: () => null,
};

/** The IDs and the time an operator write of a domain takes, in an installation without runtime rows. */
const writeDeps = {
  ids: { next: (prefix: string) => `${prefix}_new`, secret: () => "s" },
  clock: new ManualClock(5_000),
  provisioning: noRuntimeRows,
};

/** The installation's Regions in these tests: placeholders, not an operator's. */
const regions: ProviderRegions = {
  defaultRegion: "eu-west-1",
  allowedRegions: ["eu-west-1", "ap-southeast-2"],
};

describe("sender replication", () => {
  it("writes the normalized domain, at the write's version, to each project of the workspace only", async () => {
    const senderSetup = controlPlane(projects);
    const { executor, writes } = recordingExecutor();
    const result = await putSendingDomain(
      { senderSetup, executor, providerRegions: null, ...writeDeps },
      { workspaceId: "wsp_a", domain: "Mail.Example.TEST.", status: "verified" },
    );
    expect(result).toEqual({
      workspaceId: "wsp_a",
      version: 1,
      projectIds: ["prj_1", "prj_2"],
      failedProjectIds: [],
    });
    const replica = {
      version: 1,
      providerTenant: null,
      providerRegion: null,
      verifiedDomains: ["mail.example.test"],
      workspaceState: "open",
    };
    expect(writes).toEqual([
      { projectId: "prj_1", workspaceId: "wsp_a", input: replica },
      { projectId: "prj_2", workspaceId: "wsp_a", input: replica },
    ]);
  });

  it("carries the provider tenant with the domains, at a newer version", async () => {
    const senderSetup = controlPlane(projects);
    const { executor, writes } = recordingExecutor();
    const deps = { senderSetup, executor, providerRegions: null, ...writeDeps };
    await putSendingDomain(deps, { workspaceId: "wsp_b", domain: "b.test", status: "verified" });
    await setProviderTenant(deps, { workspaceId: "wsp_b", providerTenant: "tenant-b" });
    expect(writes.at(-1)).toEqual({
      projectId: "prj_3",
      workspaceId: "wsp_b",
      input: {
        version: 2,
        providerTenant: "tenant-b",
        providerRegion: null,
        verifiedDomains: ["b.test"],
        workspaceState: "open",
      },
    });
  });

  it("refuses to add a domain or set a tenant once the workspace's purge has started", async () => {
    const senderSetup: SenderSetupStore = {
      ...controlPlane(projects),
      putOperatorSendingDomain: async () => "purge_started",
      setProviderTenant: async () => "purge_started",
    };
    const { executor, writes } = recordingExecutor();
    const deps = { senderSetup, executor, providerRegions: null, ...writeDeps };
    await expect(
      putSendingDomain(deps, { workspaceId: "wsp_a", domain: "b.test", status: "verified" }),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      setProviderTenant(deps, { workspaceId: "wsp_a", providerTenant: "tenant-a" }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(writes).toEqual([]);
  });

  // ADR 0039: the operator's `pending` is the lifecycle's `pending_dns`; each row gets an `sdm_` ID.
  it("records the operator's pending as pending_dns, with a new sending-domain ID and the time", async () => {
    const calls: unknown[] = [];
    const senderSetup: SenderSetupStore = {
      ...controlPlane(projects),
      putOperatorSendingDomain: async (...args) => {
        calls.push(args);
        return "written";
      },
    };
    const { executor } = recordingExecutor();
    const deps = { senderSetup, executor, providerRegions: regions, ...writeDeps };
    await putSendingDomain(deps, { workspaceId: "wsp_a", domain: "B.test", status: "pending" });
    await putSendingDomain(deps, { workspaceId: "wsp_a", domain: "b.test", status: "verified" });
    expect(calls).toEqual([
      [
        "wsp_a",
        "b.test",
        { id: "sdm_new", status: "pending_dns", at: 5_000, parents: ["test"] },
        "eu-west-1",
      ],
      [
        "wsp_a",
        "b.test",
        { id: "sdm_new", status: "verified", at: 5_000, parents: ["test"] },
        "eu-west-1",
      ],
    ]);
  });

  it("refuses a malformed domain and an unknown workspace before writing anything", async () => {
    const senderSetup = controlPlane(projects);
    const { executor, writes } = recordingExecutor();
    const deps = { senderSetup, executor, providerRegions: null, ...writeDeps };
    await expect(
      putSendingDomain(deps, { workspaceId: "wsp_a", domain: "a@b.test", status: "verified" }),
    ).rejects.toMatchObject({ code: "validation_error" });
    await expect(
      putSendingDomain(deps, { workspaceId: "wsp_x", domain: "b.test", status: "verified" }),
    ).rejects.toBeInstanceOf(ActionError);
    await expect(replicateSenderSetup(deps, "wsp_x")).rejects.toMatchObject({ code: "not_found" });
    expect(writes).toEqual([]);
    expect(await senderSetup.replicaOf("wsp_a")).toMatchObject({ version: 0 });
  });

  it("keeps going past a project store that fails, and reports it", async () => {
    const senderSetup = controlPlane(projects);
    const { executor, writes } = recordingExecutor(["prj_1"]);
    const { results, failedWorkspaceIds } = await resyncSenderReplicas({
      senderSetup,
      executor,
      providerRegions: null,
    });
    expect(failedWorkspaceIds).toEqual([]);
    expect(results).toEqual([
      {
        workspaceId: "wsp_a",
        version: 0,
        projectIds: ["prj_1", "prj_2"],
        failedProjectIds: ["prj_1"],
      },
      { workspaceId: "wsp_b", version: 0, projectIds: ["prj_3"], failedProjectIds: [] },
    ]);
    expect(writes.map((w) => w.projectId)).toEqual(["prj_2", "prj_3"]);
  });

  it("keeps going past a workspace whose setup cannot be read, and reports it", async () => {
    const senderSetup = controlPlane(projects);
    const replicaOf = senderSetup.replicaOf;
    senderSetup.replicaOf = async (id) => {
      if (id === "wsp_a") throw new Error("control plane unavailable");
      return replicaOf(id);
    };
    const { executor, writes } = recordingExecutor();
    const resync = await resyncSenderReplicas({
      senderSetup,
      executor,
      providerRegions: null,
    });
    expect(resync.failedWorkspaceIds).toEqual(["wsp_a"]);
    expect(resync.results.map((r) => r.workspaceId)).toEqual(["wsp_b"]);
    expect(writes.map((w) => w.projectId)).toEqual(["prj_3"]);
  });
});

// ADR 0037: the operator records the tenant's Region from the installation's
// allowlist, and every write records the default Region for a workspace without one.
describe("provider Regions", () => {
  const setUp = (providerRegions: ProviderRegions | null = regions) => {
    const senderSetup = controlPlane(projects);
    const { executor, writes } = recordingExecutor();
    return { senderSetup, writes, deps: { senderSetup, executor, providerRegions, ...writeDeps } };
  };
  const laterDefault = (deps: ReturnType<typeof setUp>["deps"]) => ({
    ...deps,
    providerRegions: { ...regions, defaultRegion: "ap-southeast-2" },
  });

  it("records the requested Region with the tenant, and replicates it", async () => {
    const { deps, writes, senderSetup } = setUp();
    await setProviderTenant(deps, {
      workspaceId: "wsp_b",
      providerTenant: "tenant-b",
      providerRegion: "ap-southeast-2",
    });
    expect(await senderSetup.replicaOf("wsp_b")).toMatchObject({
      providerTenant: "tenant-b",
      providerRegion: "ap-southeast-2",
    });
    expect(writes.at(-1)!.input).toMatchObject({
      providerTenant: "tenant-b",
      providerRegion: "ap-southeast-2",
    });
  });

  it("records the default Region when none is requested, and keeps a recorded one", async () => {
    const { deps, senderSetup } = setUp();
    await setProviderTenant(deps, { workspaceId: "wsp_b", providerTenant: "tenant-b" });
    expect(await senderSetup.replicaOf("wsp_b")).toMatchObject({ providerRegion: "eu-west-1" });
    await setProviderTenant(deps, {
      workspaceId: "wsp_b",
      providerTenant: "tenant-b",
      providerRegion: "ap-southeast-2",
    });
    await setProviderTenant(laterDefault(deps), {
      workspaceId: "wsp_b",
      providerTenant: "tenant-b2",
    });
    expect(await senderSetup.replicaOf("wsp_b")).toMatchObject({
      providerTenant: "tenant-b2",
      providerRegion: "ap-southeast-2",
    });
    await expect(
      setProviderTenant(deps, { workspaceId: "wsp_x", providerTenant: "t" }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses a Region outside the allowlist, naming the field, before writing anything", async () => {
    const { deps, writes, senderSetup } = setUp();
    for (const providerRegion of ["us-west-2", "EU-WEST-1", ""]) {
      const refused = setProviderTenant(deps, {
        workspaceId: "wsp_b",
        providerTenant: "tenant-b",
        providerRegion,
      });
      await expect(refused).rejects.toMatchObject({
        code: "validation_error",
        issues: [{ path: "providerRegion", message: "is not an allowed Region" }],
      });
    }
    expect(writes).toEqual([]);
    expect(await senderSetup.replicaOf("wsp_b")).toMatchObject({
      version: 0,
      providerRegion: null,
    });
  });

  it("refuses a tenant write without a Region when the recorded one has left the allowlist", async () => {
    const { deps, senderSetup } = setUp();
    await setProviderTenant(deps, {
      workspaceId: "wsp_b",
      providerTenant: "tenant-b",
      providerRegion: "ap-southeast-2",
    });
    const narrowed = {
      ...deps,
      providerRegions: { defaultRegion: "eu-west-1", allowedRegions: ["eu-west-1"] },
    };
    await expect(
      setProviderTenant(narrowed, { workspaceId: "wsp_b", providerTenant: "tenant-b2" }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(await senderSetup.replicaOf("wsp_b")).toMatchObject({
      version: 1,
      providerTenant: "tenant-b",
    });
  });

  it("refuses any Region where the installation configures none, and records none", async () => {
    const { deps, senderSetup } = setUp(null);
    await expect(
      setProviderTenant(deps, {
        workspaceId: "wsp_b",
        providerTenant: "t",
        providerRegion: "eu-west-1",
      }),
    ).rejects.toMatchObject({ code: "validation_error" });
    await setProviderTenant(deps, { workspaceId: "wsp_b", providerTenant: "t" });
    await putSendingDomain(deps, { workspaceId: "wsp_b", domain: "b.test", status: "verified" });
    await resyncSenderReplicas(deps);
    expect(await senderSetup.replicaOf("wsp_b")).toMatchObject({
      version: 2,
      providerRegion: null,
    });
  });

  it("records the default Region with a domain-only workspace's first write, so a later default does not move it", async () => {
    const { deps, writes, senderSetup } = setUp();
    await putSendingDomain(deps, { workspaceId: "wsp_b", domain: "b.test", status: "verified" });
    expect(await senderSetup.replicaOf("wsp_b")).toMatchObject({ providerRegion: "eu-west-1" });
    expect(writes.at(-1)!.input).toMatchObject({ version: 1, providerRegion: "eu-west-1" });

    const moved = laterDefault(deps);
    await putSendingDomain(moved, { workspaceId: "wsp_b", domain: "c.test", status: "verified" });
    await deleteSendingDomain(moved, { workspaceId: "wsp_b", domain: "c.test" });
    await resyncSenderReplicas(moved);
    expect(await senderSetup.replicaOf("wsp_b")).toMatchObject({ providerRegion: "eu-west-1" });
    expect(writes.at(-1)!.input).toMatchObject({ providerRegion: "eu-west-1" });
  });

  it("records the default Region for a workspace without one before replicating it, at a new version", async () => {
    const { deps, writes, senderSetup } = setUp();
    // One workspace, as a resync of one workspace does: no replica carries a Region the control plane lacks.
    const result = await replicateSenderSetup(deps, "wsp_b");
    expect(result.version).toBe(1);
    expect(await senderSetup.replicaOf("wsp_b")).toMatchObject({
      version: 1,
      providerRegion: "eu-west-1",
    });
    expect(writes).toEqual([
      {
        projectId: "prj_3",
        workspaceId: "wsp_b",
        input: {
          version: 1,
          providerTenant: null,
          providerRegion: "eu-west-1",
          verifiedDomains: [],
          workspaceState: "open",
        },
      },
    ]);
    // Replicating again changes no version and no Region, whatever the default is now.
    await replicateSenderSetup(laterDefault(deps), "wsp_b");
    expect(writes.at(-1)!.input).toMatchObject({ version: 1, providerRegion: "eu-west-1" });
  });
});

// ADR 0039: the operator endpoints beside the runner. A PUT the claim check or a runtime row
// refuses writes nothing; a DELETE of a runtime row starts its removal and wakes the runner.
describe("operator writes of a domain the runner manages", () => {
  /** A runtime row of `b.test` in `wsp_a`, and what its removal and wakes did. */
  function runtimeRow(wake: "works" | "fails" | null) {
    const started: unknown[] = [];
    const woken: string[] = [];
    const row = { id: "sdm_runtime", domain: "b.test" } as ProvisionedDomain;
    const store = {
      runtimeDomainOf: async (workspaceId: string, domain: string) =>
        workspaceId === "wsp_a" && domain === "b.test" ? row : null,
      startRemoval: async (...args: unknown[]) => {
        started.push(args);
        return "removing";
      },
    } as unknown as ProvisioningStore;
    const provisioning = {
      store,
      wakeOf: () =>
        wake === null
          ? null
          : async (region: string) => {
              woken.push(region);
              if (wake === "fails") throw new Error("the runner is unreachable");
            },
    };
    return { provisioning, started, woken };
  }

  it("refuses a PUT the store answers conflict, and replicates nothing", async () => {
    const senderSetup: SenderSetupStore = {
      ...controlPlane(projects),
      putOperatorSendingDomain: async () => "conflict",
    };
    const { executor, writes } = recordingExecutor();
    const deps = { senderSetup, executor, providerRegions: null, ...writeDeps };
    await expect(
      putSendingDomain(deps, { workspaceId: "wsp_a", domain: "a.b.test", status: "verified" }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(writes).toEqual([]);
  });

  it("starts a runtime row's removal, and wakes the runner of the workspace's Region", async () => {
    const senderSetup = controlPlane(projects);
    await setProviderTenant(
      { senderSetup, executor: recordingExecutor().executor, providerRegions: regions },
      { workspaceId: "wsp_a", providerTenant: "t", providerRegion: "ap-southeast-2" },
    );
    const { executor, writes } = recordingExecutor();
    const { provisioning, started, woken } = runtimeRow("works");
    const deps = { senderSetup, executor, providerRegions: regions, ...writeDeps, provisioning };
    expect(await deleteSendingDomain(deps, { workspaceId: "wsp_a", domain: "B.test" })).toEqual({
      workspaceId: "wsp_a",
      domainId: "sdm_runtime",
      removal: "removing",
    });
    expect(started).toEqual([
      [
        "wsp_a",
        "sdm_runtime",
        { jobId: "pjb_new", replicateJobId: "pjb_new", at: 5_000, replicaWaitUntil: 3_605_000 },
      ],
    ]);
    expect(woken).toEqual(["ap-southeast-2"]);
    // The runner replicates the removal of a verified domain; the request writes no replica.
    expect(writes).toEqual([]);
  });

  it("answers the removal it started when the wake fails: the cron backstop wakes the runner", async () => {
    const { executor } = recordingExecutor();
    const { provisioning, started, woken } = runtimeRow("fails");
    const deps = {
      senderSetup: controlPlane(projects),
      executor,
      providerRegions: regions,
      ...writeDeps,
      provisioning,
    };
    expect(await deleteSendingDomain(deps, { workspaceId: "wsp_a", domain: "b.test" })).toEqual({
      workspaceId: "wsp_a",
      domainId: "sdm_runtime",
      removal: "removing",
    });
    expect(started).toHaveLength(1);
    // A workspace with no Region yet wakes the default Region's runner.
    expect(woken).toEqual(["eu-west-1"]);
  });

  it("answers the removal it started where no Region is known to wake, logging only the workspace", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { executor } = recordingExecutor();
    const { provisioning, started, woken } = runtimeRow("works");
    const deps = {
      senderSetup: controlPlane(projects),
      executor,
      providerRegions: null,
      ...writeDeps,
      provisioning,
    };
    expect(await deleteSendingDomain(deps, { workspaceId: "wsp_a", domain: "b.test" })).toEqual({
      workspaceId: "wsp_a",
      domainId: "sdm_runtime",
      removal: "removing",
    });
    expect(started).toHaveLength(1);
    expect(woken).toEqual([]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0])).toContain("wsp_a");
    expect(String(log.mock.calls[0])).not.toContain("b.test");
    log.mockRestore();
  });

  it("refuses a runtime row's DELETE with conflict where no runner provisions, and changes nothing", async () => {
    const senderSetup = controlPlane(projects);
    const { executor, writes } = recordingExecutor();
    const { provisioning, started } = runtimeRow(null);
    const deps = { senderSetup, executor, providerRegions: null, ...writeDeps, provisioning };
    await expect(
      deleteSendingDomain(deps, { workspaceId: "wsp_a", domain: "b.test" }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(started).toEqual([]);
    expect(writes).toEqual([]);
    expect(await senderSetup.replicaOf("wsp_a")).toMatchObject({ version: 0 });
  });

  it("deletes an operator row as before, beside a runtime row of another domain", async () => {
    const senderSetup = controlPlane(projects);
    const { executor } = recordingExecutor();
    const { provisioning, started, woken } = runtimeRow("works");
    const deps = { senderSetup, executor, providerRegions: null, ...writeDeps, provisioning };
    await putSendingDomain(deps, { workspaceId: "wsp_a", domain: "c.test", status: "verified" });
    expect(
      await deleteSendingDomain(deps, { workspaceId: "wsp_a", domain: "c.test" }),
    ).toMatchObject({ workspaceId: "wsp_a", version: 2 });
    expect(started).toEqual([]);
    expect(woken).toEqual([]);
  });
});
