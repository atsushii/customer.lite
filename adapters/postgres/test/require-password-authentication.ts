// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from "node:crypto";
import { connectPostgres } from "../src/index";

// The global setup of `pnpm test:postgres` (ADR 0079, decision 26). The tier's login refusals (a
// wrong password in DATABASE_URL or MIGRATION_DATABASE_URL) need a server that checks passwords,
// as docker-compose.test.yml's and an installation's do. One that trusts every connection
// (POSTGRES_HOST_AUTH_METHOD=trust) lets a wrong password in, so the run stops here, naming why.

/** SQLSTATE invalid_password: the server checked the password and refused it. */
const INVALID_PASSWORD = "28P01";

export default async function requirePasswordAuthentication(): Promise<void> {
  let url: URL;
  try {
    url = new URL(process.env.TEST_DATABASE_URL!);
  } catch {
    // Not the URL error itself: its `input` is the whole value, password and all.
    throw new Error("TEST_DATABASE_URL is not a postgres:// URL.");
  }
  url.password = randomBytes(16).toString("hex");
  const intruder = await connectPostgres(
    "TEST_DATABASE_URL",
    url.toString(),
    "read committed",
  ).catch((error: unknown) => {
    if ((error as { code?: unknown }).code === INVALID_PASSWORD) return null;
    throw error;
  });
  if (intruder === null) return;
  await intruder.end();
  throw new Error(
    "TEST_DATABASE_URL's server let in a wrong password: pnpm test:postgres needs password authentication, not trust (see docker-compose.test.yml).",
  );
}
