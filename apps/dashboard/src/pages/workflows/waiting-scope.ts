// SPDX-License-Identifier: AGPL-3.0-only
import type { Page, Run } from "../../project/project-client";
import { withoutVersionLink, withTab } from "./paths";

const keys = ["runVersion", "runStep", "startedFrom", "startedTo"] as const;

export interface WaitingScope {
  version: number;
  step: string;
  from: number;
  to: number;
}

export function clearWaitingScope(params: URLSearchParams) {
  for (const key of keys) params.delete(key);
}

export function readWaitingScope(params: URLSearchParams): WaitingScope | "invalid" | null {
  if (!keys.some((key) => params.has(key))) return null;
  const [version, step, from, to] = keys.map((key) => params.get(key));
  if (
    !version ||
    !step ||
    !from ||
    !to ||
    ![version, from, to].every((n) => /^\d+$/.test(n) && Number.isSafeInteger(Number(n))) ||
    Number(version) < 1 ||
    Number(from) >= Number(to) ||
    Number(to) > 8_640_000_000_000_000
  )
    return "invalid";
  return { version: Number(version), step, from: Number(from), to: Number(to) };
}

export function waitingSearch(params: URLSearchParams, scope: WaitingScope, zone: string) {
  const search = withTab(withoutVersionLink(params), "runs");
  search.delete("runStatus");
  search.set("tz", zone);
  search.set("runVersion", String(scope.version));
  search.set("runStep", scope.step);
  search.set("startedFrom", String(scope.from));
  search.set("startedTo", String(scope.to));
  return "?" + search.toString();
}

export function matchingWaitingRuns(page: Page<Run>, scope: WaitingScope | null): Page<Run> {
  if (scope === null) return page;
  return {
    items: page.items.filter(
      (run) =>
        run.status === "waiting" &&
        run.version === scope.version &&
        run.currentStepId === scope.step &&
        run.startedAt >= scope.from &&
        run.startedAt < scope.to,
    ),
    nextCursor: page.items.some((run) => run.startedAt < scope.from) ? null : page.nextCursor,
  };
}
