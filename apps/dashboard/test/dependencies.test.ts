// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };

// dependency-cruiser checks the dashboard's JS imports (`dashboard-ui-libraries-only`),
// but not its CSS, which imports the @fontsource fonts. This keeps the package's
// runtime dependencies to that rule's allowance plus the fonts, so a new one is a
// visible change to this list (ADR 0018).

const ALLOWED = [
  "@customer-lite/api-client",
  "@fontsource/ibm-plex-mono",
  "@fontsource/ibm-plex-sans",
  "react",
  "react-dom",
  "react-router",
];

describe("dashboard dependencies", () => {
  it("are the API client, the UI libraries, and the fonts only", () => {
    expect(Object.keys(pkg.dependencies).sort()).toEqual(ALLOWED);
  });
});
