// SPDX-License-Identifier: AGPL-3.0-only
import type { Context } from "hono";

// The page a GET of a one-click unsubscribe link shows (ADR 0024, ADR 0036). It
// reads nothing and changes nothing, because link scanners follow GET links; its
// form posts to the same link, which is the one-click unsubscribe itself.

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Unsubscribe</title>
</head>
<body>
<h1>Unsubscribe</h1>
<p>Stop receiving these emails?</p>
<form method="post">
<input type="hidden" name="List-Unsubscribe" value="One-Click">
<button type="submit">Unsubscribe</button>
</form>
</body>
</html>
`;

/** The link's path holds its token, so the page is never cached, framed, or referred from. */
const SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
};

export function unsubscribePage(c: Context) {
  return c.html(PAGE, 200, SECURITY_HEADERS);
}
