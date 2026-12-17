// SPDX-License-Identifier: AGPL-3.0-only
import type { CommandEnv, ProjectCommand, ProjectTx } from "../ports";
import {
  SEND_CONFIRMATION_GRACE_MS,
  SEND_CONFIRMATION_RATE_WINDOW_MS,
  sendBindingHash,
  type SendConfirmationClaim,
} from "../send-confirmations/token";

/**
 * Stores a send confirmation token's hash, valid for `ttlMs` (ADR 0050). Tokens
 * that expired more than the grace period ago are deleted first, so the table
 * holds at most about an hour's issuance. Over `issuedPerHour` tokens in the
 * last hour, it writes nothing.
 */
export const issueSendConfirmation: ProjectCommand<
  {
    tokenHash: string;
    bindingHash: string;
    requestHash: string;
    ttlMs: number;
    issuedPerHour: number;
  },
  { status: "issued"; expiresAt: number } | { status: "rate_limited" }
> = async (tx, input, env) => {
  const now = env.clock.now();
  await tx.sendConfirmations.deleteExpiredBy(now - SEND_CONFIRMATION_GRACE_MS);
  const issued = await tx.sendConfirmations.countIssuedAfter(
    now - SEND_CONFIRMATION_RATE_WINDOW_MS,
  );
  if (issued >= input.issuedPerHour) return { status: "rate_limited" };
  const expiresAt = now + input.ttlMs;
  await tx.sendConfirmations.put({
    tokenHash: input.tokenHash,
    requestHash: input.requestHash,
    bindingHash: input.bindingHash,
    createdAt: now,
    expiresAt,
    usedAt: null,
    resultReference: null,
  });
  return { status: "issued", expiresAt };
};

/**
 * Whether the project may be issued another token now, checked before the
 * preview runs so a project over its limit costs no preview queries.
 * `issueSendConfirmation` checks again when it stores the token.
 */
export const sendConfirmationAvailable: ProjectCommand<{ issuedPerHour: number }, boolean> = async (
  tx,
  input,
  env,
) =>
  (await tx.sendConfirmations.countIssuedAfter(
    env.clock.now() - SEND_CONFIRMATION_RATE_WINDOW_MS,
  )) < input.issuedPerHour;

/**
 * The result reference of a used token, when the same call presents it again:
 * a retry of a confirming call that succeeded is answered from it. Null for
 * any other token or call.
 */
export const findSendConfirmationReplay: ProjectCommand<
  SendConfirmationClaim,
  { reference: string } | null
> = async (tx, claim) => {
  const stored = await tx.sendConfirmations.get(claim.tokenHash);
  if (stored?.usedAt == null || stored.resultReference === null) return null;
  if (stored.requestHash !== claim.requestHash) return null;
  return { reference: stored.resultReference };
};

/** Records what the call that used the token returned, for its retries. */
export const recordSendConfirmationResult: ProjectCommand<
  { tokenHash: string; reference: string },
  void
> = async (tx, input) => {
  const stored = await tx.sendConfirmations.get(input.tokenHash);
  if (stored?.usedAt == null) return;
  await tx.sendConfirmations.put({ ...stored, resultReference: input.reference });
};

/**
 * Checks, in a committing command's transaction, that `claim` presents a token
 * issued for this call and these bound values, unused and unexpired. Gives
 * `use`, which the command calls with its commit, or null: then the command
 * writes nothing and answers `confirmation_invalid`.
 */
export async function verifySendConfirmation(
  tx: ProjectTx,
  env: CommandEnv,
  claim: SendConfirmationClaim | null,
  bound: unknown,
): Promise<{ use(): Promise<void> } | null> {
  if (claim == null) return null;
  const now = env.clock.now();
  const stored = await tx.sendConfirmations.get(claim.tokenHash);
  if (stored === null || stored.usedAt !== null || stored.expiresAt <= now) return null;
  if (stored.bindingHash !== sendBindingHash(claim.requestHash, bound)) return null;
  return {
    use: async () => {
      // Single use holds even if another transaction used the token since `get`.
      if (!(await tx.sendConfirmations.markUsed(claim.tokenHash, now))) {
        throw new Error("the send confirmation token was used concurrently");
      }
    },
  };
}
