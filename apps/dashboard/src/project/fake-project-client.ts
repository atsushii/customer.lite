// SPDX-License-Identifier: AGPL-3.0-only
import { createFakeAudiences } from "./fake-audiences";
import { instantAtLocalTime, timeZone } from "../metrics/time-zone";
import type { ErrorCode } from "@customer-lite/api-client";
import {
  MAX_EMAIL,
  MAX_PAGE,
  type Activation,
  type ChangesPage,
  type Customer,
  type Message,
  type MessagesQuery,
  type Metrics,
  type MetricsQuery,
  type WorkflowMetrics,
  type WorkflowMetricsQuery,
  type Run,
  type RunLogEntry,
  type RunsQuery,
  type Page,
  type ProjectClient,
  type SavedWorkflow,
  type ScheduleFailure,
  type Sending,
  type TrackedEvent,
  type TrackingSettings,
  type SendApproval,
  type SendPreview,
  type Workflow,
  type WorkflowSummary,
  type WorkflowVersion,
  type WebhookEndpoint,
} from "./project-client";
import {
  audienceWords,
  ID_FORMAT,
  sameDefinition,
  type OnceTrigger,
} from "../workflows/definition";
import { fakeEmailPreview } from "./fake-email-preview";
import { createFakeWebhookEndpoints } from "./fake-webhook-endpoints";
import { ProjectError } from "./project-error";

export { ProjectError };

/** A workflow the fake holds: its versions in the order they were saved, numbered from 1. */
export interface FakeWorkflow {
  id: string;
  name: string;
  status: Workflow["status"];
  liveVersion: number | null;
  activationEpoch?: number;
  versions: { createdAt: number; definition: Workflow["definition"] }[];
  /** When the latest version's approval was requested and expires, while it is pending; as the API, no other version's. */
  pendingApproval?: { requestedAt: number; expiresAt: number } | null;
  /** The workflow's own tracking; without it the workflow follows its project. */
  tracking?: Workflow["tracking"];
  /** When a change outside the versions, such as to its tracking, last updated it. */
  updatedAt?: number;
  /** The pause of the workflow's sending (`workflows.pause`); none without it. */
  paused?: WorkflowSummary["paused"];
  schedule?: WorkflowSummary["schedule"];
}

/** How the fake answers `workflows.activate`. */
export interface FakeActivation {
  /**
   * Whether a confirmed activation of a version that sends creates an approval (ADR 0033): the
   * workspace's `sendApprovalRequired`, or a read of it for the project, as `vite` development
   * reads it from the fake workspaces. Off by default (ADR 0060).
   */
  sendApprovalRequired?: boolean | ((projectId: string) => Promise<boolean>);
  /** The estimate a preview reports: customers who had the trigger event in the last 30 days. */
  recipients?: number;
  /** A refusal of every confirmed activation, such as no_approvers. */
  refuse?: ErrorCode;
  /** What every preview warns of, such as sender_not_verified. */
  warnings?: SendPreview["warnings"];
  /**
   * The warnings on each send step, by step ID, in every preview; the preview's `warnings` then
   * name them too. The fake does not look for them in the definition, nor answer them on a save.
   */
  sendWarnings?: Readonly<Record<string, SendPreview["sends"][number]["warnings"]>>;
}

type SendStepCode = SendPreview["sends"][number]["warnings"][number];
/** Every send step warning; a code the API adds fails to typecheck here. Keep the API's order. */
const STEP_CODES: Record<SendStepCode, true> = {
  body_looks_like_html: true,
  tracking_needs_html: true,
  template_syntax_sent_as_written: true,
};

/** As core/src/text.ts: a control character or a bidi embedding, override, or isolate. */
// eslint-disable-next-line no-control-regex
const NOT_ONE_LINE = /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/;
const DAY = 86_400_000;

type FakeMessage = Message & {
  firstAttemptedAt?: number | null;
  trackedOpens?: boolean;
  trackedClicks?: boolean;
};

/** What the fake holds, each by project ID; a project it does not name has none. */
export interface FakeProjectData {
  scheduleFailures?: Readonly<Record<string, readonly ScheduleFailure[]>>;
  workflows?: Readonly<Record<string, readonly FakeWorkflow[]>>;
  customers?: Readonly<Record<string, readonly Customer[]>>;
  /** Blocked email addresses in each project, for the audience preview. */
  suppressedAddresses?: Readonly<Record<string, readonly string[]>>;
  events?: Readonly<Record<string, readonly TrackedEvent[]>>;
  messages?: Readonly<Record<string, readonly FakeMessage[]>>;
  /** Each project's runs, as `runs.list` lists them. */
  runs?: Readonly<Record<string, readonly Run[]>>;
  /**
   * The sending figures: one answer to every question, or the answer to each; a project it does
   * not name has sent nothing. One answer with no report answers a period with a report of nothing.
   */
  metrics?: Readonly<
    Record<string, Metrics | ((query: MetricsQuery) => Metrics | Promise<Metrics>)>
  >;
  /**
   * Each workflow's runs by version and step, by workflow ID: one answer, or the answer to each
   * period; a workflow it does not name started no runs.
   */
  workflowMetrics?: Readonly<
    Record<
      string,
      | WorkflowMetrics
      | ((query: WorkflowMetricsQuery) => WorkflowMetrics | Promise<WorkflowMetrics>)
    >
  >;
  /**
   * Each project's changes, newest first, with what `changes.list` says of the workspace's; a
   * project it does not name has none, and its workspace's are included.
   */
  changes?: Readonly<Record<string, ChangesPage | ((limit: number) => Promise<ChangesPage>)>>;
  /**
   * Each project's sending, as `sending.get` answers it: one answer, or a read of it; a project it
   * does not name is not paused and does not require send approval.
   */
  sending?: Readonly<Record<string, Sending | ((projectId: string) => Promise<Sending>)>>;
  /** Each project's tracking; a project it does not name has the defaults, both on. */
  tracking?: Readonly<Record<string, TrackingSettings>>;
  /** Each run's step log, by run ID; a run it does not name has no entries. */
  runLogs?: Readonly<Record<string, Readonly<Record<string, readonly RunLogEntry[]>>>>;
  /** The rows of a page of customers, events, or messages asked for no limit; the API's default is 50. */
  pageSize?: number;
  /**
   * The most messages a page of `listMessages` reads for the filters its order does not serve,
   * as the API's 1000: a smaller one gives a test pages that are empty and still have a cursor.
   */
  messageScanLimit?: number;
  /** The most runs a page of `listRuns` reads for the filters its order does not serve, as the API's 1000. */
  runScanLimit?: number;
  /** How it answers `workflows.activate`. */
  activation?: FakeActivation;
  /** Each project's webhook endpoints, the oldest first; a project it does not name has none. */
  webhookEndpoints?: Readonly<Record<string, readonly WebhookEndpoint[]>>;
  /** The clock of saves, approvals and webhook endpoints. */
  now?: () => number;
}

/**
 * Project actions with no server, for `vite` development and tests. It answers as the
 * API does: workflows newest update first; customers and events newest first, a page at
 * a time; a customer's newest messages first; not_found for a workflow, version,
 * customer or message the project does not have; a save refused with conflict when it is based on
 * an older version; an activation that previews before it commits; and tracking on until set. It keeps its own
 * copy of `workflows`, which saves, activations and tracking changes change. It does not check
 * memberships, which the workspaces fake owns: a project ID reaches the pages only
 * through `listProjects`.
 */
export function createFakeProjectClient({
  workflows: initial = {},
  scheduleFailures = {},
  customers: initialCustomers = {},
  suppressedAddresses = {},
  events = {},
  messages = {},
  runs = {},
  metrics = {},
  workflowMetrics = {},
  changes = {},
  sending = {},
  tracking: initialTracking = {},
  runLogs = {},
  pageSize = 50,
  messageScanLimit = 1000,
  runScanLimit = 1000,
  activation = {},
  webhookEndpoints = {},
  now = () => Date.now(),
}: FakeProjectData = {}): ProjectClient {
  const workflows: Record<string, FakeWorkflow[]> = Object.fromEntries(
    Object.entries(initial).map(([projectId, list]) => [
      projectId,
      list.map((workflow) => ({ ...workflow, versions: [...workflow.versions] })),
    ]),
  );
  const customers = { ...initialCustomers };
  const { audienceName, ...audiences } = createFakeAudiences(customers, suppressedAddresses, now);
  // Tokens issued by previews, with what each confirms and, once used, what it answered: as
  // the API, a repeated confirmed call answers its first result and does nothing again.
  const tokens = new Map<
    string,
    {
      projectId: string;
      workflowId: string;
      version: number;
      approvalRequired: boolean;
      answer?: Activation;
    }
  >();
  let issued = 0;
  const tracking: Record<string, TrackingSettings> = { ...initialTracking };

  function find(projectId: string, workflowId: string): FakeWorkflow {
    const workflow = workflows[projectId]?.find((candidate) => candidate.id === workflowId);
    if (workflow === undefined) throw new ProjectError("not_found");
    return workflow;
  }

  function preview(
    projectId: string,
    workflow: FakeWorkflow,
    approvalRequired: boolean,
  ): Activation {
    const version = workflow.versions.length;
    const { definition } = workflow.versions[version - 1]!;
    const token = `cst_fake_${++issued}`;
    tokens.set(token, { projectId, workflowId: workflow.id, version, approvalRequired });
    const trigger = definition.trigger;
    const id =
      trigger.type === "once" && "inAudience" in trigger.recipients
        ? trigger.recipients.inAudience
        : undefined;
    const name = id && audienceName(projectId, id);
    const content: SendPreview = {
      action: "workflows.activate",
      workflow: {
        id: workflow.id,
        name: workflow.name,
        version,
        liveVersion: workflow.liveVersion,
      },
      recipients:
        definition.trigger.type === "once"
          ? {
              exact: false,
              scheduledAt: scheduledInstant(definition.trigger)!,
              localTime: definition.trigger.at,
              timezone: definition.trigger.timezone,
              audience: name ? `${name} (${id})` : audienceWords(definition.trigger.recipients),
            }
          : {
              exact: false,
              triggerEvent: definition.trigger.event,
              customersWithTriggerEventLast30Days: activation.recipients ?? 0,
            },
      sends: definition.steps.flatMap((step) =>
        step.type === "send_email"
          ? [
              {
                stepId: step.id,
                from: step.from,
                subject: step.subject,
                body: step.body,
                ...(step.html === undefined ? {} : { html: step.html }),
                warnings: activation.sendWarnings?.[step.id] ?? [],
              },
            ]
          : [],
      ),
      approvalRequired,
      warnings: [],
    };
    // In the order the API names them: the sender first, then the step codes in their fixed order.
    const stepCodes = Object.keys(STEP_CODES) as SendStepCode[];
    content.warnings = [
      ...(activation.warnings ?? []),
      ...stepCodes.filter((code) => content.sends.some((send) => send.warnings.includes(code))),
    ];
    return {
      status: "confirmation_required",
      preview: content,
      confirmation: { token, expiresAt: now() + 10 * 60_000 },
    };
  }

  /** Whether the project's workspace requires send approval, as the fake is set up. */
  async function approvalRequiredIn(projectId: string): Promise<boolean> {
    const setting = activation.sendApprovalRequired ?? false;
    return typeof setting === "boolean" ? setting : setting(projectId);
  }

  // Past slots stay tied to their original local minute, including a cancelled slot.
  const occurrences = new WeakMap<FakeWorkflow, Map<string, NonNullable<Workflow["schedule"]>>>();

  function scheduleVersion(workflow: FakeWorkflow, version: number) {
    const slots = occurrences.get(workflow) ?? new Map<string, NonNullable<Workflow["schedule"]>>();
    occurrences.set(workflow, slots);
    const next = workflow.versions[version - 1]!.definition.trigger;
    const current = workflow.schedule;
    if (current) {
      const previous = workflow.versions[current.version - 1]!.definition.trigger;
      if (previous.type === "once") {
        let status = current.status;
        if (next.type !== "once" || previous.at !== next.at) {
          if (status === "scheduled") status = "superseded";
          else if (status === "selecting" || status === "sending") status = "cancelled";
        }
        slots.set(previous.at, { ...current, status });
      }
    }
    if (next.type !== "once") {
      delete workflow.schedule;
      return;
    }
    const previous = slots.get(next.at);
    workflow.schedule =
      previous && previous.status !== "scheduled" && previous.status !== "superseded"
        ? previous
        : { status: "scheduled", selected: 0, version, fireAt: scheduledInstant(next)! };
  }

  /** Makes the latest version live; answers as done, with no change, when it already is. */
  function goLive(workflow: FakeWorkflow): Activation {
    if (workflow.status === "active" && workflow.liveVersion === workflow.versions.length) {
      return { status: "done", result: { ...view(workflow), sendApproval: null } };
    }
    scheduleVersion(workflow, workflow.versions.length);
    if (workflow.status !== "active")
      workflow.activationEpoch =
        (workflow.activationEpoch ?? (workflow.liveVersion === null ? 0 : 1)) + 1;
    workflow.liveVersion = workflow.versions.length;
    workflow.status = "active";
    workflow.pendingApproval = null;
    return { status: "done", result: { ...view(workflow), sendApproval: null } };
  }

  const workflowList = (projectId: string) =>
    (workflows[projectId] ?? [])
      .map(summary)
      .sort((a, b) => b.updatedAt - a.updatedAt || compareIds(b.id, a.id));

  return {
    ...createFakeWebhookEndpoints(webhookEndpoints, now),
    async searchWorkflows(projectId, query) {
      const matches = (workflows[projectId] ?? [])
        .map(summary)
        .filter((w) => w.name.toLowerCase().includes(query.toLowerCase()))
        .sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
      return {
        workflows: matches.slice(0, MAX_PAGE).map(({ id, name }) => ({ id, name })),
        hasMore: matches.length > MAX_PAGE,
      };
    },
    async listWorkflowPage(projectId, cursor) {
      return page(
        workflowList(projectId).sort((a, b) => b.createdAt - a.createdAt || compareIds(b.id, a.id)),
        cursor,
        pageSize,
      );
    },
    async listScheduleFailures(projectId, cursor) {
      return page(scheduleFailures[projectId] ?? [], cursor, pageSize);
    },
    async listWorkflows(projectId) {
      return workflowList(projectId).slice(0, MAX_PAGE);
    },
    async getWorkflow(projectId, workflowId) {
      const workflow = find(projectId, workflowId);
      return { ...view(workflow), pendingApproval: pendingApproval(workflow) };
    },
    async listWorkflowVersions(projectId, workflowId) {
      const workflow = find(projectId, workflowId);
      return workflow.versions
        .map((_, index) => versionOf(workflow, index + 1))
        .map(({ definition: _definition, ...version }) => version)
        .reverse()
        .slice(0, MAX_PAGE);
    },
    async getWorkflowVersion(projectId, workflowId, version) {
      const workflow = find(projectId, workflowId);
      if (!Number.isInteger(version) || version < 1 || version > workflow.versions.length) {
        throw new ProjectError("not_found");
      }
      return versionOf(workflow, version);
    },
    async saveWorkflow(projectId, { id, name, definition, expectedLatestVersion }) {
      const issues = saveIssues(id, name, definition);
      if (issues.length > 0) throw new ProjectError("validation_error", { issues });
      const list = (workflows[projectId] ??= []);
      const existing = list.find((workflow) => workflow.id === id);
      const trigger = definition.trigger;
      if (trigger.type === "once" && "customerCount" in trigger.recipients) {
        const base =
          expectedLatestVersion &&
          existing?.versions[expectedLatestVersion - 1]?.definition.trigger;
        if (
          !base ||
          base.type !== "once" ||
          !("customers" in base.recipients) ||
          new Set(base.recipients.customers).size !== trigger.recipients.customerCount
        ) {
          throw new ProjectError("validation_error", {
            issues: [
              {
                path: "definition.trigger.recipients",
                message:
                  "Supply a saved audience or customer IDs, or keep the recipients of the version this save is based on.",
              },
            ],
          });
        }
        definition = { ...definition, trigger: { ...trigger, recipients: base.recipients } };
      } else if (trigger.type === "once" && "customers" in trigger.recipients) {
        definition = {
          ...definition,
          trigger: {
            ...trigger,
            recipients: { customers: [...new Set(trigger.recipients.customers)].sort() },
          },
        };
      }
      const latest = existing?.versions.at(-1)?.definition;
      const unchanged = latest !== undefined && sameDefinition(latest, definition);
      // As the API: a save that writes nothing answers with the workflow, whatever it expects;
      // any other save, a rename included, is refused unless it is based on the latest version.
      if (existing !== undefined && unchanged && existing.name === name) return saved(existing);
      const latestVersion = existing?.versions.length ?? 0;
      if (expectedLatestVersion !== latestVersion) {
        throw new ProjectError("conflict", { latestVersion });
      }
      const version = { createdAt: now(), definition: structuredClone(definition) };
      if (existing === undefined) {
        const created: FakeWorkflow = {
          id,
          name,
          status: "draft",
          liveVersion: null,
          versions: [version],
        };
        list.push(created);
        return saved(created);
      }
      existing.name = name;
      if (!unchanged) {
        existing.versions.push(version);
        // The pending approval was of the version that was the latest; it no longer is.
        existing.pendingApproval = null;
      }
      return saved(existing);
    },
    async cancelSchedule(projectId, { id, version }) {
      const workflow = find(projectId, id);
      const schedule = workflow.schedule;
      const trigger =
        workflow.liveVersion === null
          ? undefined
          : workflow.versions[workflow.liveVersion - 1]?.definition.trigger;
      if (trigger?.type !== "once" || !schedule || schedule.version !== version)
        throw new ProjectError("conflict");
      if (schedule.status === "cancelled") return { status: "cancelled" };
      if (
        workflow.status !== "active" ||
        !["scheduled", "selecting", "sending", "completed"].includes(schedule.status)
      ) {
        throw new ProjectError("conflict");
      }
      workflow.schedule = { ...schedule, status: "cancelled" };
      workflow.status = "stopped";
      workflow.updatedAt = now();
      workflow.pendingApproval = null;
      return { status: "cancelled" };
    },
    async activateWorkflow(projectId, workflowId, confirmation) {
      const workflow = find(projectId, workflowId);
      const latest = workflow.versions.length;
      if (confirmation === undefined) {
        if (!sendsEmail(workflow.versions[latest - 1]!.definition)) {
          return goLive(workflow);
        }
        return preview(projectId, workflow, await approvalRequiredIn(projectId));
      }
      const claim = tokens.get(confirmation);
      // The token binds the setting the preview showed, as the server's does (ADR 0060).
      const approvalRequired = await approvalRequiredIn(projectId);
      if (
        claim?.answer !== undefined &&
        claim.projectId === projectId &&
        claim.workflowId === workflowId
      ) {
        return claim.answer;
      }
      if (
        claim === undefined ||
        claim.projectId !== projectId ||
        claim.workflowId !== workflowId ||
        claim.version !== latest ||
        claim.approvalRequired !== approvalRequired
      ) {
        const fresh = preview(projectId, workflow, approvalRequired);
        throw new ProjectError("confirmation_invalid", {
          preview: fresh.preview,
          confirmation: fresh.confirmation,
        });
      }
      if (activation.refuse !== undefined) {
        tokens.delete(confirmation);
        throw new ProjectError(activation.refuse);
      }
      if (!approvalRequired) {
        claim.answer = goLive(workflow);
      } else {
        workflow.pendingApproval = { requestedAt: now(), expiresAt: now() + DAY };
        claim.answer = {
          status: "done",
          result: { ...view(workflow), sendApproval: pendingApproval(workflow) },
        };
      }
      return claim.answer;
    },
    ...audiences,
    async listCustomers(projectId, cursor) {
      const newest = [...(customers[projectId] ?? [])].sort(
        (a, b) => b.createdAt - a.createdAt || compareIds(b.id, a.id),
      );
      return page(newest, cursor, pageSize);
    },
    async getMetrics(projectId, query = {}) {
      const answer = metrics[projectId];
      if (typeof answer === "function") return answer(query);
      if (answer === undefined) return nothingSent(query);
      // One answer of totals only: asked for a period, its report counts nothing.
      return answer.report === null && query.from !== undefined
        ? { ...answer, report: nothingSent(query).report }
        : answer;
    },
    async getWorkflowMetrics(projectId, query) {
      find(projectId, query.id);
      const answer = workflowMetrics[query.id];
      if (typeof answer === "function") return answer(query);
      return answer ?? noRuns(query);
    },
    async getCustomer(projectId, customerId) {
      const customer = customers[projectId]?.find((candidate) => candidate.id === customerId);
      if (customer === undefined) throw new ProjectError("not_found");
      return customer;
    },
    async updateCustomerAttributes(projectId, id, attributes) {
      const list = [...(customers[projectId] ?? [])];
      const index = list.findIndex((customer) => customer.id === id);
      const previous = list[index];
      const updatedAt = now();
      const customer: Customer = {
        id,
        email: previous?.email ?? null,
        unsubscribed: previous?.unsubscribed ?? false,
        unsubscribedAt: previous?.unsubscribedAt ?? null,
        createdAt: previous?.createdAt ?? updatedAt,
        updatedAt,
        attributes: { ...previous?.attributes, ...attributes },
      };
      if (index < 0) list.push(customer);
      else list[index] = customer;
      customers[projectId] = list;
      return customer;
    },
    async getCustomerByEmail(projectId, email) {
      // An approximation of the API's rule: one ASCII address, no spaces, within its length.
      if (email.length > MAX_EMAIL || !/^[!-?A-~]+@[!-?A-~]+\.[!-?A-~]+$/.test(email)) {
        throw new ProjectError("validation_error");
      }
      const [newest] = (customers[projectId] ?? [])
        .filter((candidate) => candidate.email?.toLowerCase() === email.toLowerCase())
        .sort((a, b) => b.createdAt - a.createdAt || compareIds(b.id, a.id));
      if (newest === undefined) throw new ProjectError("not_found");
      return newest;
    },
    async listEvents(projectId, { customerId, cursor, limit } = {}) {
      const newest = (events[projectId] ?? [])
        .filter((event) => customerId === undefined || event.customerId === customerId)
        .sort((a, b) => b.receivedAt - a.receivedAt || compareIds(b.id, a.id));
      return page(newest, cursor, limit ?? pageSize);
    },
    async previewEmail(projectId, input) {
      if (input.sample !== undefined) {
        const { email = null, attributes = {}, event = null } = input.sample;
        return fakeEmailPreview(
          input.content,
          { email, id: null, attributes, event },
          input.includeLocations,
        );
      }
      const customer = customers[projectId]?.find((candidate) => candidate.id === input.customerId);
      if (customer === undefined) throw new ProjectError("not_found");
      const event =
        input.eventId === undefined
          ? null
          : (events[projectId] ?? []).find(
              (candidate) => candidate.id === input.eventId && candidate.customerId === customer.id,
            );
      if (event === undefined) throw new ProjectError("not_found");
      return fakeEmailPreview(
        input.content,
        {
          email: customer.email,
          id: customer.id,
          attributes: customer.attributes,
          event: event?.properties ?? null,
        },
        input.includeLocations,
      );
    },
    async listMessages(projectId, query) {
      const issues = messageListIssues(query);
      if (issues.length > 0) throw new ProjectError("validation_error", { issues });
      return messagePage(messages[projectId] ?? [], query, messageScanLimit, pageSize);
    },
    async listRuns(projectId, query) {
      if (query.workflowId === undefined && query.customerId === undefined) {
        throw new ProjectError("validation_error", {
          issues: [{ path: "workflowId", message: "workflowId or customerId is required" }],
        });
      }
      if (query.status !== undefined && !RUN_STATUSES.includes(query.status)) {
        throw new ProjectError("validation_error", {
          issues: [
            {
              path: "status",
              message: `Invalid option: expected one of ${RUN_STATUSES.map((s) => `"${s}"`).join("|")}`,
            },
          ],
        });
      }
      return runPage(runs[projectId] ?? [], query, pageSize, runScanLimit);
    },
    async listChanges(projectId, limit) {
      const answer = changes[projectId];
      const all = typeof answer === "function" ? await answer(limit) : answer;
      if (all === undefined) return { changes: [], nextCursor: null, workspaceChanges: "included" };
      // As the API: at most `limit`, with a cursor while more are left.
      return all.changes.length > limit
        ? { ...all, changes: all.changes.slice(0, limit), nextCursor: "fake-changes-cursor" }
        : all;
    },
    async getSending(projectId) {
      const answer = sending[projectId];
      if (typeof answer === "function") return answer(projectId);
      return answer ?? { projectId, paused: null, sendApprovalRequired: false };
    },
    async getTracking(projectId) {
      return { ...(tracking[projectId] ?? { opens: true, clicks: true }) };
    },
    async setTracking(projectId, settings) {
      tracking[projectId] = { opens: settings.opens, clicks: settings.clicks };
      return { ...tracking[projectId] };
    },
    async setWorkflowTracking(projectId, workflowId, settings) {
      const workflow = find(projectId, workflowId);
      const current = workflow.tracking ?? { opens: true, clicks: true };
      if (current.opens !== settings.opens || current.clicks !== settings.clicks) {
        // As the API: a change updates the workflow, and setting what it has changes nothing.
        workflow.tracking = { opens: settings.opens, clicks: settings.clicks };
        workflow.updatedAt = now();
      }
      return { opens: settings.opens, clicks: settings.clicks };
    },
    async getMessage(projectId, messageId) {
      const message = messages[projectId]?.find((candidate) => candidate.id === messageId);
      if (message === undefined) throw new ProjectError("not_found");
      return {
        ...message,
        runLog: [...(runLogs[projectId]?.[message.runId] ?? [])],
        engagements: [],
      };
    },
  };
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The page of `rows` after `cursor`: the fake's cursor is the number of rows read before it. */
function page<T>(rows: readonly T[], cursor: string | undefined, size: number): Page<T> {
  const start = cursor === undefined ? 0 : Number(cursor.replace(/^fake:/, ""));
  if (!Number.isSafeInteger(start) || start < 0) throw new ProjectError("validation_error");
  const end = start + size;
  return {
    items: rows.slice(start, end),
    nextCursor: end < rows.length ? `fake:${end}` : null,
  };
}

/** A code messages.list filters by, as the API types it. */
type QueryCode<K extends "state" | "reason" | "engagement"> = NonNullable<MessagesQuery[K]>;

// Keyed by the API's own types, so a state, reason or engagement it adds fails the type check
// until the fake knows it.
const MESSAGE_STATES = Object.keys({
  queued: true,
  waiting: true,
  sending: true,
  accepted: true,
  unknown: true,
  failed: true,
  skipped: true,
} satisfies Record<QueryCode<"state">, true>);
const MESSAGE_REASONS = Object.keys({
  unavailable: true,
  plan_limit: true,
  paused: true,
  unconfirmed: true,
  rejected: true,
  retries_exhausted: true,
  outcome_unknown: true,
  customer_missing: true,
  no_address: true,
  unsubscribed: true,
  suppressed: true,
  workflow_stopped: true,
  sender_not_verified: true,
  content_too_large: true,
} satisfies Record<QueryCode<"reason">, true>);
/** The first-time fact each engagement filter of messages.list reads. */
const ENGAGEMENT_FACTS = {
  sent: "sentAt",
  sent_delivered: "deliveredAt",
  sent_bounced: "bouncedAt",
  sent_complained: "complainedAt",
  sent_human_opened: "firstHumanOpenAt",
  sent_human_clicked: "firstHumanClickAt",
  bounced: "bouncedAt",
  complained: "complainedAt",
  unsubscribed: "unsubscribedAt",
  clicked: "firstClickAt",
  human_clicked: "firstHumanClickAt",
  opened: "firstOpenAt",
  human_opened: "firstHumanOpenAt",
} as const satisfies Record<QueryCode<"engagement">, keyof Message["facts"]>;

/** The issues messages.list reports for a query, as core/src/actions/registry.ts checks it. */
function messageListIssues(query: MessagesQuery): { path: string; message: string }[] {
  const issues: { path: string; message: string }[] = [];
  const integer = (path: keyof MessagesQuery, min: number, max = Number.MAX_SAFE_INTEGER) => {
    const value = query[path];
    if (
      value !== undefined &&
      !(Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max)
    )
      issues.push({ path, message: "Invalid input: expected an integer in range" });
  };
  const oneOf = (path: keyof MessagesQuery, values: readonly string[]) => {
    const value = query[path];
    if (value !== undefined && !values.includes(String(value)))
      issues.push({ path, message: "Invalid option" });
  };
  integer("from", 0);
  integer("to", 0);
  integer("version", 1);
  integer("limit", 1, MAX_PAGE);
  oneOf("state", MESSAGE_STATES);
  oneOf("reason", MESSAGE_REASONS);
  oneOf("engagement", Object.keys(ENGAGEMENT_FACTS));
  if (query.from !== undefined && query.to === undefined)
    issues.push({ path: "to", message: "is required with from" });
  if (query.from === undefined && query.to !== undefined)
    issues.push({ path: "from", message: "is required with to" });
  if (query.from !== undefined && query.to !== undefined && query.to <= query.from)
    issues.push({ path: "to", message: "must be after from" });
  if (query.workflowId === undefined) {
    if (query.version !== undefined)
      issues.push({ path: "version", message: "is a version of a workflow: give workflowId" });
    if (query.stepId !== undefined)
      issues.push({ path: "stepId", message: "is a step of a workflow: give workflowId" });
  }
  return issues;
}

/**
 * A page of messages.list, as core/src/messages/list.ts reads it: the order of the customer's,
 * the workflow's or the project's messages, newest created first, and every other filter
 * checked on at most `scanLimit` of them a page. The fake's cursor is the number of messages of
 * the order read before it. Its cohort time is when the provider first accepted a message, or its
 * creation: the API's first send attempt is not in a message's view.
 */
function messagePage(
  rows: readonly FakeMessage[],
  query: MessagesQuery,
  scanLimit: number,
  pageSize: number,
): Page<Message> {
  const { customerId, workflowId, version, stepId, state, reason, engagement, from, to } = query;
  const order = rows
    .filter((message) =>
      customerId !== undefined
        ? message.customerId === customerId
        : workflowId === undefined || message.workflowId === workflowId,
    )
    .sort((a, b) => b.createdAt - a.createdAt || compareIds(b.id, a.id));
  const matches = (message: FakeMessage) => {
    const cohort = message.firstAttemptedAt ?? message.createdAt;
    return (
      (workflowId === undefined || message.workflowId === workflowId) &&
      (version === undefined || message.version === version) &&
      (stepId === undefined || message.stepId === stepId) &&
      (state === undefined || message.state === state) &&
      (reason === undefined || message.reason === reason) &&
      (engagement === undefined || message.facts[ENGAGEMENT_FACTS[engagement]] !== null) &&
      (!engagement?.startsWith("sent_") || message.facts.sentAt !== null) &&
      (engagement !== "sent_human_opened" || message.trackedOpens === true) &&
      (engagement !== "sent_human_clicked" || message.trackedClicks === true) &&
      (from === undefined || to === undefined || (cohort >= from && cohort < to))
    );
  };
  const start = query.cursor === undefined ? 0 : Number(query.cursor.replace(/^fake:/, ""));
  if (!Number.isSafeInteger(start) || start < 0) throw new ProjectError("validation_error");
  const limit = query.limit ?? pageSize;
  const items: Message[] = [];
  let read = start;
  while (read < order.length && read - start < scanLimit && items.length < limit) {
    const message = order[read++]!;
    if (matches(message)) items.push(message);
  }
  return { items, nextCursor: read < order.length ? `fake:${read}` : null };
}

/** The statuses `runs.list` filters by (ADR 0061). */
const RUN_STATUSES: readonly string[] = ["waiting", "completed", "exited", "failed"];

/**
 * A page of runs.list, as core/src/runs/list.ts reads it (ADR 0061): the order of the customer's
 * runs, else the workflow's waiting runs, else all of the workflow's, newest started first, and
 * every other filter checked on at most `scanLimit` of them a page. The fake's cursor names the
 * last run read, by when it started and its ID.
 */
function runPage(
  rows: readonly Run[],
  query: RunsQuery,
  pageSize: number,
  scanLimit: number,
): Page<Run> {
  const { customerId, workflowId, status } = query;
  const waitingOrder = customerId === undefined && status === "waiting";
  const order = rows
    .filter((run) =>
      customerId !== undefined
        ? run.customerId === customerId
        : run.workflowId === workflowId && (!waitingOrder || run.status === "waiting"),
    )
    .sort((a, b) => b.startedAt - a.startedAt || compareIds(b.id, a.id));
  const matches = (run: Run) =>
    (workflowId === undefined || run.workflowId === workflowId) &&
    (status === undefined || run.status === status);
  const start = query.cursor === undefined ? 0 : afterRunCursor(order, query.cursor);
  const limit = query.limit ?? pageSize;
  const items: Run[] = [];
  let read = start;
  while (read < order.length && read - start < scanLimit && items.length < limit) {
    const run = order[read++]!;
    if (matches(run)) items.push(run);
  }
  const last = order[read - 1];
  return {
    items,
    nextCursor:
      read < order.length && last !== undefined ? `fake:${last.startedAt}:${last.id}` : null,
  };
}

/**
 * Where a page resumes: after the last row read, by its (startedAt, id), as the API's keyset
 * cursor does, so a run started between two reads moves nothing.
 */
function afterRunCursor(order: readonly Run[], cursor: string): number {
  const match = /^fake:(\d+):(.+)$/.exec(cursor);
  if (match === null) throw new ProjectError("validation_error");
  const startedAt = Number(match[1]);
  const id = match[2]!;
  const at = order.findIndex(
    (run) =>
      run.startedAt < startedAt || (run.startedAt === startedAt && compareIds(run.id, id) < 0),
  );
  return at === -1 ? order.length : at;
}

/** Resolve the dashboard fake's wall-clock time using the same zone rules as the scheduler. */
function scheduledInstant(trigger: OnceTrigger): number | null {
  const zone = timeZone(trigger.timezone);
  const nominal = Date.parse(trigger.at + ":00Z");
  if (
    !zone ||
    !Number.isFinite(nominal) ||
    new Date(nominal).toISOString().slice(0, 16) !== trigger.at
  )
    return null;
  return instantAtLocalTime(nominal, zone);
}

/** The issues the API reports for the fields a person can leave empty or break onto two lines. */
function saveIssues(id: string, name: string, definition: Workflow["definition"]) {
  const issues: { path: string; message: string }[] = [];
  const text = (path: string, value: unknown, oneLine: boolean) => {
    if (typeof value !== "string" || value.length === 0) {
      issues.push({ path, message: "Too small: expected string to have >=1 characters" });
    } else if (oneLine && NOT_ONE_LINE.test(value)) {
      issues.push({ path, message: "must be a single line of text" });
    }
  };
  if (!ID_FORMAT.test(id))
    issues.push({
      path: "id",
      message:
        "must be 1 to 64 lowercase letters, digits, '_' or '-', starting with a letter or digit",
    });
  text("name", name, true);
  if (definition.trigger.type === "event")
    text("definition.trigger.event", definition.trigger.event, true);
  else {
    if (scheduledInstant(definition.trigger) === null)
      issues.push({
        path: "definition.trigger.at",
        message: "use a calendar date and minute (YYYY-MM-DDTHH:mm) in a named IANA timezone",
      });

    text("definition.trigger.timezone", definition.trigger.timezone, true);
    if ("inAudience" in definition.trigger.recipients)
      text(
        "definition.trigger.recipients.inAudience",
        definition.trigger.recipients.inAudience,
        true,
      );
  }
  definition.steps.forEach((step, index) => {
    const at = `definition.steps.${index}`;
    switch (step.type) {
      case "send_email":
        text(`${at}.from`, step.from, true);
        text(`${at}.subject`, step.subject, true);
        text(`${at}.body`, step.body, false);
        break;
      case "condition":
        text(`${at}.attribute`, step.attribute, true);
        break;
      case "delay":
        if (!Number.isInteger(step.seconds) || step.seconds < 1) {
          issues.push({
            path: `${at}.seconds`,
            message: "Invalid input: expected a positive integer",
          });
        }
        break;
    }
  });
  return issues;
}

/** The workflow as a save answers it, without warnings, which the fake does not look for. */
function saved(workflow: FakeWorkflow): SavedWorkflow {
  return { ...view(workflow), warnings: [] };
}

/** Explicit recipients are private even when a saved version is read back into the editor. */
function publicDefinition(definition: Workflow["definition"]): Workflow["definition"] {
  const trigger = definition.trigger;
  if (trigger.type !== "once" || !("customers" in trigger.recipients)) return definition;
  return {
    ...definition,
    trigger: {
      ...trigger,
      recipients: { customerCount: new Set(trigger.recipients.customers).size },
    },
  };
}

/** The workflow with its latest definition. */
function view(workflow: FakeWorkflow): Omit<SavedWorkflow, "warnings"> {
  const {
    trigger: _trigger,
    sendsEmail: _sendsEmail,
    pendingApproval: _pending,
    ...rest
  } = summary(workflow);
  return { ...rest, definition: publicDefinition(workflow.versions.at(-1)!.definition) };
}

function summary(workflow: FakeWorkflow): WorkflowSummary {
  const latest = workflow.versions.at(-1)!;
  return {
    id: workflow.id,
    name: workflow.name,
    status: workflow.status,
    latestVersion: workflow.versions.length,
    liveVersion: workflow.liveVersion,
    activationEpoch: workflow.activationEpoch ?? (workflow.liveVersion === null ? 0 : 1),
    reentryPolicy: "no-while-active",
    tracking: { ...(workflow.tracking ?? { opens: true, clicks: true }) },
    paused: workflow.paused ?? null,
    ...(workflow.schedule ? { schedule: { ...workflow.schedule } } : {}),
    createdAt: workflow.versions[0]!.createdAt,
    updatedAt: Math.max(latest.createdAt, workflow.updatedAt ?? 0),
    trigger: publicDefinition(latest.definition).trigger,
    sendsEmail: sendsEmail(latest.definition),
    pendingApproval: pendingApproval(workflow),
  };
}

function pendingApproval(workflow: FakeWorkflow): SendApproval | null {
  const pending = workflow.pendingApproval;
  if (pending === undefined || pending === null) return null;
  const version = workflow.versions.length;
  return {
    id: `apr_fake_${workflow.id}_${version}`,
    workflowId: workflow.id,
    version,
    definitionHash: `fake-hash-${workflow.id}-${version}`,
    reentryPolicy: "no-while-active",
    status: "pending",
    ...pending,
    decidedBy: null,
    decidedAt: null,
  };
}

function versionOf(workflow: FakeWorkflow, version: number): WorkflowVersion {
  const { createdAt, definition } = workflow.versions[version - 1]!;
  return {
    workflowId: workflow.id,
    version,
    definitionHash: `fake-hash-${workflow.id}-${version}`,
    sendsEmail: sendsEmail(definition),
    definition: publicDefinition(definition),
    createdAt,
  };
}

function sendsEmail(definition: Workflow["definition"]): boolean {
  return definition.steps.some((step) => step.type === "send_email");
}

/** What metrics.workflow answers for a workflow that started no runs in the period. */
function noRuns(query: WorkflowMetricsQuery): WorkflowMetrics {
  return {
    workflowId: query.id,
    from: query.from,
    to: query.to,
    cohort: "runs_started",
    caveats: ["versions_not_concurrent", "opens_unreliable"],
    versions: [],
  };
}

/** What metrics.get answers for a project that has sent nothing: with no period, no report. */
function nothingSent(query: MetricsQuery): Metrics {
  const none = { count: 0, outOf: 0, of: "sent" as const, value: null };
  return {
    billableEmails: 0,
    delivered: 0,
    bounced: 0,
    complained: 0,
    timezone: query.timezone ?? "UTC",
    report:
      query.from === undefined || query.to === undefined
        ? null
        : {
            from: query.from,
            to: query.to,
            interval: query.interval ?? "none",
            groupBy: query.groupBy ?? null,
            total: {
              messages: 0,
              sent: 0,
              delivered: 0,
              bounced: 0,
              complained: 0,
              clickTracked: 0,
              clicks: 0,
              humanClicks: 0,
              openTracked: 0,
              opens: 0,
              humanOpens: 0,
              rates: {
                delivery: none,
                bounce: none,
                complaint: none,
                humanClick: { ...none, of: "clickTracked" as const },
                humanOpen: { ...none, of: "openTracked" as const },
                machineOpenShare: { ...none, of: "opens" as const },
              },
              deliveryOutcomes: { problem: 0, delivered_ok: 0, pending: 0 },
              skipped: {},
              failed: {},
            },
            // Simpler than the API, which lists each interval with zero counts: a page shows none
            // of them for a period in which nothing was created.
            intervals: [],
            groups: [],
            caveats: ["opens_unreliable"],
          },
  };
}
