// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import {
  audienceConditionSchema,
  audienceInputCondition,
  audienceRecipientsSchema,
} from "../audiences/conditions";
import { singleLineText } from "../text";
import { ActionError, defineApiAction } from "./define";
import { structuralSchema } from "./structural-schema";
import { cursorInput, pageAfter, pageLimit, nextCursor, nextCursorOutput } from "./paging";

const projectAction = { kind: "api", principal: "any", target: "project", role: "member" } as const;
const read = {
  ...projectAction,
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
} as const;
const id = z.string().min(1).max(256);
const saved = z.object({
  id: z.string(),
  name: z.string(),
  condition: structuralSchema(audienceConditionSchema),
  createdAt: z.number(),
});

/** Surface both command refusals through the shared REST/MCP error model. */
function refuse(
  result: { error: string; index?: number },
  source: "condition" | "recipients",
): never {
  switch (result.error) {
    case "not_found":
      throw new ActionError("not_found", "audience not found");
    case "unknown_customer":
      throw new ActionError("validation_error", "unknown customer ID", [
        {
          path: `${source}.customers.${result.index}`,
          message: "unknown customer ID in this project",
        },
      ]);
    case "event_limit":
      throw new ActionError(
        "validation_error",
        "this project already watches 200 different event names",
      );
    case "name_taken":
      throw new ActionError("conflict", "audience name already in use");
    default:
      throw new ActionError("conflict", "idempotency key used for a different audience");
  }
}

export const audiencesCreate = defineApiAction({
  ...projectAction,
  scope: "write",
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "conflict"],
  name: "audiences.create",
  method: "POST",
  path: "/api/audiences",
  description:
    "Save a project audience from customer attributes, event history, or explicit customers. Reuse the same idempotency key to retry. Inactivity is unknown until the entire window has been observed.",
  input: z.strictObject({
    name: singleLineText.min(1).max(128),
    idempotencyKey: z.string().min(1).max(256),
    condition: audienceInputCondition,
  }),
  output: saved,
  handler: async ({ scope, deps }, input) => {
    const result = await deps.executor.execute(scope, "createAudience", input);
    if ("error" in result) refuse(result, "condition");
    return result;
  },
});
export const audiencesGet = defineApiAction({
  ...read,
  name: "audiences.get",
  method: "GET",
  path: "/api/audiences/:id",
  description: "Read a saved audience in this project.",
  input: z.strictObject({ id }),
  output: saved,
  handler: async ({ scope, deps }, input) => {
    const a = await deps.executor.execute(scope, "getAudience", input);
    if (!a) throw new ActionError("not_found", "audience not found");
    return a;
  },
});
export const audiencesList = defineApiAction({
  ...read,
  name: "audiences.list",
  method: "GET",
  path: "/api/audiences",
  description: "List saved audiences in creation order, newest first.",
  input: z.strictObject({ limit: pageLimit, cursor: cursorInput("audiences") }),
  output: z.object({ audiences: z.array(saved), nextCursor: nextCursorOutput }),
  handler: async ({ scope, deps }, { limit, cursor }) => {
    const p = await deps.executor.execute(scope, "listAudiences", {
      limit,
      after: pageAfter("audiences", cursor),
    });
    return { audiences: p.items, nextCursor: nextCursor("audiences", p.next) };
  },
});
export const audiencesPreview = defineApiAction({
  ...read,
  name: "audiences.preview",
  method: "POST",
  path: "/api/audiences/preview",
  description:
    "Inspect a page of matching customers and all email exclusions per customer, without starting sends. Counts apply to this scanned page. Follow nextCursor even when no rows match. fullyKnownFrom is when the complete event window can first be evaluated.",
  input: z.strictObject({
    recipients: audienceRecipientsSchema,
    limit: pageLimit,
    cursor: cursorInput("audiencePreview"),
  }),
  output: z.object({
    matches: z.array(
      z.object({
        id: z.string(),
        exclusions: z.array(z.enum(["no_address", "unsubscribed", "suppressed"])),
      }),
    ),
    matching: z.number(),
    eligible: z.number(),
    unknown: z.number(),
    fullyKnownFrom: z.number().nullable(),
    nextCursor: nextCursorOutput,
  }),
  handler: async ({ scope, deps }, { recipients, limit, cursor }) => {
    const result = await deps.executor.execute(scope, "previewAudience", {
      recipients,
      limit,
      after: pageAfter("audiencePreview", cursor),
    });
    if ("error" in result) refuse(result, "recipients");
    return {
      matches: result.matches,
      matching: result.matches.length,
      eligible: result.eligible.length,
      unknown: result.unknown,
      fullyKnownFrom: result.fullyKnownFrom,
      nextCursor: nextCursor("audiencePreview", result.next),
    };
  },
});
