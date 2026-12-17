// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { attributeMatches, attributeCondition } from "../src/audiences/attributes";

describe("audience attribute conditions", () => {
  it("rejects an email address even if the pasted value has surrounding spaces", () => {
    const input = { attribute: "label", operator: "equals", value: " member@example.test " };
    expect(attributeCondition.safeParse(input).success).toBe(false);
  });
  const now = Date.parse("2026-12-05T00:00:00Z");
  it.each([
    [
      { start: "2026-12-05T09:00+09:00" },
      { attribute: "start", operator: "equals", value: "2026-12-05T00:00:00Z" },
      true,
    ],
    [
      { start: "2026-12-05T09:00:01+09:00" },
      { attribute: "start", operator: "gt", value: "2026-12-05T00:00Z" },
      true,
    ],
    [
      { start: "2026-11-28T09:00:00+09:00" },
      { attribute: "start", operator: "at_least_days_ago", value: "P7D" },
      true,
    ],
    [
      { start: "2026-11-28T00:00:00.001Z" },
      { attribute: "start", operator: "at_least_days_ago", value: "P7D" },
      false,
    ],
    [
      { start: "2026-11-27T23:59:59.999Z" },
      { attribute: "start", operator: "at_least_days_ago", value: "P7D" },
      true,
    ],
    [{}, { attribute: "start", operator: "at_least_days_ago", value: "P7D" }, false],
    [
      { start: "2026-12-06T00:00:00Z" },
      { attribute: "start", operator: "at_least_days_ago", value: "P7D" },
      false,
    ],
    [{ location: "japan" }, { attribute: "location", operator: "equals", value: "japan" }, true],
    [{}, { attribute: "constructor", operator: "exists" }, false],
    [{ count: 3 }, { attribute: "count", operator: "gte", value: 3 }, true],
    [{ count: "3" }, { attribute: "count", operator: "gte", value: 3 }, false],
    [{ beta: false }, { attribute: "beta", operator: "exists" }, true],
    [
      { start: "2026-12-05T09:00:00+09:00" },
      { attribute: "start", operator: "equals", value: "2026-12-05T00:00:00Z" },
      true,
    ],
    [
      { start: "2026-12-05T00:00:00" },
      { attribute: "start", operator: "equals", value: "2026-12-05T00:00:00Z" },
      false,
    ],
    [
      { start: "2026-11-27T00:00:00Z" },
      { attribute: "start", operator: "not_within_last", value: "P7D" },
      true,
    ],
    [{}, { attribute: "start", operator: "not_within_last", value: "P7D" }, false],
  ] as const)("matches %j against %j", (attrs, condition, expected) => {
    expect(attributeMatches(attrs, attributeCondition.parse(condition), now)).toBe(expected);
  });
});
