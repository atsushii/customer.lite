// SPDX-License-Identifier: AGPL-3.0-only
import type { ChangeDetail, ChangeRecord, PrincipalRef } from "@customer-lite/core";
import type { Insertable, Selectable } from "kysely";
import type { DB } from "./schema";

// A change's row (ADR 0057): the kind and the workflow in columns of their own, the kind's other
// fields as JSON, and the principal reference in three columns.

type ChangeRow = Selectable<DB["changes"]>;

export function changeToRow(projectId: string, change: ChangeRecord): Insertable<DB["changes"]> {
  const { id, createdAt, by, kind, ...fields } = change;
  const { workflowId = null, ...detail } = fields as typeof fields & { workflowId?: string | null };
  return {
    project_id: projectId,
    id,
    created_at: createdAt,
    kind,
    workflow_id: workflowId,
    detail: JSON.stringify(detail),
    by_kind: by.kind,
    by_id: by.id,
    by_user_id: principalUserId(by),
  };
}

// The kinds this build reads, and whether each names a workflow. A row of another kind, written
// by a newer build, is left out of the list rather than failing it (ADR 0057: a change the reader
// does not know never breaks it).
const KINDS: Record<ChangeDetail["kind"], { workflow: boolean }> = {
  version_saved: { workflow: true },
  approval_requested: { workflow: true },
  activated: { workflow: true },
  published: { workflow: true },
  approval_declined: { workflow: true },
  stopped: { workflow: true },
  paused: { workflow: true },
  resumed: { workflow: true },
  tracking_changed: { workflow: true },
  webhook_endpoint_created: { workflow: false },
  webhook_endpoint_updated: { workflow: false },
  webhook_endpoint_deleted: { workflow: false },
  webhook_endpoint_secret_rotated: { workflow: false },
};

function isKnownKind(kind: string): kind is ChangeDetail["kind"] {
  return Object.hasOwn(KINDS, kind);
}

/** The third column of a principal reference: a grant's user, null for every other principal. */
export function principalUserId(by: PrincipalRef): string | null {
  return by.kind === "grant" ? by.userId : null;
}

/**
 * A principal reference stored in three columns (its kind, its ID, and a grant's user), as a change
 * and a workflow's pause store it; null for one this build cannot read.
 */
export function principalFromColumns(
  kind: string,
  id: string,
  userId: string | null,
): PrincipalRef | null {
  switch (kind) {
    case "project_key":
    case "user":
    case "approver":
      return { kind, id };
    case "grant":
      return userId === null ? null : { kind: "grant", id, userId };
    default:
      return null;
  }
}

function principalFromRow(row: ChangeRow): PrincipalRef | null {
  return principalFromColumns(row.by_kind, row.by_id, row.by_user_id);
}

function detailFromRow(row: ChangeRow): object | null {
  try {
    const detail: unknown = JSON.parse(row.detail);
    return typeof detail === "object" && detail !== null && !Array.isArray(detail) ? detail : null;
  } catch {
    return null;
  }
}

/**
 * The change a row holds, or null for one this build cannot read. The kind's fields are checked
 * against the kind where the change is shown (`toChangeView`), so a row whose fields drifted is
 * left out there.
 */
export function changeFromRow(row: ChangeRow): ChangeRecord | null {
  const by = principalFromRow(row);
  const fields = detailFromRow(row);
  if (by === null || fields === null || !isKnownKind(row.kind)) return null;
  const workflow = KINDS[row.kind].workflow ? { workflowId: row.workflow_id } : {};
  const detail = { ...fields, kind: row.kind, ...workflow } as ChangeDetail;
  return { ...detail, id: row.id, createdAt: row.created_at, by };
}
