// SPDX-License-Identifier: AGPL-3.0-only
import {
  createD1ControlStore,
  createD1Kysely,
  createD1TermsAcceptanceStore,
} from "@customer-lite/adapter-cloudflare";
import { applyD1Migrations, env } from "cloudflare:test";
import { setControlPlane, type StatementHook, type TestDatabase } from "../control-plane";

// The suite on the control plane's D1 database, as apps/workers wires it.

await applyD1Migrations(env.CONTROL_DB, env.TEST_MIGRATIONS);

/** The binding, with `hook` seeing every statement prepared or executed on it. */
function hooked(database: D1Database, hook: StatementHook | undefined): D1Database {
  if (hook === undefined) return database;
  return new Proxy(database, {
    get(target, key) {
      if (key === "prepare" || key === "exec") {
        return (query: string) => {
          hook(query);
          return target[key](query);
        };
      }
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

setControlPlane({
  dialect: "sqlite",
  db: env.CONTROL_DB as unknown as TestDatabase,
  kysely: (hook) => createD1Kysely(hooked(env.CONTROL_DB, hook)),
  controlStore: (hook) => createD1ControlStore(hooked(env.CONTROL_DB, hook)),
  termsAcceptances: () => createD1TermsAcceptanceStore(env.CONTROL_DB),
  bool: (value) => (value ? 1 : 0),
});
