// SPDX-License-Identifier: AGPL-3.0-only
import { createInvitationStore } from "@customer-lite/adapter-sql";
import type { InvitationStore } from "@customer-lite/core";
import { d1ControlDatabase } from "./control-database";

/**
 * The D1 control plane's invitations (ADR 0070), on the statements shared with Postgres (ADR 0079,
 * decision 14). Schema: migrations/control.
 */
export function createD1InvitationStore(db: D1Database): InvitationStore {
  return createInvitationStore(d1ControlDatabase(db));
}
