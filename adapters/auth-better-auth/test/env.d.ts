// SPDX-License-Identifier: AGPL-3.0-only
declare namespace Cloudflare {
  interface Env {
    CONTROL_DB: D1Database;
    EMPTY_DB: D1Database;
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}
