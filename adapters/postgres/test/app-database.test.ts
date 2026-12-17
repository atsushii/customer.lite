// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { checkAppDatabase, type PostgresSession } from "../src/index";

/** A session answering the start check's catalog reads as a server of `versionNum` would. */
function serverAt(versionNum: number): PostgresSession {
  return {
    async query(text) {
      if (text.includes("server_version_num")) return { rows: [{ version: versionNum }] };
      if (text.includes("AS owns")) return { rows: [{ owns: false }] };
      if (text.includes("pg_roles"))
        return { rows: [{ superuser: false, bypassRls: false, serverFiles: false }] };
      return { rows: [{ provider: "c", collate: "C", ctype: "C", locale: null }] };
    },
  };
}

// ADR 0079 supports Postgres 17 or later (decision 24).
describe("checkAppDatabase's server version", () => {
  it("refuses a server below Postgres 17, naming the version it needs", async () => {
    await expect(checkAppDatabase(serverAt(160_004))).rejects.toThrow(
      "The database server is older than Postgres 17, the oldest this release supports.",
    );
  });

  it("accepts Postgres 17 and later", async () => {
    await expect(checkAppDatabase(serverAt(170_000))).resolves.toBeUndefined();
    await expect(checkAppDatabase(serverAt(180_001))).resolves.toBeUndefined();
  });
});
