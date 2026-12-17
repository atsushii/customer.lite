// SPDX-License-Identifier: AGPL-3.0-only
/**
 * What a report warns about, when it applies (ADR 0047):
 *
 * - `versions_not_concurrent` when it sets versions side by side (metrics.get
 *   grouped by version, and every metrics.workflow answer), because versions
 *   run at different times and a difference between them is not evidence that
 *   the change caused it.
 * - `opens_unreliable` always (ADR 0046): open figures are estimates. An open
 *   in Apple Mail with Protect Mail Activity or Hide IP Address on cannot be
 *   told from Apple's proxy, so it counts as a machine's and human opens
 *   undercount Apple Mail readers; mail apps that block images report no open.
 */
export type ReportCaveat = "versions_not_concurrent" | "opens_unreliable";
