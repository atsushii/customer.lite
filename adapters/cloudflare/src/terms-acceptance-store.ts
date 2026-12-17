// SPDX-License-Identifier: AGPL-3.0-only
import { createTermsAcceptanceStore } from "@customer-lite/adapter-sql";
import type { TermsAcceptanceStore } from "@customer-lite/core";
import { d1ControlDatabase } from "./control-database";

/**
 * The D1 control plane's record of who accepted which Terms (ADR 0071), on the statements shared
 * with Postgres (ADR 0079, decision 14). Schema: migrations/control.
 */
export function createD1TermsAcceptanceStore(db: D1Database): TermsAcceptanceStore {
  return createTermsAcceptanceStore(d1ControlDatabase(db));
}
