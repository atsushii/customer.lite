// SPDX-License-Identifier: AGPL-3.0-only
import type { AuthorizationServerStore } from "@customer-lite/core";
import { sql, type Kysely } from "kysely";

// The authorization server's token and client rows (ADR 0051), as core reads
// and ends them through `AuthorizationServerStore`. The tables are the plugin's
// (migration 0010): a token's `reference_id` is the grant whose consent issued
// it, dates are ISO 8601 text, and `revoked` is the time it was revoked.

const TOKEN_TABLES = ["oauth_access_tokens", "oauth_refresh_tokens"] as const;

/** D1 binds at most 100 parameters to one statement; one goes to the time. */
const CHUNK = 90;

function chunks<T>(values: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += CHUNK) out.push(values.slice(i, i + CHUNK));
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createAuthorizationServerStore(db: Kysely<any>): AuthorizationServerStore {
  return {
    async grantsWithLiveTokens(grantIds, now) {
      const at = new Date(now).toISOString();
      const live = new Set<string>();
      for (const ids of chunks(grantIds)) {
        for (const table of TOKEN_TABLES) {
          const rows = await db
            .selectFrom(table)
            .select("reference_id")
            .distinct()
            .where("reference_id", "in", ids)
            .where("revoked", "is", null)
            .where("expires_at", ">", at)
            .execute();
          for (const row of rows) live.add(row.reference_id as string);
        }
      }
      return live;
    },

    async clientNames(clientIds) {
      const names = new Map<string, string>();
      for (const ids of chunks(clientIds)) {
        const rows = await db
          .selectFrom("oauth_clients")
          .select(["client_id", "name"])
          .where("client_id", "in", ids)
          .execute();
        for (const row of rows) {
          if (typeof row.name === "string" && row.name.trim() !== "") {
            names.set(row.client_id as string, row.name as string);
          }
        }
      }
      return names;
    },

    async deleteTokensOf(grantId) {
      for (const table of TOKEN_TABLES) {
        await sql`DELETE FROM ${sql.table(table)} WHERE reference_id = ${grantId}`.execute(db);
      }
    },
  };
}
