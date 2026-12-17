// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, type ComponentType, type ReactNode } from "react";
import type {
  Customer,
  EmailPreview,
  EmailPreviewInput,
  EmailPart,
  EmailPreviewLocation,
  TrackedEvent,
} from "../../project/project-client";
import type { Issue, RawObject, StepProps } from "../definition";

// The contract every node type of a workflow meets (ADR 0065). A node type is a module in
// `nodes/<type>/` that depends only on this contract, `../definition`, the shared building
// blocks (`../fields`, `../AuthorText`, `../InLive`) and `src/ui/`; `nodes/registry.tsx` is the
// one list of them, and the only file that imports one. The views that draw a workflow, such as
// the chain, draw steps through the registry and `../step-views` and never import a node type.

/** What a step's panel content takes: the step props, and whether to show a long body whole. */
export type ContentProps<S> = StepProps<S> & { fullBody?: boolean; focusIssue?: Issue };

/** One way on from a step that decides: its label on the line, and what it means in words. */
export interface Way {
  /** On the line in the diagram: "Met". */
  readonly label: string;
  /** In words, where the line has no room: "Met: the run continues". */
  readonly words: string;
}

/** A step type: how its node and its panel show a step of it, and how to make a new one. */
export interface StepNode<S extends RawObject> {
  /** The step's `type` in the definition, as core names it, such as `send_email`. */
  readonly type: S["type"] & string;
  /** Whether a step of this type sends email, which a workflow's summary counts. */
  readonly sends?: boolean;
  /** Runs can wait at this step until their next wake. */
  readonly waits?: boolean;
  /** The type in the dashboard's words, as its node names it: "Send email". */
  readonly label: string;
  /** One line about what the step does, where a step type is chosen. */
  readonly about: string;
  /** The fields the type has; any other field is shown raw and kept. */
  readonly fields: readonly string[];
  /**
   * The ways on from a step that decides, in words: the line that goes on to the next step,
   * and the way the run ends instead. Absent for a step that always goes on.
   */
  readonly split?: { readonly continues: Way; readonly ends: Way };
  /** Whether the run always ends at this step, as at an exit, so no step after it runs. */
  readonly endsRun?: boolean;
  /** The step as this type with the fields it needs, or null to show it raw. */
  read(step: RawObject): S | null;
  /**
   * A new step with this ID. Fields with no sensible default are empty, so the server reports
   * them when the definition is saved.
   */
  create(id: string): S;
  /** The step as one item of a list, in words only, with no author text: "a wait of 3 days". */
  inWords(step: S): string;
  /** A step of this type the dashboard cannot read, as one item of a list. */
  readonly unreadableInWords: string;
  /** The step's one line on its node: the wait, the condition, the subject, or what it is. */
  Summary(props: { step: S }): ReactNode;
  /** A line under the node's name, such as a send step's sender; null for none. */
  detail?(step: S): ReactNode;
  /** The step in full in its panel: read-only in view mode, as fields in edit mode. */
  Content(props: ContentProps<S>): ReactNode;
}

/**
 * A node type as a list of node types holds it, whatever its step type. It is sound because a
 * node's `Summary`, `detail`, `inWords` and `Content` are only given a step its own `read`
 * returned.
 */
export function anyStepNode<S extends RawObject>(node: StepNode<S>): StepNode<RawObject> {
  return node as unknown as StepNode<RawObject>;
}

/** The trigger: the one node every workflow starts with. */
export interface TriggerNode {
  /** The fields the trigger has; any other field is shown raw and kept. */
  readonly fields: readonly string[];
  /** Whether the dashboard can read the trigger, so it does not show it raw. */
  readable(trigger: RawObject): boolean;
  /** The trigger's one line: on its node, and at the top of its content. */
  Summary(props: { trigger: RawObject }): ReactNode;
  Content(props: StepProps<RawObject>): ReactNode;
}

/**
 * A step the dashboard cannot read: of a type it does not know, or of a known type with fields
 * it cannot read, whose type is then named by `knownLabel`.
 */
export interface UnknownNode {
  Summary(props: { step: RawObject; knownLabel: string | undefined }): ReactNode;
  Content(props: StepProps<RawObject> & { knownLabel: string | undefined }): ReactNode;
}

export type {
  Customer,
  EmailPart,
  EmailPreviewLocation,
  EmailPreview,
  EmailPreviewInput,
  TrackedEvent,
};

/**
 * The selected workflow definition supplies the preview capability (ADR 0072). The activation
 * confirmation shows authored fields and receives no preview capability.
 */
export interface EmailPreviewSource {
  /** The immutable workflow version in view, or null for the editable draft. */
  readonly savedVersion: number | null;
  /** The event that starts the workflow, whose events of a customer the preview offers; null with none. */
  readonly triggerEvent: string | null;
  /** The content as one customer would get it (`emails.preview`). */
  preview(input: EmailPreviewInput): Promise<EmailPreview>;
  /** The customer of this external ID, or else of this email; null when the project has neither. */
  findCustomer(idOrEmail: string): Promise<Customer | null>;
  /** The customer's newest events of the trigger event, from the newest page with a match. */
  triggerEvents(customerId: string, signal: AbortSignal): Promise<TrackedEvent[]>;
  /** Why a call failed, in the dashboard's words, for the line that says so. */
  failureWords(error: unknown): string;
}

/** Opens a newly selected diagram step directly on the preview tab. */
export const InitialEmailPreviewContext = createContext(false);

export const EmailPreviewContext = createContext<EmailPreviewSource | null>(null);

export interface AudienceFieldProps {
  value: string;
  onChange: (id: string) => void;
  issues: readonly Issue[];
}

/** The dashboard supplies the current project's saved audiences to an editable trigger. */
export const AudienceFieldContext = createContext<ComponentType<AudienceFieldProps> | null>(null);
