// SPDX-License-Identifier: AGPL-3.0-only
import { createControlStore } from "@customer-lite/adapter-sql";
import type { ControlStore } from "@customer-lite/core";
import { d1ControlDatabase } from "./control-database";

/**
 * The D1 control plane (ADR 0008), on the statements shared with Postgres (ADR 0079, decision 14).
 * Schema: migrations/control.
 */
export function createD1ControlStore(db: D1Database): ControlStore {
  return createControlStore(d1ControlDatabase(db));
}
