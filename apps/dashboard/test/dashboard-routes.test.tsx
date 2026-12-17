// SPDX-License-Identifier: AGPL-3.0-only
// The Worker answers 200 only for a path the dashboard's router has a page for, and 404 for any
// other path that is not a file (composition/src/dashboard-routes.ts). Imported across packages
// on purpose: the dashboard may not import the roots' code, so this test, with React Router as
// the judge, is what keeps the roots' list equal to the router.
import { matchRoutes, type RouteObject } from "react-router";
import { describe, expect, it } from "vitest";
import { DASHBOARD_ROUTE_PATHS, isDashboardRoute } from "../../../composition/src/dashboard-routes";
import { routes } from "../src/routes";

/** Whether the router renders a page of its own for `path`, not the catch-all "Page not found". */
function routerHasPage(path: string): boolean {
  const matches = matchRoutes(routes, path);
  return matches !== null && matches.at(-1)?.route.path !== "*";
}

/** A path for each route of the tree with a path or an index, its parameters filled in. */
function routeSamples(tree: RouteObject[], parent = ""): string[] {
  return tree.flatMap((route) => {
    if (route.path === "*") return [];
    const path = route.path === undefined ? parent : `${parent}/${route.path}`;
    const own = route.index === true || route.path !== undefined ? [path || "/"] : [];
    return [...own, ...routeSamples(route.children ?? [], path)];
  });
}

const fill = (path: string) => path.replace(/:[^/]+/g, "a.b%40c");

const samples = [
  ...routeSamples(routes).map(fill),
  ...DASHBOARD_ROUTE_PATHS.map(fill),
  ...DASHBOARD_ROUTE_PATHS.map((path) => `${fill(path)}/x`),
  ...DASHBOARD_ROUTE_PATHS.map((path) => fill(path).toUpperCase()),
  ...DASHBOARD_ROUTE_PATHS.map((path) => `${fill(path)}/`),
  "/.env",
  "/.git/config",
  "/credentials.json",
  "/index.php",
  "/favicon.ico",
  "/assets/missing.js",
  "/settings",
  "/customers/.env",
  "/no-such-page",
];

describe("the dashboard's routes as the roots know them", () => {
  it.each(samples)("%s is a route exactly where the router has a page for it", (path) => {
    expect(isDashboardRoute(path)).toBe(routerHasPage(path));
  });

  it("include every route of the router", () => {
    for (const path of routeSamples(routes)) expect(isDashboardRoute(fill(path)), path).toBe(true);
  });
});
