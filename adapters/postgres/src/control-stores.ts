// SPDX-License-Identifier: AGPL-3.0-only
import {
  createApiKeyStore,
  createControlStore,
  createInvitationStore,
  createProvisioningStore,
  createSenderSetupStore,
  createTermsAcceptanceStore,
  createWorkspaceChangeStore,
  createWorkspacePurgeStore,
  createWorkspaceStore,
} from "@customer-lite/adapter-sql";
import type {
  ApiKeyStore,
  ControlStore,
  InvitationStore,
  ProvisioningStore,
  SenderSetupStore,
  TermsAcceptanceStore,
  WorkspaceChangeStore,
  WorkspacePurgeStore,
  WorkspaceStore,
} from "@customer-lite/core";
import { postgresControlDatabase } from "./control-database";
import type { PostgresPool } from "./session";

/** The control plane's cross-project lookups on Postgres, on the statements shared with D1 (ADR 0079, decision 14). */
export function createPostgresControlStore(pool: PostgresPool): ControlStore {
  return createControlStore(postgresControlDatabase(pool));
}

/** Project API keys on the Postgres control plane, on the statements shared with D1 (ADR 0079, decision 14). */
export function createPostgresApiKeyStore(pool: PostgresPool): ApiKeyStore {
  return createApiKeyStore(postgresControlDatabase(pool));
}

/** Terms acceptances on the Postgres control plane, on the statements shared with D1 (ADR 0079, decision 14). */
export function createPostgresTermsAcceptanceStore(pool: PostgresPool): TermsAcceptanceStore {
  return createTermsAcceptanceStore(postgresControlDatabase(pool));
}

/** Workspaces and memberships on the Postgres control plane, on the statements shared with D1 (ADR 0079, decision 14). */
export function createPostgresWorkspaceStore(pool: PostgresPool): WorkspaceStore {
  return createWorkspaceStore(postgresControlDatabase(pool));
}

/** Invitations on the Postgres control plane, on the statements shared with D1 (ADR 0079, decision 14). */
export function createPostgresInvitationStore(pool: PostgresPool): InvitationStore {
  return createInvitationStore(postgresControlDatabase(pool));
}

/** Workspace changes on the Postgres control plane, on the statement shared with D1 (ADR 0079, decision 14). */
export function createPostgresWorkspaceChangeStore(pool: PostgresPool): WorkspaceChangeStore {
  return createWorkspaceChangeStore(postgresControlDatabase(pool));
}

/** Sender setup on the Postgres control plane, on the statements shared with D1 (ADR 0079, decision 14). */
export function createPostgresSenderSetupStore(pool: PostgresPool): SenderSetupStore {
  return createSenderSetupStore(postgresControlDatabase(pool));
}

/**
 * The purge's control-plane part on Postgres, on the statements shared with D1 (ADR 0079,
 * decision 14). The `control` schema leaves out the tables only cloud mode uses (decision 5), so
 * the purge skips them.
 */
export function createPostgresWorkspacePurgeStore(pool: PostgresPool): WorkspacePurgeStore {
  return createWorkspacePurgeStore(postgresControlDatabase(pool), { cloudModeTables: false });
}

/**
 * The provisioning state on the Postgres control plane (ADR 0039), on the statements shared with
 * D1 (ADR 0079, decision 14): the claim, the limits, and the leases, each step one SERIALIZABLE
 * transaction (decision 15).
 */
export function createPostgresProvisioningStore(pool: PostgresPool): ProvisioningStore {
  return createProvisioningStore(postgresControlDatabase(pool));
}
