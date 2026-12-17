// SPDX-License-Identifier: AGPL-3.0-only
import type { ActionInput, ActionOutput, ErrorBody } from "@customer-lite/api-client";

// What the dashboard needs from the project actions that a project API key and a session
// both call (principal "any", ADR 0041): the workflow, customer, event, message and run reads,
// saving a version, making the latest version live, and the project's and a workflow's
// tracking, with the shapes the API answers.
// The session-only management of a project, `projects.*` and `apiKeys.*`, stays on
// WorkspacesClient with the rest of a workspace's administration. Each method names the
// project, which the API client sends in the Customer-Lite-Project header; the API answers
// not_found for a project outside the user's workspaces.
// `createApiProjectClient()` implements it on surfaces/api-client; the fake implements it
// with no server, for `vite` development and tests.

/** A workflow as the list shows it: its latest version's trigger, and any pending approval. */
export type ScheduleFailure = ActionOutput<"workflows.listScheduleFailures">["failures"][number];
export type WorkflowSummary = ActionOutput<"workflows.list">["workflows"][number];
/** A workflow with its latest version's definition. */
export type Workflow = ActionOutput<"workflows.get">;
export type WorkflowVersionSummary = ActionOutput<"workflows.listVersions">["versions"][number];
/** One saved version, with its definition. */
export type WorkflowVersion = ActionOutput<"workflows.getVersion">;
/** The approval a version awaits before it goes live (ADR 0033). */
export type SendApproval = NonNullable<Workflow["pendingApproval"]>;

/** A customer, with their attributes and subscription. Their email and attributes are personal data (ADR 0032). */
export type Audience = ActionOutput<"audiences.get">;
export type NewAudience = ActionInput<"audiences.create">;
export type AudiencePreview = ActionOutput<"audiences.preview">;
export type Customer = ActionOutput<"customers.get">;
/** An event as the list shows it: its properties, or none when they were left out for their size. */
export type TrackedEvent = ActionOutput<"events.list">["events"][number];
/** A message to a customer, with its send state and delivery result. */
export type Message = ActionOutput<"messages.list">["messages"][number];
/** What `messages.list` is asked: which messages, and the page after `cursor`. */
export type MessagesQuery = ActionInput<"messages.list">;
/** A message with the step log of its run, in the order the server wrote it. */
export type MessageWithRunLog = ActionOutput<"messages.get">;
/**
 * One customer's pass through the workflow version it pinned (ADR 0061): its status, the step it
 * waits at or ended at, and, while it waits, when it is next due or since when it is quarantined.
 */
export type Run = ActionOutput<"runs.list">["runs"][number];
/**
 * What `runs.list` is asked: a customer's runs, a workflow's, or both (core's ListRunsSelection:
 * at least one, as the API refuses neither), a status, and the page after `cursor`.
 */
export type RunsQuery = Omit<ActionInput<"runs.list">, "workflowId" | "customerId"> &
  ({ customerId: string; workflowId?: string } | { customerId?: undefined; workflowId: string });
/** One entry of a run's step log: a step, and its outcome as `state` or `state:reason`. */
export type RunLogEntry = MessageWithRunLog["runLog"][number];

/**
 * The project's delivery metrics (`metrics.get`): the billable emails, from the usage ledger,
 * and the messages with each first-time delivery fact. Asked for no period, as the Overview's
 * totals are, its `report` is null; asked for one, `report` has the period's figures.
 */
export type Metrics = ActionOutput<"metrics.get">;
/** What `metrics.get` is asked: a period, its interval and time zone, and which messages it counts. */
export type MetricsQuery = ActionInput<"metrics.get">;
/** A period's figures, in total and by interval. */
export type MetricsReport = NonNullable<Metrics["report"]>;
/** One group of a report by workflow, version or step. */
export type MetricsGroup = MetricsReport["groups"][number];
/** The sending figures of a set of messages: a period's, an interval's or a group's. */
export type DeliveryFigures = MetricsReport["total"];
/** One workflow's runs started in a period, by version and step (`metrics.workflow`). */
export type WorkflowMetrics = ActionOutput<"metrics.workflow">;
/** What `metrics.workflow` is asked: the workflow and the period its runs started in. */
export type WorkflowMetricsQuery = ActionInput<"metrics.workflow">;
/** One version's runs started in the period, and what they did at each step. */
export type VersionMetrics = WorkflowMetrics["versions"][number];
/** What the runs of one version did at one step. */
export type StepMetrics = VersionMetrics["steps"][number];

/**
 * A project's open and click tracking (ADR 0046): both on until an admin changes them. A send
 * step's `tracking` and a customer's `trackingOptOut` can only turn them off for a message.
 */
export type TrackingSettings = ActionOutput<"projects.getTracking">["tracking"];

/**
 * A workflow's own tracking (ADR 0046, amendment of 2026-11-23), kept outside its versions:
 * `false` turns that kind off for the workflow, and `true` follows the project.
 */
export type WorkflowTracking = Workflow["tracking"];

/**
 * A page of the project's changes, newest first (`changes.list`, ADR 0057), and whether it lists
 * the workspace's key and member changes: `admin_only` when the caller may not see them.
 */
export type ChangesPage = ActionOutput<"changes.list">;
/** One change: what it changed, by kind, who made it (`by`), and when (`createdAt`). */
export type Change = ChangesPage["changes"][number];
/**
 * The project's sending (`sending.get`, ADR 0044): whether all of it is paused, since when and by
 * whom, and whether its workspace requires send approval. A workflow's own pause is on the workflow.
 */
export type Sending = ActionOutput<"sending.get">;

/**
 * A webhook endpoint (ADR 0059): where the project's message events are posted, with its
 * secret redacted to its last four characters, its last failure, and when events were last lost.
 */
export type WebhookEndpoint = ActionOutput<"webhookEndpoints.list">["webhookEndpoints"][number];
/** A message event type an endpoint can take, such as `message.clicked`. */
export type MessageEventType = WebhookEndpoint["eventTypes"][number];
/** What creating an endpoint takes: its settings and the idempotency key of the attempt. */
export type NewWebhookEndpoint = ActionInput<"webhookEndpoints.create">;
/** The settings an update changes; one left out keeps its value. */
export type WebhookEndpointChanges = Omit<ActionInput<"webhookEndpoints.update">, "id">;
/** The endpoint with its signing secret, which only create and rotateSecret answer. */
export type WebhookEndpointWithSecret = ActionOutput<"webhookEndpoints.create">;
/**
 * What a test answered: the test event's ID, and the receiver's HTTP status or the class of the
 * error that stopped the request.
 */
export type WebhookTestResult = ActionOutput<"webhookEndpoints.test">;

/** One page of a list read by cursor, and the cursor of the next page, null after the last. */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** The longest external ID of a customer the API takes (`externalId` in core). */
export const MAX_EXTERNAL_ID = 256;
/** The longest email the API takes (`customers.upsert`, `customers.getByEmail`). */
export const MAX_EMAIL = 320;

/**
 * A save of a workflow. `expectedLatestVersion` is the latest version the edit started from
 * (0 for a new workflow), so a save based on an older version is refused with conflict
 * instead of replacing a newer one.
 */
export type SaveWorkflowInput = ActionInput<"workflows.upsert"> &
  Required<Pick<ActionInput<"workflows.upsert">, "expectedLatestVersion">>;
export type SavedWorkflow = ActionOutput<"workflows.upsert">;
/** What `workflows.activate` answers (ADR 0050): a preview with its token, or the result. */
export type Activation = ActionOutput<"workflows.activate">;
/** Who would be sent what if the activation were confirmed. */
export type SendPreview = NonNullable<Activation["preview"]>;
export type SendConfirmation = NonNullable<Activation["confirmation"]>;

export type EmailPreviewInput = ActionInput<"emails.preview">;
export type EmailContent = EmailPreviewInput["content"];
export type EmailPreview = ActionOutput<"emails.preview">;
export type EmailPreviewLocation = NonNullable<
  EmailPreview["variables"][number]["locations"]
>[number];
export type EmailPart = EmailPreviewLocation["part"];
export type FlatValue = NonNullable<NonNullable<EmailPreviewInput["sample"]>["event"]>[string];

/** The API's largest page of workflows, versions or messages. */
export const MAX_PAGE = 100;

export interface ProjectClient {
  searchWorkflows(
    projectId: string,
    query: string,
  ): Promise<{ workflows: Pick<WorkflowSummary, "id" | "name">[]; hasMore: boolean }>;
  /** A page of workflows ordered by creation, newest first. */
  listWorkflowPage(projectId: string, cursor?: string): Promise<Page<WorkflowSummary>>;
  /** Up to `MAX_PAGE` workflows of the project, most recently updated first. */
  listScheduleFailures(projectId: string, cursor?: string): Promise<Page<ScheduleFailure>>;
  listWorkflows(projectId: string): Promise<WorkflowSummary[]>;
  /** The workflow, with its latest definition; not_found when the project has no such workflow. */
  getWorkflow(projectId: string, workflowId: string): Promise<Workflow>;
  /** Up to `MAX_PAGE` of the workflow's versions, newest first. */
  listWorkflowVersions(projectId: string, workflowId: string): Promise<WorkflowVersionSummary[]>;
  getWorkflowVersion(
    projectId: string,
    workflowId: string,
    version: number,
  ): Promise<WorkflowVersion>;
  /** A page of the project's customers, newest created first; `cursor` is the page before's `nextCursor`. */
  listAudiences(
    projectId: string,
    query?: ActionInput<"audiences.list">,
  ): Promise<ActionOutput<"audiences.list">>;
  createAudience(projectId: string, input: NewAudience): Promise<Audience>;
  previewAudience(
    projectId: string,
    input: ActionInput<"audiences.preview">,
  ): Promise<AudiencePreview>;
  listCustomers(projectId: string, cursor?: string): Promise<Page<Customer>>;
  /** The customer of this external ID; not_found when the project has none. */
  getCustomer(projectId: string, customerId: string): Promise<Customer>;
  /** Updates the supplied attribute keys, keeping the other attributes and the customer's email. */
  updateCustomerAttributes(
    projectId: string,
    customerId: string,
    attributes: Customer["attributes"],
  ): Promise<Customer>;
  /**
   * The newest created customer with this email, compared without regard to case; not_found
   * when none has it, validation_error when the API takes it for no email address.
   */
  getCustomerByEmail(projectId: string, email: string): Promise<Customer>;
  /** A page of the project's events, or of one customer's, newest received first. */
  listEvents(
    projectId: string,
    options?: { customerId?: string; cursor?: string; limit?: number },
  ): Promise<Page<TrackedEvent>>;
  /**
   * A page of the project's messages that `query` names, newest created first. The API checks
   * most filters on the messages it reads, at most 1000 a page, so a page can hold none and still
   * have a `nextCursor`.
   */
  listMessages(projectId: string, query: MessagesQuery): Promise<Page<Message>>;
  /**
   * A page of the runs `query` names, newest started first. The API checks a filter its order
   * does not serve on the runs it reads, at most 1000 a page, so such a page can hold none and
   * still have a `nextCursor`.
   */
  listRuns(projectId: string, query: RunsQuery): Promise<Page<Run>>;
  /** The project's delivery metrics: of all its messages, or of those `query` names. */
  getMetrics(projectId: string, query?: MetricsQuery): Promise<Metrics>;
  /** The workflow's runs started in the period, by version and step; not_found without it. */
  getWorkflowMetrics(projectId: string, query: WorkflowMetricsQuery): Promise<WorkflowMetrics>;
  /**
   * The project's newest changes, at most `limit`, with its workspace's to an admin. A page can
   * hold fewer than `limit` and still have a `nextCursor`.
   */
  listChanges(projectId: string, limit: number): Promise<ChangesPage>;
  /** The project's sending: whether all of it is paused; any member may read it. */
  getSending(projectId: string): Promise<Sending>;
  /** The project's tracking; any member may read it. */
  getTracking(projectId: string): Promise<TrackingSettings>;
  /** Sets the project's tracking, both settings at once; only an admin may. Answers what it set. */
  setTracking(projectId: string, tracking: TrackingSettings): Promise<TrackingSettings>;
  /**
   * Sets the workflow's own tracking, both settings at once; only an admin may. It applies at
   * once and makes no version. Answers what it set; not_found when the project has no such workflow.
   */
  setWorkflowTracking(
    projectId: string,
    workflowId: string,
    tracking: WorkflowTracking,
  ): Promise<WorkflowTracking>;
  /** The message, with its run's step log; not_found when the project has no such message. */
  getMessage(projectId: string, messageId: string): Promise<MessageWithRunLog>;
  /** Stops the workflow and cancels remaining sends for the displayed occurrence version. */
  cancelSchedule(
    projectId: string,
    input: ActionInput<"workflows.cancelSchedule">,
  ): Promise<ActionOutput<"workflows.cancelSchedule">>;
  /** Creates the workflow or saves a new version of it; never changes the live version (ADR 0033). */
  saveWorkflow(projectId: string, input: SaveWorkflowInput): Promise<SavedWorkflow>;
  /**
   * Makes the latest version live. Without `confirmation` it previews: a version that sends
   * email answers confirmation_required with a preview and its token, and one that sends none
   * runs at once. With the token of a preview the person confirmed, it commits what was shown.
   */
  activateWorkflow(
    projectId: string,
    workflowId: string,
    confirmation?: string,
  ): Promise<Activation>;
  /**
   * A send step's content as one customer would get it (`emails.preview`, ADR 0072): sends,
   * meters and writes nothing. not_found for a customer, or an event of theirs, the project lacks.
   */
  previewEmail(projectId: string, input: EmailPreviewInput): Promise<EmailPreview>;
  /** The project's webhook endpoints, the oldest first; only an admin may list them. */
  listWebhookEndpoints(projectId: string): Promise<WebhookEndpoint[]>;
  /**
   * Creates an endpoint and answers its secret, this once. A retry with the same idempotency
   * key creates nothing and answers conflict, naming the endpoint the first try created.
   */
  createWebhookEndpoint(
    projectId: string,
    input: NewWebhookEndpoint,
  ): Promise<WebhookEndpointWithSecret>;
  /** Changes the settings given; not_found when the project has no such endpoint. */
  updateWebhookEndpoint(
    projectId: string,
    endpointId: string,
    changes: WebhookEndpointChanges,
  ): Promise<WebhookEndpoint>;
  /** Deletes the endpoint, and with it the events still pending for it. */
  deleteWebhookEndpoint(projectId: string, endpointId: string): Promise<void>;
  /**
   * Gives the endpoint a new secret, answered this once; the one it replaces keeps signing
   * for 24 hours. Each call rotates again.
   */
  rotateWebhookEndpointSecret(
    projectId: string,
    endpointId: string,
  ): Promise<WebhookEndpointWithSecret>;
  /**
   * Sends the endpoint one signed test event now, disabled or not, and answers what its
   * receiver did. It changes nothing on the endpoint. A project sends at most one test every
   * 10 seconds; the next is rate_limited.
   */
  testWebhookEndpoint(projectId: string, endpointId: string): Promise<WebhookTestResult>;
}

/**
 * A write's refusal as the API's error envelope reports it: its code, message, issues, and
 * details such as the fresh preview of a confirmation_invalid or, for a save's conflict, the
 * workflow's latest version now.
 */
export type Refusal = ErrorBody["error"];

/**
 * The refusal an error carries, read by shape: the API client's `ApiError` and the fake's
 * `ProjectError` both hold the envelope in `body`. Null for a failure with no answer, such
 * as the network's.
 */
export function refusalOf(error: unknown): Refusal | null {
  const refusal = (error as { body?: { error?: Partial<Refusal> } } | null)?.body?.error;
  return typeof refusal?.code === "string" ? (refusal as Refusal) : null;
}

/** Whether the API answered at all: a refusal it answered made no change, a server error may have. */
export function wasAnswered(error: unknown): boolean {
  const code = refusalOf(error)?.code;
  return code !== undefined && code !== "internal_error";
}
