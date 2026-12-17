// SPDX-License-Identifier: AGPL-3.0-only
import type { PagePosition, PageRead } from "../page";
import type { ProjectCommand } from "../ports";
import type { ChangeRecord } from "../records";

/**
 * The project's changes (ADR 0057), the newest first, after `after`, reading at most `limit` rows,
 * and where the read stopped: `changes.list` merges them with the control plane's before it makes
 * a page.
 */
export const listChanges: ProjectCommand<
  { limit: number; after: PagePosition | null },
  PageRead<ChangeRecord>
> = (tx, input) => tx.changes.list(input);
