// SPDX-License-Identifier: AGPL-3.0-only
import { FAILED_OCCURRENCE_STATES } from "../records";
import { recipientDescription } from "../engine/once-time";
import { audiencesCreate, audiencesGet, audiencesList, audiencesPreview } from "./audiences";
import { z } from "zod";
import { changeStamp, noLongerAdmin } from "./admin-writes";
import { requireListedWhileRestricted } from "./sign-in-list";
import { countFunnelStep } from "../extensions/funnel-counts";
import { hashApprovalSecret, mintApprovalSecret } from "../approvals/secret";
import type { SendApprovalRefusal } from "../approvals/status";
import {
  CREDENTIAL_PREFIXES,
  hashApiKey,
  scopeForApprovalLink,
  scopeForProviderEvent,
  scopeForUnsubscribeLink,
  scopeForWorkspaceProject,
  PROJECT_HEADER,
  WORKSPACE_HEADER,
  type ProjectScope,
} from "../auth";
import type { CountedFact } from "../reports/message-counts";
import { normalizeEmail } from "../email";
import { replicateSenderSetup, replicatedTo } from "../sending-domains/sender-setup";
import { renderEmail, MAX_FILLED_CHARACTERS } from "../templates/render";
import { MAX_BODY_CHARACTERS, workflowDefinitionSchema } from "../engine/definition";
import { MAX_SUBJECT_CHARACTERS, MAX_ATTRIBUTE_KEY_CHARACTERS, singleLineText } from "../text";
import {
  ORGANIZATION_ID_PREFIX,
  WORKSPACE_ROLES,
  type MemberWorkspaceRecord,
  type ProjectRecord,
} from "../records";
import type { ListRunsSelection } from "../commands/runs";
import type { NormalizedProviderEvent, WorkspaceStore } from "../ports";
import {
  DEFAULT_TRACKING,
  isTrackingOptOutValue,
  TRACKING_OPT_OUT_ATTRIBUTE,
} from "../tracking/settings";
import { UNSUBSCRIBE_LINK_PATH } from "../unsubscribe/one-click";
import { REPORT_DIMENSIONS } from "../reports/message-counts";
import { MESSAGE_LIST_SCAN_LIMIT } from "../messages/list";
import { RUN_LIST_SCAN_LIMIT, RUN_LIST_STATUSES } from "../runs/list";
import { MESSAGE_STATES } from "../messages/states";
import { MESSAGE_VIEW_REASONS, storedReasonsOf, viewStepOutcome } from "../messages/view-reasons";
import {
  DEFAULT_REPORT_TIME_ZONE,
  MAX_REPORT_INTERVALS,
  periodIssues,
  reportInstantInput,
  reportIntervalInput,
  timeZoneInput,
} from "../reports/period";
import {
  ActionError,
  confirmationRefused,
  defineApiAction,
  defineEndpointAction,
  isApiAction,
  requireApiAccess,
  type Action,
  type ActionDeps,
  type ApiAction,
  WorkflowVersionConflictError,
} from "./define";
import {
  cursorInput,
  nextCursor,
  nextCursorOutput,
  pageAfter,
  pageLimit,
  pageSize,
} from "./paging";
import { principalOf } from "./principal";
import { readChanges, readsWorkspaceChanges } from "./changes";
import { endpointError } from "./error-body";
import { looseMatch } from "./unknown-fields";
import { creditsCheckout, paymentEventsReceive } from "./credits";
import { grantActions } from "./grants";
import { organizationBillingActions } from "./organization-billing";
import { displayName } from "./display-name";
import { organizationsList, organizationsRename } from "./organizations";
import { invitationActions } from "./invitations";
import { sendingActions } from "./sending";
import { sendingDomainActions } from "./sending-domains";
import { webhookEndpointActions } from "./webhook-endpoints";
import {
  apiKeyViewSchema,
  changeViewSchema,
  createdWorkspaceViewSchema,
  customerViewSchema,
  EVENT_PROPERTIES_VIEW_LIMIT,
  eventViewSchema,
  memberViewSchema,
  memberWorkspaceViewSchema,
  messageViewSchema,
  metricsViewSchema,
  workflowMetricsViewSchema,
  trackingViewSchema,
  workflowTrackingViewSchema,
  projectViewSchema,
  runViewSchema,
  savedWorkflowViewSchema,
  sendApprovalViewSchema,
  toApiKeyView,
  toChangeView,
  toCreatedWorkspaceView,
  toCustomerView,
  toEventView,
  toEngagementView,
  toMessageView,
  engagementViewSchema,
  toMemberView,
  toMemberWorkspaceView,
  toMetricsView,
  toWorkflowMetricsView,
  toProjectView,
  toRunView,
  toSendApprovalView,
  toWorkflowDetailView,
  toWorkflowSummaryView,
  toWorkflowVersionSummaryView,
  toWorkflowVersionView,
  toWorkflowView,
  toWorkspaceView,
  workflowDetailViewSchema,
  workflowSummaryViewSchema,
  workflowVersionSummaryViewSchema,
  workflowVersionViewSchema,
  workflowViewSchema,
  workspaceViewSchema,
} from "./views";

const externalId = z.string().min(1).max(256);
/**
 * A customer's email address. The rule takes ASCII addresses only, which the store's lookup by
 * email relies on: SQLite's lower() folds ASCII alone (ADR 0058).
 */
const customerEmail = z.email().max(320);
/** A customer's attributes, or an event's properties. */
const attributes = z.record(
  z.string().min(1).max(MAX_ATTRIBUTE_KEY_CHARACTERS),
  z.union([z.string().max(10_000), z.number(), z.boolean(), z.null()], {
    error: "must be a string, a number, a boolean, or null, not an object or array",
  }),
);
/** A customer's attributes, with the reserved `trackingOptOut` (ADR 0046). */
const customerAttributes = attributes.superRefine((attrs, ctx) => {
  if (!isTrackingOptOutValue(attrs[TRACKING_OPT_OUT_ATTRIBUTE])) {
    ctx.addIssue({
      code: "custom",
      path: [TRACKING_OPT_OUT_ATTRIBUTE],
      message: "must be true, false, or null; true keeps this customer's mail untracked",
    });
  }
});
/** A workflow version's number; text such as a query's is read as a number. */
const versionNumber = z.coerce
  .number({ error: "must be a version number: a whole number from 1" })
  .int()
  .min(1);
const notFound = (what: string) => new ActionError("not_found", `${what} not found`);

export const customersUpsert = defineApiAction({
  kind: "api",
  name: "customers.upsert",
  description:
    "Create a customer or update its email and attributes; any other field is refused, so put the customer's data in attributes. The attribute trackingOptOut is reserved: " +
    "true means the customer's mail is never tracked (no open pixel, no rewritten links), and a string or a number there is a validation_error.",
  method: "PUT",
  path: "/api/customers/:id",
  principal: "any",
  target: "project",
  role: "member",
  scope: "write",
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden"],
  // Strict: a field outside attributes, such as a top-level firstName, would look stored.
  input: z.strictObject({
    id: externalId.describe(
      "Your application's own ID for this user, such as user_123: events and messages name the customer by it.",
    ),
    email: customerEmail
      .nullable()
      .optional()
      .describe(
        "Where the customer's email goes: leave it out to keep the stored address, or send null to remove it. A customer without an address is never sent email.",
      ),
    attributes: customerAttributes
      .optional()
      .describe(
        "Your data about the customer, which workflow conditions read: string, number, boolean, or null " +
          "values, not objects or arrays. The keys you send replace their values; the others are kept.",
      ),
  }),
  unknownFieldHint: (key) =>
    looseMatch(key, ["unsubscribed", "unsubscribedAt"])
      ? "unsubscribe a customer with customers.unsubscribe"
      : looseMatch(key, Object.keys(customerViewSchema.shape))
        ? "it is set by Customer.lite; leave it out"
        : "put the customer's data in attributes, such as attributes.firstName",
  output: customerViewSchema,
  handler: async ({ scope, deps }, input) =>
    toCustomerView(await deps.executor.execute(scope, "upsertCustomer", input)),
});

const emailPreviewSample = z.object({
  email: customerEmail.optional(),
  attributes: customerAttributes
    .meta({
      properties: { [TRACKING_OPT_OUT_ATTRIBUTE]: { type: ["boolean", "null"] } },
    })
    .optional(),
  event: attributes.optional(),
});
const emailPart = z.enum(["subject", "body", "html"]);

const emailPreviewLocations = z
  .array(
    z.object({
      part: emailPart,
      start: z.number().int().nonnegative(),
      end: z.number().int().positive(),
    }),
  )
  .optional()
  .describe(
    "Half-open UTF-16 offsets in the submitted field, when requested and the diagnostic refers to a specific tag.",
  );

export const emailsPreview = defineApiAction({
  kind: "api",
  name: "emails.preview",
  description:
    "Render draft email content with the delivery renderer. Supply exactly one of sample or customerId. With customerId, eventId may select one of that customer's events. Previewing sends nothing and adds no tracking. Invalid tags are shown with problems. Oversized filled content is a validation_error.",
  method: "POST",
  path: "/api/emails/preview",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z
    .object({
      content: z.object({
        subject: z.string().max(MAX_SUBJECT_CHARACTERS),
        body: z.string().max(MAX_BODY_CHARACTERS),
        html: z.string().max(MAX_BODY_CHARACTERS).optional(),
      }),
      customerId: externalId.optional(),
      eventId: externalId.optional(),
      sample: emailPreviewSample.optional(),
      includeLocations: z
        .boolean()
        .optional()
        .describe("Include source locations for editing the submitted fields."),
    })
    .superRefine((input, ctx) => {
      if ((input.customerId === undefined) === (input.sample === undefined)) {
        ctx.addIssue({
          code: "custom",
          path: ["customerId"],
          message: "Supply exactly one of customerId or sample.",
        });
      }
      if (input.eventId !== undefined && input.customerId === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["eventId"],
          message: "An eventId requires a customerId.",
        });
      }
    })
    .meta({
      oneOf: [
        {
          type: "object",
          properties: { customerId: { type: "string" }, sample: false },
          required: ["customerId"],
        },
        {
          type: "object",
          properties: {
            sample: z.toJSONSchema(emailPreviewSample, { io: "input" }),
            customerId: false,
            eventId: false,
          },
          required: ["sample"],
        },
      ],
    }),
  output: z.object({
    subject: z.string(),
    text: z.string(),
    html: z.string().nullable(),
    variables: z.array(
      z.object({
        expression: z.string(),
        parts: z.array(emailPart),
        state: z.enum(["filled", "default", "empty"]),
        locations: emailPreviewLocations,
      }),
    ),
    problems: z.array(
      z.object({
        part: emailPart,
        tag: z.string().nullable(),
        reason: z.string(),
        locations: emailPreviewLocations,
      }),
    ),
  }),
  handler: async ({ scope, deps }, { content, customerId, eventId, sample, includeLocations }) => {
    const data =
      customerId === undefined
        ? {
            customer: {
              id: null,
              email: sample?.email ?? null,
              attributes: sample?.attributes ?? {},
            },
            event: sample?.event ?? null,
          }
        : await deps.executor.execute(scope, "getEmailPreviewData", { customerId, eventId });
    if (data === null) throw notFound("preview data");
    const result = renderEmail(content, data, { includeLocations });
    if ("oversized" in result) {
      throw new ActionError(
        "validation_error",
        `Filled ${result.oversized} exceeds ${MAX_FILLED_CHARACTERS} characters.`,
        [
          {
            path: `content.${result.oversized}`,
            message: `Filled content exceeds ${MAX_FILLED_CHARACTERS} characters.`,
          },
        ],
      );
    }
    return result;
  },
});

export const customersGet = defineApiAction({
  kind: "api",
  name: "customers.get",
  description: "Get a customer by its external ID.",
  method: "GET",
  path: "/api/customers/:id",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.object({ id: externalId }),
  output: customerViewSchema,
  handler: async ({ scope, deps }, input) => {
    const customer = await deps.executor.execute(scope, "getCustomer", input);
    if (customer === null) throw notFound("customer");
    return toCustomerView(customer);
  },
});

export const customersGetByEmail = defineApiAction({
  kind: "api",
  name: "customers.getByEmail",
  description:
    "Get the customer whose email is this address, compared without regard to case. Emails are not unique: " +
    "when several customers have it, the newest created is returned. The address is never part of a URL.",
  method: "POST",
  path: "/api/customers/by-email",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.object({ email: customerEmail }),
  output: customerViewSchema,
  handler: async ({ scope, deps }, input) => {
    const customer = await deps.executor.execute(scope, "getCustomerByEmail", input);
    if (customer === null) throw notFound("customer");
    return toCustomerView(customer);
  },
});

export const customersList = defineApiAction({
  kind: "api",
  name: "customers.list",
  description:
    "List the project's customers, the newest created first, a page at a time. Pass a page's " +
    "`nextCursor` as `cursor` to read the next one; customers created meanwhile do not shift the pages.",
  method: "GET",
  path: "/api/customers",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden"],
  input: z.object({ limit: pageLimit, cursor: cursorInput("customers") }),
  output: z.object({ customers: z.array(customerViewSchema), nextCursor: nextCursorOutput }),
  handler: async ({ scope, deps }, input) => {
    const page = await deps.executor.execute(scope, "listCustomers", {
      limit: input.limit,
      after: pageAfter("customers", input.cursor),
    });
    return {
      customers: page.items.map(toCustomerView),
      nextCursor: nextCursor("customers", page.next),
    };
  },
});

export const customersUnsubscribe = defineApiAction({
  kind: "api",
  name: "customers.unsubscribe",
  description: "Unsubscribe a customer. Pending sends are rechecked and skipped.",
  method: "POST",
  path: "/api/customers/:id/unsubscribe",
  principal: "any",
  target: "project",
  role: "member",
  scope: "write",
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.object({ id: externalId }),
  output: customerViewSchema,
  handler: async ({ scope, deps }, input) => {
    const customer = await deps.executor.execute(scope, "unsubscribeCustomer", input);
    if (customer === null) throw notFound("customer");
    return toCustomerView(customer);
  },
});

export const eventsTrack = defineApiAction({
  kind: "api",
  name: "events.track",
  description:
    "Record an event for an existing customer and start the workflows it triggers; put the event's data in properties, as any other field is refused. " +
    "Clients that may retry must send an idempotency key; a replay returns the original event ID.",
  method: "POST",
  path: "/api/events",
  principal: "any",
  target: "project",
  role: "member",
  scope: "write",
  annotations: { readOnly: false, idempotent: false, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  // Strict: a field outside properties, such as a timestamp, would look stored.
  input: z.strictObject({
    customerId: externalId.describe("The customer's `id`, as customers.upsert saved it."),
    name: z
      .string()
      .min(1)
      .max(128)
      .describe(
        "The event's name, such as user.signed_up: each live workflow whose trigger names it exactly starts a run, unless the customer's earlier run of that workflow is still going.",
      ),
    properties: attributes
      .optional()
      .describe(
        "Data about the event: string, number, boolean, or null values, not objects or arrays. Workflow steps do not read them yet.",
      ),
    idempotencyKey: z
      .string()
      .min(1)
      .max(256)
      .optional()
      .describe(
        "A key unique to this event in the project, such as signup-user_123: a call again with it, for any existing customer, records nothing new and returns the first event's ID with duplicate true.",
      ),
  }),
  unknownFieldHint: (key) =>
    looseMatch(key, Object.keys(eventViewSchema.shape))
      ? "it is set by Customer.lite; leave it out"
      : "put the event's data in properties; an event's time is when it is received",
  output: z.object({ eventId: z.string(), duplicate: z.boolean() }),
  handler: async ({ scope, deps }, input) => {
    const result = await deps.executor.execute(scope, "ingestEvent", input);
    if (result.status === "customer_not_found") throw notFound("customer");
    return { eventId: result.eventId, duplicate: result.duplicate };
  },
});

export const eventsList = defineApiAction({
  kind: "api",
  name: "events.list",
  description:
    "List the project's events, or one customer's, the newest received first, a page at a time. " +
    "Pass a page's `nextCursor` as `cursor` to read the next one. An event whose properties' JSON " +
    `is longer than ${EVENT_PROPERTIES_VIEW_LIMIT} characters is listed without them, with ` +
    "`propertiesOmitted` true; no action reads them back yet.",
  method: "GET",
  path: "/api/events",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden"],
  input: z.object({
    customerId: externalId.optional().describe("Only this customer's events, by external ID."),
    limit: pageLimit,
    cursor: cursorInput("events"),
  }),
  output: z.object({ events: z.array(eventViewSchema), nextCursor: nextCursorOutput }),
  handler: async ({ scope, deps }, input) => {
    const page = await deps.executor.execute(scope, "listEvents", {
      customerId: input.customerId ?? null,
      limit: input.limit,
      after: pageAfter("events", input.cursor),
    });
    return { events: page.items.map(toEventView), nextCursor: nextCursor("events", page.next) };
  },
});

export const workflowsUpsert = defineApiAction({
  kind: "api",
  name: "workflows.upsert",
  description:
    "Create a workflow, or save a new version of it. Saving does not change the live version: " +
    "new runs keep starting on it until the workflow is activated again, and started runs keep their version. " +
    "Without a `graph`, steps run in array order. To branch, put an `if_else` step in the " +
    "definition and supply `graph: { version: 1, entryStepId, transitions }`. Map continuing steps " +
    "to `{ next }` and If / Else steps to `{ yes, no }`, using step IDs or an empty target to finish a path. " +
    "Exit steps have no transition. All steps must form one tree with no joins or cycles. " +
    "A send step's `from` is saved with its domain normalized (lower case, no trailing dot, IDNs as " +
    "A-labels), so spellings of the same domain save as the same version; a `from` whose domain is " +
    "not a domain name is a validation_error. The `name`, the trigger's `event`, and each send " +
    "step's `subject` must be one line: a control character (including a line break) or a bidi " +
    "embedding, override, or isolate in them is a validation_error. " +
    "A send step may have an `html`, its HTML part beside the text `body`: HTML in `body` " +
    "reaches the recipient as literal tags, and opens and clicks are tracked only in `html`. " +
    "Output tags in `subject`, `body`, and `html` are filled in for each customer when the email " +
    'is sent: {{ customer.KEY }} or {{ customer["KEY"] }} for an attribute, {{ customer.id }}, ' +
    '{{ customer.email }}, {{ event.KEY }} or {{ event["KEY"] }}, each with an optional | default: "there", ' +
    'and a quoted string such as {{ "{{" }} for a literal {{. Any other tag but an empty {{ }}, an ' +
    "unclosed {{, more than 200 tags in one field, or a tag in `html` where a value could change the " +
    "markup (the field says where one goes) is a validation_error at that field. The answer's `warnings` name each send step whose " +
    "`body` looks like HTML while it has no `html` (body_looks_like_html); each whose tracking is " +
    "on while it has no `html` (tracking_needs_html); and each whose `subject`, `body`, or `html` " +
    "has a Liquid or Jinja tag such as {% if %}, which is sent as written " +
    "(template_syntax_sent_as_written); they do not refuse the save. A definition larger than " +
    "1,000,000 bytes as JSON in UTF-8 is a validation_error on `definition`. " +
    "With `expectedLatestVersion`, a save that would write " +
    "is refused with `conflict`, and the latest version in the error's `latestVersion`, unless the " +
    "workflow's latest version is that one (0: the workflow does not exist yet), so a save based " +
    "on an older version never replaces a newer one. Only a changed definition makes a new version: " +
    "a rename alone does not, so the name is not guarded. A save that writes nothing (the same name " +
    "and definition as the latest version) is answered with the workflow whatever it expects, so a " +
    "retry of a save that was written is answered with it while no other save followed.",
  method: "PUT",
  path: "/api/workflows/:id",
  principal: "any",
  target: "project",
  role: "member",
  scope: "write",
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "conflict"],
  // Strict: status, the live version, and approvals change only through activation (ADR 0033).
  input: z.strictObject({
    id: z
      .string()
      .regex(
        /^[a-z0-9][a-z0-9_-]{0,63}$/,
        "must be 1 to 64 lowercase letters, digits, '_' or '-', starting with a letter or digit",
      )
      .describe(
        "Your ID for the workflow, such as welcome: lowercase letters, digits, '_' and '-', up to 64 characters. A save with an existing ID saves that workflow: a changed definition makes a new version, the same definition makes none.",
      ),
    name: singleLineText.min(1).max(200).describe("A name for people, on one line."),
    definition: workflowDefinitionSchema,
    expectedLatestVersion: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "The latest version the caller based this save on (0 for a workflow it creates); omit it to save whatever the latest version is.",
      ),
  }),
  output: savedWorkflowViewSchema,
  handler: async ({ scope, deps, caller }, input) => {
    const result = await deps.executor.execute(scope, "upsertWorkflow", {
      ...input,
      by: principalOf(caller),
    });
    if (result.status === "invalid_recipients") {
      throw new ActionError("validation_error", "Invalid workflow recipients", [
        { path: result.path, message: result.message },
      ]);
    }
    if (result.status === "conflict") {
      throw new WorkflowVersionConflictError(input.expectedLatestVersion!, result.latestVersion);
    }
    return { ...toWorkflowView(result.workflow), warnings: result.warnings };
  },
});

export const workflowsActivate = defineApiAction({
  kind: "api",
  name: "workflows.activate",
  description:
    "Make the workflow's latest version live, so its trigger starts runs on it. A draft workflow " +
    "becomes active; on an active workflow this publishes the latest version, and runs already " +
    "started keep their version. Does nothing if the latest version is already live. A version " +
    "whose send steps' `from` domains are not all verified sending " +
    "domains of the workspace is refused with `sender_not_verified`. In a workspace that requires " +
    "send approval (the preview's `approvalRequired`, off by default), a version that sends email " +
    "goes live only after a person approves it through a link that is not sent to the caller: the " +
    "workflow is left unchanged and the pending approval is returned in `sendApproval`; calling " +
    "again for the same version returns the same approval and sends new links. There, it is refused " +
    "with `no_approvers` when the workspace has no approvers, and if a link could not be mailed to every " +
    "approver the call fails with `approval_delivery_failed`; calling again mails new links to those " +
    "who did not get one. Elsewhere the version goes live on the confirming call with no " +
    "`sendApproval`, and an approval still pending for it is cancelled.",
  method: "POST",
  path: "/api/workflows/:id/activate",
  principal: "any",
  target: "project",
  role: "admin",
  scope: "admin",
  // Not idempotent: where approval is on, each call re-mints the links of a pending approval,
  // invalidating earlier ones.
  // Destructive (ADR 0044): it can start real mail, so clients that honour it ask the user first.
  annotations: { readOnly: false, idempotent: false, destructive: true },
  errors: [
    "validation_error",
    "unauthorized",
    "forbidden",
    "not_found",
    "rate_limited",
    "sender_not_verified",
    "no_approvers",
    "approval_delivery_failed",
  ],
  input: z.strictObject({ id: z.string().min(1).max(64) }),
  startsSends: {
    preview: async ({ scope, deps }, input) =>
      deps.executor.execute(scope, "previewWorkflowActivation", {
        ...input,
        approvalRequired: await deps.controlStore.sendApprovalRequired(scope.workspaceId),
      }),
    // A used token that requested an approval (ADR 0033) is answered by that approval. One that
    // made the version live needs no reference: a retry finds the version live, which answers
    // without a token.
    resultReference: (output) => output.sendApproval?.id ?? null,
    replay: async ({ scope, deps }, input, reference) => {
      const workflow = await deps.executor.execute(scope, "getWorkflow", input);
      if (workflow === null) throw notFound("workflow");
      const found = await deps.executor.execute(scope, "getSendApproval", { id: reference });
      return {
        ...toWorkflowView(workflow),
        sendApproval: found && toSendApprovalView(found.approval, found.status),
      };
    },
  },
  output: workflowViewSchema.extend({
    sendApproval: sendApprovalViewSchema
      .nullable()
      .describe(
        "The pending approval the latest version awaits before it goes live; null when it went live without one.",
      ),
    approvalLink: z
      .string()
      .optional()
      .describe(
        "Only with SEND_APPROVAL_DELIVERY=response (self-hosting and development), and only to a " +
          "project API key: the approval link, instead of mailing it to the approvers. A signed-in " +
          "session never gets it, since the dashboard never approves (ADR 0041).",
      ),
  }),
  handler: async ({ scope, deps, caller, confirmation }, input) => {
    // ADR 0044: the setting first; the approvers are read only where it is on. ADR 0033:
    // approvers, then secrets, then the commit of their hashes, then delivery outside any
    // transaction, then the record of what was delivered.
    const approvalRequired = await deps.controlStore.sendApprovalRequired(scope.workspaceId);
    const { recipients, delivery, dailyLinkCap } = deps.sendApproval;
    const minted = new Map(
      (approvalRequired ? await recipients(scope) : []).map((recipient) => [
        recipient.id,
        { recipient, secret: mintApprovalSecret(deps.ids) },
      ]),
    );
    const result = await deps.executor.execute(scope, "activateWorkflow", {
      id: input.id,
      approval: approvalRequired
        ? {
            links: [...minted].map(([approverId, { secret }]) => ({
              approverId,
              secretHash: hashApprovalSecret(secret),
            })),
            dailyLinkCap,
          }
        : null,
      confirmation,
      by: principalOf(caller),
    });
    if (result.status === "not_found") throw notFound("workflow");
    if (result.status === "confirmation_invalid") throw confirmationRefused();
    if (result.status === "rate_limited") {
      throw new ActionError(
        "rate_limited",
        "this project has sent its approval links for today; try again tomorrow",
      );
    }
    if (result.status === "sender_not_verified") {
      const steps = result.stepIds.map((id) => `"${id}"`).join(", ");
      const which = result.stepIds.length === 1 ? `send step ${steps}` : `send steps ${steps}`;
      throw new ActionError(
        "sender_not_verified",
        `${which}: the from domain is not a verified sending domain of this workspace`,
      );
    }
    if (result.status === "no_approvers") {
      throw new ActionError(
        "no_approvers",
        "this workspace has no approvers to send the approval link to",
      );
    }
    if (result.status === "live") return { ...toWorkflowView(result.workflow), sendApproval: null };

    const { approval, links, workflow } = result;
    const { deliveredLinkIds, approvalLink } = await delivery.deliver({
      projectId: scope.projectId,
      approval,
      workflowName: workflow.name,
      definition: workflow.definition,
      links: links.map((link) => ({ linkId: link.id, ...minted.get(link.approverId)! })),
    });
    const delivered = links.filter((link) => deliveredLinkIds.includes(link.id));
    if (delivered.length > 0) {
      await deps.executor.execute(scope, "recordApprovalLinksDelivered", {
        links: delivered.map((link) => ({ linkId: link.id, secretHash: link.secretHash })),
      });
    }
    if (delivered.length < links.length) {
      throw new ActionError(
        "approval_delivery_failed",
        "the approval link could not be sent to every approver; call again, previewing and " +
          "confirming anew, to send it to those who did not get it",
        undefined,
        { delivered: delivered.length, total: links.length },
      );
    }
    return {
      ...toWorkflowView(workflow),
      sendApproval: toSendApprovalView(approval, "pending"),
      // The dashboard never approves (ADR 0041), so a session never gets the link; nor does an
      // OAuth grant, which never counts as a human approval (ADR 0051). In response
      // mode a session's call still mints and records one: it counts against `dailyLinkCap` and
      // replaces the link a key's earlier call returned, which a key's next call re-mints.
      ...(approvalLink === null || caller.credential !== "api_key" ? {} : { approvalLink }),
    };
  },
});

const workflowId = z.string().min(1).max(64);

export const workflowsCancelSchedule = defineApiAction({
  kind: "api",
  name: "workflows.cancelSchedule",
  description:
    "Cancel the displayed one-time occurrence and stop its workflow. Supply the version from workflows.get's schedule. Pending recipients and unclaimed mail stop, including mail held after the occurrence started its runs. Mail already handed to the provider follows its existing delivery outcome. Retrying the same cancellation is safe.",
  method: "POST",
  path: "/api/workflows/:id/cancel-schedule",
  principal: "any",
  target: "project",
  role: "member",
  scope: "write",
  annotations: { readOnly: false, idempotent: true, destructive: true },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found", "conflict"],
  input: z.strictObject({ id: workflowId, version: z.number().int().positive() }),
  output: z.object({ status: z.literal("cancelled") }),
  handler: async ({ scope, deps, caller }, input) => {
    const status = await deps.executor.execute(scope, "cancelSchedule", {
      ...input,
      by: principalOf(caller),
    });
    if (status === "not_found") throw notFound("workflow");
    if (status === "conflict")
      throw new ActionError(
        "conflict",
        "This scheduled occurrence cannot be cancelled. Refresh the workflow to see its current schedule.",
      );
    return { status };
  },
});

export const workflowsPause = defineApiAction({
  kind: "api",
  name: "workflows.pause",
  description:
    "Pause a workflow's sending at once, in any status, a draft included, without losing anything: " +
    "its trigger still starts runs and its runs still advance through delays and conditions, but " +
    "each message they reach waits as waiting:paused instead of being sent. Only workflows.resume " +
    "ends the pause: activating, publishing, and saving leave it, so a draft paused and then " +
    "activated stays paused. A message still waiting 72 hours after it first waited is skipped as " +
    "skipped:paused, and resuming and pausing again does not restart that time. Mail already handed " +
    "to the provider is not called back. Pausing a paused workflow changes nothing. Any member may " +
    "pause, so stop the mail first when something looks wrong, and resume once it is fixed.",
  method: "POST",
  path: "/api/workflows/:id/pause",
  principal: "any",
  target: "project",
  role: "member",
  scope: "write",
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.strictObject({ id: workflowId }),
  output: workflowViewSchema,
  handler: async ({ scope, deps, caller }, input) => {
    const workflow = await deps.executor.execute(scope, "pauseWorkflow", {
      id: input.id,
      by: principalOf(caller),
    });
    if (workflow === null) throw notFound("workflow");
    return toWorkflowView(workflow);
  },
});

export const workflowsResume = defineApiAction({
  kind: "api",
  name: "workflows.resume",
  description:
    "Resume a paused workflow's sending. When the pause holds messages (waiting:paused), the call " +
    "first returns a preview with their count in `held` and a confirmation token, and acts only " +
    "when called again with it: show the count to the user and wait for their answer. If more mail " +
    "was held meanwhile, the call answers confirmation_invalid with a fresh preview and token. The confirmed " +
    "call releases them to be sent, oldest first, in batches; each is checked again before it is " +
    "sent, so one whose customer unsubscribed, whose address is suppressed, or whose sender is no " +
    "longer verified is skipped, and one already waiting 72 hours is skipped as skipped:paused. A " +
    "pause before every batch is released stops the rest. With nothing held it resumes at once. " +
    "While all the project's sending is paused (sending.get), it resumes at once and releases " +
    "nothing: sending.resume counts and releases those messages. " +
    "Resuming needs no send approval, since the live version does not change. Resuming a workflow " +
    "that is not paused changes nothing.",
  method: "POST",
  path: "/api/workflows/:id/resume",
  principal: "any",
  target: "project",
  role: "admin",
  scope: "admin",
  // Destructive (ADR 0044): it releases held mail, so clients that honour it ask the user first.
  annotations: { readOnly: false, idempotent: true, destructive: true },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.strictObject({ id: workflowId }),
  startsSends: {
    preview: ({ scope, deps }, input) =>
      deps.executor.execute(scope, "previewWorkflowResume", input),
    // No reference, so nothing is replayed: a retry of a confirmed resume finds the workflow not
    // paused and answers it as it is, and one paused again since refuses the used token.
    resultReference: () => null,
    replay: () => {
      throw new Error("workflows.resume records no result reference to replay");
    },
  },
  output: workflowViewSchema,
  handler: async ({ scope, deps, caller, confirmation }, input) => {
    const result = await deps.executor.execute(scope, "resumeWorkflow", {
      id: input.id,
      confirmation,
      by: principalOf(caller),
    });
    if (result.status === "not_found") throw notFound("workflow");
    if (result.status === "confirmation_invalid") throw confirmationRefused();
    return toWorkflowView(result.workflow);
  },
});

export const workflowsList = defineApiAction({
  kind: "api",
  name: "workflows.list",
  description:
    "List the project's workflows, most recently updated first by default or paged by creation time with order=created. Each workflow includes its latest " +
    "version's trigger, whether it sends email, and the approval it awaits, if any.",
  method: "GET",
  path: "/api/workflows",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden"],
  input: z
    .object({
      limit: pageSize.default(100),
      order: z
        .enum(["updated", "created"])
        .default("updated")
        .describe(
          "Updated gives the latest changes. Created pages all workflows newest created first, with ties by ID descending.",
        ),
      cursor: cursorInput("workflows"),
    })
    .refine((input) => !input.cursor || input.order === "created", {
      path: ["cursor"],
      message: "A cursor requires order=created.",
    }),
  output: z.object({
    workflows: z.array(workflowSummaryViewSchema),
    nextCursor: nextCursorOutput.optional(),
  }),
  handler: async ({ scope, deps }, input) => {
    const page = await deps.executor.execute(scope, "listWorkflows", {
      limit: input.limit,
      order: input.order,
      after: pageAfter("workflows", input.cursor),
    });
    return {
      workflows: page.items.map(toWorkflowSummaryView),
      ...(input.order === "created" ? { nextCursor: nextCursor("workflows", page.next) } : {}),
    };
  },
});

export const workflowsListScheduleFailures = defineApiAction({
  kind: "api",
  name: "workflows.listScheduleFailures",
  description:
    "List failed and missed one-time sends in this project, including historical recipient-limit failures, newest scheduled time first. Each occurrence identifies the workflow version that was scheduled, including older versions.",
  method: "GET",
  path: "/api/schedule-failures",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden"],
  input: z.object({ limit: pageLimit, cursor: cursorInput("scheduleFailures") }),
  output: z.object({
    failures: z.array(
      z.object({
        id: z.string(),
        workflowId: z.string(),
        name: z.string(),
        version: z.number().int(),
        fireAt: z.number().int(),
        status: z.enum(FAILED_OCCURRENCE_STATES),
      }),
    ),
    nextCursor: nextCursorOutput,
  }),
  handler: async ({ scope, deps }, input) => {
    const page = await deps.executor.execute(scope, "listScheduleFailures", {
      limit: input.limit,
      after: pageAfter("scheduleFailures", input.cursor),
    });
    return { failures: page.items, nextCursor: nextCursor("scheduleFailures", page.next) };
  },
});

export const workflowsSearch = defineApiAction({
  kind: "api",
  name: "workflows.search",
  description:
    "Find workflows by literal text in their names across the project, most recently updated first. ASCII matching is case-insensitive. The query is sent in the request body.",
  method: "POST",
  path: "/api/workflows/search",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden"],
  input: z.strictObject({ query: z.string().trim().min(1).max(320), limit: pageSize.default(100) }),
  output: z.object({
    workflows: z.array(z.object({ id: z.string(), name: z.string() })),
    hasMore: z.boolean(),
  }),
  handler: ({ scope, deps }, input) => deps.executor.execute(scope, "searchWorkflowNames", input),
});

export const workflowsGet = defineApiAction({
  kind: "api",
  name: "workflows.get",
  description:
    "Get a workflow with the definition of its latest version and the approval that version " +
    "awaits, if any. The live version's definition is read with workflows.getVersion.",
  method: "GET",
  path: "/api/workflows/:id",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.object({ id: workflowId }),
  output: workflowDetailViewSchema,
  handler: async ({ scope, deps }, input) => {
    const workflow = await deps.executor.execute(scope, "getWorkflowDetail", input);
    if (workflow === null) throw notFound("workflow");
    return toWorkflowDetailView(workflow);
  },
});

export const workflowsSetTracking = defineApiAction({
  kind: "api",
  name: "workflows.setTracking",
  description:
    "Turn open and click tracking off, or back to the project's settings, for every message of one " +
    "workflow. false turns it off for the workflow; true follows the project's settings " +
    "(projects.setTracking), so a workflow never tracks what its project turned off. It applies at " +
    "once, to messages sent from then on, including those already queued: it is not part of a " +
    "version, so it makes no new version and needs no approval. workflows.get shows it as tracking. " +
    "A send step's tracking and a customer's trackingOptOut attribute can still turn tracking off " +
    "for a message. What open and click tracking record today is described under projects.setTracking.",
  method: "PUT",
  path: "/api/workflows/:id/tracking",
  principal: "any",
  target: "project",
  role: "admin",
  scope: "admin",
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.strictObject({
    id: workflowId,
    opens: z
      .boolean()
      .describe("false turns open tracking off for this workflow; true follows the project."),
    clicks: z
      .boolean()
      .describe("false turns click tracking off for this workflow; true follows the project."),
  }),
  output: z.object({ workflowId: z.string(), tracking: workflowTrackingViewSchema }),
  handler: async ({ scope, caller, deps }, input) => {
    const tracking = await deps.executor.execute(scope, "setWorkflowTracking", {
      ...input,
      by: principalOf(caller),
    });
    if (tracking === null) throw notFound("workflow");
    return { workflowId: input.id, tracking };
  },
});

export const workflowsListVersions = defineApiAction({
  kind: "api",
  name: "workflows.listVersions",
  description:
    "List a workflow's saved versions, the newest first, without their definitions: each " +
    "version's number, definition hash, whether it sends email, and when it was saved.",
  method: "GET",
  path: "/api/workflows/:id/versions",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.object({
    id: workflowId,
    limit: pageLimit,
  }),
  output: z.object({ versions: z.array(workflowVersionSummaryViewSchema) }),
  handler: async ({ scope, deps }, input) => {
    const versions = await deps.executor.execute(scope, "listWorkflowVersions", input);
    if (versions === null) throw notFound("workflow");
    return { versions: versions.map(toWorkflowVersionSummaryView) };
  },
});

export const workflowsGetVersion = defineApiAction({
  kind: "api",
  name: "workflows.getVersion",
  description: "Get one saved version of a workflow with its definition.",
  method: "GET",
  path: "/api/workflows/:id/versions/:version",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.object({ id: workflowId, version: versionNumber }),
  output: workflowVersionViewSchema,
  handler: async ({ scope, deps }, input) => {
    const version = await deps.executor.execute(scope, "getWorkflowVersion", input);
    if (version === null) throw notFound("workflow version");
    return toWorkflowVersionView(version);
  },
});

export const sendApprovalsGet = defineApiAction({
  kind: "api",
  name: "sendApprovals.get",
  description:
    "Get a send approval: the workflow version it lets go live, its status, expiry, and who decided it.",
  method: "GET",
  path: "/api/send-approvals/:id",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.object({ id: z.string().min(1).max(64) }),
  output: sendApprovalViewSchema,
  handler: async ({ scope, deps }, input) => {
    const found = await deps.executor.execute(scope, "getSendApproval", input);
    if (found === null) throw notFound("send approval");
    return toSendApprovalView(found.approval, found.status);
  },
});

/**
 * The engagement messages.list filters by, each a first-time fact of the message (ADR 0047).
 * Conversions are not recorded yet (plan row G5c), so their values come with them.
 */
const MESSAGE_ENGAGEMENTS = [
  "sent",
  "sent_delivered",
  "sent_bounced",
  "sent_complained",
  "sent_human_opened",
  "sent_human_clicked",
  "bounced",
  "complained",
  "unsubscribed",
  "clicked",
  "human_clicked",
  "opened",
  "human_opened",
] as const;
type MessageEngagement = (typeof MESSAGE_ENGAGEMENTS)[number];
const MESSAGE_ENGAGEMENT_FACTS: Record<MessageEngagement, CountedFact | CountedFact[]> = {
  sent: "sentAt",
  sent_delivered: ["sentAt", "deliveredAt"],
  sent_bounced: ["sentAt", "bouncedAt"],
  sent_complained: ["sentAt", "complainedAt"],
  sent_human_opened: ["sentAt", "trackedOpens", "firstHumanOpenAt"],
  sent_human_clicked: ["sentAt", "trackedClicks", "firstHumanClickAt"],
  bounced: "bouncedAt",
  complained: "complainedAt",
  unsubscribed: "unsubscribedAt",
  clicked: "firstClickAt",
  human_clicked: "firstHumanClickAt",
  opened: "firstOpenAt",
  human_opened: "firstHumanOpenAt",
};

/** How a report's bounds are given; assistants often send seconds or a date string instead. */
const EPOCH_MILLISECONDS = "milliseconds since the Unix epoch, as Date.now() returns (not seconds)";

/** A period's bounds as metrics.get and messages.list take them: both or neither. */
const periodInputs = {
  from: reportInstantInput
    .describe(`The period's start, included: ${EPOCH_MILLISECONDS}.`)
    .optional(),
  to: reportInstantInput.describe(`The period's end, excluded: ${EPOCH_MILLISECONDS}.`).optional(),
};

/** The workflow filters of metrics.get and messages.list; version and stepId need workflowId. */
const workflowFilterInputs = {
  workflowId: workflowId
    .describe("Only this workflow's messages; messages of no known workflow match none.")
    .optional(),
  version: versionNumber.describe("Only this version's messages; needs workflowId.").optional(),
  stepId: z
    .string()
    .min(1)
    .max(64)
    .describe(
      "Only this step's messages, of every version that has the step unless version is given; needs workflowId.",
    )
    .optional(),
};

type InputIssue = (path: string, message: string) => void;

/** Whether the input gives both of a period's bounds; refuses one without the other. */
function wholePeriod(
  input: { from?: number; to?: number },
  issue: InputIssue,
): input is { from: number; to: number } {
  if (input.from !== undefined && input.to === undefined) issue("to", "is required with from");
  if (input.from === undefined && input.to !== undefined) issue("from", "is required with to");
  return input.from !== undefined && input.to !== undefined;
}

/** Refuses a version or step given without its workflow. */
function workflowFilterIssues(
  input: { workflowId?: string; version?: number; stepId?: string },
  issue: InputIssue,
): void {
  if (input.workflowId !== undefined) return;
  if (input.version !== undefined) issue("version", "is a version of a workflow: give workflowId");
  if (input.stepId !== undefined) issue("stepId", "is a step of a workflow: give workflowId");
}

const issuesOf =
  (ctx: z.RefinementCtx): InputIssue =>
  (path, message) =>
    ctx.addIssue({ code: "custom", path: [path], message });

export const messagesList = defineApiAction({
  kind: "api",
  name: "messages.list",
  description:
    "List the project's messages, the newest created first, a page at a time. Pass a page's `nextCursor` as " +
    "`cursor` to read the next one; messages created meanwhile do not shift the pages. Each message has its " +
    "customer's ID, its workflow, version, and step, its send state and reason, its delivery result, and its " +
    "first-time facts. The list reads one customer's messages when customerId is given, else one workflow " +
    "step's or one workflow's when workflowId is, else all of the project's, and checks every other filter " +
    `on the messages it reads, at most ${MESSAGE_LIST_SCAN_LIMIT} a page: such a page can hold fewer messages ` +
    "than limit, or none, and still have a nextCursor, so keep reading while a page has one. " +
    "from and to (milliseconds since the Unix epoch; from included, to excluded; both or neither) select the " +
    "messages metrics.get counts in that period, by cohort time: the first send attempt, or the creation when " +
    "never attempted. The list still orders by creation, and a message created long before the period can be " +
    "first attempted in it, so a period's pages go on, each with a nextCursor, to the oldest message of the " +
    "order read: past its last message, and before its first when the period is long before the newest messages. " +
    "engagement is sent (provider send fact), sent_delivered (both send and delivery facts, as in the delivery rate), sent_bounced, sent_complained, sent_human_opened or sent_human_clicked (the corresponding rate numerator, with send and applicable tracking confirmed), bounced, complained, " +
    "unsubscribed (by the message's own one-click link), clicked (any recorded click on a tracked link), or " +
    "human_clicked (a recorded click not taken for a machine's; an estimate, since the scanner list holds no user agents yet), " +
    "opened (any recorded open), or human_opened (a recorded open not taken for a machine's; an estimate that leaves out Apple Mail readers whose opens look like Apple's mail proxy), " +
    "from the message's first-time facts; unsubscribed counts only the unsubscribes recorded since those facts began. " +
    "Conversions are not recorded yet, so neither is their engagement value.",
  method: "GET",
  path: "/api/messages",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden"],
  input: z
    .object({
      customerId: externalId.optional().describe("Only this customer's messages, by external ID."),
      ...workflowFilterInputs,
      state: z.enum(MESSAGE_STATES).describe("Only messages in this send state.").optional(),
      reason: z
        .enum(MESSAGE_VIEW_REASONS)
        .describe("Only messages whose state has this reason, as messages show it.")
        .optional(),
      engagement: z
        .enum(MESSAGE_ENGAGEMENTS)
        .describe(
          "Only messages with a send fact (sent), both send and delivery facts (sent_delivered), a matching sent rate numerator (sent_bounced, sent_complained, sent_human_opened, sent_human_clicked), or that bounced permanently, drew a complaint, unsubscribed their customer by their own link, had any recorded click (clicked), had a recorded click not taken for a machine's (human_clicked, an estimate while the scanner list holds no user agents), had any recorded open (opened), or had a recorded open not taken for a machine's (human_opened, an estimate that undercounts Apple Mail readers).",
        )
        .optional(),
      ...periodInputs,
      limit: pageLimit,
      cursor: cursorInput("messages"),
    })
    .superRefine((input, ctx) => {
      const issue = issuesOf(ctx);
      if (wholePeriod(input, issue)) {
        for (const { path, message } of periodIssues({
          from: input.from,
          to: input.to,
          timezone: DEFAULT_REPORT_TIME_ZONE,
          interval: "none",
        })) {
          issue(path, message);
        }
      }
      workflowFilterIssues(input, issue);
    }),
  output: z.object({ messages: z.array(messageViewSchema), nextCursor: nextCursorOutput }),
  handler: async ({ scope, deps }, { engagement, reason, from, to, cursor, ...filters }) => {
    // The command reads a filter left out as no filter.
    const page = await deps.executor.execute(scope, "listMessages", {
      ...filters,
      reasons: reason === undefined ? undefined : storedReasonsOf(reason),
      fact: engagement === undefined ? undefined : MESSAGE_ENGAGEMENT_FACTS[engagement],
      period: from === undefined || to === undefined ? undefined : { from, to },
      after: pageAfter("messages", cursor),
    });
    return {
      messages: page.items.map(toMessageView),
      nextCursor: nextCursor("messages", page.next),
    };
  },
});

export const messagesGet = defineApiAction({
  kind: "api",
  name: "messages.get",
  description:
    "Get a message with its customer, workflow, version, and step, its send state, delivery result, " +
    "first-time facts, its run's step log, and its recorded clicks and opens, oldest first: when, the kind, " +
    "which link for a click (by its index in the HTML part; an open has none), and its class, direct, proxied, " +
    "or machine, with the reason (Apple's mail proxy for an open, a scanner, a prefetch soon after it was " +
    "accepted, a burst of clicks on several links, a bounced message). Opens are estimates: an open in Apple " +
    "Mail with its privacy protections on is taken for Apple's proxy.",
  method: "GET",
  path: "/api/messages/:id",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.object({ id: z.string().min(1).max(64) }),
  output: messageViewSchema.extend({
    runLog: z.array(z.object({ stepId: z.string(), outcome: z.string(), at: z.number().int() })),
    engagements: z.array(engagementViewSchema),
  }),
  handler: async ({ scope, deps }, input) => {
    const message = await deps.executor.execute(scope, "getMessage", input);
    if (message === null) throw notFound("message");
    const log = await deps.executor.execute(scope, "listStepLogs", { runId: message.runId });
    const engagements = await deps.executor.execute(scope, "listEngagements", {
      messageId: message.id,
    });
    return {
      ...toMessageView(message),
      runLog: log.map(({ stepId, outcome, at }) => ({
        stepId,
        outcome: viewStepOutcome(outcome),
        at,
      })),
      engagements: engagements.map(toEngagementView),
    };
  },
});

export const runsList = defineApiAction({
  kind: "api",
  name: "runs.list",
  description:
    "List one workflow's or one customer's runs, the newest started first, a page at a time; give workflowId, " +
    "customerId, or both. Use it to see who is in a workflow now and where (workflowId with status waiting), " +
    "or which workflows a customer is in or has been through (customerId). Pass a page's `nextCursor` as `cursor` to read the next one; runs started meanwhile " +
    "do not shift the pages. A run is one customer's pass through the workflow version it pinned. Each run identifies its triggering event by eventId and has " +
    "its status, waiting or completed, exited, or failed, with the reason it exited or failed, currentStepId " +
    "(the step it waits at, or the step it ended at), waitingUntil (when a waiting run is next due), " +
    "quarantinedAt (when a waiting run stopped advancing after repeated failures; it stays waiting), " +
    "startedAt, and updatedAt. The list reads one customer's runs when customerId is given, else one " +
    "workflow's waiting runs when status is waiting, else all of the workflow's runs, and checks every other " +
    `filter on the runs it reads, at most ${RUN_LIST_SCAN_LIMIT} a page: such a page can hold fewer runs than ` +
    "limit, or none, and still have a nextCursor, so keep reading while a page has one. A filter that matches " +
    "few of many runs, such as a finished status on a busy workflow, can take many calls: for how many runs " +
    "are at each step or ended each way, call metrics.workflow instead. With status, a run whose status " +
    "changes after a page passed it is not listed again. A run names its customer by external ID and its " +
    "step by ID: call customers.get for the customer, and workflows.getVersion with the run's version for the step.",
  method: "GET",
  path: "/api/runs",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden"],
  input: z
    .object({
      workflowId: workflowId
        .describe(
          "Only this workflow's runs, by the ID it was saved with. Give workflowId, customerId, or both.",
        )
        .optional(),
      customerId: externalId
        .optional()
        .describe(
          "Only this customer's runs, by the external ID your app gave the customer. Give workflowId, customerId, or both.",
        ),
      status: z
        .enum(RUN_LIST_STATUSES)
        .describe(
          "Only runs with this status: waiting (in the workflow now, at a delay; quarantined runs included), completed (went through every step), exited (left early: a condition did not hold, an exit step, or the workflow stopped), or failed.",
        )
        .optional(),
      limit: pageLimit,
      cursor: cursorInput("runs"),
    })
    .refine(
      (input): input is typeof input & ListRunsSelection =>
        input.workflowId !== undefined || input.customerId !== undefined,
      { path: ["workflowId"], message: "workflowId or customerId is required" },
    ),
  output: z.object({ runs: z.array(runViewSchema), nextCursor: nextCursorOutput }),
  example: { workflowId: "welcome", status: "waiting" },
  handler: async ({ scope, deps }, { cursor, ...filters }) => {
    // The command reads a filter left out as no filter.
    const page = await deps.executor.execute(scope, "listRuns", {
      ...filters,
      after: pageAfter("runs", cursor),
    });
    return { runs: page.items.map(toRunView), nextCursor: nextCursor("runs", page.next) };
  },
});

export const metricsWorkflow = defineApiAction({
  kind: "api",
  name: "metrics.workflow",
  description:
    `One workflow's funnel by version, over the runs started in the period (from included, to excluded; milliseconds since the Unix epoch; at most ${MAX_REPORT_INTERVALS} days). ` +
    "For each version with such a run: firstRunAt, when its earliest retained run started (read it as when the version went live; a rollback does not move it); " +
    "runs.started and how many of those runs are active, waiting, completed, exited, or failed now, with exits and failures by reason; " +
    "and every step in order with reached, the runs that reached it, so every step of a version has the same denominator, runs.started, " +
    "with waiting, those waiting there now, and exitedBy and failedBy, those that exited or failed there, by reason. " +
    "A send step also has the figures of those runs' messages there, however late they were sent: sent, the delivered, bounced, and complained totals, " +
    "delivery, bounce, and complaint rates over sent, each sent message's one delivery outcome, skipped and failed messages by reason, and the clicks and opens, as metrics.get counts them. " +
    "It counts runs by when they started, not messages by when they were sent, so its figures differ from metrics.get's for the same period. " +
    "There are no intervals and no time zone. The caveat versions_not_concurrent is always present: versions run at different times. " +
    "So is opens_unreliable: opens are estimates, and humanOpens undercounts Apple Mail readers. " +
    "Re-entry skips, conversions, variants, and per-link clicks are not counted yet. A report over a past period can change after a customer is deleted.",
  method: "GET",
  path: "/api/workflows/:id/metrics",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z
    .object({
      id: workflowId,
      from: reportInstantInput.describe(
        `The period's start, included: runs started at or after it, in ${EPOCH_MILLISECONDS}.`,
      ),
      to: reportInstantInput.describe(
        `The period's end, excluded: runs started before it, in ${EPOCH_MILLISECONDS}.`,
      ),
    })
    .superRefine((input, ctx) => {
      // No intervals and so no time zone: the period is limited by its length, 92 days of 24 hours.
      const issue = (message: string) => ctx.addIssue({ code: "custom", path: ["to"], message });
      if (input.to <= input.from) issue("must be after from");
      else if (input.to - input.from > MAX_REPORT_INTERVALS * 86_400_000) {
        issue(
          `the period is longer than ${MAX_REPORT_INTERVALS} days, the most metrics.workflow counts`,
        );
      }
    }),
  output: workflowMetricsViewSchema,
  handler: async ({ scope, deps }, input) => {
    const report = await deps.executor.execute(scope, "getWorkflowMetrics", {
      workflowId: input.id,
      from: input.from,
      to: input.to,
    });
    if (report === null) throw notFound("workflow");
    return toWorkflowMetricsView(report);
  },
});

export const changesList = defineApiAction({
  kind: "api",
  name: "changes.list",
  description:
    "List the changes made to the project, the newest first, a page at a time: each workflow version " +
    "saved, each approval requested or declined, each version made live (activated, or published on an " +
    "active workflow), each pause or resume of a workflow's sending or of all the project's sending " +
    "(with no workflow), each change of the project's " +
    "tracking or a workflow's, and each webhook " +
    "endpoint created, changed (by the names of the settings changed), deleted, or given a new " +
    "secret, by its ID, with who made it " +
    "(an API key, a " +
    "signed-in user, an MCP connection and its user, or an approver) by ID. To an admin's session, or " +
    "an MCP connection with the admin scope whose user is an admin, it lists the workspace changes " +
    "too: each of the project's API keys created or revoked, and each member of its workspace added, " +
    "given another role, or removed through the members actions, each invitation issued (or issued " +
    "again) or revoked, and each time send approval was turned on or off, by the admin who did it; " +
    "and each invitation accepted, by the user who accepted it (listed as invitation_accepted, not " +
    "member_added). " +
    "`workspaceChanges` says whether they were included or are shown only to admins. A call that " +
    "changed nothing is not listed, nor a change made before the record began. Pass a page's " +
    "`nextCursor` as `cursor` to read the next one. A page can hold fewer changes than `limit`, or " +
    "none, and still have a next one. A change can be listed after newer ones were " +
    "read, below them by its time: to poll for what is new, read from the first page on until you " +
    "pass the newest change you saw by a minute, and drop the IDs you have seen. More kinds of " +
    "change, and of `by`, will be added: treat a `kind` you do not know as a change you cannot show.",
  method: "GET",
  path: "/api/changes",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden"],
  input: z.object({ limit: pageLimit, cursor: cursorInput("changes") }),
  output: z.object({
    changes: z.array(changeViewSchema),
    nextCursor: nextCursorOutput,
    workspaceChanges: z
      .enum(["included", "admin_only"])
      .describe(
        "included: the page lists the workspace's key, member, invitation, and send approval " +
          "changes; admin_only: it lists " +
          "none of them, since only an admin reads them, so none listed does not mean none made.",
      ),
  }),
  handler: async ({ scope, deps, caller }, input) => {
    const included = readsWorkspaceChanges(caller);
    const page = await readChanges(
      deps,
      scope,
      { limit: input.limit, after: pageAfter("changes", input.cursor) },
      included,
    );
    return {
      changes: page.items.flatMap((change) => toChangeView(change) ?? []),
      nextCursor: nextCursor("changes", page.next),
      workspaceChanges: included ? ("included" as const) : ("admin_only" as const),
    };
  },
});

export const metricsGet = defineApiAction({
  kind: "api",
  name: "metrics.get",
  description:
    "Sending figures for the project. Without a period: billableEmails, the ledger's billable emails, and the delivered, bounced, and complained totals, " +
    "which count every retained message with that first-time fact (the first such provider event we applied), not its latest delivery status. " +
    "With from and to (milliseconds since the Unix epoch; from included, to excluded), report counts the messages whose cohort time, " +
    "their first send attempt or their creation when never attempted, is in the period (a message not attempted yet moves to the period of its first attempt): sent (messages with the provider's Send event, billed or not; not a billing figure), " +
    "the delivered, bounced, and complained totals, delivery, bounce, and complaint rates over sent, each with its count, denominator, and the denominator's name, " +
    "each sent message's one delivery outcome (problem, delivered_ok, pending, adding up to sent), and skipped and failed messages by reason, " +
    "and clicks: clickTracked, the sent messages with a link rewritten to the tracker, clicks and humanClicks, those of them with a recorded click and with one not taken for a machine's, " +
    "and the human click rate over clickTracked; " +
    "and opens: openTracked, the sent messages that went out with the open pixel, opens and humanOpens, those of them with a recorded open and with one not taken for a machine's, " +
    "the human open rate over openTracked, and machineOpenShare, the opened messages that only a machine opened, over opens. " +
    "The caveat opens_unreliable is always present: opens are estimates, and Apple Mail readers with its privacy protections on count as machines, so humanOpens undercounts them. " +
    `interval counts by day or by Monday-to-Sunday week in timezone, at most ${MAX_REPORT_INTERVALS} of them; an interval the period cuts short is partial. ` +
    "groupBy splits the figures by workflow, version, or step, one group for each with messages, and workflowId, version, and stepId filter them (version and stepId with workflowId). " +
    "interval, groupBy, and the filters need a period; timezone does not, and every answer repeats it. A report over a past period can change after a customer is deleted.",
  method: "GET",
  path: "/api/metrics",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden"],
  input: z
    .object({
      ...periodInputs,
      timezone: timeZoneInput,
      interval: reportIntervalInput,
      groupBy: z
        .enum(REPORT_DIMENSIONS)
        .describe("Split the figures by workflow, by workflow version, or by workflow step.")
        .optional(),
      ...workflowFilterInputs,
    })
    .superRefine((input, ctx) => {
      const issue = issuesOf(ctx);
      if (wholePeriod(input, issue)) {
        for (const { path, message } of periodIssues(input)) issue(path, message);
      } else if (
        input.from === undefined &&
        input.to === undefined &&
        (input.interval !== "none" ||
          input.groupBy !== undefined ||
          input.workflowId !== undefined ||
          input.version !== undefined ||
          input.stepId !== undefined)
      ) {
        issue("from", "a report needs a period: give from and to");
      }
      workflowFilterIssues(input, issue);
    }),
  output: metricsViewSchema,
  handler: async ({ scope, deps }, input) =>
    toMetricsView(
      await deps.executor.execute(scope, "getMetrics", {
        timezone: input.timezone,
        report:
          input.from === undefined || input.to === undefined
            ? null
            : {
                from: input.from,
                to: input.to,
                interval: input.interval,
                groupBy: input.groupBy ?? null,
                workflowId: input.workflowId ?? null,
                version: input.version ?? null,
                stepId: input.stepId ?? null,
              },
      }),
    ),
});

export const workspacesCreate = defineApiAction({
  kind: "api",
  name: "workspaces.create",
  description:
    "Create a workspace, with the caller as its admin, and its project, in one write. A user may create a limited number of workspaces. " +
    "Without organizationId, the workspace gets a new organization, its billing account, with the caller as its only admin. " +
    "With organizationId (from organizations.list), the workspace is created in that organization, whose workspaces share its billing and allowance; " +
    "only an admin of that organization may, and an organization the caller is not an admin of answers not_found, as an unknown one does. " +
    "The organization's other admins do not become members of the new workspace. " +
    "While sign-in is limited to a list of addresses, a user whose address it does not name (let in by an invitation) answers forbidden. " +
    `The answer's projectId is what a session names in the ${PROJECT_HEADER} header to call the project actions. ` +
    "Its tracking shows that the new project tracks opens and clicks, which is the default; tell the user, " +
    "who may turn it off with projects.setTracking. " +
    "Clients that may retry should send an idempotency key; a replay with the same name returns the workspace and project the first call created. " +
    "A replay that omits organizationId answers the first call's workspace wherever it is. A replay with another name, naming an organization other than the one the first call's workspace is in, by a creator who is no longer a member of that workspace, or of a workspace created before workspaces got their project (an admin creates it with projects.create) answers conflict. " +
    "An internal error may leave the workspace created; retry with the same idempotency key to finish it " +
    "(without a key, a retry creates another workspace, and the operator's resync finishes the first).",
  method: "POST",
  path: "/api/workspaces",
  principal: "user",
  target: "actor",
  role: null,
  scope: null,
  annotations: { readOnly: false, idempotent: false, destructive: false },
  errors: [
    "validation_error",
    "unauthorized",
    "forbidden",
    "not_found",
    "conflict",
    "workspace_limit_reached",
  ],
  input: z.object({
    name: displayName,
    idempotencyKey: z.string().min(1).max(256).optional(),
    organizationId: z
      .string()
      .min(1)
      .max(256)
      .optional()
      .describe(
        "An organization the caller is an admin of, to create the workspace in; without it, the workspace gets a new organization.",
      ),
  }),
  output: createdWorkspaceViewSchema,
  handler: async ({ scope, deps }, input) => {
    await requireListedWhileRestricted(deps, scope.userId, "create a workspace");
    const { store, maxPerUser, installationAdmins, senderSetup, providerRegions } = deps.workspaces;
    // ADR 0068: only an organization's admin adds a workspace to it, which the store's write is
    // conditional on, so an admin removed meanwhile writes nothing.
    const requestedOrganizationId = input.organizationId;
    const organization =
      requestedOrganizationId === undefined
        ? { kind: "new" as const, id: deps.ids.next(ORGANIZATION_ID_PREFIX) }
        : { kind: "existing" as const, id: requestedOrganizationId };
    const result = await store.create(
      scope,
      {
        id: deps.ids.next("wsp"),
        name: input.name,
        createdAt: deps.clock.now(),
        idempotencyKey: input.idempotencyKey ?? null,
        projectId: deps.ids.next("prj"),
        organization,
      },
      maxPerUser,
      installationAdmins,
    );
    if (result.status === "organization_not_found") {
      // An unknown organization and one the caller is not an admin of answer alike.
      throw new ActionError("not_found", "organization not found");
    }
    if (result.status === "limit_reached") {
      throw new ActionError(
        "workspace_limit_reached",
        `a user may create at most ${maxPerUser} workspaces`,
      );
    }
    // A workspace with its own new organization, the billing account the funnel's Checkout and
    // payment belong to; counted once written, whatever happens after, and never for a replay,
    // which created nothing (ADR 0080).
    if (result.status === "created" && organization.kind === "new") {
      countFunnelStep(deps.funnelCounts, "workspace_created", deps.clock.now());
    }
    const view =
      result.status === "created"
        ? result
        : replayedCreation(result, input.name, requestedOrganizationId);
    // The copy runs after the write, as projects.create's does (ADR 0035). A replay by its creator,
    // while still a member, copies again, which finishes a call whose copy was not written.
    const replication = await replicateSenderSetup(
      { senderSetup, providerRegions, executor: deps.executor },
      view.workspace.id,
    );
    if (!replicatedTo(replication, view.project.id)) {
      throw new Error(
        "the new project's sender setup was not written; retry with the same idempotency key to finish it",
      );
    }
    const tracking =
      result.status === "created"
        ? newProjectTracking()
        : await trackingOf(deps, view.workspace.id, view.project.id);
    return toCreatedWorkspaceView(view.workspace, view.project, tracking, view.organizationId);
  },
});

/**
 * What a repeated `workspaces.create` key returns: the first workspace, its project, and its
 * organization, only for the same request, by a member of it, and only once the workspace has its
 * project. A replay names the organization the first call's workspace is in, or none.
 */
function replayedCreation(
  result: Extract<Awaited<ReturnType<WorkspaceStore["create"]>>, { status: "duplicate" }>,
  name: string,
  requiredOrganizationId: string | undefined,
): { workspace: MemberWorkspaceRecord; project: ProjectRecord; organizationId: string | null } {
  const { workspace, callerRole, project } = result;
  if (callerRole === null) {
    throw new ActionError(
      "conflict",
      "this idempotency key was used for a workspace the caller is no longer a member of",
    );
  }
  if (workspace.name !== name) {
    throw new ActionError("conflict", "this idempotency key was used with another name");
  }
  if (requiredOrganizationId !== undefined && result.organizationId !== requiredOrganizationId) {
    throw new ActionError("conflict", "this idempotency key was used with another organization");
  }
  if (project === null) {
    throw new ActionError(
      "conflict",
      "this idempotency key created a workspace before workspaces got their project; an admin creates it with projects.create",
    );
  }
  return {
    workspace: { ...workspace, role: callerRole },
    project,
    organizationId: result.organizationId,
  };
}

export const workspacesList = defineApiAction({
  kind: "api",
  name: "workspaces.list",
  description: "List the workspaces the caller is a member of, with the caller's role in each.",
  method: "GET",
  path: "/api/workspaces",
  principal: "user",
  target: "actor",
  role: null,
  scope: null,
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["unauthorized", "forbidden"],
  input: z.object({}),
  output: z.object({ workspaces: z.array(memberWorkspaceViewSchema) }),
  handler: async ({ scope, deps }) => ({
    workspaces: (await deps.workspaces.store.listForActor(scope)).map(toMemberWorkspaceView),
  }),
});

export const workspacesGet = defineApiAction({
  kind: "api",
  name: "workspaces.get",
  description: `Get the workspace the ${WORKSPACE_HEADER} header selects; the caller must be a member of it.`,
  method: "GET",
  path: "/api/workspace",
  principal: "user",
  target: "workspace",
  role: "member",
  scope: null,
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.object({}),
  output: workspaceViewSchema,
  handler: async ({ scope, deps }) => {
    const workspace = await deps.workspaces.store.get(scope);
    if (workspace === null) throw notFound("workspace");
    return toWorkspaceView(workspace);
  },
});

const memberUserId = z.string().min(1).max(256);
const memberRole = z.enum(WORKSPACE_ROLES);
const memberNotFound = () => notFound("member");
const lastAdmin = (what: string) =>
  new ActionError("conflict", `the workspace's last admin cannot be ${what}`);
/** ADR 0041: an installation admin is admin of every workspace while their address is listed. */
const installationAdmin = (what: string) =>
  new ActionError(
    "conflict",
    `an installation admin cannot be ${what}; the operator removes their address from ADMIN_EMAILS`,
  );

export const workspacesSetSendApproval = defineApiAction({
  kind: "api",
  name: "workspaces.setSendApproval",
  description:
    `Turn send approval on or off for the workspace the ${WORKSPACE_HEADER} header selects. ` +
    "While it is on, a new or changed workflow version that sends email goes live only after a " +
    "person approves it through a mailed link; while it is off, the default, it goes live when " +
    "workflows.activate is confirmed. Versions already live stay live either way, and an approval " +
    "already pending can still be decided. Only a signed-in admin can change it: an API key or an " +
    "MCP connection answers forbidden in both directions. Setting the current value changes nothing.",
  method: "PUT",
  path: "/api/workspace/send-approval",
  principal: "user",
  target: "workspace",
  role: "admin",
  scope: null,
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.strictObject({
    required: z.boolean().describe("Whether sending versions need a person's approval."),
  }),
  output: workspaceViewSchema,
  handler: async ({ scope, deps }, input) => {
    const result = await deps.workspaces.store.setSendApprovalRequired(
      scope,
      input.required,
      changeStamp(deps, deps.clock.now()),
    );
    if (result.status === "actor_not_admin") throw noLongerAdmin();
    return toWorkspaceView(result.workspace);
  },
});

export const membersList = defineApiAction({
  kind: "api",
  name: "members.list",
  description: `List the members of the workspace the ${WORKSPACE_HEADER} header selects, oldest first, with their addresses and roles.`,
  method: "GET",
  path: "/api/workspace/members",
  principal: "user",
  target: "workspace",
  role: "member",
  scope: null,
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.object({}),
  output: z.object({ members: z.array(memberViewSchema) }),
  handler: async ({ scope, deps }) => ({
    members: (await deps.workspaces.store.listMembers(scope)).map(toMemberView),
  }),
});

export const membersAdd = defineApiAction({
  kind: "api",
  name: "members.add",
  description:
    `Add a user to the workspace the ${WORKSPACE_HEADER} header selects, by the address they sign in with, ` +
    "with a role. The user must have signed in before; no invitation is sent, and a pending invitation to the address is revoked. " +
    "While anyone may sign in to the installation, it answers forbidden; invite people with invitations.create instead. " +
    "While sign-in is limited to a list of addresses, an admin whose address it does not name answers forbidden, and an address it does not name answers not_found. " +
    "Adding a member again with the same role returns them, so a retry succeeds; with another role it answers conflict.",
  method: "POST",
  path: "/api/workspace/members",
  principal: "user",
  target: "workspace",
  role: "admin",
  scope: null,
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found", "conflict"],
  input: z.strictObject({ email: z.email().max(320), role: memberRole }),
  output: memberViewSchema,
  handler: async ({ scope, deps }, input) => {
    if (!deps.workspaces.directMemberAdd) {
      throw new ActionError(
        "forbidden",
        "adding members directly is closed while anyone may sign in; invite them with invitations.create",
      );
    }
    await requireListedWhileRestricted(deps, scope.userId, "add members");
    const email = normalizeEmail(input.email);
    // ADR 0070: while a list restricts sign-in, only a listed address can be added; any other
    // answers as one that never signed in, so no invitee is added without consent or found out.
    const list = deps.workspaces.signInList;
    if (list !== null && !list.has(email)) {
      throw new ActionError("not_found", "no user has signed in with this address");
    }
    const now = deps.clock.now();
    const result = await deps.workspaces.store.addMember(
      scope,
      { email, role: input.role, createdAt: now },
      changeStamp(deps, now),
    );
    if (result.status === "actor_not_admin") throw noLongerAdmin();
    if (result.status === "user_not_found") {
      throw new ActionError("not_found", "no user has signed in with this address");
    }
    if (result.member.role !== input.role) {
      throw new ActionError(
        "conflict",
        "the user is already a member with another role; change it with members.setRole",
      );
    }
    return toMemberView(result.member);
  },
});

export const membersSetRole = defineApiAction({
  kind: "api",
  name: "members.setRole",
  description:
    `Set the role of a member of the workspace the ${WORKSPACE_HEADER} header selects. ` +
    "Demoting the workspace's last admin answers conflict: a workspace always keeps an admin. " +
    "On a self-hosted installation, demoting an installation admin (a user whose address ADMIN_EMAILS lists) answers conflict too. " +
    "While sign-in is limited to a list of addresses, an admin whose address it does not name answers forbidden, except on themselves.",
  method: "PUT",
  path: "/api/workspace/members/:userId/role",
  principal: "user",
  target: "workspace",
  role: "admin",
  scope: null,
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found", "conflict"],
  input: z.strictObject({ userId: memberUserId, role: memberRole }),
  output: memberViewSchema,
  handler: async ({ scope, deps }, input) => {
    // Anyone may still change their own role (ADR 0070); only another's needs a listed address.
    if (input.userId !== scope.userId) {
      await requireListedWhileRestricted(deps, scope.userId, "change members' roles");
    }
    const { store, installationAdmins } = deps.workspaces;
    const result = await store.setMemberRole(
      scope,
      input.userId,
      input.role,
      installationAdmins,
      changeStamp(deps, deps.clock.now()),
    );
    if (result.status === "actor_not_admin") throw noLongerAdmin();
    if (result.status === "not_found") throw memberNotFound();
    if (result.status === "last_admin") throw lastAdmin("demoted");
    if (result.status === "installation_admin") throw installationAdmin("demoted");
    return toMemberView(result.member);
  },
});

export const membersRemove = defineApiAction({
  kind: "api",
  name: "members.remove",
  description:
    `Remove a member from the workspace the ${WORKSPACE_HEADER} header selects; an admin may remove themselves. ` +
    "Removing the workspace's last admin answers conflict: a workspace always keeps an admin. " +
    "Removing someone who is not a member answers not_found, so a retry after success does too. " +
    "A pending invitation to the removed address is revoked, and the one they accepted no longer works. " +
    "On a self-hosted installation, removing an installation admin (a user whose address ADMIN_EMAILS lists) answers conflict too. " +
    "While sign-in is limited to a list of addresses, an admin whose address it does not name answers forbidden, except on themselves.",
  method: "POST",
  path: "/api/workspace/members/:userId/remove",
  principal: "user",
  target: "workspace",
  role: "admin",
  scope: null,
  annotations: { readOnly: false, idempotent: false, destructive: true },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found", "conflict"],
  input: z.strictObject({ userId: memberUserId }),
  output: z.object({ userId: z.string(), removed: z.literal(true) }),
  handler: async ({ scope, deps }, input) => {
    // Anyone may still remove themselves (ADR 0070); only removing another needs a listed address.
    if (input.userId !== scope.userId) {
      await requireListedWhileRestricted(deps, scope.userId, "remove members");
    }
    const { store, installationAdmins } = deps.workspaces;
    const result = await store.removeMember(
      scope,
      input.userId,
      installationAdmins,
      changeStamp(deps, deps.clock.now()),
    );
    if (result.status === "actor_not_admin") throw noLongerAdmin();
    if (result.status === "not_found") throw memberNotFound();
    if (result.status === "last_admin") throw lastAdmin("removed");
    if (result.status === "installation_admin") throw installationAdmin("removed");
    return { userId: input.userId, removed: true as const };
  },
});

export const projectsCreate = defineApiAction({
  kind: "api",
  name: "projects.create",
  description:
    `Create the project of the workspace the ${WORKSPACE_HEADER} header selects. workspaces.create already ` +
    "creates a workspace's project, so this is for a workspace created before that. A workspace has one " +
    "project for now, so a second answers conflict. Clients that may retry should send an idempotency " +
    "key; a replay returns the project the first call created. An internal error may leave the " +
    "project created; retry (with the same key, or without one, which answers conflict) to finish " +
    `it. The project's ID is what a session names in the ${PROJECT_HEADER} header to call the ` +
    "project actions. Its tracking shows that the new project tracks opens and clicks, which is the " +
    "default; tell the user, who may turn it off with projects.setTracking.",
  method: "POST",
  path: "/api/workspace/projects",
  principal: "user",
  target: "workspace",
  role: "admin",
  scope: null,
  annotations: { readOnly: false, idempotent: false, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found", "conflict"],
  input: z.strictObject({ idempotencyKey: z.string().min(1).max(256).optional() }),
  output: projectViewSchema,
  handler: async ({ scope, deps }, input) => {
    const { store, senderSetup, providerRegions } = deps.workspaces;
    const result = await store.createProject(scope, {
      id: deps.ids.next("prj"),
      createdAt: deps.clock.now(),
      idempotencyKey: input.idempotencyKey ?? null,
    });
    if (result.status === "actor_not_admin") throw noLongerAdmin();
    // The copy runs after the insert because replication writes to the projects the control plane
    // lists, so a new project receives the sender setup only once its row exists (ADR 0035). On a
    // replay or a conflict the caller is a confirmed admin, and copying again repairs a copy an
    // earlier call left unwritten, with or without a key.
    const replication = await replicateSenderSetup(
      { senderSetup, providerRegions, executor: deps.executor },
      scope.workspaceId,
    );
    // A conflict names no project, so every copy must succeed; while a workspace has one project
    // that is the same store. Once a workspace may have several, another project whose copy fails
    // for good would fail this call too; the operator's resync is the repair for that store.
    const copied =
      result.status === "has_project"
        ? replication.failedProjectIds.length === 0
        : replicatedTo(replication, result.project.id);
    if (!copied) throw new Error("the project's sender setup was not written; retry to finish it");
    if (result.status === "has_project") {
      throw new ActionError(
        "conflict",
        "this workspace already has a project; a workspace has one project for now",
      );
    }
    const tracking =
      result.status === "created"
        ? newProjectTracking()
        : await trackingOf(deps, scope.workspaceId, result.project.id);
    return toProjectView(result.project, tracking);
  },
});

export const projectsList = defineApiAction({
  kind: "api",
  name: "projects.list",
  description: `List the projects of the workspace the ${WORKSPACE_HEADER} header selects, oldest first.`,
  method: "GET",
  path: "/api/workspace/projects",
  principal: "user",
  target: "workspace",
  role: "member",
  scope: null,
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.object({}),
  output: z.object({ projects: z.array(projectViewSchema) }),
  handler: async ({ scope, deps }) => {
    const projects = await deps.workspaces.store.listProjects(scope);
    return {
      projects: await Promise.all(
        projects.map(async (p) =>
          toProjectView(p, await trackingOf(deps, scope.workspaceId, p.id)),
        ),
      ),
    };
  },
});

/**
 * A project just created has set no tracking, so it has the defaults; answering them without
 * reading its store keeps a store that cannot be reached from failing a create that succeeded.
 * A replay reads the store, where the settings may have changed since.
 */
function newProjectTracking() {
  return { ...DEFAULT_TRACKING };
}

/**
 * The tracking settings of a project of the caller's workspace, from the project's own store,
 * where the send path reads them (ADR 0046). The project is one the control plane listed or
 * created under that workspace. A store that cannot be reached fails the action that reads it,
 * `projects.list` included; accepted while a workspace has one project.
 */
function trackingOf(deps: ActionDeps, workspaceId: string, projectId: string) {
  return deps.executor.execute(
    scopeForWorkspaceProject({ workspaceId, projectId }),
    "getTrackingSettings",
    {},
  );
}

export const projectsGetTracking = defineApiAction({
  kind: "api",
  name: "projects.getTracking",
  description:
    `Get the open and click tracking of the project the ${PROJECT_HEADER} header selects: both are on ` +
    "until an admin changes them with projects.setTracking. Opens and clicks are tracked and recorded " +
    "where the installation has a tracking host.",
  method: "GET",
  path: "/api/project/tracking",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["unauthorized", "forbidden", "not_found"],
  input: z.object({}),
  output: z.object({ projectId: z.string(), tracking: trackingViewSchema }),
  handler: async ({ scope, deps }) => ({
    projectId: scope.projectId,
    tracking: await deps.executor.execute(scope, "getTrackingSettings", {}),
  }),
});

export const projectsSetTracking = defineApiAction({
  kind: "api",
  name: "projects.setTracking",
  description:
    `Turn open and click tracking on or off for the project the ${PROJECT_HEADER} header selects. ` +
    "Both are on until changed. Opens are recorded by an invisible image in HTML mail, clicks by links " +
    "rewritten to redirect through the tracking host; text-only mail is never tracked. A workflow's " +
    "tracking (workflows.setTracking), a send step's, and a customer's trackingOptOut attribute can " +
    "only turn tracking off for a message, never on. " +
    "The settings apply to messages sent from then on, including those already queued. Opens and " +
    "clicks are tracked and recorded where the installation has a tracking host; opens are estimates " +
    "(Apple Mail with its privacy protections on loads the image whether or not the email is read). " +
    "You are the controller of your recipients' data: where the law asks for their consent to tracking " +
    "(the EU's ePrivacy rules, for example), obtaining it is yours, and setting trackingOptOut to true " +
    "for a customer is how you honour its absence.",
  method: "PUT",
  path: "/api/project/tracking",
  principal: "any",
  target: "project",
  role: "admin",
  scope: "admin",
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.strictObject({
    opens: z.boolean().describe("Record opens with an invisible image in HTML mail."),
    clicks: z.boolean().describe("Rewrite links in HTML mail to record clicks."),
  }),
  output: z.object({ projectId: z.string(), tracking: trackingViewSchema }),
  handler: async ({ scope, deps, caller }, input) => ({
    projectId: scope.projectId,
    tracking: await deps.executor.execute(scope, "setTrackingSettings", {
      ...input,
      by: principalOf(caller),
    }),
  }),
});

const keyId = z.string().min(1).max(64);

/**
 * An API key's name: a display name that holds no credential prefix, so a key's secret
 * pasted into the field, which every admin would then read and which cannot be changed, is refused instead of stored (ADR 0026).
 */
const apiKeyName = displayName.refine(
  (name) =>
    !Object.values(CREDENTIAL_PREFIXES).some((prefix) => name.toLowerCase().includes(prefix)),
  { message: "must not contain a Customer.lite key or secret (such as cl_sk_…)" },
);

export const apiKeysCreate = defineApiAction({
  kind: "api",
  name: "apiKeys.create",
  description:
    `Create a secret API key (cl_sk_) for the project the ${PROJECT_HEADER} header selects. The key ` +
    "acts on that project with every API scope, and an optional name tells it apart from the " +
    "project's other keys. Its plaintext is in this response only: it is " +
    "stored hashed, and every other response shows its prefix and last four characters. Clients " +
    "that may retry should send an idempotency key; since the plaintext cannot be shown again, a " +
    "replay answers conflict and names the key the first call created, which the caller can revoke " +
    "if the plaintext was lost. Where the installation requires a paid subscription for API " +
    "access, as the managed service does, it answers subscription_required while the project's " +
    "organization has none in a paid period.",
  method: "POST",
  path: "/api/api-keys",
  principal: "user",
  target: "project",
  role: "admin",
  scope: null,
  annotations: { readOnly: false, idempotent: false, destructive: false },
  errors: [
    "validation_error",
    "unauthorized",
    "forbidden",
    "not_found",
    "conflict",
    "subscription_required",
  ],
  input: z.strictObject({
    name: apiKeyName
      .nullable()
      .optional()
      .describe(
        "A name for people, 1 to 100 characters on one line, such as where the key is used. " +
          "Control, format (invisible), and line or paragraph separator characters, and a key " +
          "or secret (cl_…), are refused with validation_error; leading and trailing spaces are " +
          "dropped. It cannot be changed " +
          "later. Omit it, or send null, for a key without a name.",
      ),
    idempotencyKey: z
      .string()
      .min(1)
      .max(256)
      .optional()
      .describe(
        "A unique string for this create call, such as a UUID. Send the same one when retrying " +
          "a call whose answer was lost, so the retry creates no second key.",
      ),
  }),
  output: z.object({
    key: apiKeyViewSchema,
    secret: z
      .string()
      .describe("The key itself (cl_sk_…), as a Bearer token. Shown in this response only."),
  }),
  handler: async ({ scope, deps, caller }, input) => {
    // No key for an organization in no paid period: it could not be used (ADR 0076).
    await requireApiAccess(deps, scope.workspaceId);
    const secret = `${CREDENTIAL_PREFIXES.secret}${deps.ids.secret()}`;
    const now = deps.clock.now();
    const result = await deps.apiKeys.create(
      scope,
      caller.userId,
      {
        id: deps.ids.next("key"),
        name: input.name ?? null,
        keyHash: hashApiKey(secret),
        prefix: CREDENTIAL_PREFIXES.secret,
        last4: secret.slice(-4),
        createdAt: now,
        idempotencyKey: input.idempotencyKey ?? null,
      },
      changeStamp(deps, now),
    );
    if (result.status === "actor_not_admin") throw noLongerAdmin();
    if (result.status === "duplicate") {
      throw new ActionError(
        "conflict",
        `this idempotency key already created the API key ${result.key.id}, whose plaintext was ` +
          "shown only then; revoke it if the plaintext was lost, and create another",
      );
    }
    return { key: toApiKeyView(result.key), secret };
  },
});

export const apiKeysList = defineApiAction({
  kind: "api",
  name: "apiKeys.list",
  description:
    `List the API keys of the project the ${PROJECT_HEADER} header selects, revoked ones included, ` +
    "oldest first. Each shows its ID, name, prefix, last four characters, and when it was last " +
    "used; never the key.",
  method: "GET",
  path: "/api/api-keys",
  principal: "user",
  target: "project",
  role: "admin",
  scope: null,
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.strictObject({}),
  output: z.object({ keys: z.array(apiKeyViewSchema) }),
  handler: async ({ scope, deps }) => ({
    keys: (await deps.apiKeys.list(scope)).map(toApiKeyView),
  }),
});

export const apiKeysRevoke = defineApiAction({
  kind: "api",
  name: "apiKeys.revoke",
  description:
    `Revoke an API key of the project the ${PROJECT_HEADER} header selects: from the next ` +
    "request on, the key answers unauthorized on REST and MCP, so every backend or assistant " +
    "that uses it stops working until given another key. Check its lastUsedAt in apiKeys.list " +
    "first to see whether it is still in use. Revoking a revoked key returns it unchanged. An ID " +
    "that names no key of this project answers not_found.",
  method: "POST",
  path: "/api/api-keys/:id/revoke",
  principal: "user",
  target: "project",
  role: "admin",
  scope: null,
  annotations: { readOnly: false, idempotent: true, destructive: true },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.strictObject({ id: keyId }),
  output: apiKeyViewSchema,
  handler: async ({ scope, deps, caller }, input) => {
    const now = deps.clock.now();
    const result = await deps.apiKeys.revoke(
      scope,
      caller.userId,
      input.id,
      now,
      changeStamp(deps, now),
    );
    if (result.status === "actor_not_admin") throw noLongerAdmin();
    if (result.status === "not_found") throw notFound("API key");
    return toApiKeyView(result.key);
  },
});

export const providerEventsReceive = defineEndpointAction({
  kind: "endpoint",
  name: "providerEvents.receive",
  description:
    "Receives delivery events from the email provider. Verified before parsing; each event's project " +
    "comes from its send-time tags and is confirmed against the stored message before any write.",
  method: "POST",
  path: "/provider-events/:provider",
  auth: "provider_signature",
  handler: async ({ deps, params }, request) => {
    const provider = deps.emailProvider;
    // A provider the composition root can wire but has not selected never gets here: it answers 503.
    if (params.provider !== provider.name) return endpointError("not_found", "unknown provider");
    if (!(await provider.verifyWebhook(request))) {
      return endpointError("unauthorized", "invalid signature");
    }
    let events: NormalizedProviderEvent[];
    try {
      events = provider.normalizeEvents(request.body);
    } catch {
      return endpointError("validation_error", "unreadable payload");
    }
    const byProject = Map.groupBy(events, (e) => e.tags.projectId);
    const totals = { applied: 0, duplicates: 0, unmatched: 0 };
    for (const [projectId, projectEvents] of byProject) {
      const scope = await scopeForProviderEvent(deps.controlStore, projectId);
      if (scope === null) {
        totals.unmatched += projectEvents.length;
        continue;
      }
      const result = await deps.executor.execute(scope, "applyProviderEvents", {
        events: projectEvents,
      });
      totals.applied += result.applied;
      totals.duplicates += result.duplicates;
      totals.unmatched += result.unmatched;
    }
    return { status: 200, body: totals };
  },
});

const linkSecret = z.string().min(1).max(256);
const viewBody = z.strictObject({ secret: linkSecret });
const decisionBody = z.strictObject({
  secret: linkSecret,
  decision: z.enum(["approve", "decline"]),
});

const approvalLinkNotFound = () => endpointError("not_found", "approval link not found");

/**
 * Why a link's approval cannot be decided, in a `reason` field the approval
 * page shows, besides the message (ADR 0033). The view answers the same way.
 */
function approvalRefusal(reason: SendApprovalRefusal) {
  const refusal = endpointError("conflict", `the send approval cannot be decided: ${reason}`);
  return { status: refusal.status, body: { error: { ...refusal.body.error, reason } } };
}

/**
 * Authenticates a request to an approval endpoint by its link (ADR 0033): parses
 * the body, finds the link's project scope (an unknown project never reaches a
 * project store), checks the secret, and only then reads who may decide now,
 * so a request without a valid secret costs no control-plane read. Gives the
 * link's input for `viewSendApproval` or `decideSendApproval`, or the response
 * that refuses the request.
 */
async function authenticateApprovalRequest<S extends z.ZodType<{ secret: string }>>(
  deps: ActionDeps,
  params: Record<string, string>,
  rawBody: string,
  schema: S,
  expected: string,
): Promise<
  | { response: { status: number; body: unknown } }
  | {
      scope: ProjectScope;
      body: z.output<S>;
      link: { linkId: string; secret: string; approverIds: string[] };
    }
> {
  let body: z.output<S>;
  try {
    body = schema.parse(JSON.parse(rawBody));
  } catch {
    return { response: endpointError("validation_error", `expected ${expected}`) };
  }
  const scope = await scopeForApprovalLink(deps.controlStore, params.projectId!);
  if (scope === null) return { response: approvalLinkNotFound() };
  const secret = { linkId: params.linkId!, secret: body.secret };
  if (!(await deps.executor.execute(scope, "approvalLinkSecretMatches", secret))) {
    return { response: approvalLinkNotFound() };
  }
  const recipients = await deps.sendApproval.recipients(scope);
  return { scope, body, link: { ...secret, approverIds: recipients.map((r) => r.id) } };
}

export const sendApprovalsView = defineEndpointAction({
  kind: "endpoint",
  name: "sendApprovals.view",
  description:
    "The approval page posts the secret of its link, read from the link's fragment, and gets what the " +
    "approval would let go live: the approval, the workflow's name, and the version's definition, as " +
    "JSON. It refuses what a decision refuses and decides nothing. Authenticated by the link (ADR 0033).",
  method: "POST",
  path: "/approvals/:projectId/:linkId/view",
  auth: "approval_link",
  handler: async ({ deps, params }, request) => {
    const parsed = await authenticateApprovalRequest(
      deps,
      params,
      request.body,
      viewBody,
      "{ secret }",
    );
    if ("response" in parsed) return parsed.response;
    const result = await deps.executor.execute(parsed.scope, "viewSendApproval", parsed.link);
    if (result.status === "not_found") return approvalLinkNotFound();
    if (result.status === "refused") return approvalRefusal(result.reason);
    let definition = result.definition;
    let schedule;
    if (definition.trigger.type === "once") {
      const { pinned: _pinned, audienceName, ...trigger } = definition.trigger;
      schedule = {
        audience: recipientDescription(trigger.recipients, audienceName),
      };
      definition = { ...definition, trigger };
    }
    return {
      status: 200,
      body: {
        ...(schedule && { schedule }),
        sendApproval: toSendApprovalView(result.approval, "pending"),
        workflow: { id: result.approval.workflowId, name: result.workflowName },
        definition,
      },
    };
  },
});

export const sendApprovalsDecide = defineEndpointAction({
  kind: "endpoint",
  name: "sendApprovals.decide",
  description:
    "An approver approves or declines a send approval with the secret of their link, which the approval " +
    "page reads from the link's fragment and posts here. Authenticated by the link, so it is not an MCP " +
    "tool and no API key can decide (ADR 0033).",
  method: "POST",
  path: "/approvals/:projectId/:linkId/decision",
  auth: "approval_link",
  handler: async ({ deps, params }, request) => {
    const parsed = await authenticateApprovalRequest(
      deps,
      params,
      request.body,
      decisionBody,
      "{ secret, decision: approve | decline }",
    );
    if ("response" in parsed) return parsed.response;
    const result = await deps.executor.execute(parsed.scope, "decideSendApproval", {
      ...parsed.link,
      decision: parsed.body.decision,
    });
    if (result.status === "not_found") return approvalLinkNotFound();
    if (result.status === "refused") return approvalRefusal(result.reason);
    return {
      status: 200,
      body: { sendApproval: toSendApprovalView(result.approval, result.approval.status) },
    };
  },
});

export const customersUnsubscribeByLink = defineEndpointAction({
  kind: "endpoint",
  name: "customers.unsubscribeByLink",
  description:
    "RFC 8058 one-click unsubscribe: a POST to the `List-Unsubscribe` link of a marketing mail " +
    "unsubscribes its recipient, with no confirmation and no sign-in. The body is ignored; the link's " +
    "token authenticates. A repeated POST changes nothing. A GET of the link only shows a page (ADR 0036).",
  method: "POST",
  path: UNSUBSCRIBE_LINK_PATH,
  auth: "unsubscribe_link",
  handler: async ({ deps, params }) => {
    const linkNotFound = endpointError("not_found", "unsubscribe link not found");
    // An unknown project never reaches a project store.
    const scope = await scopeForUnsubscribeLink(deps.controlStore, params.projectId!);
    if (scope === null) return linkNotFound;
    const result = await deps.executor.execute(scope, "unsubscribeByLink", {
      messageId: params.messageId!,
      token: params.token!,
    });
    if (result.status === "not_found") return linkNotFound;
    return { status: 200, body: { unsubscribed: true } };
  },
});

/** The action registry: every operation, declared once. */
export const actions: readonly Action[] = [
  audiencesCreate,
  audiencesGet,
  audiencesList,
  audiencesPreview,
  customersUpsert,
  emailsPreview,
  customersGet,
  customersGetByEmail,
  customersList,
  customersUnsubscribe,
  eventsTrack,
  eventsList,
  workflowsUpsert,
  workflowsActivate,
  workflowsCancelSchedule,
  workflowsPause,
  workflowsResume,
  workflowsList,
  workflowsListScheduleFailures,
  workflowsSearch,
  workflowsGet,
  workflowsSetTracking,
  workflowsListVersions,
  workflowsGetVersion,
  sendApprovalsGet,
  messagesList,
  messagesGet,
  runsList,
  metricsGet,
  metricsWorkflow,
  changesList,
  workspacesCreate,
  workspacesList,
  workspacesGet,
  workspacesSetSendApproval,
  creditsCheckout,
  organizationsList,
  organizationsRename,
  ...organizationBillingActions,
  membersList,
  membersAdd,
  membersSetRole,
  membersRemove,
  ...invitationActions,
  projectsCreate,
  projectsList,
  projectsGetTracking,
  projectsSetTracking,
  ...sendingActions,
  ...sendingDomainActions,
  apiKeysCreate,
  apiKeysList,
  apiKeysRevoke,
  ...webhookEndpointActions,
  ...grantActions,
  providerEventsReceive,
  paymentEventsReceive,
  sendApprovalsView,
  sendApprovalsDecide,
  customersUnsubscribeByLink,
];

/** The registry's `api` actions: the REST operations and MCP tools. */
export const apiActions: readonly ApiAction[] = actions.filter(isApiAction);
