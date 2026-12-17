// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import { ActionError, errorStatus, WorkflowVersionConflictError, type ErrorCode } from "./define";
import { sendConfirmationTokenSchema, sendPreviewViewSchema } from "./views";

const actionErrorCodes = Object.keys(errorStatus) as [ErrorCode, ...ErrorCode[]];

/**
 * The body of a refused or failed call, on every surface (ADR 0005): REST
 * returns it with the code's HTTP status, and MCP returns it as the text of a
 * tool result with `isError: true`. `internal_error` and `temporarily_unavailable` are never
 * ActionErrors: the first reports an unexpected failure without its cause, the second a busy store
 * (`StoreBusyError`).
 */
export const errorBodySchema = z.object({
  error: z.object({
    code: z.enum([...actionErrorCodes, "internal_error", "temporarily_unavailable"]),
    message: z.string(),
    issues: z
      .array(z.object({ path: z.string(), message: z.string() }))
      .optional()
      .describe("For validation_error: each invalid field's path and what is wrong."),
    delivery: z
      .object({ delivered: z.number().int(), total: z.number().int() })
      .optional()
      .describe(
        "For approval_delivery_failed: how many of the approval links this call sent reached their approver.",
      ),
    preview: sendPreviewViewSchema
      .optional()
      .describe(
        "For confirmation_invalid: a fresh preview of the call, to show before confirming; absent when the project may not be issued a token now.",
      ),
    confirmation: sendConfirmationTokenSchema
      .optional()
      .describe("For confirmation_invalid: the token of the fresh preview, with it."),
    latestVersion: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "For conflict from workflows.upsert with expectedLatestVersion: the workflow's latest version now; 0 when it does not exist.",
      ),
  }),
});
export type ErrorBody = z.infer<typeof errorBodySchema>;

export function toErrorBody(error: ActionError): ErrorBody {
  const { code, message, issues, delivery, sendConfirmation } = error;
  return {
    error: {
      code,
      message,
      ...(issues === undefined ? {} : { issues }),
      ...(delivery === undefined ? {} : { delivery }),
      ...(sendConfirmation === undefined
        ? {}
        : { preview: sendConfirmation.preview, confirmation: sendConfirmation.confirmation }),
      ...(error instanceof WorkflowVersionConflictError
        ? { latestVersion: error.latestVersion }
        : {}),
    },
  };
}

/** An unexpected failure: never its cause, which could carry customer data or secrets. */
export const internalErrorBody: ErrorBody = {
  error: { code: "internal_error", message: "internal error" },
};

/** An endpoint action's refusal, with the same body as an API action's. */
export function endpointError(
  code: ErrorCode,
  message: string,
): { status: number; body: ErrorBody } {
  return { status: errorStatus[code], body: toErrorBody(new ActionError(code, message)) };
}

/**
 * A busy store (`StoreBusyError`, ADR 0079, decision 15): answered with 503 and `Retry-After`,
 * on REST, MCP, and the auth routes alike, and never with the database's error.
 */
export const temporarilyUnavailableBody: ErrorBody = {
  error: { code: "temporarily_unavailable", message: "the service is busy; try again shortly" },
};
