// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  apiActions,
  invokeApiAction,
  type ActionDeps,
  type ApiCaller,
  type ApiScope,
  type ChangeRecord,
  type PagePosition,
  type PageRead,
  type WorkspaceChangeRecord,
  type WorkspaceRole,
  unrestrictedApiAccess,
} from "../src/index";
import { encodeCursor, scopeForTest } from "../src/testing";

// changes.list merges the project store's changes with the control plane's workspace changes
// (ADR 0057): newest first by time and then ID, each listed once across pages, reading at most
// `limit + 1` rows of each store; a failed read of either fails the call. Workspace changes are
// an admin's: an admin's session, or a grant whose scopes ∩ current role include `admin`.

const action = apiActions.find((a) => a.name === "changes.list")!;
const scope = scopeForTest("wsp_a", "prj_a");

const by = { kind: "user" as const, id: "usr_ann" };
const projectChange = (id: string, createdAt: number): ChangeRecord => ({
  id,
  createdAt,
  by,
  kind: "version_saved",
  workflowId: "welcome",
  version: 1,
});
const workspaceChange = (id: string, createdAt: number): WorkspaceChangeRecord => ({
  id,
  createdAt,
  by,
  kind: "member_removed",
  userId: "usr_bob",
});

/**
 * Rows newest first, after `after`, reading at most `limit`, as each store reads them: a row whose
 * ID is in `unreadable` (a newer build's) is read but left out, and the read says where it stopped.
 */
function page<T extends { id: string; createdAt: number }>(
  rows: T[],
  { limit, after }: { limit: number; after: PagePosition | null },
  unreadable: readonly string[] = [],
): PageRead<T> {
  const read = [...rows]
    .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .filter(
      (r) =>
        after === null || r.createdAt < after.at || (r.createdAt === after.at && r.id < after.id),
    )
    .slice(0, limit);
  const last = read.length === limit ? read[read.length - 1]! : null;
  return {
    rows: read.filter((r) => !unreadable.includes(r.id)),
    stoppedAt: last === null ? null : { at: last.createdAt, id: last.id },
  };
}

interface Stores {
  project?: ChangeRecord[];
  workspace?: WorkspaceChangeRecord[];
  /** The role of usr_ann in wsp_a. */
  role?: WorkspaceRole;
  failProject?: boolean;
  failWorkspace?: boolean;
  /** IDs of rows either store reads but cannot list. */
  unreadable?: string[];
}

function depsOf(stores: Stores = {}) {
  const limits = { project: [] as number[], workspace: [] as number[] };
  const deps = {
    apiAccess: unrestrictedApiAccess,
    clock: { now: () => 0 },
    controlStore: {
      findMembershipRole: async (workspaceId: string, userId: string) =>
        workspaceId === "wsp_a" && userId === "usr_ann" ? (stores.role ?? "admin") : null,
      findProjectRole: async (projectId: string, userId: string) =>
        projectId === "prj_a" && userId === "usr_ann"
          ? { project: { workspaceId: "wsp_a", projectId }, role: stores.role ?? "admin" }
          : null,
    },
    executor: {
      execute: async (
        executed: unknown,
        name: string,
        input: { limit: number; after: PagePosition | null },
      ) => {
        expect(name).toBe("listChanges");
        expect(executed).toEqual(scope);
        limits.project.push(input.limit);
        if (stores.failProject) throw new Error("project store unavailable");
        return page(stores.project ?? [], input, stores.unreadable);
      },
    },
    workspaceChanges: {
      list: async (listed: unknown, input: { limit: number; after: PagePosition | null }) => {
        expect(listed).toEqual(scope);
        limits.workspace.push(input.limit);
        if (stores.failWorkspace) throw new Error("control plane unavailable");
        return page(stores.workspace ?? [], input, stores.unreadable);
      },
    },
  } as unknown as ActionDeps;
  return { deps, limits };
}

const adminSession: ApiCaller = {
  principal: "user",
  credential: "session",
  userId: "usr_ann",
  signInMethod: "email_code",
  selectedWorkspaceId: undefined,
  selectedProjectId: "prj_a",
};
const grantWith = (apiScopes: ApiScope[]): ApiCaller => ({
  principal: "user",
  credential: "oauth_grant",
  userId: "usr_ann",
  grantId: "grt_1",
  scope,
  apiScopes,
  selectedWorkspaceId: undefined,
  selectedProjectId: undefined,
});
const projectKey: ApiCaller = {
  principal: "project_key",
  credential: "api_key",
  keyId: "key_1",
  scope,
  apiScopes: ["read", "write", "send", "admin"],
};

interface Listed {
  changes: Array<{ id: string; kind: string }>;
  nextCursor: string | null;
  workspaceChanges: "included" | "admin_only";
}

const list = async (caller: ApiCaller, deps: ActionDeps, input: Record<string, unknown> = {}) =>
  (await invokeApiAction(action, caller, deps, input)) as Listed;

/** Every change, page by page, following each page's cursor. */
async function walk(caller: ApiCaller, deps: ActionDeps, limit: number) {
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const listed: Listed = await list(caller, deps, { limit, ...(cursor ? { cursor } : {}) });
    ids.push(...listed.changes.map((c) => c.id));
    cursor = listed.nextCursor;
  } while (cursor !== null);
  return ids;
}

/** Every caller ADR 0057 says reads `admin_only`, with the role of its user. */
const adminOnly: Array<[string, ApiCaller, WorkspaceRole]> = [
  ["an admin's grant without admin", grantWith(["read", "write", "send"]), "admin"],
  ["a grant with admin whose user is now a member", grantWith(["read", "admin"]), "member"],
  ["a member's session", adminSession, "member"],
  ["a member's grant", grantWith(["read"]), "member"],
  ["a project key", projectKey, "admin"],
];

describe("changes.list", () => {
  it("merges both stores newest first, and says the workspace changes were included", async () => {
    const { deps } = depsOf({
      project: [projectChange("chg_p1", 10), projectChange("chg_p2", 30)],
      workspace: [workspaceChange("chg_w1", 20), workspaceChange("chg_w2", 40)],
    });
    const listed = await list(adminSession, deps);
    expect(listed.changes.map((c) => c.id)).toEqual(["chg_w2", "chg_p2", "chg_w1", "chg_p1"]);
    expect(listed.changes[0]).toEqual({ ...workspaceChange("chg_w2", 40) });
    expect(listed).toMatchObject({ nextCursor: null, workspaceChanges: "included" });
  });

  it("lists each change once across pages, also when both stores share a time at a page boundary", async () => {
    const { deps } = depsOf({
      project: [projectChange("chg_b", 5), projectChange("chg_d", 5), projectChange("chg_f", 1)],
      workspace: [
        workspaceChange("chg_a", 5),
        workspaceChange("chg_c", 5),
        workspaceChange("chg_e", 5),
      ],
    });
    for (const limit of [1, 2, 3, 4]) {
      expect(await walk(adminSession, deps, limit)).toEqual([
        "chg_e",
        "chg_d",
        "chg_c",
        "chg_b",
        "chg_a",
        "chg_f",
      ]);
    }
  });

  it("lists each readable change once across pages when either store leaves rows out", async () => {
    const { deps } = depsOf({
      project: [projectChange("chg_p0", 1), projectChange("chg_p1", 0)],
      workspace: [4, 3, 2].map((n) => workspaceChange(`chg_w${6 - n}`, n)),
      // The workspace store reads two rows it cannot list, so it stops at a time newer than the
      // project store reaches: a page that went on from the older stop would skip chg_w4.
      unreadable: ["chg_w2", "chg_w3"],
    });
    for (const limit of [1, 2, 3, 4]) {
      expect(await walk(adminSession, deps, limit)).toEqual(["chg_w4", "chg_p0", "chg_p1"]);
    }
  });

  it("stops a page where a store stopped, never listing the other's changes past it", async () => {
    const { deps } = depsOf({
      // The project store reads three rows it cannot list, newer than every workspace change.
      project: [10, 11, 12].map((n) => projectChange(`chg_p${n}`, n)),
      workspace: [1, 2].map((n) => workspaceChange(`chg_w${n}`, n)),
      unreadable: ["chg_p10", "chg_p11", "chg_p12"],
    });
    const listed = await list(adminSession, deps, { limit: 2 });
    expect(listed.changes).toEqual([]);
    expect(listed.nextCursor).toBe(encodeCursor("changes", { at: 10, id: "chg_p10" }));
  });

  it("leaves out a change of either store whose fields drifted from its kind", async () => {
    const drifted = <T>(change: T, field: string): T => {
      const copy = { ...change } as Record<string, unknown>;
      delete copy[field];
      return copy as T;
    };
    const { deps } = depsOf({
      project: [projectChange("chg_p1", 1), drifted(projectChange("chg_p2", 2), "version")],
      workspace: [workspaceChange("chg_w1", 3), drifted(workspaceChange("chg_w2", 4), "userId")],
    });
    const listed = await list(adminSession, deps);
    expect(listed.changes.map((c) => c.id)).toEqual(["chg_w1", "chg_p1"]);
  });

  it("reads at most limit + 1 rows of each store", async () => {
    const many = Array.from({ length: 30 }, (_, n) => n);
    const { deps, limits } = depsOf({
      project: many.map((n) => projectChange(`chg_p${n}`, n)),
      workspace: many.map((n) => workspaceChange(`chg_w${n}`, n)),
    });
    const listed = await list(adminSession, deps, { limit: 5 });
    expect(listed.changes).toHaveLength(5);
    expect(listed.nextCursor).not.toBeNull();
    expect(limits).toEqual({ project: [6], workspace: [6] });
  });

  it("fails the call when either store's read fails, never answering one store's page", async () => {
    const rows = { project: [projectChange("chg_p", 1)], workspace: [workspaceChange("chg_w", 2)] };
    for (const failure of [{ failWorkspace: true }, { failProject: true }]) {
      const { deps } = depsOf({ ...rows, ...failure });
      await expect(list(adminSession, deps)).rejects.toThrow(/unavailable/);
    }
  });

  it.each<[string, ApiCaller, WorkspaceRole]>([
    ["an admin's session", adminSession, "admin"],
    ["an admin's grant with admin", grantWith(["read", "admin"]), "admin"],
  ])("lists the workspace changes to %s", async (_name, caller, role) => {
    const { deps } = depsOf({ role, workspace: [workspaceChange("chg_w", 1)] });
    const listed = await list(caller, deps);
    expect(listed.changes.map((c) => c.id)).toEqual(["chg_w"]);
    expect(listed.workspaceChanges).toBe("included");
  });

  it.each(adminOnly)(
    "lists no workspace change to %s, and reads none, saying they are an admin's",
    async (_name, caller, role) => {
      const { deps, limits } = depsOf({
        role,
        project: [projectChange("chg_p", 1)],
        workspace: [workspaceChange("chg_w", 2)],
        failWorkspace: true,
      });
      const listed = await list(caller, deps);
      expect(listed.changes.map((c) => c.id)).toEqual(["chg_p"]);
      expect(listed.workspaceChanges).toBe("admin_only");
      expect(limits.workspace).toEqual([]);
    },
  );

  it.each(adminOnly)(
    "gives %s full pages while more project changes exist, with a cursor that names one",
    async (_name, caller, role) => {
      const { deps } = depsOf({
        role,
        project: [1, 2, 3].map((n) => projectChange(`chg_p${n}`, n)),
        // Newer than every project change: a page that counted them would come out short.
        workspace: [10, 11, 12].map((n) => workspaceChange(`chg_w${n}`, n)),
      });
      const listed = await list(caller, deps, { limit: 2 });
      expect(listed.changes.map((c) => c.id)).toEqual(["chg_p3", "chg_p2"]);
      expect(listed.nextCursor).toBe(encodeCursor("changes", { at: 2, id: "chg_p2" }));
    },
  );
});
