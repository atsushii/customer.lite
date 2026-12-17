// SPDX-License-Identifier: AGPL-3.0-only
import type { ProjectTx } from "../ports";
import type { PagePosition } from "../page";
import type { CustomerRecord } from "../records";
import { attributeMatches } from "./attributes";
import { type AudienceCondition, type AudienceFilter, type AudienceRecipients } from "./conditions";

export { audienceConditionSchema, audienceRecipientsSchema } from "./conditions";

export async function resolveAudience(
  tx: ProjectTx,
  recipients: AudienceRecipients,
): Promise<
  | { condition: AudienceCondition; audienceName?: string }
  | { error: "not_found" }
  | { error: "unknown_customer"; index: number }
> {
  if ("inAudience" in recipients) {
    const saved = await tx.audiences.get(recipients.inAudience);
    return saved
      ? { condition: saved.condition, audienceName: saved.name }
      : { error: "not_found" };
  }
  const customerKeys = [];
  for (const [index, id] of recipients.customers.entries()) {
    const key = await tx.audiences.customerKey(id);
    if (!key) return { error: "unknown_customer", index };
    customerKeys.push(key);
  }
  return { condition: { customerKeys: [...new Set(customerKeys)] } };
}

export function filtersOf(condition: AudienceCondition): AudienceFilter[] {
  if ("customerKeys" in condition) return [];
  if ("all" in condition) return condition.all;
  if ("any" in condition) return condition.any;
  return [condition];
}

type Exclusion = "unsubscribed" | "suppressed" | "no_address";
export async function selectAudiencePage(
  tx: ProjectTx,
  condition: AudienceCondition,
  now: number,
  createdBy: number,
  after: PagePosition | null,
  limit: number,
) {
  const rows = await tx.customers.list({ limit: limit + 1, after, createdBy });
  const filters = filtersOf(condition);
  const keys = "customerKeys" in condition ? new Set(condition.customerKeys) : null;
  const histories = new Map<string, number | null>();
  let fullyKnownFrom: number | null = null;
  for (const filter of filters) {
    if ("event" in filter) {
      const since = await tx.audiences.observedSince(filter.event);
      histories.set(filter.event, since);
      if (since !== null)
        fullyKnownFrom = Math.max(
          fullyKnownFrom ?? 0,
          since + Number(filter.within.slice(1, -1)) * 86400000,
        );
    }
  }
  async function matchesCustomer(c: CustomerRecord) {
    if (keys) return keys.has((await tx.audiences.customerKey(c.id)) ?? "");
    const results = [];
    for (const filter of filters) {
      if ("attribute" in filter) {
        results.push(attributeMatches(c.attributes, filter, now));
        continue;
      }
      const from = now - Number(filter.within.slice(1, -1)) * 86400000;
      const since = histories.get(filter.event);
      if (since == null || from < since) return null;
      const last = await tx.audiences.lastEvent(c.id, filter.event);
      const performed = last !== null && last >= from;
      results.push(filter.operator === "performed" ? performed : !performed);
    }
    return "any" in condition ? results.some(Boolean) : results.every(Boolean);
  }
  const matches: { id: string; exclusions: Exclusion[] }[] = [];
  const eligible: string[] = [];
  let unknown = 0;
  for (const c of rows.slice(0, limit)) {
    const matched = await matchesCustomer(c);
    if (matched === null) unknown++;
    if (!matched) continue;
    const exclusions: Exclusion[] = [];
    if (c.unsubscribedAt !== null) exclusions.push("unsubscribed");
    if (c.email === null) exclusions.push("no_address");
    else if (await tx.suppressions.has(c.email)) exclusions.push("suppressed");
    matches.push({ id: c.id, exclusions });
    if (!exclusions.length) eligible.push(c.id);
  }
  const last = rows[limit - 1];
  return {
    matches,
    eligible,
    unknown,
    fullyKnownFrom,
    next: rows.length > limit && last ? { at: last.createdAt, id: last.id } : null,
  };
}
