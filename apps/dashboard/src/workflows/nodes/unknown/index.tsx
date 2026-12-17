// SPDX-License-Identifier: AGPL-3.0-only
import { AuthorText, RawJson } from "../../AuthorText";
import { typeName, type RawObject, type StepProps } from "../../definition";
import type { UnknownNode } from "../contract";

function UnknownSummary({ step, knownLabel }: { step: RawObject; knownLabel: string | undefined }) {
  return knownLabel !== undefined ? (
    "Has fields this dashboard cannot read"
  ) : (
    <>
      Unknown step type <AuthorText mono>{typeName(step)}</AuthorText>
    </>
  );
}

/**
 * A step whose type this dashboard does not know, or whose fields it cannot read:
 * shown raw in both modes and never edited, so a save passes it on unchanged.
 */
export function UnknownStep({
  step,
  knownLabel,
}: StepProps<RawObject> & { knownLabel: string | undefined }) {
  return (
    <div className="step-content step-unknown">
      <p className="step-summary">
        {knownLabel !== undefined ? (
          <>This {knownLabel} step has fields this dashboard cannot read.</>
        ) : (
          <>
            Unknown step type <AuthorText mono>{typeName(step)}</AuthorText>
          </>
        )}
      </p>
      <p className="field-hint">This dashboard cannot show or edit it. Saving keeps it as it is.</p>
      <RawJson summary="Raw step" value={step} />
    </div>
  );
}

export const unknownNode: UnknownNode = { Summary: UnknownSummary, Content: UnknownStep };
