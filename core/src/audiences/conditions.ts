// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import { eventName } from "../text";
import { attributeCondition } from "./attributes";

const eventCondition = z.strictObject({
  event: eventName,
  operator: z.enum(["performed", "not_performed"]),
  within: z.string().regex(/^P(?:[1-9]\d?|[12]\d\d|3[0-5]\d|36[0-5])D$/),
});
const predicate = z.union([attributeCondition, eventCondition]);
const filters = z.union([
  predicate,
  z.strictObject({ all: z.array(predicate).min(1).max(20) }),
  z.strictObject({ any: z.array(predicate).min(1).max(20) }),
]);
const explicitCustomers = z.strictObject({
  customers: z.array(z.string().min(1).max(256)).min(1).max(1000),
});
export const audienceInputCondition = z.union([filters, explicitCustomers]);
export const audienceConditionSchema = z.union([
  filters,
  z.strictObject({ customerKeys: z.array(z.string()).min(1).max(1000) }),
]);
export const audienceRecipientsSchema = z.union([
  z.strictObject({ inAudience: z.string().min(1).max(256) }),
  explicitCustomers,
]);
export type AudienceCondition = z.infer<typeof audienceConditionSchema>;
export type AudienceRecipients = z.infer<typeof audienceRecipientsSchema>;
export type AudienceFilter = z.infer<typeof predicate>;
export interface SavedAudience {
  id: string;
  name: string;
  condition: AudienceCondition;
  createdAt: number;
}
