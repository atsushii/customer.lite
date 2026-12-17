// SPDX-License-Identifier: AGPL-3.0-only
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import type { DashboardAssets } from "@customer-lite/composition";

// The dashboard build's files on Node (ADR 0079, decision 18): what the Worker's `ASSETS` binding
// serves from apps/dashboard/dist, for `composition`'s `serveDashboard`, which answers a client
// route with index.html and leaves every API path to the API. Bodies are never compressed, since
// `serveDashboard` reads a page as text to write the settings into it.

/** The content types of the files a dashboard build holds. */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

/** Cloudflare's for a static asset: kept, and revalidated before every use. */
const CACHE_CONTROL = "public, max-age=0, must-revalidate";

interface Found {
  path: string;
  size: number;
  modified: Date;
}

/** The file under `root` that `pathname` names: `/` is index.html, `/x` also x.html. */
async function fileOf(root: string, pathname: string): Promise<Found | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const candidates = extname(relative) === "" ? [relative, `${relative}.html`] : [relative];
  for (const candidate of candidates) {
    const path = resolve(root, candidate);
    // Nothing outside the build: `..` and absolute names stop here.
    if (!path.startsWith(root + sep)) return null;
    try {
      const found = await stat(path);
      if (found.isFile()) return { path, size: found.size, modified: found.mtime };
    } catch {
      // Not there: try the next form, else none.
    }
  }
  return null;
}

/** Whether the request's validators still name this file, so a 304 answers it. */
function notModified(request: Request, etag: string, modified: Date): boolean {
  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch !== null) {
    return ifNoneMatch
      .split(",")
      .map((tag) => tag.trim().replace(/^W\//, ""))
      .some((tag) => tag === "*" || tag === etag.replace(/^W\//, ""));
  }
  const since = Date.parse(request.headers.get("if-modified-since") ?? "");
  return Number.isFinite(since) && Math.floor(modified.getTime() / 1000) * 1000 <= since;
}

/**
 * The files of the dashboard build in `directory`, as `serveDashboard` asks for them: a file with
 * its type, length, and validators, a 304 to a request whose validators still name it, and a 404
 * for a path that names no file. Only GET and HEAD read a file.
 */
export function createDashboardFiles(directory: string): DashboardAssets {
  const root = resolve(directory);
  return async (request) => {
    const notFound = () => new Response(null, { status: 404 });
    if (request.method !== "GET" && request.method !== "HEAD") return notFound();
    const found = await fileOf(root, new URL(request.url).pathname);
    if (found === null) return notFound();
    const etag = `W/"${found.size.toString(16)}-${found.modified.getTime().toString(16)}"`;
    const headers = new Headers({
      "content-type": CONTENT_TYPES[extname(found.path)] ?? "application/octet-stream",
      etag,
      "last-modified": found.modified.toUTCString(),
      "cache-control": CACHE_CONTROL,
    });
    if (notModified(request, etag, found.modified)) {
      return new Response(null, { status: 304, headers });
    }
    headers.set("content-length", String(found.size));
    if (request.method === "HEAD") return new Response(null, { status: 200, headers });
    return new Response(await readFile(found.path), { status: 200, headers });
  };
}

/** Where the dashboard build sits beside this package in the repository and in the image. */
export const DASHBOARD_BUILD_DIRECTORY = join(import.meta.dirname, "..", "..", "dashboard", "dist");
