// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import { canonicalJson, deriveId, sha256Hex } from "../hash";
import type { ProjectCommand } from "../ports";
import type { PagePosition } from "../page";
import { readPage } from "../page";
import {
  type audienceInputCondition,
  type SavedAudience,
  type AudienceRecipients,
} from "../audiences/conditions";
import { filtersOf, resolveAudience, selectAudiencePage } from "../audiences/selection";

type CreateInput = {
  name: string;
  idempotencyKey: string;
  condition: z.infer<typeof audienceInputCondition>;
};
type Refusal =
  | { error: "name_taken" | "replay_conflict" | "event_limit" | "not_found" }
  | { error: "unknown_customer"; index: number };
export const createAudience: ProjectCommand<CreateInput, SavedAudience | Refusal> = async (
  tx,
  input,
  env,
) => {
  const id = deriveId("aud", env.scope.projectId, input.idempotencyKey);
  const fingerprint = sha256Hex(canonicalJson({ name: input.name, condition: input.condition }));
  const existing = await tx.audiences.get(id);
  if (existing) {
    const { fingerprint: stored, ...audience } = existing;
    return stored === fingerprint ? audience : { error: "replay_conflict" };
  }
  if (await tx.audiences.named(input.name)) return { error: "name_taken" };
  const resolved =
    "customers" in input.condition
      ? await resolveAudience(tx, input.condition)
      : { condition: input.condition };
  if ("error" in resolved) return resolved;
  const now = env.clock.now();
  const names = [
    ...new Set(filtersOf(resolved.condition).flatMap((f) => ("event" in f ? [f.event] : []))),
  ];
  if (!(await tx.audiences.observe(names, now))) return { error: "event_limit" };
  const audience = { id, name: input.name, condition: resolved.condition, createdAt: now };
  await tx.audiences.insert({ ...audience, fingerprint });
  return audience;
};
export const getAudience: ProjectCommand<{ id: string }, SavedAudience | null> = async (
  tx,
  { id },
) => tx.audiences.get(id);
export const listAudiences: ProjectCommand<
  { after: PagePosition | null; limit: number },
  Awaited<ReturnType<typeof readPage<SavedAudience>>>
> = async (tx, { after, limit }) =>
  readPage(
    limit,
    (size) => tx.audiences.list(after, size),
    (a) => ({ at: a.createdAt, id: a.id }),
  );
export const previewAudience: ProjectCommand<
  { recipients: AudienceRecipients; after: PagePosition | null; limit: number },
  Awaited<ReturnType<typeof selectAudiencePage>> | Refusal
> = async (tx, { recipients, after, limit }, env) => {
  const resolved = await resolveAudience(tx, recipients);
  if ("error" in resolved) return resolved;
  const now = env.clock.now();
  return selectAudiencePage(tx, resolved.condition, now, now, after, limit);
};
