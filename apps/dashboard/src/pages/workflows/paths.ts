// SPDX-License-Identifier: AGPL-3.0-only
// The dashboard paths of the workflow pages, for links and for the routes (routes.tsx).

import type { EngagementKind } from "../../tracking/hints";

/**
 * The path of a new workflow's editor. It starts with an underscore, which no workflow ID
 * can, so it never hides the page of a workflow (core/src/actions/registry.ts, workflows.upsert).
 */
export const NEW_WORKFLOW_PATH = "/workflows/_new";

/** A workflow's page. */
export function workflowPath(workflowId: string): string {
  return `/workflows/${encodeURIComponent(workflowId)}`;
}

/** The search parameters of a workflow's page that name the version and step it opens on. */
/**
 * A workflow's page opening on one version, such as the one a message's run pinned, and with
 * `stepId`, on that step's panel.
 */
export function workflowVersionPath(workflowId: string, version: number, stepId?: string): string {
  const search = withVersionLink(new URLSearchParams(), version, stepId);
  return `${workflowPath(workflowId)}?${search.toString()}`;
}

export function workflowTriggerPath(workflowId: string, version: number): string {
  const search = withVersionLink(new URLSearchParams(), version);
  search.set("node", "trigger");
  return workflowPath(workflowId) + "?" + search.toString();
}

/** The search parameters of a workflow's page naming a version, and a step in it, to open on. */
export function withVersionLink(
  params: URLSearchParams,
  version: number,
  stepId?: string,
): URLSearchParams {
  const next = withoutVersionLink(params);
  next.set("version", String(version));
  if (stepId !== undefined) next.set("step", stepId);
  return next;
}

/** The search parameters of a workflow's page without the version and step it opened on. */
export function withoutVersionLink(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete("version");
  next.delete("step");
  next.delete("node");
  return next;
}

/**
 * The version, and the step in it, that a workflow's page link names (`workflowVersionPath`),
 * or null when it names no version the workflow has: the page then opens on the latest one.
 */
export function readVersionLink(
  params: URLSearchParams,
  latest: number,
): { version: number; step: string | undefined; trigger?: true } | null {
  const raw = params.get("version") ?? "";
  if (!/^\d+$/.test(raw)) return null;
  const version = Number(raw);
  if (version < 1 || version > latest) return null;
  return {
    version,
    step: params.get("step") ?? undefined,
    ...(params.get("node") === "trigger" ? { trigger: true as const } : {}),
  };
}

/** A workflow's editor, which saves its next version. */
export function editWorkflowPath(workflowId: string): string {
  return `${workflowPath(workflowId)}/edit`;
}

/** The ID of the go-live panel while an approval is pending (GoLivePanel.tsx). */
export const PENDING_APPROVAL_ID = "pending-approval";

/**
 * A workflow's pending approval, on its page: the panel with that ID there, which
 * scrolls into view (WorkflowDetail.tsx).
 */
export function pendingApprovalPath(workflowId: string): string {
  return `${workflowPath(workflowId)}#${PENDING_APPROVAL_ID}`;
}

/** The ID of the section with the flow of one version (WorkflowDetail.tsx). */
export const STEPS_ID = "steps";

/** The ID of a workflow's version history (WorkflowDetail.tsx). */
export const VERSIONS_ID = "versions";

/** The ID of a workflow's Delivery section (WorkflowDelivery.tsx). */
export const DELIVERY_ID = "delivery";

/** The ID of a workflow's Runs section, who is in it and who was (WorkflowRunList.tsx). */
export const RUNS_ID = "runs";

/** The ID of a workflow's Settings section (WorkflowSettings.tsx). */
export const SETTINGS_ID = "settings";

/**
 * The tabs of a workflow's page, in their order (DESIGN.md, "Workflows and Workflow"). Overview is
 * the default: its address names no tab.
 */
export const WORKFLOW_TABS = [
  "overview",
  "steps",
  "metrics",
  "runs",
  "versions",
  "settings",
] as const;
export type WorkflowTab = (typeof WORKFLOW_TABS)[number];

/** The search parameter that names a workflow page's tab. */
export const TAB_PARAM = "tab";

/**
 * The tab that each section ID of the page's earlier section navigation, still in links, opens:
 * the approval is on Overview, and Delivery on Metrics.
 */
export const TAB_OF_SECTION: Readonly<Record<string, WorkflowTab>> = {
  [PENDING_APPROVAL_ID]: "overview",
  [STEPS_ID]: "steps",
  [VERSIONS_ID]: "versions",
  [DELIVERY_ID]: "metrics",
  [RUNS_ID]: "runs",
  [SETTINGS_ID]: "settings",
};

/**
 * The tab a workflow page's address names: its `tab` parameter, else Steps when it names a
 * version or a step (`workflowVersionPath`), else the tab of the section its fragment names.
 * Otherwise, and for a `tab` the page does not have, Overview.
 */
export function readWorkflowTab(params: URLSearchParams, hash: string): WorkflowTab {
  const named = params.get(TAB_PARAM);
  if (named !== null) {
    return (WORKFLOW_TABS as readonly string[]).includes(named)
      ? (named as WorkflowTab)
      : "overview";
  }
  if (params.has("version") || params.has("step")) return "steps";
  const section = hash.replace(/^#/, "");
  // Own keys only: a fragment such as #constructor names no section.
  return Object.hasOwn(TAB_OF_SECTION, section) ? TAB_OF_SECTION[section]! : "overview";
}

/** The page's search parameters naming `tab`; none for Overview, the default. */
export function withTab(params: URLSearchParams, tab: WorkflowTab): URLSearchParams {
  const next = new URLSearchParams(params);
  if (tab === "overview") next.delete(TAB_PARAM);
  else next.set(TAB_PARAM, tab);
  return next;
}

/**
 * A workflow's Delivery section, on its Metrics tab, with the period, interval and zone of `link`
 * (its search parameters), which scrolls into view.
 */
export function workflowDeliveryPath(workflowId: string, link: URLSearchParams): string {
  return `${workflowPath(workflowId)}?${withTab(link, "metrics").toString()}#${DELIVERY_ID}`;
}

/** The search parameter that names the series of the Metrics tab's chart; none for delivery. */
export const CHART_PARAM = "chart";

/** The series of the Metrics tab's chart: by delivery result, human opens or human clicks. */
export type ChartSeriesName = "delivery" | EngagementKind;

/** The chart series a workflow page's address names: delivery unless it names opens or clicks. */
export function readChartSeries(params: URLSearchParams): ChartSeriesName {
  const named = params.get(CHART_PARAM);
  return named === "opens" || named === "clicks" ? named : "delivery";
}

/** The page's search parameters naming `series`; none for delivery, the default. */
export function withChart(params: URLSearchParams, series: ChartSeriesName): URLSearchParams {
  const next = new URLSearchParams(params);
  if (series === "delivery") next.delete(CHART_PARAM);
  else next.set(CHART_PARAM, series);
  return next;
}
