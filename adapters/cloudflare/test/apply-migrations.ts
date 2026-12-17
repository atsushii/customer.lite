// SPDX-License-Identifier: AGPL-3.0-only
import { applyD1Migrations, env } from "cloudflare:test";

await applyD1Migrations(env.CONTROL_DB, env.TEST_MIGRATIONS);
