// SPDX-License-Identifier: AGPL-3.0-only
import { createProvisioningStore } from "@customer-lite/adapter-sql";
import type { ProvisioningStore } from "@customer-lite/core";
import { d1ControlDatabase } from "./control-database";

/**
 * The D1 control plane's provisioning state (ADR 0039), on the statements shared with Postgres
 * (ADR 0079, decision 14). Schema: migrations/control (0024, 0028, 0030, 0032).
 */
export function createD1ProvisioningStore(db: D1Database): ProvisioningStore {
  return createProvisioningStore(d1ControlDatabase(db));
}
