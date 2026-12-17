// SPDX-License-Identifier: AGPL-3.0-only
import type { RunLogEntry } from "../../project/project-client";
import { formatDateTimeToSecond } from "../../ui/format";
import { Table } from "../../ui/Table";
import { EmptyState } from "../../ui/states";
import { AuthorId } from "../../workflows";
import {
  LOG_REASON_WORDS,
  logStateWords,
  outcomeExplanations,
  parseOutcome,
} from "./message-codes";
import { CodeInWords } from "./message-status";

// The step log of the run a message belongs to: the message's outcomes and those of the run
// and its other steps, each `state` or `state:reason` (docs/architecture.md, glossary).

/** A step-log outcome in words; its state stays whole, and its reason wraps between words. */
function LogOutcome({ outcome }: { outcome: string }) {
  const { state, reason } = parseOutcome(outcome);
  const stateWords = logStateWords(state, reason);
  const after = reason === null ? "" : ": ";
  return (
    <span className="message-state log-outcome">
      {stateWords === null ? (
        <span className="mono">{`${state}${after}`}</span>
      ) : (
        <span>{`${stateWords}${after}`}</span>
      )}
      {reason === null ? null : <CodeInWords code={reason} words={LOG_REASON_WORDS} />}
    </span>
  );
}

/**
 * The run's log as a table, in the order the server wrote it: when, the outcome with a muted
 * line under it that explains it (none for an outcome this build does not know), and the step.
 * The outcome comes before the step, so it stays in view where a narrow screen scrolls the
 * table. `ownStepId` is the step of the message on screen, whose entries are set apart.
 */
export function StepLog({ entries, ownStepId }: { entries: RunLogEntry[]; ownStepId: string }) {
  const explanations = outcomeExplanations(entries);
  return (
    <div className="stack-tight">
      <Table
        caption="Step log"
        columns={["At", "Outcome", "Step"]}
        rows={entries.map((entry, index) => {
          const own = entry.stepId === ownStepId;
          const outcome = <LogOutcome outcome={entry.outcome} />;
          const explanation = explanations[index]!;
          const step = <AuthorId>{entry.stepId}</AuthorId>;
          return [
            <span className="numeric">{formatDateTimeToSecond(entry.at)}</span>,
            <>
              {own ? <strong className="own-step">{outcome}</strong> : outcome}
              {explanation === null ? null : (
                <>
                  {/* So a screen reader does not run the outcome into its explanation. */}
                  <span className="visually-hidden">. </span>
                  <span className="outcome-explanation">{explanation}</span>
                </>
              )}
            </>,
            own ? <strong className="own-step">{step}</strong> : step,
          ];
        })}
        empty={
          <EmptyState title="No log entries">
            The run this message belongs to has no log entries to show.
          </EmptyState>
        }
      />
      {entries.length === 0 ? null : (
        <p className="muted">
          Every step of the run this message belongs to, in the order it happened; the entries of
          this message&apos;s step are in bold.
        </p>
      )}
    </div>
  );
}
