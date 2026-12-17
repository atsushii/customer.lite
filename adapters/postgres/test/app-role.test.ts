// SPDX-License-Identifier: AGPL-3.0-only
import type { PostgresSession } from "../src/index";
import { describeAppRoleGrants } from "./app-role-grants";
import { APP_ROLE, OWNER_ROLE, openPgliteDatabase } from "./pglite";

describeAppRoleGrants(async () => {
  const database = await openPgliteDatabase();
  // PGlite has one session: each statement runs as the role of the session it is sent on.
  let current = "";
  const as = (role: string): PostgresSession => ({
    async query(text, params) {
      if (current !== role) await database.db.exec(`RESET ROLE; SET ROLE ${role}`);
      current = role;
      return database.db.query(text, params);
    },
  });
  return {
    owner: as(OWNER_ROLE),
    app: as(APP_ROLE),
    appRole: APP_ROLE,
    close: () => database.close(),
  };
});
