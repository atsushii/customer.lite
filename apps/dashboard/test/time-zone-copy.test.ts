// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
import { describe, expect, it } from "vitest";
// Read as text: the dashboard may not import core (ADR 0018), so this test is what keeps the
// copy equal to the file metrics.get counts its days with.
import coreSource from "../../../core/src/reports/time-zone.ts?raw";
import dashboardSource from "../src/metrics/time-zone.ts?raw";

const LICENSE_HEADER = "// SPDX-License-Identifier: AGPL-3.0-only\n";

// Both files start with the license header. After it, the copy has a comment that says where it
// comes from; the rest is core's file after its header.
function afterLicenseHeader(source: string): string {
  expect(source.startsWith(LICENSE_HEADER)).toBe(true);
  return source.slice(LICENSE_HEADER.length);
}

function withoutCopyNote(source: string): string {
  return source.replace(/^(\/\/ .*\n)+\n/, "");
}

describe("the dashboard's copy of core's time zone rules", () => {
  it("is core's file after the license header and the note that says it is a copy", () => {
    const copy = afterLicenseHeader(dashboardSource);
    expect(copy.startsWith("// A copy of core/src/reports/time-zone.ts")).toBe(true);
    expect(withoutCopyNote(copy)).toBe(afterLicenseHeader(coreSource));
  });
});
