// SPDX-License-Identifier: AGPL-3.0-only
import type { StepOf, StepType } from "./definition";

interface StepPreset {
  readonly key: string;
  readonly label: string;
  readonly about?: string;
  readonly step: Omit<StepOf<"delay">, "id"> | Omit<StepOf<"condition">, "id">;
}

const WAIT_TIMES = [
  ["15 minutes", 900],
  ["1 hour", 3_600],
  ["1 day", 86_400],
  ["3 days", 259_200],
  ["7 days", 604_800],
] as const;

/** Editable starting values for existing step types. Only the resulting step is saved. */
export const STEP_PRESETS: readonly StepPreset[] = [
  ...WAIT_TIMES.map(([length, seconds]): StepPreset => ({
    key: `wait-${seconds}`,
    label: `Wait ${length}`,
    step: { type: "delay", seconds },
  })),
  {
    key: "trial-plan",
    label: "Trial plan",
    about: "Continues only when plan equals trial.",
    step: { type: "condition", attribute: "plan", operator: "equals", value: "trial" },
  },
  {
    key: "pro-plan",
    label: "Pro plan",
    about: "Continues only when plan equals pro.",
    step: { type: "condition", attribute: "plan", operator: "equals", value: "pro" },
  },
  {
    key: "first-name-present",
    label: "First name present",
    about: "Continues only when firstName has a value.",
    step: { type: "condition", attribute: "firstName", operator: "exists" },
  },
  {
    key: "first-name-missing",
    label: "First name missing",
    about: "Continues only when firstName has no value.",
    step: { type: "condition", attribute: "firstName", operator: "not_exists" },
  },
  {
    key: "company-present",
    label: "Company present",
    about: "Continues only when company has a value.",
    step: { type: "condition", attribute: "company", operator: "exists" },
  },
];

export type StepChoice = StepType | StepPreset;
