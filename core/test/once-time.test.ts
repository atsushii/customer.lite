// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { onceInstant } from "../src/engine/once-time";

describe("one-time sends in local wall time (ADR 0016)", () => {
  it.each([
    ["UTC", "2026-12-05T08:42", "2026-12-05T08:42:00Z"],
    ["America/New_York", "2026-03-08T02:37", "2026-03-08T07:00:00Z"],
    ["America/New_York", "2026-11-01T01:35", "2026-11-01T05:35:00Z"],
    ["Australia/Lord_Howe", "2026-10-04T02:14", "2026-10-03T15:30:00Z"],
    ["Pacific/Apia", "2011-12-30T09:15", "2011-12-30T10:00:00Z"],
    ["Asia/Kathmandu", "2026-01-01T09:00", "2026-01-01T03:15:00Z"],
  ])("resolves %s %s to %s", (zone, at, expected) => {
    expect(onceInstant(at, zone)).toBe(Date.parse(expected));
  });

  it.each([
    ["UTC", "2026-02-29T09:00"],
    ["UTC", "2026-01-01T24:00"],
    ["UTC", "2026-01-01T09:00Z"],
    ["Invalid/Zone", "2026-01-01T09:00"],
    ["+02:00", "2026-01-01T09:00"],
  ])("refuses invalid local dates or zones", (zone, at) => {
    expect(onceInstant(at, zone)).toBeNull();
  });
});
