// SPDX-License-Identifier: AGPL-3.0-only
import type { StepOf, StepProps } from "../../definition";
import type { StepNode } from "../contract";

type Exit = StepOf<"exit">;

export function ExitStep(_props: StepProps<Exit>) {
  return (
    <div className="step-content">
      <p className="step-summary">The run exits here.</p>
    </div>
  );
}

export const exitNode: StepNode<Exit> = {
  type: "exit",
  label: "Exit",
  about: "Ends the run here.",
  fields: ["id", "type"],
  endsRun: true,
  read: (step) => step as Exit,
  create: (id) => ({ id, type: "exit" }),
  inWords: () => "an exit",
  unreadableInWords: "an Exit step this dashboard cannot read",
  Summary: () => "The run exits here",
  Content: ExitStep,
};
