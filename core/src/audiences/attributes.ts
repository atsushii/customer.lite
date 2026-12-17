// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import type { Attributes, AttributeValue } from "../attributes";
import { MAX_ATTRIBUTE_KEY_CHARACTERS } from "../text";

const attribute = z.string().min(1).max(MAX_ATTRIBUTE_KEY_CHARACTERS);
const literal = z
  .union([
    z.number(),
    z.boolean(),
    z
      .string()
      .max(10_000)
      .refine(
        (value) => !z.email().safeParse(value.trim()).success,
        "use a customer list for email addresses",
      ),
  ])
  .nullable();
const timestamp = z.union([
  z.iso.datetime({ offset: true }),
  z.iso.datetime({ offset: true, precision: -1 }),
]);
const days = z.string().regex(/^P[1-9]\d{0,2}D$/);
export const attributeCondition = z.union([
  z.strictObject({ attribute, operator: z.enum(["exists", "not_exists"]) }),
  z.strictObject({ attribute, operator: z.enum(["equals", "not_equals"]), value: literal }),
  z.strictObject({
    attribute,
    operator: z.enum(["gt", "gte", "lt", "lte"]),
    value: z.union([z.number(), timestamp]),
  }),
  z.strictObject({
    attribute,
    operator: z.enum(["within_last", "not_within_last", "at_least_days_ago"]),
    value: days,
  }),
]);
export type AttributeCondition = z.infer<typeof attributeCondition>;

function instant(value: AttributeValue | undefined) {
  return typeof value === "string" && timestamp.safeParse(value).success
    ? Date.parse(value)
    : undefined;
}

export function attributeMatches(
  attributes: Attributes,
  condition: AttributeCondition,
  now: number,
): boolean {
  const actual = Object.hasOwn(attributes, condition.attribute)
    ? attributes[condition.attribute]
    : undefined;
  switch (condition.operator) {
    case "exists":
      return actual != null;
    case "not_exists":
      return actual == null;
    case "equals":
    case "not_equals": {
      const time = instant(condition.value);
      const same = time === undefined ? actual === condition.value : instant(actual) === time;
      return condition.operator === "equals" ? same : !same;
    }
    case "at_least_days_ago":
    case "within_last":
    case "not_within_last": {
      const time = instant(actual);
      if (time === undefined || time > now) return false;
      const boundary = now - Number(condition.value.slice(1, -1)) * 86_400_000;
      if (condition.operator === "at_least_days_ago") return time <= boundary;
      return condition.operator === "within_last" ? time >= boundary : time < boundary;
    }
    default: {
      const numeric = typeof condition.value === "number";
      const left = numeric ? actual : instant(actual);
      const right = numeric ? condition.value : instant(condition.value);
      if (typeof left !== "number" || typeof right !== "number") return false;
      switch (condition.operator) {
        case "gt":
          return left > right;
        case "gte":
          return left >= right;
        case "lt":
          return left < right;
        case "lte":
          return left <= right;
      }
    }
  }
}
