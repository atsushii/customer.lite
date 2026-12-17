// SPDX-License-Identifier: AGPL-3.0-only
import type { ApiKeyStore, ControlStore, WorkspaceRole, WorkspaceStore } from "@customer-lite/core";

// What each control-plane target gives the ControlStore suite and the suites it runs.

/**
 * Every call answers stores and fixtures on one shared database, so a test that seeds through one
 * call's fixtures and reads through another's sees the same rows, and a lookup that finds nothing
 * across projects is a real negative.
 */
export interface ControlStoreHarness {
  controlStore: ControlStore;
  /** Creates, revokes, and lists API keys. */
  apiKeyStore: ApiKeyStore;
  /** Inserts a new user, as sign-in would, with this address (in normal form) or a unique one, and returns its ID. */
  seedUser(email?: string): Promise<string>;
  /** Marks a user's address as not verified. */
  unverifyUser(userId: string): Promise<void>;
  /**
   * Inserts a workspace with its project and its creator as admin, in a new organization of which
   * the creator becomes admin or in an existing one, as `workspaces.create` makes them.
   */
  seedWorkspace(creatorId: string, workspace: SeededWorkspace): Promise<void>;
  /** Adds a user to a workspace with this role. */
  addMember(workspaceId: string, userId: string, role: WorkspaceRole): Promise<void>;
  /** Turns on send approval for a workspace (ADR 0044). */
  requireSendApproval(workspaceId: string): Promise<void>;
  /** Makes a user an admin of an organization. */
  addOrganizationAdmin(organizationId: string, userId: string): Promise<void>;
  /** Closes an open workspace at this time (ADR 0064). */
  closeWorkspace(workspaceId: string, at: number): Promise<void>;
  /** Reopens a closed workspace whose purge has not started (ADR 0064). */
  reopenWorkspace(workspaceId: string): Promise<void>;
  /** Marks a closed workspace's purge as started, before any of its rows are deleted (ADR 0064). */
  startPurge(workspaceId: string): Promise<void>;
}

/** A workspace to seed, in the shape `WorkspaceStore.create` takes. */
export type SeededWorkspace = Parameters<WorkspaceStore["create"]>[1];
