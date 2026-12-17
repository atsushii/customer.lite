// SPDX-License-Identifier: AGPL-3.0-only
import { createWorkspaceChangeStore } from "@customer-lite/adapter-sql";
import type { WorkspaceChangeStore } from "@customer-lite/core";
import { d1ControlDatabase } from "./control-database";

/**
 * The D1 control plane's workspace changes (ADR 0057), on the statement shared with Postgres (ADR
 * 0079, decision 14). Schema: migrations/control.
 */
export function createD1WorkspaceChangeStore(db: D1Database): WorkspaceChangeStore {
  return createWorkspaceChangeStore(d1ControlDatabase(db));
}
