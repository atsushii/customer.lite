// SPDX-License-Identifier: AGPL-3.0-only
import { isApiPath } from "../api-paths";

const SIGN_IN = "/sign-in";
/** Only for resolving `next`; never requested. */
const BASE = "https://dashboard.invalid";

/** The sign-in page, asked to return to `next` (a path with its query and fragment) afterwards. */
export function signInPath(next: string): string {
  return next === "/" ? SIGN_IN : `${SIGN_IN}?${new URLSearchParams({ next })}`;
}

/**
 * The page to return to after sign-in: `next` as the browser resolves it, when
 * that is a dashboard page on this origin; otherwise the overview. A path that
 * resolves to `//host` (`//host`, `/.//host`, `/%2e//host`, `/\host`, or one
 * with tabs or newlines, which browsers drop) would leave the origin, and an API
 * path is not a dashboard page, nor is the sign-in page itself. A `next` that is not a URL at all (`//[`) gives
 * the overview too, rather than an error page.
 */
export function returnPath(next: string | null): string {
  if (next === null || !next.startsWith("/")) return "/";
  let resolved: URL;
  try {
    resolved = new URL(next, BASE);
  } catch {
    return "/";
  }
  if (resolved.origin !== BASE) return "/";
  // The URL parser has already turned every `\` of the path into `/`.
  const { pathname } = resolved;
  if (pathname.startsWith("//") || isApiPath(pathname) || pathname === SIGN_IN) return "/";
  return `${pathname}${resolved.search}${resolved.hash}`;
}
