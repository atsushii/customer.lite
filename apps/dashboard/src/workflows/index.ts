// SPDX-License-Identifier: AGPL-3.0-only
// Workflow definitions as a flow of steps, to view or edit (DESIGN.md, "Workflow steps").
// Props only: the pages that use them read and save through the API client.
export { AuthorId, AuthorText, RawJson } from "./AuthorText";
export {
  isDefinitionIssue,
  type FlowDefinition,
  type Issue,
  type KnownStep,
  type Mode,
  type RawObject,
  type SaveIssues,
  type StepOf,
  type StepProps,
  type StepType,
  type WorkflowDefinition,
} from "./definition";
export { ConditionStep, DelayStep, ExitStep, SendEmailStep } from "./nodes/registry";
export { StepSummary, TriggerStep, TriggerSummary, UnknownStep } from "./step-views";
export type { StepRequest } from "./ChainView";
export { ActivationRows, InShort, InShortRows } from "./InShort";
export { WorkflowFlow, type FlowProps } from "./WorkflowFlow";
export { WorkflowViews } from "./WorkflowViews";
