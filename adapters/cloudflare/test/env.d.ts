// SPDX-License-Identifier: AGPL-3.0-only
declare namespace Cloudflare {
  interface Env {
    PROJECTS: DurableObjectNamespace;
    SQL_STORES: DurableObjectNamespace;
    WORKSPACE_BUDGETS: DurableObjectNamespace;
    CONTROL_DB: D1Database;
    MIGRATION_DB: D1Database;
    SENDING_DOMAINS_MIGRATION_DB: D1Database;
    CREDITS_MIGRATION_DB: D1Database;
    CREDITS_UNLINKED_GRANT_MIGRATION_DB: D1Database;
    CREDITS_UNLINKED_CHECKOUT_MIGRATION_DB: D1Database;
    WAITING_REASON_MIGRATION_DB: D1Database;
    SYSTEM_MAIL: SendEmail;
    SYSTEM_MAIL_FROM: string;
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}
