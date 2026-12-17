// SPDX-License-Identifier: AGPL-3.0-only
// The step of a `check_verification` job, kept in the job row's `step` column: the phase, the
// polls made, and whether the window's one MAIL FROM repair was made, as `dns`, `poll:3`, or
// `probe`, with `+repaired` once it was.

/** Where the job is: our DNS check, a poll, or the credential probe after a refused read. */
export interface VerificationStep {
  phase: "dns" | "poll" | "probe";
  /** Polls made so far, which space the next. */
  polls: number;
  /** Whether this window's one MAIL FROM repair was made. */
  repaired: boolean;
}

const REPAIRED = "+repaired";

export function parseVerificationStep(step: string | null): VerificationStep {
  const raw = step ?? "dns";
  const repaired = raw.endsWith(REPAIRED);
  const base = repaired ? raw.slice(0, -REPAIRED.length) : raw;
  if (base === "dns" || base === "probe") return { phase: base, polls: 0, repaired };
  const poll = /^poll:(\d+)$/.exec(base);
  if (poll !== null) return { phase: "poll", polls: Number(poll[1]), repaired };
  throw new Error("a check_verification job in an unknown step");
}

export function formatVerificationStep(step: VerificationStep): string {
  const base = step.phase === "poll" ? `poll:${step.polls}` : step.phase;
  return step.repaired ? `${base}${REPAIRED}` : base;
}

/** The first step of a verification: our DNS check, the repair still to make or made. */
export function firstVerificationStep(repaired: boolean): string {
  return formatVerificationStep({ phase: "dns", polls: 0, repaired });
}
