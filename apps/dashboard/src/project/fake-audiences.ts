// SPDX-License-Identifier: AGPL-3.0-only
import type { Audience, Customer, NewAudience, ProjectClient } from "./project-client";
import { ProjectError } from "./project-error";

type Rule = Extract<NewAudience["condition"], { attribute: string }>;
function matchesRule(customer: Customer, rule: Rule, now: number) {
  const actual = Object.hasOwn(customer.attributes, rule.attribute)
    ? customer.attributes[rule.attribute]
    : undefined;
  if (rule.operator === "exists") return actual != null;
  if (rule.operator === "not_exists") return actual == null;
  if (!("value" in rule)) return false;
  const value = rule.value;
  const asDate = (v: unknown) =>
    typeof v === "string" && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(v) ? Date.parse(v) : NaN;
  const date = asDate(actual);
  if (
    rule.operator === "within_last" ||
    rule.operator === "not_within_last" ||
    rule.operator === "at_least_days_ago"
  ) {
    if (!Number.isFinite(date) || date > now) return false;
    const boundary = now - Number(String(value).slice(1, -1)) * 86400000;
    if (rule.operator === "at_least_days_ago") return date <= boundary;
    const recent = date >= boundary;
    return rule.operator === "within_last" ? recent : !recent;
  }
  if (rule.operator === "equals" || rule.operator === "not_equals") {
    const same = Number.isFinite(asDate(value)) ? date === asDate(value) : actual === value;
    return rule.operator === "equals" ? same : !same;
  }
  const left = typeof value === "number" ? actual : date,
    right = typeof value === "number" ? value : asDate(value);
  if (typeof left !== "number") return false;
  switch (rule.operator) {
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

export function createFakeAudiences(
  customers: Record<string, readonly Customer[]>,
  suppressedAddresses: Readonly<Record<string, readonly string[]>>,
  now: () => number,
): Pick<ProjectClient, "listAudiences" | "createAudience" | "previewAudience"> & {
  audienceName(project: string, id: string): string | undefined;
} {
  const saved = new Map<string, Audience[]>(),
    attempts = new Map<string, { input: string; audience: Audience }>();
  return {
    audienceName: (project, id) => saved.get(project)?.find((a) => a.id === id)?.name,
    async createAudience(project, input) {
      const token = JSON.stringify([project, input.idempotencyKey]),
        previous = attempts.get(token);
      if (previous) {
        if (previous.input !== JSON.stringify(input)) throw new ProjectError("conflict");
        return previous.audience;
      }
      const list = saved.get(project) ?? [];
      if (list.some((a) => a.name === input.name)) throw new ProjectError("conflict");
      const condition = input.condition;
      // The demo editor creates attribute rules. Other kinds are available on the project API.
      if ("customers" in condition) throw new ProjectError("validation_error");
      const audience = {
        id: "aud_" + crypto.randomUUID(),
        name: input.name,
        condition,
        createdAt: now(),
      };
      saved.set(project, [audience, ...list]);
      attempts.set(token, { input: JSON.stringify(input), audience });
      return audience;
    },
    async listAudiences(project, { cursor, limit = 50 } = {}) {
      const list = saved.get(project) ?? [],
        start = Number(cursor ?? 0);
      return {
        audiences: list.slice(start, start + limit),
        nextCursor: start + limit < list.length ? String(start + limit) : null,
      };
    },
    async previewAudience(project, { recipients, cursor, limit = 50 }) {
      const rows = customers[project] ?? [],
        start = Number(cursor ?? 0),
        matches = [];
      const savedId = "inAudience" in recipients ? recipients.inAudience : null;
      const a = savedId ? (saved.get(project) ?? []).find((v) => v.id === savedId) : undefined;
      if (savedId && !a) throw new ProjectError("not_found");
      const suppressed = new Set(
        (suppressedAddresses[project] ?? []).map((email) => email.toLowerCase()),
      );
      let unknown = 0;
      for (const c of rows.slice(start, start + limit)) {
        const cond = a?.condition;
        if ("customers" in recipients && !recipients.customers.includes(c.id)) continue;
        if (cond) {
          const rules = "all" in cond ? cond.all : "any" in cond ? cond.any : [cond];
          if (rules.some((r) => !("attribute" in r))) {
            unknown++;
            continue;
          }
          const found = rules.map((r) => "attribute" in r && matchesRule(c, r, now()));
          if (!("any" in cond ? found.some(Boolean) : found.every(Boolean))) continue;
        }
        const exclusions: ("unsubscribed" | "no_address" | "suppressed")[] = [];
        if (c.unsubscribed) exclusions.push("unsubscribed");
        if (c.email === null) exclusions.push("no_address");
        else if (suppressed.has(c.email.toLowerCase())) exclusions.push("suppressed");
        matches.push({ id: c.id, exclusions });
      }
      return {
        matches,
        matching: matches.length,
        eligible: matches.filter((c) => !c.exclusions.length).length,
        unknown,
        fullyKnownFrom: null,
        nextCursor: start + limit < rows.length ? String(start + limit) : null,
      };
    },
  };
}
