// SPDX-License-Identifier: AGPL-3.0-only
import type { z } from "zod";
import { credentialIdentity, type ApiCaller } from "../auth";
import {
  hashSendConfirmationToken,
  isSendConfirmationToken,
  mintSendConfirmationToken,
  sendBindingHash,
  sendRequestHash,
  type SendConfirmationClaim,
} from "../send-confirmations/token";
import {
  ActionError,
  type ApiActionContext,
  type ApiActionOf,
  type SendConfirmationRetry,
  type StartsSends,
} from "./define";

/** What confirmation reads of a project action that can start sends, whichever principal it declares. */
type SendingAction = Pick<ApiActionOf<z.ZodType, z.ZodType, "project">, "name" | "handler"> & {
  startsSends: StartsSends<z.ZodType, z.ZodType, "project">;
};

/**
 * Previews the call and, if it would start sends, issues a token bound to it
 * and to the preview's bound values (ADR 0050). Null when it starts no sends.
 * When the project may not be issued a token now, it is "unavailable" and the
 * preview is not computed, so a project over its limit costs no preview queries.
 */
async function previewAndIssue(
  action: SendingAction,
  ctx: ApiActionContext<"project">,
  input: Record<string, unknown>,
  requestHash: string,
): Promise<SendConfirmationRetry | null | "unavailable"> {
  const { deps, scope } = ctx;
  const available = await deps.executor.execute(scope, "sendConfirmationAvailable", {
    issuedPerHour: deps.sendConfirmation.issuedPerHour,
  });
  if (!available) return "unavailable";
  const preview = await action.startsSends.preview(ctx, input);
  if (preview === null) return null;
  const token = mintSendConfirmationToken(deps.ids);
  const issued = await deps.executor.execute(scope, "issueSendConfirmation", {
    tokenHash: hashSendConfirmationToken(token),
    requestHash,
    bindingHash: sendBindingHash(requestHash, preview.bound),
    ...deps.sendConfirmation,
  });
  if (issued.status !== "issued") return "unavailable";
  return {
    preview: { action: action.name, ...preview.content },
    confirmation: { token, expiresAt: issued.expiresAt },
  };
}

const rateLimited = () =>
  new ActionError(
    "rate_limited",
    "this project has been issued its confirmation tokens for this hour; try again later",
  );

/**
 * Runs a call of an action that can start sends (ADR 0050), with its input
 * validated and the caller admitted for its project:
 *
 * - Without `confirmation`, it previews the call. A call that starts no sends
 *   runs at once; otherwise nothing is committed, and the answer is
 *   `confirmation_required` with the preview and a token.
 * - With `confirmation`, a retry of a call that already succeeded with that
 *   token gets its result again. Otherwise the handler runs with the token's
 *   claim, and its committing command checks and uses the token in the
 *   transaction of the commit.
 *
 * A committing command that refuses the claim answers `confirmation_invalid`,
 * here given a fresh preview and token.
 */
export async function runConfirmed(
  action: SendingAction,
  ctx: ApiActionContext<"project">,
  caller: ApiCaller,
  parsed: Record<string, unknown>,
): Promise<unknown> {
  const { confirmation: token, ...input } = parsed;
  const requestHash = sendRequestHash(credentialIdentity(caller), action.name, input);
  const done = (result: unknown) => ({ status: "done", result });

  const commit = async (claim: SendConfirmationClaim | null) => {
    try {
      return await action.handler({ ...ctx, confirmation: claim }, input);
    } catch (error) {
      if (!(error instanceof ActionError) || error.code !== "confirmation_invalid") throw error;
      throw await withFreshPreview(error);
    }
  };
  const withFreshPreview = async (refusal: ActionError) => {
    const fresh = await previewAndIssue(action, ctx, input, requestHash);
    return fresh === null || fresh === "unavailable"
      ? refusal
      : new ActionError(refusal.code, refusal.message, undefined, undefined, fresh);
  };

  if (token === undefined) {
    const issued = await previewAndIssue(action, ctx, input, requestHash);
    if (issued === null) return done(await commit(null));
    if (issued !== "unavailable") return { status: "confirmation_required", ...issued };
    // Over the limit, a call that starts no sends still runs; one that would is refused by its
    // committing command, which never commits without a token, and answers rate_limited.
    try {
      return done(await commit(null));
    } catch (error) {
      if (error instanceof ActionError && error.code === "confirmation_invalid") {
        throw rateLimited();
      }
      throw error;
    }
  }
  if (typeof token !== "string" || !isSendConfirmationToken(token)) {
    throw await withFreshPreview(
      new ActionError("confirmation_invalid", "the confirmation is not a confirmation token"),
    );
  }
  const claim = { tokenHash: hashSendConfirmationToken(token), requestHash };
  const { deps, scope } = ctx;
  const replay = await deps.executor.execute(scope, "findSendConfirmationReplay", claim);
  if (replay !== null) return done(await action.startsSends.replay(ctx, input, replay.reference));
  const output = await commit(claim);
  const reference = action.startsSends.resultReference(output);
  if (reference !== null) {
    await deps.executor.execute(scope, "recordSendConfirmationResult", {
      tokenHash: claim.tokenHash,
      reference,
    });
  }
  return done(output);
}
