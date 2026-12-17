// SPDX-License-Identifier: AGPL-3.0-only
import type { ApiKeyRecord, ApiKeyStore, ProjectScope } from "@customer-lite/core";
import { sql } from "kysely";
import { firstRow, isTrue, type ControlDatabase, type StatementResult } from "./control-database";
import { insertWorkspaceChange } from "./workspace-change-insert";

interface ApiKeyRow {
  id: string;
  name: string | null;
  prefix: string;
  last4: string;
  created_at: number;
  created_by: string | null;
  revoked_at: number | null;
  last_used_at: number | null;
}

/** The columns a key is shown with: never `key_hash`. */
const KEY_COLUMNS = [
  "id",
  "name",
  "prefix",
  "last4",
  "created_at",
  "created_by",
  "revoked_at",
  "last_used_at",
] as const;

const toRecord = (row: ApiKeyRow): ApiKeyRecord => ({
  id: row.id,
  name: row.name,
  prefix: row.prefix,
  last4: row.last4,
  createdAt: row.created_at,
  createdBy: row.created_by,
  revokedAt: row.revoked_at,
  lastUsedAt: row.last_used_at,
});

/**
 * True while `user` is an admin of the workspace that `project` belongs to, and that workspace is
 * `workspace`: the scope's pair, checked again at write time (ADR 0041).
 */
const isProjectAdmin = (project: string, workspace: string, user: string) =>
  sql`EXISTS (SELECT 1 FROM projects p JOIN memberships m ON m.workspace_id = p.workspace_id
    WHERE p.id = ${project} AND p.workspace_id = ${workspace}
      AND m.user_id = ${user} AND m.role = 'admin')`;

const isAdmin = (result: StatementResult | undefined) =>
  isTrue(firstRow<{ admin: unknown }>(result)?.admin);
const changed = (result: StatementResult | undefined) => (result?.changes ?? 0) > 0;

/**
 * A project's API keys in the control plane (ADR 0026, ADR 0041), one set of statements for D1
 * and Postgres (ADR 0079, decision 14). Each write is one batch: the workspace change it records
 * (ADR 0057), the conditional write, then the reads that say what it did. The change and the write
 * are built from one guard, which holds only while the write changes a row (a key not yet stored,
 * a key not yet revoked), and the change goes first, because D1 counts the rows an update matches,
 * not those it changed. The acting-admin check, the idempotency key, and the write are one
 * conditional statement: D1's single writer runs it atomically, and Postgres runs the batch in one
 * SERIALIZABLE transaction (decision 15) for the same guarantee. The UNIQUE index on
 * (project_id, create_idempotency_key) guards a repeated key as well.
 */
export function createApiKeyStore(db: ControlDatabase): ApiKeyStore {
  const { compiler, dialect } = db;
  const keyById = (id: string, projectId: string) =>
    compiler
      .selectFrom("api_keys")
      .select(KEY_COLUMNS)
      .where("id", "=", id)
      .where("project_id", "=", projectId)
      .compile();
  const selectAdmin = (scope: ProjectScope, actor: string) =>
    sql`SELECT ${isProjectAdmin(scope.projectId, scope.workspaceId, actor)} AS admin`.compile(
      compiler,
    );

  return {
    async create(scope, actor, key, change) {
      const { projectId, workspaceId } = scope;
      const createsKey = sql`WHERE ${isProjectAdmin(projectId, workspaceId, actor)}
        AND NOT EXISTS (
          SELECT 1 FROM api_keys WHERE project_id = ${projectId} AND create_idempotency_key = ${key.idempotencyKey}
        )`;
      const [, inserted, created, keyed, admin] = await db.batch([
        insertWorkspaceChange(
          change,
          {
            workspace: sql`${workspaceId}`,
            project: sql`${projectId}`,
            kind: "api_key_created",
            detail: dialect.jsonObjectOfText([
              ["apiKeyId", sql`${key.id}`],
              ["prefix", sql`${key.prefix}`],
              ["last4", sql`${key.last4}`],
            ]),
            user: actor,
          },
          createsKey,
        ).compile(compiler),
        sql`INSERT INTO api_keys
               (id, key_hash, project_id, prefix, last4, created_by, create_idempotency_key, created_at,
                name)
             SELECT ${key.id}, ${key.keyHash}, ${projectId}, ${key.prefix}, ${key.last4}, ${actor},
               ${key.idempotencyKey}, ${key.createdAt}, ${key.name}
             ${createsKey}`.compile(compiler),
        keyById(key.id, projectId),
        // A null key matches no row.
        compiler
          .selectFrom("api_keys")
          .select(KEY_COLUMNS)
          .where("project_id", "=", projectId)
          .where("create_idempotency_key", "=", key.idempotencyKey)
          .compile(),
        selectAdmin(scope, actor),
      ]);
      const row = firstRow<ApiKeyRow>(created);
      if (changed(inserted) && row !== undefined) return { status: "created", key: toRecord(row) };
      if (!isAdmin(admin)) return { status: "actor_not_admin" };
      const replayed = firstRow<ApiKeyRow>(keyed);
      if (replayed === undefined)
        throw new Error("an admin's API key was neither stored nor keyed");
      return { status: "duplicate", key: toRecord(replayed) };
    },

    async list(scope) {
      const rows = await db.read(
        compiler
          .selectFrom("api_keys")
          .select(KEY_COLUMNS)
          .where("project_id", "=", scope.projectId)
          .orderBy("created_at")
          .orderBy("id")
          .compile(),
      );
      return rows.map(toRecord);
    },

    async revoke(scope, actor, keyId, revokedAt, change) {
      const { projectId, workspaceId } = scope;
      const revokesKey = sql`id = ${keyId} AND project_id = ${projectId} AND revoked_at IS NULL
        AND ${isProjectAdmin(projectId, workspaceId, actor)}`;
      const [, , found, admin] = await db.batch([
        insertWorkspaceChange(
          change,
          {
            workspace: sql`${workspaceId}`,
            project: sql.ref("project_id"),
            kind: "api_key_revoked",
            detail: dialect.jsonObjectOfText([
              ["apiKeyId", sql.ref("id")],
              ["prefix", sql.ref("prefix")],
              ["last4", sql.ref("last4")],
            ]),
            user: actor,
          },
          sql`FROM api_keys WHERE ${revokesKey}`,
        ).compile(compiler),
        sql`UPDATE api_keys SET revoked_at = ${revokedAt} WHERE ${revokesKey}`.compile(compiler),
        keyById(keyId, projectId),
        selectAdmin(scope, actor),
      ]);
      if (!isAdmin(admin)) return { status: "actor_not_admin" };
      const row = firstRow<ApiKeyRow>(found);
      return row === undefined
        ? { status: "not_found" }
        : { status: "revoked", key: toRecord(row) };
    },
  };
}
