// SPDX-License-Identifier: AGPL-3.0-only
// The dashboard's client routes (apps/dashboard/src/routes.tsx), which a root answers with the
// SPA's page; any other path of the dashboard's is one of its files or a 404 (ADR 0028). The
// dashboard may not import this, so apps/dashboard/test/dashboard-routes.test.tsx checks it
// against the dashboard's own router.

/** Each client route's path; a `:name` segment is a route parameter. */
export const DASHBOARD_ROUTE_PATHS = [
  "/",
  "/sign-in",
  "/invitations/accept",
  "/oauth/consent",
  "/search",
  "/workflows",
  "/workflows/_new",
  "/workflows/:workflowId",
  "/workflows/:workflowId/edit",
  "/messages",
  "/messages/:messageId",
  "/audiences",
  "/customers",
  "/customers/:customerId",
  "/events",
  "/workspaces/new",
  "/settings/members",
  "/settings/sending",
  "/settings/sending-domains",
  "/settings/sending-domains/:domainId",
  "/settings/tracking",
  "/settings/api-keys",
  "/settings/connected-assistants",
  "/settings/integrations",
  "/settings/integrations/webhooks",
  "/billing",
  "/organizations/:organizationId/billing",
] as const;

export type DashboardRoutePath = (typeof DASHBOARD_ROUTE_PATHS)[number];

const segmentsOf = (path: string) => (path === "/" ? [] : path.split("/").slice(1));
const ROUTES = DASHBOARD_ROUTE_PATHS.map((path) => ({
  path,
  segments: segmentsOf(path).map((segment) => segment.toLowerCase()),
}));

/**
 * The route of the dashboard's router that has a page for `pathname`, as React Router matches it:
 * a parameter takes any one segment, dots included, since an ID is the caller's; a fixed segment
 * matches whatever its case; and trailing slashes are ignored. Null for none.
 */
export function dashboardRouteOf(pathname: string): DashboardRoutePath | null {
  const segments = segmentsOf(pathname.replace(/(.)\/+$/, "$1"));
  if (segments.includes("")) return null;
  const route = ROUTES.find(
    (r) =>
      r.segments.length === segments.length &&
      r.segments.every(
        (segment, i) => segment.startsWith(":") || segment === segments[i]!.toLowerCase(),
      ),
  );
  return route?.path ?? null;
}

/** Whether the dashboard's router has a page for `pathname` (`dashboardRouteOf`). */
export function isDashboardRoute(pathname: string): boolean {
  return dashboardRouteOf(pathname) !== null;
}
