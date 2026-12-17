// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  invokeApiAction,
  type ActionDeps,
  type UserCaller,
  type WorkspaceStore,
} from "../src/index";
import { organizationsRename } from "../src/actions/organizations";

// organizations.rename (ADR 0068, amendment of 2026-11-29 on organization names): an
// organization admin, by session, names the organization the header selects; anyone else is
// refused as for an unknown organization.

const ann = (selectedOrganizationId?: string): UserCaller => ({
  principal: "user",
  credential: "session",
  userId: "usr_ann",
  signInMethod: "email_code",
  selectedWorkspaceId: undefined,
  selectedProjectId: undefined,
  selectedOrganizationId,
});

function deps(outcome: "renamed" | "not_found" = "renamed") {
  const renames: unknown[] = [];
  const store = {
    renameOrganization: async (scope: unknown, name: string) => {
      renames.push([scope, name]);
      return outcome;
    },
  } as unknown as WorkspaceStore;
  const controlStore = {
    isOrganizationAdmin: async (organizationId: string, userId: string) =>
      organizationId === "org_a" && userId === "usr_ann",
  };
  return {
    deps: { controlStore, workspaces: { store } } as unknown as ActionDeps,
    renames,
  };
}

describe("organizations.rename", () => {
  it("renames the selected organization, trimmed, and answers it", async () => {
    const { deps: d, renames } = deps();
    await expect(
      invokeApiAction(organizationsRename, ann("org_a"), d, { name: "  Acme Inc  " }),
    ).resolves.toEqual({ id: "org_a", name: "Acme Inc" });
    expect(renames).toEqual([[{ organizationId: "org_a", userId: "usr_ann" }, "Acme Inc"]]);
  });

  it("refuses a name that is empty, too long, or hides text, writing nothing", async () => {
    for (const name of ["   ", "x".repeat(101), "Acme\u202egnp"]) {
      const { deps: d, renames } = deps();
      await expect(
        invokeApiAction(organizationsRename, ann("org_a"), d, { name }),
      ).rejects.toMatchObject({ code: "validation_error" });
      expect(renames).toEqual([]);
    }
  });

  it("refuses an unknown field", async () => {
    const { deps: d, renames } = deps();
    await expect(
      invokeApiAction(organizationsRename, ann("org_a"), d, { name: "Acme", id: "org_b" }),
    ).rejects.toMatchObject({ code: "validation_error" });
    expect(renames).toEqual([]);
  });

  it("answers not_found for an organization the caller is not an admin of, writing nothing", async () => {
    const { deps: d, renames } = deps();
    await expect(
      invokeApiAction(organizationsRename, ann("org_b"), d, { name: "Mine now" }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(renames).toEqual([]);
  });

  it("answers not_found when the admin was removed before the write", async () => {
    const { deps: d } = deps("not_found");
    await expect(
      invokeApiAction(organizationsRename, ann("org_a"), d, { name: "Acme" }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});
