// SPDX-License-Identifier: AGPL-3.0-only
import { createWorkspacePurgeStore } from "@customer-lite/adapter-sql";
import type { WorkspacePurgeStore } from "@customer-lite/core";
import { d1ControlDatabase } from "./control-database";

/**
 * The D1 control plane's part of the purge (ADR 0064), on the statements shared with Postgres
 * (ADR 0079, decision 14). D1's control schema holds the tables only cloud mode uses, so the
 * purge covers them too. Schema: migrations/control.
 */
export function createD1WorkspacePurgeStore(db: D1Database): WorkspacePurgeStore {
  return createWorkspacePurgeStore(d1ControlDatabase(db), { cloudModeTables: true });
}
