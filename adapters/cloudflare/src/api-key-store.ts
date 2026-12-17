// SPDX-License-Identifier: AGPL-3.0-only
import { createApiKeyStore } from "@customer-lite/adapter-sql";
import type { ApiKeyStore } from "@customer-lite/core";
import { d1ControlDatabase } from "./control-database";

/**
 * The D1 control plane's project API keys (ADR 0026, ADR 0041), on the statements shared with
 * Postgres (ADR 0079, decision 14). Schema: migrations/control.
 */
export function createD1ApiKeyStore(db: D1Database): ApiKeyStore {
  return createApiKeyStore(d1ControlDatabase(db));
}
