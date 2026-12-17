// SPDX-License-Identifier: AGPL-3.0-only
import { OCCURRENCE_STATES } from "../records";
import { z } from "zod";
import { API_KEY_USE_INTERVAL_MS } from "../auth";
import { workflowDefinitionSchema } from "../engine/definition";
import type {
  DeliveryMetrics,
  SendingState,
  WorkflowDetail,
  WorkflowView as WorkflowRecordView,
} from "../commands";
import {
  isSendingDefinition,
  SEND_APPROVAL_STATUSES,
  type SendApprovalStatus,
} from "../approvals/status";
import { MESSAGE_FACTS, type MessageFacts } from "../messages/facts";
import { DELIVERY_STATUSES, MESSAGE_STATES } from "../messages/states";
import {
  MESSAGE_VIEW_REASONS,
  messageViewReason,
  viewReasonCounts,
} from "../messages/view-reasons";
import {
  SENDING_DOMAIN_FAILURE_VIEW_REASONS,
  sendingDomainFailureViewReason,
} from "../sending-domains/view-reasons";
import type { MessageListItem } from "../messages/list";
import {
  MAX_SEND_ATTEMPTS,
  messageRetry,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  UNAVAILABLE_RETRY_WINDOW_MS,
} from "../messages/retries";
import type { ProvisionedDomain } from "../ports";
import type { EngagementRecord } from "../records";
import {
  SENDING_DOMAIN_MANAGERS,
  SENDING_DOMAIN_REMOVAL_REASONS,
  SENDING_DOMAIN_STATUSES,
  SENDING_DOMAIN_WAITING_REASONS,
  WORKSPACE_ROLES,
  WEBHOOK_ENDPOINT_SETTINGS,
  type ApiKeyRecord,
  type ChangeRecord,
  type WorkspaceChangeRecord,
  type CustomerRecord,
  type EventRecord,
  type InvitationRecord,
  type MemberRecord,
  type MemberWorkspaceRecord,
  UNKNOWN_WORKFLOW,
  type ProjectRecord,
  RUN_STATUSES,
  type RunRecord,
  type SendApprovalRecord,
  type WorkflowRecord,
  type WorkflowVersionRecord,
  type WorkspaceRecord,
} from "../records";
import type { DeliveryFigures } from "../reports/delivery-figures";
import type { DeliveryReport, GroupFigures } from "../reports/delivery-report";
import { REPORT_DIMENSIONS } from "../reports/message-counts";
import { REPORT_INTERVALS, type ReportBucket } from "../reports/period";
import type { Rate } from "../reports/rate";
import type { StepFigures, VersionFigures, WorkflowReport } from "../reports/workflow-report";
import type { TrackingSettings } from "../tracking/settings";
import { SEND_STEP_WARNINGS } from "../workflows/send-step-warnings";
import { shownRecords } from "../sending-domains/shown-records";
import { structuralSchema } from "./structural-schema";

// API representations and their output schemas. Internal bookkeeping (wake
// failures, quarantine, message content) stays out, except a run's quarantinedAt:
// a run list shows when a waiting run was quarantined (ADR 0061), so a run that
// no longer advances is not taken for one that waits. Each `to…View` returns the
// schema's input type, so a record field the schema does not declare fails to compile.

const timestamp = z.number().int().describe("Milliseconds since the Unix epoch.");
const reentryPolicy = z.enum(["no-while-active"]);

/** A customer attribute's or an event property's value. */
const attributeValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const customerViewSchema = z.object({
  id: z.string(),
  email: z.string().nullable(),
  attributes: z.record(z.string(), attributeValue),
  unsubscribed: z.boolean(),
  unsubscribedAt: timestamp.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export function toCustomerView(c: CustomerRecord): z.input<typeof customerViewSchema> {
  return {
    id: c.id,
    email: c.email,
    attributes: c.attributes,
    unsubscribed: c.unsubscribedAt !== null,
    unsubscribedAt: c.unsubscribedAt,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

/** The longest properties JSON, in characters, that a listed event shows. */
export const EVENT_PROPERTIES_VIEW_LIMIT = 2_048;

/**
 * An event as `events.list` shows it. The idempotency key is left out: it is
 * the caller's retry token, not part of the event. Properties are bounded, so a
 * page stays small enough for an assistant's context.
 */
export const eventViewSchema = z.object({
  id: z.string(),
  customerId: z.string().describe("The customer's external ID."),
  name: z.string(),
  properties: z
    .record(z.string(), attributeValue)
    .nullable()
    .describe(
      `The event's properties; null when their JSON is longer than ${EVENT_PROPERTIES_VIEW_LIMIT} characters.`,
    ),
  propertiesOmitted: z
    .boolean()
    .describe("Whether the properties were left out for their size (then `properties` is null)."),
  receivedAt: timestamp,
});

export function toEventView(e: EventRecord): z.input<typeof eventViewSchema> {
  const omitted = JSON.stringify(e.properties).length > EVENT_PROPERTIES_VIEW_LIMIT;
  return {
    id: e.id,
    customerId: e.customerId,
    name: e.name,
    properties: omitted ? null : e.properties,
    propertiesOmitted: omitted,
    receivedAt: e.receivedAt,
  };
}

/**
 * A saved workflow definition as it is read back: the structure of
 * `workflowDefinitionSchema`, derived from it, so every step type and field the
 * input accepts is read back, without the limits and refinements that may
 * since have been tightened.
 */
export const workflowDefinitionViewSchema = structuralSchema(workflowDefinitionSchema);

/** A workflow's own tracking (ADR 0046, amendment of 2026-11-23), outside its versions. */
export const workflowTrackingViewSchema = z
  .object({
    opens: z
      .boolean()
      .describe(
        "false: open tracking is off for this workflow; true: it follows the project, so it is on only if the project's is.",
      ),
    clicks: z
      .boolean()
      .describe(
        "false: click tracking is off for this workflow; true: it follows the project, so it is on only if the project's is.",
      ),
  })
  .describe(
    "The workflow's own open and click tracking, changed by an admin with workflows.setTracking and applied at once, " +
      "without a new version. It can only turn tracking off: true follows the project's settings (projects.getTracking), " +
      "and a send step's tracking or a customer's trackingOptOut attribute can still turn it off for a message.",
  );

// The principals that call the API: a key, a signed-in user, or a user's MCP connection.
const callerPrincipalSchemas = [
  z.object({ kind: z.literal("project_key"), id: z.string().describe("The API key's ID.") }),
  z.object({ kind: z.literal("user"), id: z.string().describe("The signed-in user's ID.") }),
  z.object({
    kind: z.literal("grant"),
    id: z.string().describe("The MCP connection's grant ID."),
    userId: z.string().describe("The user whose connection it is."),
  }),
] as const;

/** Who made a change (ADR 0057), by ID: never a key, a secret, or an address. */
const principalRefSchema = z
  .discriminatedUnion("kind", [
    ...callerPrincipalSchemas,
    z.object({
      kind: z.literal("approver"),
      id: z
        .string()
        .describe(
          "The approver who decided through their link: their user ID, where the workspace's admins are the approvers.",
        ),
    }),
  ])
  .describe("Who made the change.");

/** A pause the user set (ADR 0044), on a workflow or on all sending of the project. */
function userPauseViewSchema(of: "workflow" | "project") {
  return z.object({
    at: timestamp.describe(
      of === "workflow"
        ? "When the workflow was paused."
        : "When the project's sending was paused.",
    ),
    by: z.discriminatedUnion("kind", [...callerPrincipalSchemas]).describe("Who paused it."),
  });
}

export const workflowViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.enum(["draft", "active", "stopped"]),
  latestVersion: z.number().int().describe("The last version saved, whose definition this is."),
  liveVersion: z
    .number()
    .int()
    .nullable()
    .describe("The version new runs start on; null until the workflow is first activated."),
  activationEpoch: z.number().int(),
  reentryPolicy,
  tracking: workflowTrackingViewSchema,
  paused: userPauseViewSchema("workflow")
    .nullable()
    .describe(
      "The pause of the workflow's sending, set by workflows.pause and cleared only by workflows.resume; null while not paused. " +
        "While paused, its runs keep running and each message they reach waits as waiting:paused instead of being sent; " +
        "a message still waiting 72 hours after it first waited is skipped as skipped:paused. " +
        "sending.pause pauses every workflow's sending at once, whatever this says (sending.get).",
    ),
  definition: workflowDefinitionViewSchema,
  createdAt: timestamp,
  updatedAt: timestamp,
});

const sendStepWarningDescription =
  "body_looks_like_html: the step has no html and its body has HTML tags, which the recipient sees as written; " +
  "put the HTML in html and keep body as plain text. tracking_needs_html: the step has no html while it tracks " +
  "opens or clicks, by the project's and the workflow's tracking settings as they are now and the step's own " +
  "tracking, and nothing can be tracked without an html; add an html, or turn the step's tracking off for a " +
  "deliberately plain-text email. template_syntax_sent_as_written: the step's subject, body, or html has a Liquid or " +
  "Jinja tag such as {% if %}, which the recipient sees as written, since only output tags such as " +
  "{{ customer.first_name }} are filled in; write the text every recipient should read. None refuses the save or the activation.";

/** A warning on one send step (ADR 0054, amendments of 2026-11-24). */
export const sendStepWarningCodeSchema = z.enum(SEND_STEP_WARNINGS);

/** `workflows.upsert`'s answer: the workflow, and the warnings on the send steps it saved. */
export const savedWorkflowViewSchema = workflowViewSchema.extend({
  warnings: z
    .array(z.object({ stepId: z.string(), code: sendStepWarningCodeSchema }))
    .describe(
      `Warnings on the saved definition's send steps, in step order. ${sendStepWarningDescription}`,
    ),
});

/** A workflow's own fields as every workflow view shows them, without a definition. */
function toWorkflowFields(
  w: WorkflowRecord,
): Omit<z.input<typeof workflowViewSchema>, "definition"> {
  return {
    id: w.id,
    name: w.name,
    status: w.status,
    latestVersion: w.latestVersion,
    liveVersion: w.liveVersion,
    activationEpoch: w.activationEpoch,
    reentryPolicy: w.reentryPolicy,
    tracking: { opens: w.tracking.opens, clicks: w.tracking.clicks },
    paused: w.paused && { at: w.paused.at, by: w.paused.by },
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
  };
}

export function toWorkflowView(w: WorkflowRecordView): z.input<typeof workflowViewSchema> {
  return { ...toWorkflowFields(w), definition: w.definition };
}

/**
 * A version of a workflow: its number, when it was saved, the hash an approval
 * binds, whether it sends email (so activating it needs a confirmed preview, and an approval
 * where the workspace requires one), and its definition.
 */
export const workflowVersionViewSchema = z.object({
  workflowId: z.string(),
  version: z.number().int(),
  definitionHash: z
    .string()
    .describe("SHA-256 of the version's RFC 8785 canonical definition, which an approval binds."),
  sendsEmail: z.boolean().describe("Whether it has a send_email step."),
  definition: workflowDefinitionViewSchema,
  createdAt: timestamp.describe("When the version was saved."),
});

export function toWorkflowVersionView(
  v: WorkflowVersionRecord,
): z.input<typeof workflowVersionViewSchema> {
  return {
    workflowId: v.workflowId,
    version: v.version,
    definitionHash: v.definitionHash,
    sendsEmail: isSendingDefinition(v.definition),
    definition: v.definition,
    createdAt: v.createdAt,
  };
}

/** A version in a list of versions: the version view without its definition. */
export const workflowVersionSummaryViewSchema = workflowVersionViewSchema.omit({
  definition: true,
});

export function toWorkflowVersionSummaryView(
  v: WorkflowVersionRecord,
): z.input<typeof workflowVersionSummaryViewSchema> {
  const { definition: _, ...summary } = toWorkflowVersionView(v);
  return summary;
}

/** A rate with its count, its denominator, and the denominator's name (ADR 0047, see ../reports/rate). */
export const rateViewSchema = z.object({
  count: z.number().int(),
  outOf: z.number().int(),
  of: z.string().describe("What `outOf` counts, such as `sent`."),
  value: z.number().nullable().describe("`count / outOf`, from 0 to 1; null when `outOf` is 0."),
});

/** One interval of a report's period (see ../reports/period). */
export const reportIntervalViewSchema = z.object({
  start: timestamp,
  end: timestamp,
  date: z
    .string()
    .describe("The interval's first date in the report's time zone; a week's Monday."),
  partial: z
    .boolean()
    .describe("The period starts after the interval does or ends before it does."),
});

const count = z.number().int();

/** The sending figures of a set of messages (see ../reports/delivery-figures). */
const deliveryFiguresViewSchema = z.object({
  messages: count.describe("Every message counted, in any state."),
  sent: count.describe(
    "Messages with a Send event from the provider, billed or not. Not the billing figure: that is billableEmails.",
  ),
  delivered: count.describe("Messages with a delivery, sent or not."),
  bounced: count.describe("Messages with a permanent bounce, sent or not."),
  complained: count.describe("Messages with a complaint, sent or not."),
  clickTracked: count.describe(
    "Sent messages with at least one link rewritten to the tracker: the denominator of the human click rate.",
  ),
  clicks: count.describe("Of clickTracked, those with a recorded click, a machine's included."),
  humanClicks: count.describe(
    "Of clickTracked, those with a recorded click not taken for a machine's (a scanner, a prefetch, a burst). An estimate: the scanner list holds no user agents yet, so a link scanner that sends a browser's user agent counts as a person.",
  ),
  openTracked: count.describe(
    "Sent messages that went out with the open pixel: the denominator of the human open rate.",
  ),
  opens: count.describe("Of openTracked, those with a recorded open, a machine's included."),
  humanOpens: count.describe(
    "Of openTracked, those with a recorded open not taken for a machine's (Apple's mail proxy, a scanner, a prefetch). An estimate: an open in Apple Mail with Protect Mail Activity or Hide IP Address on is taken for the proxy's, so Apple Mail readers are undercounted.",
  ),
  rates: z.object({
    delivery: rateViewSchema,
    bounce: rateViewSchema,
    complaint: rateViewSchema,
    humanClick: rateViewSchema.describe("humanClicks over clickTracked."),
    humanOpen: rateViewSchema.describe(
      "humanOpens over openTracked. An estimate that undercounts Apple Mail readers: see opens_unreliable.",
    ),
    machineOpenShare: rateViewSchema.describe(
      "Of opens, the messages only a machine opened (opens minus humanOpens). Apple's mail proxy is usually most of it.",
    ),
  }),
  deliveryOutcomes: z
    .object({ problem: count, delivered_ok: count, pending: count })
    .describe(
      "Each sent message's one outcome, the first that applies: problem (bounced, complained, or rejected), delivered_ok (delivered, with none of those), pending (nothing final yet). They add up to sent.",
    ),
  skipped: z
    .record(z.string(), count)
    .describe(
      "Skipped messages by reason, as a message's reason (messages.get) names it; a reason with none is left out.",
    ),
  failed: z
    .record(z.string(), count)
    .describe(
      "Failed messages by reason, as a message's reason (messages.get) names it, such as rejected or unavailable; a reason with none is left out.",
    ),
});

const intervalFiguresViewSchema = reportIntervalViewSchema.extend(deliveryFiguresViewSchema.shape);

const deliveryReportViewSchema = z.object({
  from: timestamp,
  to: timestamp,
  interval: z.enum(REPORT_INTERVALS),
  groupBy: z.enum(REPORT_DIMENSIONS).nullable(),
  total: deliveryFiguresViewSchema,
  intervals: z
    .array(intervalFiguresViewSchema)
    .describe("Per day or week; none for interval none."),
  groups: z
    .array(
      deliveryFiguresViewSchema.extend({
        workflowId: z
          .string()
          .nullable()
          .describe(
            "Null for messages of no known workflow, whose run was gone when workflows were first recorded.",
          ),
        version: z
          .number()
          .int()
          .nullable()
          .describe("Set when grouped by version; null in the group of no known workflow."),
        stepId: z.string().nullable().describe("Set when grouped by step."),
        intervals: z.array(intervalFiguresViewSchema),
      }),
    )
    .describe(
      "Per group with messages in the period, every one of them; none without groupBy. Filter by workflowId to keep it short.",
    ),
  caveats: z
    .array(z.string())
    .describe(
      "What to keep in mind reading the report: versions_not_concurrent, when grouped by version, because versions run at different times and a difference between them is not evidence that the change caused it; and opens_unreliable, always, because open figures are estimates: an open in Apple Mail with Protect Mail Activity or Hide IP Address on cannot be told apart from Apple's mail proxy, which fetches images whether or not the message is read, so it counts as a machine's and humanOpens undercounts Apple Mail readers; and a mail app that blocks images reports no open at all.",
    ),
});

export const metricsViewSchema = z.object({
  billableEmails: count.describe("The ledger's billable emails: Send events, minus reversals."),
  delivered: count.describe("Every retained message with a delivery, sent or not."),
  bounced: count.describe("Every retained message with a permanent bounce, sent or not."),
  complained: count.describe("Every retained message with a complaint, sent or not."),
  timezone: z.string().describe("The time zone the report's days and weeks are counted in."),
  report: deliveryReportViewSchema
    .nullable()
    .describe("The period's figures; null without from and to."),
});
type MetricsView = z.input<typeof metricsViewSchema>;

const stepFiguresViewSchema = z.object({
  stepId: z.string(),
  // A step type added without its name here fails to compile in toWorkflowMetricsView.
  type: z.enum(["delay", "condition", "send_email", "exit", "if_else"]),
  reached: count.describe(
    "The runs started in the period that reached the step: the step's denominator is the version's runs.started.",
  ),
  waiting: count.describe("Those runs waiting at the step now."),
  exitedBy: z
    .record(z.string(), count)
    .describe("Those runs that exited at the step, by reason; a reason with none is left out."),
  failedBy: z
    .record(z.string(), count)
    .describe("Those runs that failed at the step, by reason; a reason with none is left out."),
  delivery: deliveryFiguresViewSchema
    .optional()
    .describe(
      "A send step's figures of those runs' messages there, however late they were sent; absent for other steps.",
    ),
});

const versionFiguresViewSchema = z.object({
  version: z.number().int(),
  firstRunAt: timestamp.describe(
    "When the version's earliest retained run started, inside the period or not; a rollback to the version does not move it. Read as when the version went live.",
  ),
  runs: z
    .object({
      started: count.describe("The version's runs started in the period."),
      active: count,
      waiting: count,
      completed: count,
      exited: count,
      failed: count,
    })
    .describe("Those runs, and how many of them are in each status now."),
  exitedBy: z
    .record(z.string(), count)
    .describe("Exited runs by reason, such as condition_not_met; a reason with none is left out."),
  failedBy: z
    .record(z.string(), count)
    .describe("Failed runs by reason; a reason with none is left out."),
  steps: z
    .array(stepFiguresViewSchema)
    .describe("Every step of the version, in its definition's order, reached or not."),
});

export const workflowMetricsViewSchema = z.object({
  workflowId: z.string(),
  from: timestamp,
  to: timestamp,
  cohort: z
    .literal("runs_started")
    .describe("The period selects the runs that started in it, and those runs' messages."),
  versions: z
    .array(versionFiguresViewSchema)
    .describe("Each version with a run started in the period, the earliest version first."),
  caveats: z
    .array(z.string())
    .describe(
      "What to keep in mind reading the report: versions_not_concurrent, because versions run at different times and a difference between them is not evidence that the change caused it; and opens_unreliable, always, because open figures are estimates: an open in Apple Mail with Protect Mail Activity or Hide IP Address on cannot be told apart from Apple's mail proxy, which fetches images whether or not the message is read, so it counts as a machine's and humanOpens undercounts Apple Mail readers; and a mail app that blocks images reports no open at all.",
    ),
});

// The output schema strips what it does not list, at every depth, so each report object's view lists
// exactly the fields of its type: a figure added in core without a view field fails to compile here.
type SameKeys<A, B> = [Exclude<keyof A, keyof B>, Exclude<keyof B, keyof A>] extends [never, never]
  ? true
  : false;
type ReportView = z.input<typeof deliveryReportViewSchema>;
type FiguresView = z.input<typeof deliveryFiguresViewSchema>;
export const reportViewKeysMatch: [
  SameKeys<DeliveryReport, ReportView>,
  SameKeys<DeliveryFigures, FiguresView>,
  SameKeys<DeliveryFigures["rates"], FiguresView["rates"]>,
  SameKeys<Rate<"sent">, FiguresView["rates"]["delivery"]>,
  SameKeys<DeliveryFigures["deliveryOutcomes"], FiguresView["deliveryOutcomes"]>,
  SameKeys<ReportBucket & DeliveryFigures, ReportView["intervals"][number]>,
  SameKeys<GroupFigures, ReportView["groups"][number]>,
  SameKeys<WorkflowReport, WorkflowReportView>,
  SameKeys<VersionFigures, WorkflowReportView["versions"][number]>,
  SameKeys<VersionFigures["runs"], WorkflowReportView["versions"][number]["runs"]>,
  SameKeys<StepFigures, WorkflowReportView["versions"][number]["steps"][number]>,
] = [true, true, true, true, true, true, true, true, true, true, true];
type WorkflowReportView = z.input<typeof workflowMetricsViewSchema>;

/** Figures as users see them: skipped and failed messages by the reason messages show (ADR 0077). */
function toFiguresView<F extends DeliveryFigures>(f: F): F {
  return { ...f, skipped: viewReasonCounts(f.skipped), failed: viewReasonCounts(f.failed) };
}

export function toWorkflowMetricsView(report: WorkflowReport): WorkflowReportView {
  return {
    ...report,
    versions: report.versions.map((v) => ({
      ...v,
      steps: v.steps.map((step) =>
        step.delivery === undefined ? step : { ...step, delivery: toFiguresView(step.delivery) },
      ),
    })),
  };
}

export function toMetricsView(m: DeliveryMetrics): MetricsView {
  const report =
    m.report === null
      ? null
      : {
          ...m.report,
          total: toFiguresView(m.report.total),
          intervals: m.report.intervals.map(toFiguresView),
          groups: m.report.groups.map((g) => ({
            ...toFiguresView(g),
            intervals: g.intervals.map(toFiguresView),
          })),
        };
  // A metric the command adds without a view field fails to compile here instead of being dropped.
  const view: MetricsView & Record<Exclude<keyof DeliveryMetrics, keyof MetricsView>, never> = {
    ...m,
    report,
  };
  return view;
}

/** A message's first-time facts (ADR 0047): when each first happened to it, by our clock. */
const messageFactsViewSchema = z
  .object({
    acceptedAt: timestamp.nullable().describe("The provider first accepted the message."),
    sentAt: timestamp
      .nullable()
      .describe("The provider's Send event, billed or not; not the billing figure."),
    deliveredAt: timestamp.nullable(),
    delayedAt: timestamp.nullable(),
    softBouncedAt: timestamp.nullable(),
    bouncedAt: timestamp.nullable().describe("A permanent bounce."),
    complainedAt: timestamp.nullable(),
    rejectedAt: timestamp.nullable(),
    unsubscribedAt: timestamp
      .nullable()
      .describe("The message's own one-click link unsubscribed its customer."),
    firstClickAt: timestamp
      .nullable()
      .describe("The first recorded click on one of its tracked links, a machine's included."),
    firstHumanClickAt: timestamp
      .nullable()
      .describe(
        "The first recorded click on one of its tracked links that was not taken for a machine (a scanner, a prefetch, a burst). An estimate: the scanner list holds no user agents yet, so a link scanner that sends a browser's user agent counts as a person.",
      ),
    firstOpenAt: timestamp
      .nullable()
      .describe("The first recorded open (its tracking image fetched), a machine's included."),
    firstHumanOpenAt: timestamp
      .nullable()
      .describe(
        "The first recorded open not taken for a machine's (Apple's mail proxy, a scanner, a prefetch). An estimate: an open in Apple Mail with Protect Mail Activity or Hide IP Address on is taken for the proxy's, so Apple Mail readers are undercounted.",
      ),
  })
  .describe(
    "When each first happened to the message, by the time we applied it, and for the click and open facts by the time the tracker answered the request; null until it does. Each is written once and never moved, so a click or open the queue delivers late does not move the first one earlier.",
  ) satisfies z.ZodType<MessageFacts>;

/** What each reason of a message's state means (ADR 0077); the API's docs and the MCP tools show it. */
const MESSAGE_REASON_DESCRIPTION =
  "Why the message is in its state; null for a state that needs no reason. queued or failed: unavailable (sending could not take it for now; queued is tried again automatically, at nextAttemptAt and until retryUntil, failed was refused for a day), " +
  "rejected (failed: refused, not sent), retries_exhausted (failed: retried until no tries were left, not sent). " +
  "unknown: unconfirmed (the attempt got no clear answer, so it may have been sent; it is never sent again). failed: outcome_unknown (it stayed unknown; it may have been sent, and is never sent again). " +
  "waiting or skipped: plan_limit, paused. skipped: customer_missing, no_address, unsubscribed, suppressed, workflow_stopped, sender_not_verified, content_too_large. " +
  "Treat another value as a reason this list does not describe yet.";

export const messageViewSchema = z.object({
  id: z.string(),
  runId: z.string(),
  customerId: z.string().describe("The customer's external ID."),
  workflowId: z
    .string()
    .nullable()
    .describe(
      "Null for a message of no known workflow, whose run was gone when workflows were first recorded.",
    ),
  version: z
    .number()
    .int()
    .nullable()
    .describe("The workflow version the message's run pinned; null with no known workflow."),
  stepId: z.string(),
  state: z.enum(MESSAGE_STATES),
  reason: z.enum(MESSAGE_VIEW_REASONS).nullable().describe(MESSAGE_REASON_DESCRIPTION),
  attemptId: z.string().nullable(),
  attemptCount: z.number().int(),
  nextAttemptAt: timestamp
    .nullable()
    .describe(
      "A queued message that sending could not take: the earliest time it is tried again, automatically. It is past while that attempt is due, and stays past while nothing can send it, such as in a closed workspace. Null for any other message.",
    ),
  retryUntil: timestamp
    .nullable()
    .describe(
      `A queued message that sending could not take: about when its last attempt starts if every attempt is refused the same way, each one starting when the wait after the one before ends (${RETRY_BASE_MS / 1000} seconds, doubled each attempt, at most ${RETRY_MAX_MS / 3_600_000} hour). A refusal of that attempt fails it. Attempts start when they are picked up, so the end comes no earlier than about one wait before this time, and later when attempts are picked up late or sending is paused. For most refusals the last attempt is the first to start ${UNAVAILABLE_RETRY_WINDOW_MS / 3_600_000} hours or more after its first attempt, and its refusal fails it as unavailable; for a refusal that counts toward its limit of ${MAX_SEND_ATTEMPTS} attempts it is the last attempt that counts, and its refusal fails it as retries_exhausted. Null for any other message.`,
    ),
  deliveryStatus: z.enum(DELIVERY_STATUSES).nullable(),
  facts: messageFactsViewSchema,
  createdAt: timestamp,
  updatedAt: timestamp,
});

export function toMessageView(m: MessageListItem): z.input<typeof messageViewSchema> {
  const known = m.workflowId !== UNKNOWN_WORKFLOW;
  const retry = messageRetry(m);
  return {
    id: m.id,
    runId: m.runId,
    customerId: m.customerId,
    workflowId: known ? m.workflowId : null,
    version: known ? m.workflowVersion : null,
    stepId: m.stepId,
    state: m.state,
    reason: m.reason === null ? null : messageViewReason(m.reason),
    attemptId: m.attemptId,
    attemptCount: m.attemptCount,
    nextAttemptAt: retry?.nextAttemptAt ?? null,
    retryUntil: retry?.until ?? null,
    deliveryStatus: m.deliveryStatus,
    facts: Object.fromEntries(MESSAGE_FACTS.map((fact) => [fact, m[fact]])) as MessageFacts,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
}

export const runViewSchema = z.object({
  eventId: z
    .string()
    .nullable()
    .describe("The recorded event that started this run, or null for a scheduled run."),
  id: z.string().describe("The run's ID."),
  workflowId: z.string().describe("The workflow the run is a pass through."),
  version: z
    .number()
    .int()
    .describe("The workflow version the run pinned; read its steps with workflows.getVersion."),
  customerId: z.string().describe("The customer's external ID."),
  status: z
    .enum(RUN_STATUSES)
    .describe(
      "waiting: in the workflow now, at a delay (a quarantined run stays waiting; see quarantinedAt). completed, exited, or failed: the run has ended. A stored run is never active.",
    ),
  reason: z
    .string()
    .nullable()
    .describe(
      "Why the run exited or failed; null otherwise. Exited: condition_not_met (a condition step did not hold), exit_step (it reached an exit step), or workflow_stopped (its workflow stopped while it waited). Failed: version_missing (its pinned version was gone) or step_missing (its step was not in its version). Treat another value as an end this list does not describe yet.",
    ),
  currentStepId: z
    .string()
    .nullable()
    .describe(
      "The step a waiting run waits at, or the step a finished run ended at, by its ID in the run's pinned version; read the step with workflows.getVersion. A run that failed with step_missing or version_missing names a step its version does not have, or a version that is gone. Null only for a run that ended at its first step before the step it ended at was recorded.",
    ),
  waitingUntil: timestamp
    .nullable()
    .describe(
      "When a waiting run is next due: the end of its delay, or its retry after a wake failure. Null unless waiting, and null while quarantined.",
    ),
  quarantinedAt: timestamp
    .nullable()
    .describe(
      "When a waiting run was quarantined after repeated failures to advance it: it is no longer waiting for its delay but stuck, and nothing advances it now. Null unless waiting.",
    ),
  startedAt: timestamp.describe(
    "When the run started, from its trigger: milliseconds since the Unix epoch. The list's order.",
  ),
  updatedAt: timestamp.describe("The run's last change; a finished run's end."),
});

export function toRunView(r: RunRecord): z.input<typeof runViewSchema> {
  const waiting = r.status === "waiting";
  const quarantinedAt = waiting ? r.quarantinedAt : null;
  return {
    id: r.id,
    workflowId: r.workflowId,
    version: r.version,
    customerId: r.customerId,
    eventId: r.eventId,
    status: r.status,
    reason: r.reason,
    currentStepId: r.currentStepId,
    waitingUntil: waiting && quarantinedAt === null ? r.wakeAt : null,
    quarantinedAt,
    startedAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** A send approval as callers see it: its bound values, status, expiry, and decider, never a link or secret. */
export const sendApprovalViewSchema = z.object({
  id: z.string(),
  workflowId: z.string(),
  version: z.number().int().describe("The workflow version the approval lets go live."),
  definitionHash: z
    .string()
    .describe("SHA-256 of the version's RFC 8785 canonical definition, which the approval binds."),
  reentryPolicy,
  status: z
    .enum(SEND_APPROVAL_STATUSES)
    .describe(
      "expired: not decided within its lifetime; superseded: the workflow has a newer latest version. " +
        "Only a pending approval can be decided, by an approver through their link.",
    ),
  requestedAt: timestamp,
  expiresAt: timestamp,
  decidedBy: z
    .string()
    .nullable()
    .describe(
      "The ID of the approver who decided: their user ID, where the workspace's admins are the approvers; null while undecided.",
    ),
  decidedAt: timestamp.nullable(),
});

export function toSendApprovalView(
  a: SendApprovalRecord,
  status: SendApprovalStatus,
): z.input<typeof sendApprovalViewSchema> {
  return {
    id: a.id,
    workflowId: a.workflowId,
    version: a.version,
    definitionHash: a.definitionHash,
    reentryPolicy: a.reentryPolicy,
    status,
    requestedAt: a.requestedAt,
    expiresAt: a.expiresAt,
    decidedBy: a.decidedBy,
    decidedAt: a.decidedAt,
  };
}

/** The approval a workflow's latest version awaits, or null when there is none to decide. */
export const pendingApprovalViewSchema = sendApprovalViewSchema
  .nullable()
  .describe(
    "The pending approval the latest version awaits before it goes live, as sendApprovals.get " +
      "reports it; null when none is pending (never requested, decided, expired, or superseded).",
  );

/** `a` reads as pending: `pendingSendApproval` returns only such an approval. */
export function toPendingApprovalView(
  a: SendApprovalRecord | null,
): z.input<typeof pendingApprovalViewSchema> {
  return a && toSendApprovalView(a, "pending");
}

const occurrenceViewSchema = z
  .object({
    version: z.number(),
    fireAt: timestamp,
    status: z.enum(OCCURRENCE_STATES),
    selected: z.number(),
  })
  .optional()
  .describe(
    "The live one-time occurrence and its pinned version. selected counts eligible customers found so far.",
  );

/** A workflow as `workflows.get` shows it: the workflow view and the approval its latest version awaits. */
export const workflowDetailViewSchema = workflowViewSchema.extend({
  schedule: occurrenceViewSchema,
  pendingApproval: pendingApprovalViewSchema,
});

export function toWorkflowDetailView(w: WorkflowDetail): z.input<typeof workflowDetailViewSchema> {
  return {
    ...toWorkflowView(w),
    ...(w.schedule && { schedule: w.schedule }),
    pendingApproval: toPendingApprovalView(w.pendingApproval),
  };
}

/** A workflow's trigger as it is read back: the structure of the definition's trigger. */
const workflowTriggerViewSchema = structuralSchema(workflowDefinitionSchema.shape.trigger);

/** A workflow in a list: the workflow view with its latest version's trigger instead of its definition. */
export const workflowSummaryViewSchema = workflowViewSchema.omit({ definition: true }).extend({
  latestVersion: z.number().int().describe("The last version saved, whose trigger this is."),
  trigger: workflowTriggerViewSchema.describe("The trigger of the latest version."),
  sendsEmail: z.boolean().describe("Whether the latest version has a send_email step."),
  schedule: occurrenceViewSchema,
  pendingApproval: pendingApprovalViewSchema,
});

export function toWorkflowSummaryView(
  w: WorkflowDetail,
): z.input<typeof workflowSummaryViewSchema> {
  return {
    ...toWorkflowFields(w),
    trigger: w.definition.trigger,
    ...(w.schedule && { schedule: w.schedule }),
    sendsEmail: isSendingDefinition(w.definition),
    pendingApproval: toPendingApprovalView(w.pendingApproval),
  };
}

/** What a call that can start sends would send (ADR 0050), shown before it is confirmed. */
export const sendPreviewViewSchema = z.object({
  action: z.string().describe("The action the preview is of; its token confirms only that action."),
  workflow: z
    .object({
      id: z.string(),
      name: z.string(),
      version: z
        .number()
        .int()
        .describe(
          "The version that would go live; for a resume, which changes no version, the live version.",
        ),
      liveVersion: z.number().int().nullable().describe("The version live now; null if none."),
    })
    .optional(),
  recipients: z.object({
    exact: z
      .boolean()
      .describe("Whether the counts are exact; an estimate can change before mail is sent."),
    scheduledAt: timestamp.optional(),
    localTime: z.string().optional(),
    audience: z.string().optional(),
    timezone: z.string().optional(),
    triggerEvent: z.string().optional(),
    customersWithTriggerEventLast30Days: z
      .number()
      .int()
      .optional()
      .describe(
        "An estimate for an event-triggered workflow: the customers who had its trigger event in the last 30 days.",
      ),
  }),
  sends: z
    .array(
      z.object({
        stepId: z.string(),
        from: z.string(),
        subject: z.string(),
        body: z.string(),
        html: z.string().optional(),
        branchPath: z
          .array(z.object({ stepId: z.string(), branch: z.enum(["yes", "no"]) }))
          .optional()
          .describe("The branch decisions, in order, that a run must take to reach this email."),
        warnings: z
          .array(sendStepWarningCodeSchema)
          .describe(`The warnings on this send step. ${sendStepWarningDescription}`),
      }),
    )
    .describe(
      "Each send step's sender, subject, body, and html (when it has one) as written; show them as text, the html as its source, never rendered.",
    ),
  approvalRequired: z
    .boolean()
    .describe(
      "Whether the workspace requires send approval (off by default). True: the confirmed call creates a send approval that a person decides through a link before anything is sent. False: the confirmed call makes the version live at once. Always false for a resume, which needs no approval since the live version does not change.",
    ),
  warnings: z
    .array(z.enum(["sender_not_verified", ...SEND_STEP_WARNINGS]))
    .describe(
      "sender_not_verified: a send step's from domain is not a verified sending domain, so the confirmed call is refused until it is. " +
        "body_looks_like_html, tracking_needs_html, and template_syntax_sent_as_written: at least one send step has that warning, named in its `sends` entry; they do not refuse the confirmed call. " +
        "Only sender_not_verified refuses it; more codes may be added, so treat a code you do not know as one that does not refuse.",
    ),
  held: z
    .object({
      messages: z
        .number()
        .int()
        .describe("The messages the pause holds, which the confirmed call releases to be sent."),
    })
    .optional()
    .describe(
      "For a resume: the held mail it releases. Each released message is checked again before it is sent, so one whose customer unsubscribed or whose sender is no longer verified is skipped; `sends` is empty.",
    ),
});
export type SendPreviewView = z.input<typeof sendPreviewViewSchema>;

/** A token that confirms what a preview showed (ADR 0050). */
export const sendConfirmationTokenSchema = z.object({
  token: z.string().describe("Pass it as `confirmation` in the same call, once."),
  expiresAt: timestamp,
});

/**
 * The output of an action that can start sends (ADR 0050), whose own output
 * is `result`: `confirmation_required` with a preview and a token, or `done`
 * with the result.
 */
export function sendConfirmationOutputSchema<O extends z.ZodType>(result: O) {
  return z.object({
    status: z
      .enum(["confirmation_required", "done"])
      .describe(
        "confirmation_required: nothing changed; `preview` shows what would be sent and `confirmation` holds the token. " +
          "done: the call ran, and `result` holds its result.",
      ),
    preview: sendPreviewViewSchema
      .optional()
      .describe("With confirmation_required: who would be sent what. Show it to the user."),
    confirmation: sendConfirmationTokenSchema
      .optional()
      .describe("With confirmation_required: the token that confirms this preview."),
    result: result.optional().describe("With done: the action's result."),
  });
}

export const workspaceViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: timestamp,
  sendApprovalRequired: z
    .boolean()
    .describe(
      "Whether a workflow version that sends email goes live only after a person approves it through a mailed link; off by default.",
    ),
});

export function toWorkspaceView(w: WorkspaceRecord): z.input<typeof workspaceViewSchema> {
  return {
    id: w.id,
    name: w.name,
    createdAt: w.createdAt,
    sendApprovalRequired: w.sendApprovalRequired,
  };
}

/**
 * The project's sending as `sending.get` shows it (ADR 0044). ADR 0062 adds the holds and the kill
 * switch when they are built.
 */
export const sendingViewSchema = z.object({
  projectId: z.string(),
  paused: userPauseViewSchema("project")
    .nullable()
    .describe(
      "The pause of all the project's sending, set by sending.pause and cleared only by sending.resume; null while not paused. " +
        "While paused, runs keep running and each message of every workflow waits as waiting:paused instead of being sent; " +
        "a message still waiting 72 hours after it first waited is skipped as skipped:paused. " +
        "A workflow paused by workflows.pause stays paused after sending.resume.",
    ),
  sendApprovalRequired: z
    .boolean()
    .describe(
      "Whether the workspace requires a person to approve, through a mailed link, a workflow version that sends email before it goes live; off by default.",
    ),
});

export function toSendingView(
  projectId: string,
  sending: SendingState,
  sendApprovalRequired: boolean,
): z.input<typeof sendingViewSchema> {
  const { paused } = sending;
  return { projectId, paused: paused && { at: paused.at, by: paused.by }, sendApprovalRequired };
}

/** A project's tracking settings (ADR 0046). */
export const trackingViewSchema = z
  .object({
    opens: z
      .boolean()
      .describe("Whether the project's HTML mail carries an invisible image that records opens."),
    clicks: z
      .boolean()
      .describe(
        "Whether links in the project's HTML mail are rewritten to record clicks before they redirect.",
      ),
  })
  .describe(
    "The project's open and click tracking, both on until an admin changes them with projects.setTracking. " +
      "A workflow's tracking (workflows.setTracking), a send step's tracking, or a customer's trackingOptOut attribute can turn it off for a message; text-only mail is never tracked. " +
      "You are the controller of your recipients' data: where the law asks for their consent to tracking, obtaining it is yours.",
  );

export const projectViewSchema = z.object({
  id: z
    .string()
    .describe("The project's ID, which a session names in the Customer-Lite-Project header."),
  createdAt: timestamp,
  tracking: trackingViewSchema,
});

export function toProjectView(
  p: ProjectRecord,
  tracking: TrackingSettings,
): z.input<typeof projectViewSchema> {
  return { id: p.id, createdAt: p.createdAt, tracking };
}

/** A workspace in the list of the caller's workspaces, with the caller's role in it. */
export const memberWorkspaceViewSchema = workspaceViewSchema.extend({
  role: z.enum(WORKSPACE_ROLES).describe("The caller's role in the workspace."),
});

export function toMemberWorkspaceView(
  w: MemberWorkspaceRecord,
): z.input<typeof memberWorkspaceViewSchema> {
  return { ...toWorkspaceView(w), role: w.role };
}

/**
 * A workspace as `workspaces.create` answers it: with the project it created with it, and the
 * organization it belongs to (ADR 0068).
 */
export const createdWorkspaceViewSchema = memberWorkspaceViewSchema.extend({
  projectId: z
    .string()
    .describe(
      "The workspace's project, which a session names in the Customer-Lite-Project header.",
    ),
  tracking: trackingViewSchema,
  organizationId: z
    .string()
    .nullable()
    .describe(
      "The organization the workspace belongs to: the one the call named, or the new one it created. " +
        "Null only on a replay for a workspace an older version created before it was linked to an organization.",
    ),
});

export function toCreatedWorkspaceView(
  w: MemberWorkspaceRecord,
  project: ProjectRecord,
  tracking: TrackingSettings,
  organizationId: string | null,
): z.input<typeof createdWorkspaceViewSchema> {
  return { ...toMemberWorkspaceView(w), projectId: project.id, tracking, organizationId };
}

/** A member of a workspace (ADR 0041), as every member of it sees them. */
export const memberViewSchema = z.object({
  userId: z.string(),
  email: z.string().describe("The address the member signs in with."),
  role: z.enum(WORKSPACE_ROLES),
  createdAt: timestamp.describe("When the user became a member."),
});

export function toMemberView(m: MemberRecord): z.input<typeof memberViewSchema> {
  return { userId: m.userId, email: m.email, role: m.role, createdAt: m.createdAt };
}

/** A pending invitation (ADR 0070), as the workspace's admins see it: never its token. */
export const invitationViewSchema = z.object({
  id: z
    .string()
    .describe("The invitation's ID (inv_…), which invitations.revoke takes; not its token."),
  email: z.string().describe("The invited address."),
  role: z.enum(WORKSPACE_ROLES).describe("The role the invitee gets on accepting."),
  invitedBy: z
    .string()
    .nullable()
    .describe("The user ID of the admin who issued it last; null once that user is deleted."),
  issuedAt: timestamp.describe("When it was last issued; inviting the address again moves it."),
  expiresAt: timestamp.describe(
    "When its link stops working; invite the address again to send a new one.",
  ),
});

export function toInvitationView(i: InvitationRecord): z.input<typeof invitationViewSchema> {
  return {
    id: i.id,
    email: i.email,
    role: i.role,
    invitedBy: i.invitedBy,
    issuedAt: i.issuedAt,
    expiresAt: i.expiresAt,
  };
}

/**
 * A project API key as `apiKeys.*` shows it (ADR 0026): its ID and redacted
 * form. The plaintext is only in `apiKeys.create`'s response, beside this view.
 */
export const apiKeyViewSchema = z.object({
  id: z.string().describe("The key's ID, which apiKeys.revoke takes; not the key."),
  name: z
    .string()
    .nullable()
    .describe("The name given when the key was created; null without one. Written by a person."),
  prefix: z.string().describe("The key's type prefix: cl_sk_ for a secret key."),
  last4: z.string().describe("The last four characters of the key."),
  createdAt: timestamp,
  createdBy: z
    .string()
    .nullable()
    .describe("The ID of the user who created it; null for a key made before users."),
  revokedAt: timestamp.nullable().describe("When it was revoked; null while it authenticates."),
  lastUsedAt: timestamp
    .nullable()
    .describe(
      `When the key last authenticated a request, on REST or MCP. It is recorded at most once ` +
        `every ${API_KEY_USE_INTERVAL_MS / 60_000} minutes, so the latest use may be up to that ` +
        "much later; null if it never has. Check it before revoking a key, to see whether " +
        "something still uses it.",
    ),
});

export function toApiKeyView(k: ApiKeyRecord): z.input<typeof apiKeyViewSchema> {
  return {
    id: k.id,
    name: k.name,
    prefix: k.prefix,
    last4: k.last4,
    createdAt: k.createdAt,
    createdBy: k.createdBy,
    revokedAt: k.revokedAt,
    lastUsedAt: k.lastUsedAt,
  };
}

const changeBase = { id: z.string(), createdAt: timestamp, by: principalRefSchema };
const workflowField = z.string().describe("The workflow's ID.");
const approvalField = z.string().describe("The send approval's ID.");
const webhookEndpointField = z.string().describe("The webhook endpoint's ID (whk_…).");
const invitationField = z.string().describe("The invitation's ID (inv_…).");

/** A change as `changes.list` shows it (ADR 0057), by kind. */
export const changeViewSchema = z.discriminatedUnion("kind", [
  z.object({
    ...changeBase,
    kind: z.literal("version_saved"),
    workflowId: workflowField,
    version: z.number().int(),
  }),
  z.object({
    ...changeBase,
    kind: z.literal("approval_requested"),
    workflowId: workflowField,
    version: z.number().int(),
    sendApprovalId: approvalField,
  }),
  ...(["activated", "published"] as const).map((kind) =>
    z.object({
      ...changeBase,
      kind: z.literal(kind),
      workflowId: workflowField,
      liveVersionBefore: z
        .number()
        .int()
        .nullable()
        .describe("The version live before; null when none was."),
      liveVersionAfter: z.number().int(),
      activationEpoch: z.number().int(),
      sendApprovalId: approvalField
        .nullable()
        .describe("The approval that made it live; null when none did."),
    }),
  ),
  z.object({
    ...changeBase,
    kind: z.literal("approval_declined"),
    workflowId: workflowField,
    version: z.number().int(),
    sendApprovalId: approvalField,
  }),
  z.object({
    ...changeBase,
    kind: z.literal("stopped"),
    workflowId: workflowField,
    activationEpoch: z.number().int(),
  }),
  ...(["paused", "resumed"] as const).map((kind) =>
    z.object({
      ...changeBase,
      kind: z.literal(kind),
      workflowId: workflowField
        .nullable()
        .describe("The workflow; null for a pause or resume of all the project's sending."),
      activationEpoch: z
        .number()
        .int()
        .nullable()
        .describe("The workflow's activation epoch then; null with no workflow."),
    }),
  ),
  z.object({
    ...changeBase,
    kind: z.literal("tracking_changed"),
    workflowId: workflowField
      .nullable()
      .describe("The workflow; null for the project's own settings."),
    tracking: z.object({ opens: z.boolean(), clicks: z.boolean() }).describe("The settings after."),
  }),
  z.object({
    ...changeBase,
    kind: z.literal("webhook_endpoint_updated"),
    webhookEndpointId: webhookEndpointField,
    fields: z
      .array(z.enum(WEBHOOK_ENDPOINT_SETTINGS))
      .describe("The names of the settings the change changed, never their values."),
  }),
  ...(
    [
      "webhook_endpoint_created",
      "webhook_endpoint_deleted",
      "webhook_endpoint_secret_rotated",
    ] as const
  ).map((kind) =>
    z.object({ ...changeBase, kind: z.literal(kind), webhookEndpointId: webhookEndpointField }),
  ),
  ...(["api_key_created", "api_key_revoked"] as const).map((kind) =>
    z.object({
      ...changeBase,
      kind: z.literal(kind),
      apiKeyId: z.string().describe("The API key's ID."),
      prefix: z.string().describe("The key's prefix (cl_sk_)."),
      last4: z.string().describe("The key's last four characters."),
    }),
  ),
  ...(["member_added", "member_role_changed"] as const).map((kind) =>
    z.object({
      ...changeBase,
      kind: z.literal(kind),
      userId: z.string().describe("The member's user ID."),
      role: z.enum(WORKSPACE_ROLES).describe("The member's role after."),
    }),
  ),
  z.object({
    ...changeBase,
    kind: z.literal("member_removed"),
    userId: z.string().describe("The removed member's user ID."),
  }),
  z.object({
    ...changeBase,
    kind: z.literal("send_approval_setting_changed"),
    required: z.boolean().describe("Whether the workspace requires send approval after."),
  }),
  z.object({
    ...changeBase,
    kind: z.literal("invitation_issued"),
    invitationId: invitationField,
    role: z.enum(WORKSPACE_ROLES).describe("The role the invitation offers."),
  }),
  z.object({ ...changeBase, kind: z.literal("invitation_revoked"), invitationId: invitationField }),
  z.object({
    ...changeBase,
    kind: z.literal("invitation_accepted"),
    invitationId: invitationField,
    userId: z.string().describe("The user who accepted it, now a member."),
    role: z.enum(WORKSPACE_ROLES).describe("The member's role after."),
  }),
]);

/**
 * A change's view is the change itself: it holds only IDs and the kind's fields (ADR 0057). A
 * stored change whose fields do not match its kind is null, left out like a kind this build does
 * not know, so one bad row never fails the list.
 */
export function toChangeView(
  change: ChangeRecord | WorkspaceChangeRecord,
): z.input<typeof changeViewSchema> | null {
  return changeViewSchema.safeParse(change).success ? change : null;
}

/** A recorded click or open (ADR 0046) as messages.get shows it: no URL, address, or user agent. */
export const engagementViewSchema = z.object({
  at: timestamp.describe("When the tracker answered the click or served the open's image."),
  kind: z.enum(["click", "open"]),
  linkIndex: z
    .number()
    .int()
    .nullable()
    .describe("A click's link, by its index in the message's HTML part from 0; null for an open."),
  class: z
    .enum(["direct", "proxied", "machine"])
    .describe(
      "direct: a person, as far as we can tell; proxied: through a mail provider's proxy; machine: not a person.",
    ),
  reason: z
    .string()
    .nullable()
    .describe(
      "Why it has its class: for machine, scanner, apple_mpp (opens only), decoy, prefetch, burst (clicks only), or bounced; for proxied, the proxy; null for direct.",
    ),
});

export function toEngagementView(e: EngagementRecord): z.input<typeof engagementViewSchema> {
  return { at: e.at, kind: e.kind, linkIndex: e.linkIndex, class: e.class, reason: e.reason };
}

/** What our DNS check last saw of a record (ADR 0039). */
const dnsRecordStateSchema = z
  .enum(["present", "missing", "mismatch", "proxied", "unchecked"])
  .describe(
    "present: published as shown. missing: not found. mismatch: something else is published at the name. " +
      "proxied: the DNS host proxies the name (Cloudflare's orange cloud), which hides the record, so it never verifies: set it to DNS only (grey cloud). " +
      "unchecked: not checked yet, or the check got no answer.",
  );

/** A DNS record to publish for a sending domain, as `sendingDomains.get` shows it. */
export const sendingDomainRecordViewSchema = z.object({
  purpose: z
    .enum(["ownership", "dkim", "mail_from_mx", "mail_from_spf", "dmarc"])
    .describe(
      "ownership: the TXT that proves this workspace controls the domain's DNS; dkim: one of three CNAMEs that sign mail; " +
        "mail_from_mx and mail_from_spf: the bounce domain's MX and SPF, which align SPF for DMARC; dmarc: a DMARC policy, recommended.",
    ),
  type: z.enum(["TXT", "CNAME", "MX"]),
  name: z.string().describe("The record's full name, such as bounce.example.com."),
  host: z
    .string()
    .describe(
      "The name relative to the domain added, as most DNS hosts ask for it, such as bounce or abc._domainkey; @ for the domain itself. " +
        "If the DNS host manages a parent of the domain (mail.example.com added, example.com managed), add the subdomain to it (bounce.mail, and mail for @), or use name.",
    ),
  value: z
    .string()
    .describe(
      "What to publish: a TXT record's text (without quotes), a CNAME's target, or an MX record's mail server.",
    ),
  priority: z.number().int().nullable().describe("An MX record's priority; null for the others."),
  required: z
    .boolean()
    .describe("Whether verification needs it; only DMARC is recommended rather than required."),
  state: dnsRecordStateSchema,
  advice: z
    .string()
    .nullable()
    .describe("What to do about the record in its state; null once it is published as shown."),
});

const sendingDomainStatusSchema = z
  .enum(SENDING_DOMAIN_STATUSES)
  .describe(
    "pending_ownership: publish the ownership TXT record. provisioning: ownership is proven and the provider sets the domain up; its records follow within minutes. " +
      "pending_dns: publish the DKIM and MAIL FROM records; it expires if the provider has not verified them by expiresAt, 72 hours after the claim. verified: mail may be sent from the domain. " +
      "removing: being removed; it sends nothing. expired: not proven or verified in time; add it again to start over. " +
      "failed: see failureReason; add it again to start over, except for domain_in_use, which the installation's operator settles.",
  );

/** A workspace's sending domain, as `sendingDomains.list` shows it (ADR 0039). */
export const sendingDomainViewSchema = z.object({
  id: z.string().describe("The domain's ID (sdm_…), which get, verify, and remove take."),
  domain: z
    .string()
    .describe("The domain as stored: lower case, without a trailing dot, IDNs as A-labels."),
  status: sendingDomainStatusSchema,
  managedBy: z
    .enum(SENDING_DOMAIN_MANAGERS)
    .describe(
      "runtime: added through sendingDomains.add and set up automatically; operator: set up by the installation's operator, who also removes it.",
    ),
  mailFromDomain: z
    .string()
    .nullable()
    .describe(
      "The bounce (MAIL FROM) domain, such as bounce.example.com, which needs its own MX and SPF records; null for an operator's domain.",
    ),
  waitingReason: z
    .enum(SENDING_DOMAIN_WAITING_REASONS)
    .nullable()
    .describe(
      "Why a pending_ownership domain whose TXT record was found is not set up yet: no_plan (the organization needs a plan or credits first), " +
        "sending_held (the operator holds this user's sending), or domain_limit (the workspace is at a limit on its domains: " +
        "at the limit on domains not yet verified, one being verified makes room; at the limit on all its domains, only one being removed, expiring, or failing does). " +
        "It is set up at the next check once that is resolved, unless its 72-hour window ends first and it expires; null otherwise.",
    ),
  failureReason: z
    .enum(SENDING_DOMAIN_FAILURE_VIEW_REASONS)
    .nullable()
    .describe(
      "Why a domain failed: domain_in_use (another workspace holds it, or a parent domain of it), revoked (sending from it was revoked), " +
        "or setup_failed (setting it up for sending failed; the installation's operator is told why). Null otherwise. Treat another value as a reason this list does not describe yet.",
    ),
  removalReason: z
    .enum(SENDING_DOMAIN_REMOVAL_REASONS)
    .nullable()
    .describe(
      "While removing: removed (by a user), expired, failed, or revoked (by the provider); null otherwise.",
    ),
  expiresAt: timestamp
    .nullable()
    .describe(
      "When the current step must be done by: proving ownership (72 hours from add) or the provider's verification (72 hours); null otherwise.",
    ),
  verifiedAt: timestamp.nullable(),
  lastCheckedAt: timestamp
    .nullable()
    .describe(
      "When our DNS check last looked at the records shown in records, whose states are from it. " +
        "Null until the records shown have been checked: a domain claimed (provisioning) shows new records, checked first once the provider has set them up. " +
        "Compare it with an earlier answer to tell whether a new check ran. Once every record is seen, the provider's own checks follow, and verifiedAt says when they succeeded.",
    ),
  dnsWarningSince: timestamp
    .nullable()
    .describe(
      "On a verified domain: since when our daily check finds one of its required records missing, changed, or proxied. " +
        "Sending goes on; fix the records sendingDomains.get lists with their advice, and the next daily check clears it. Null otherwise.",
    ),
});

export function toSendingDomainView(d: ProvisionedDomain): z.input<typeof sendingDomainViewSchema> {
  return {
    id: d.id,
    domain: d.domain,
    status: d.status,
    managedBy: d.managedBy,
    mailFromDomain: d.mailFromDomain,
    waitingReason: d.waitingReason,
    failureReason:
      d.failureReason === null ? null : sendingDomainFailureViewReason(d.failureReason),
    removalReason: d.removalReason,
    expiresAt: d.expiresAt,
    verifiedAt: d.verifiedAt,
    lastCheckedAt: d.lastCheckedAt,
    dnsWarningSince: d.dnsWarningSince,
  };
}

/** A sending domain with its records, as `sendingDomains.get`, `add`, `verify`, and `remove` answer it. */
export const sendingDomainDetailViewSchema = sendingDomainViewSchema.extend({
  records: z
    .array(sendingDomainRecordViewSchema)
    .describe(
      "The DNS records to publish now, each with what our last check saw: the ownership TXT while pending_ownership, then the DKIM, MAIL FROM, and DMARC records. " +
        "On Cloudflare, set every record to DNS only (grey cloud), never Proxied (orange cloud).",
    ),
});

/** What `sendingDomains.verify` did about a new check (ADR 0039's amendment of 2026-12-07). */
const SENDING_DOMAIN_CHECK_OUTCOMES = ["queued", "checked_recently", "on_schedule"] as const;

const sendingDomainCheckRequestSchema = z
  .object({
    outcome: z
      .enum(SENDING_DOMAIN_CHECK_OUTCOMES)
      .describe(
        "queued: our DNS check of the records runs within seconds; the records and lastCheckedAt in this answer are still the previous check's, so read sendingDomains.get a few seconds later and look for a newer lastCheckedAt or a new status (a TXT record that is seen moves the domain to provisioning, where lastCheckedAt is null until its new records are checked). " +
          "checked_recently: our DNS check looked at the records less than a minute ago (lastCheckedAt), so no new check was queued; the records are that check's result, and a call after nextAllowedAt queues one. " +
          "on_schedule: there is no DNS check to bring forward, whenever the last check was: the domain is being set up at the provider (provisioning), every record was seen and the provider's own checks keep their schedule (pending_dns), it is verified and checked daily, or the installation's operator manages it. " +
          "Treat another value as an outcome this list does not describe yet.",
      ),
    nextAllowedAt: timestamp
      .nullable()
      .describe("With checked_recently: from when a call queues a new check. Null otherwise."),
  })
  .describe(
    "What this call did about a new check. A record's state in records is what the last check saw, not the result of this call.",
  );
export type SendingDomainCheckRequest = z.input<typeof sendingDomainCheckRequestSchema>;

/** `sendingDomains.verify`'s answer: the domain as stored when the call came, and what the call did. */
export const sendingDomainVerifyViewSchema = sendingDomainDetailViewSchema.extend({
  check: sendingDomainCheckRequestSchema,
});

export function toSendingDomainDetailView(
  d: ProvisionedDomain,
  region: string | null,
): z.input<typeof sendingDomainDetailViewSchema> {
  return { ...toSendingDomainView(d), records: shownRecords(d, region) };
}
