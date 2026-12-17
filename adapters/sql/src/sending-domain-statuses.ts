// SPDX-License-Identifier: AGPL-3.0-only
import {
  CLAIM_HOLDING_SENDING_DOMAIN_STATUSES,
  UNVERIFIED_SENDING_DOMAIN_STATUSES,
} from "@customer-lite/core";
import { sql } from "kysely";

/** The statuses of a domain that holds its claim (ADR 0039), as a list of SQL literals. */
export const CLAIM_HOLDING = sql.raw(
  `(${CLAIM_HOLDING_SENDING_DOMAIN_STATUSES.map((s) => `'${s}'`).join(", ")})`,
);

/** The statuses of a runtime domain the unverified limit counts (ADR 0039), as a list of SQL literals. */
export const UNVERIFIED = sql.raw(
  `(${UNVERIFIED_SENDING_DOMAIN_STATUSES.map((s) => `'${s}'`).join(", ")})`,
);
