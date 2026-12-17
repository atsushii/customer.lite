// SPDX-License-Identifier: AGPL-3.0-only
import type { ProjectScope } from "../auth";
import { readPage, type Page, type PagePosition, type PageRead } from "../page";
import type { ChangeRecord, WorkspaceChangeRecord } from "../records";
import type { ApiActionDeps, ProjectActingCaller } from "./define";

/** A change of either store, as `changes.list` lists it. */
export type ListedChange = ChangeRecord | WorkspaceChangeRecord;

/**
 * Whether a project action's caller may read the workspace changes (ADR 0057), which are part of
 * ADR 0026's audit log, an admin's: an admin's session, or a grant whose permission (its scopes
 * that its user's current role allows) includes `admin`. Never a project key, which reaches no key
 * or member action.
 */
export function readsWorkspaceChanges(caller: ProjectActingCaller): boolean {
  switch (caller.credential) {
    case "api_key":
      return false;
    case "session":
      return caller.role === "admin";
    case "oauth_grant":
      return caller.permission.includes("admin");
  }
}

/** Whether position `a` is newer than `b`: by time, then by ID, as both stores order changes. */
const isNewer = (a: PagePosition, b: PagePosition) => a.at > b.at || (a.at === b.at && a.id > b.id);

const positionOf = (c: ListedChange): PagePosition => ({ at: c.createdAt, id: c.id });

/** Newest first: by time, then by ID, descending. */
const newestFirst = (a: ListedChange, b: ListedChange) =>
  b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

/**
 * A page of the project's changes, merged, when `withWorkspace`, with its workspace's (ADR 0057).
 * Each store reads at most one row more than the page from the same position, leaves out the rows
 * it cannot read, and says where it stopped: it has no unread change newer than that. So the
 * merged rows are complete down to the newer of the two stops, and the page goes on from there,
 * never past a row either store has not read; a change of either store is listed once whatever
 * their times. A failed read of either store fails the page: a page of one store alone would move
 * its cursor past the other's rows.
 */
export async function readChanges(
  deps: ApiActionDeps,
  scope: ProjectScope,
  page: { limit: number; after: PagePosition | null },
  withWorkspace: boolean,
): Promise<Page<ListedChange>> {
  return readPage(
    page.limit,
    async (limit): Promise<PageRead<ListedChange>> => {
      const position = { limit, after: page.after };
      const none: PageRead<WorkspaceChangeRecord> = { rows: [], stoppedAt: null };
      const [project, workspace] = await Promise.all([
        deps.executor.execute(scope, "listChanges", position),
        withWorkspace ? deps.workspaceChanges.list(scope, position) : none,
      ]);
      const stops = [project.stoppedAt, workspace.stoppedAt].filter((p) => p !== null);
      const stoppedAt = stops.reduce<PagePosition | null>(
        (newest, p) => (newest === null || isNewer(p, newest) ? p : newest),
        null,
      );
      const rows = [...project.rows, ...workspace.rows]
        .filter((c) => stoppedAt === null || !isNewer(stoppedAt, positionOf(c)))
        .sort(newestFirst);
      return { rows, stoppedAt };
    },
    positionOf,
  );
}
