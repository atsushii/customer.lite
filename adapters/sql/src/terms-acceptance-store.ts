// SPDX-License-Identifier: AGPL-3.0-only
import type { SignInMethod, TermsAcceptance, TermsAcceptanceStore } from "@customer-lite/core";
import { firstRow, type ControlDatabase } from "./control-database";

interface AcceptanceRow {
  user_id: string;
  version: string;
  accepted_at: number;
  sign_in_method: SignInMethod | null;
}

const toAcceptance = (row: AcceptanceRow): TermsAcceptance => ({
  userId: row.user_id,
  version: row.version,
  acceptedAt: row.accepted_at,
  signInMethod: row.sign_in_method,
});

const COLUMNS = ["user_id", "version", "accepted_at", "sign_in_method"] as const;

/**
 * The control plane's record of who accepted which Terms (ADR 0071), one set of statements for D1
 * and Postgres (ADR 0079, decision 14).
 */
export function createTermsAcceptanceStore(db: ControlDatabase): TermsAcceptanceStore {
  const { compiler } = db;
  return {
    async record(acceptance) {
      // One batch: the insert keeps a first acceptance of the version, and the read answers it.
      const [, stored] = await db.batch([
        compiler
          .insertInto("terms_acceptances")
          .values({
            user_id: acceptance.userId,
            version: acceptance.version,
            accepted_at: acceptance.acceptedAt,
            sign_in_method: acceptance.signInMethod,
          })
          .onConflict((conflict) => conflict.columns(["user_id", "version"]).doNothing())
          .compile(),
        compiler
          .selectFrom("terms_acceptances")
          .select(COLUMNS)
          .where("user_id", "=", acceptance.userId)
          .where("version", "=", acceptance.version)
          .compile(),
      ]);
      const row = firstRow<AcceptanceRow>(stored);
      if (row === undefined) throw new Error("a recorded terms acceptance could not be read back");
      return toAcceptance(row);
    },
  };
}
