// SPDX-License-Identifier: AGPL-3.0-only
import type { Run } from "../../project/project-client";
import { Status, type StatusTone } from "../../ui/Status";
import { LOG_REASON_WORDS } from "../messages/message-codes";
import { CodeInWords } from "../messages/message-status";

// A run's status as a mark and a word (ADR 0061). A run in the workflow now waits, and a
// quarantined one waits too but never moves on, so it reads Quarantined with the danger dot,
// never Waiting and never amber, which is for approval only. A waiting or ended run has the
// neutral dot, not a ring, which is Draft's (DESIGN.md, Shape); a failed one has the danger dot, and an exit or failure says why, in the words the step log and the
// step counts use. A status this build does not know is shown as the API gives it, in mono.

const STATUS_WORDS: Record<Run["status"], [words: string, tone: StatusTone]> = {
  // No stored run is active (ADR 0061); the API's type keeps it, so a run ever stored so reads.
  active: ["Active", "filled"],
  waiting: ["Waiting", "filled"],
  completed: ["Completed", "filled"],
  exited: ["Exited", "filled"],
  failed: ["Failed", "danger"],
};

/** Whether the run waits at its step but no longer advances: its wake failed too often. */
export function isQuarantined(run: Pick<Run, "status" | "quarantinedAt">): boolean {
  return run.status === "waiting" && run.quarantinedAt !== null;
}

/** The run's status, with the reason it exited or failed. */
export function RunStatus({ run }: { run: Run }) {
  if (isQuarantined(run)) return <Status tone="danger">Quarantined</Status>;
  const after = run.reason === null ? "" : ": ";
  return (
    <span className="run-status">
      {Object.hasOwn(STATUS_WORDS, run.status) ? (
        <Status
          tone={STATUS_WORDS[run.status][1]}
        >{`${STATUS_WORDS[run.status][0]}${after}`}</Status>
      ) : (
        <span className="mono">{`${run.status}${after}`}</span>
      )}
      {run.reason === null ? null : <CodeInWords code={run.reason} words={LOG_REASON_WORDS} />}
    </span>
  );
}
