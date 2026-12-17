// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  ensureInstallationAdminMemberships,
  removeInstallationAdminMemberships,
  type WorkspaceStore,
} from "../src/index";

// The installation admins of a self-hosted installation (ADR 0041): users whose
// address ADMIN_EMAILS lists are admin of every workspace. These steps run at
// each sign-in, and to undo one for a user who never got a session. With no
// list, as always in cloud mode, they never reach the store.

function recordingStore() {
  const calls: Array<[string, ...unknown[]]> = [];
  const store = {
    ensureInstallationAdminMemberships: async (...args: unknown[]) =>
      void calls.push(["ensureInstallationAdminMemberships", ...args]),
    removeInstallationAdminMemberships: async (...args: unknown[]) =>
      void calls.push(["removeInstallationAdminMemberships", ...args]),
  } as unknown as WorkspaceStore;
  return { store, calls };
}

const clock = { now: () => 1_234 };

describe("the installation admins' memberships", () => {
  it("are ensured at sign-in with the list and the clock's time", async () => {
    const { store, calls } = recordingStore();
    const installationAdmins = ["root@example.test"];
    await ensureInstallationAdminMemberships({ store, installationAdmins, clock }, "usr_root");
    await removeInstallationAdminMemberships({ store, installationAdmins, clock }, "usr_root");
    expect(calls).toEqual([
      ["ensureInstallationAdminMemberships", "usr_root", installationAdmins, 1_234],
      ["removeInstallationAdminMemberships", "usr_root", installationAdmins],
    ]);
  });

  it("never reach the store without a list, as in cloud mode", async () => {
    const { store, calls } = recordingStore();
    const deps = { store, installationAdmins: [], clock };
    await ensureInstallationAdminMemberships(deps, "usr_ann");
    await removeInstallationAdminMemberships(deps, "usr_ann");
    expect(calls).toEqual([]);
  });
});
