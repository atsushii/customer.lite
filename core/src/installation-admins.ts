// SPDX-License-Identifier: AGPL-3.0-only
import type { Clock, InstallationAdmins, WorkspaceStore } from "./ports";

// The installation admins of a self-hosted installation (ADR 0041): users whose
// address ADMIN_EMAILS lists are `admin` of every workspace. Sign-in runs these
// steps; the composition roots only wire them. Without a list, as always in
// cloud mode, they never reach the store.

export interface InstallationAdminDeps {
  store: WorkspaceStore;
  installationAdmins: InstallationAdmins;
  clock: Clock;
}

/**
 * At each sign-in, before the session is written: makes an installation admin
 * `admin` of every workspace. It also backfills the workspaces created before
 * they were listed, or before this step existed.
 */
export async function ensureInstallationAdminMemberships(
  deps: InstallationAdminDeps,
  userId: string,
): Promise<void> {
  if (deps.installationAdmins.length === 0) return;
  await deps.store.ensureInstallationAdminMemberships(
    userId,
    deps.installationAdmins,
    deps.clock.now(),
  );
}

/** Undoes the step above for a user removed because their first session failed. */
export async function removeInstallationAdminMemberships(
  deps: InstallationAdminDeps,
  userId: string,
): Promise<void> {
  if (deps.installationAdmins.length === 0) return;
  await deps.store.removeInstallationAdminMemberships(userId, deps.installationAdmins);
}
