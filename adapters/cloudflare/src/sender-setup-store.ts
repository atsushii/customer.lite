// SPDX-License-Identifier: AGPL-3.0-only
import { createSenderSetupStore } from "@customer-lite/adapter-sql";
import type { SenderSetupStore } from "@customer-lite/core";
import { d1ControlDatabase } from "./control-database";

/**
 * The D1 control plane's sender setup (ADR 0034, ADR 0035), on the statements shared with
 * Postgres (ADR 0079, decision 14). Schema: migrations/control.
 */
export function createD1SenderSetupStore(db: D1Database): SenderSetupStore {
  return createSenderSetupStore(d1ControlDatabase(db));
}
