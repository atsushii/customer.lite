// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import type { ProjectScope } from "../auth";
import {
  MAX_EARLIER_WEBHOOK_SECRETS,
  MAX_WEBHOOK_ENDPOINTS,
  WEBHOOK_SECRET_OVERLAP_MS,
  WEBHOOK_TEST_INTERVAL_MS,
} from "../commands/webhook-endpoints";
import type { SecretCipher, SecretBinding } from "../ports";
import { WEBHOOK_ERROR_CLASSES, type WebhookEndpointRecord } from "../records";
import { singleLineText } from "../text";
import { WEBHOOK_RETRY_DELAYS_SECONDS } from "../webhooks/deliver";
import {
  WEBHOOK_DELIVERY_RECORD_INTERVAL_MS,
  WEBHOOK_ENDPOINT_STATUSES,
  WEBHOOK_RECENT_DELIVERY_MS,
  webhookEndpointStatus,
} from "../webhooks/endpoint-status";
import { MAX_WEBHOOK_URL_LENGTH, readWebhookUrl } from "../webhooks/endpoint-url";
import {
  MESSAGE_EVENT_TYPES,
  WEBHOOK_FREQUENCIES,
  type MessageEventType,
} from "../webhooks/event-types";
import {
  sendWebhookEvents,
  WEBHOOK_BATCH_MAX_BYTES,
  webhookSigningKeys,
} from "../webhooks/request";
import {
  mintWebhookSigningSecret,
  WEBHOOK_SIGNING_SECRET_PREFIX,
  WEBHOOK_SIGNING_SECRET_PURPOSE,
  webhookSecretLast4,
} from "../webhooks/secret";
import { ActionError, defineApiAction, type ApiActionDeps } from "./define";
import { principalOf } from "./principal";

// The `webhookEndpoints.*` actions (ADR 0059): where a project's message events are sent. Only an
// admin, with the admin scope, may call them, listing included, because a URL can be a credential.
// A signing secret is in the response that creates or rotates it and nowhere else.

const PREFIX = WEBHOOK_SIGNING_SECRET_PREFIX;
const timestamp = z.number().int().describe("Milliseconds since the Unix epoch.");
const endpointId = z.string().min(1).max(64).describe("The endpoint's ID (whk_…).");

const redacted = {
  prefix: z.string().describe(`The prefix, ${PREFIX}.`),
  last4: z.string().describe("The last four characters."),
};

const RECENT_DAYS = WEBHOOK_RECENT_DELIVERY_MS / 86_400_000;
const RECORD_MINUTES = WEBHOOK_DELIVERY_RECORD_INTERVAL_MS / 60_000;
const RETRY_HOURS = Math.round(
  WEBHOOK_RETRY_DELAYS_SECONDS.reduce((sum, delay) => sum + delay, 0) / 3_600,
);

/**
 * What a receiver's answer or an error class means, and what to do about it: the same words for
 * `lastFailure` and `webhookEndpoints.test`, so an assistant reads both one way.
 */
const WHAT_A_RESULT_MEANS =
  "What an HTTP status or errorClass means: 2xx: the receiver accepted it. 3xx: the URL " +
  "redirects, and redirects are not followed; ask the user for the URL it should be, and update " +
  "url. 401 or 403: the receiver refused the request; ask the user to check that it verifies " +
  "with this endpoint's signing secret (the last four characters are in signing) and needs no " +
  "other credential. Rotating the secret does not fix this until the receiver deploys the new " +
  "one: rotate only if the secret was lost or leaked. 404 or 405: the path is wrong, or does not " +
  `take POST. 413: the receiver must accept bodies of ${WEBHOOK_BATCH_MAX_BYTES.toLocaleString("en-US")} ` +
  "bytes. 429 or 5xx: the receiver was busy or failed; look at its logs. timeout: it did not " +
  "answer within 10 seconds; answer 2xx first and process afterwards. network: the request " +
  "failed on the network (DNS, TLS certificate, or connection), and may have reached the " +
  "receiver; check that the host is public, its server or tunnel is up, and it serves a " +
  "valid certificate. url_refused: the URL rules refuse the url now; update it. " +
  "secret_unavailable: this installation cannot decrypt the signing secret; its operator must " +
  "restore the encryption key, so tell the user.";

export const webhookEndpointViewSchema = z.object({
  id: z.string().describe("The endpoint's ID (whk_…)."),
  name: z.string(),
  url: z.string().describe("Where batches are posted."),
  eventTypes: z.array(z.enum(MESSAGE_EVENT_TYPES)).describe("The message event types it takes."),
  frequency: z
    .enum(WEBHOOK_FREQUENCIES)
    .describe("every: every event; first: only the first event of each type per message."),
  enabled: z.boolean().describe("A disabled endpoint is kept and sent nothing."),
  // Named apart from the plaintext `secret` of create and rotateSecret, which only they return.
  signing: z
    .object({
      ...redacted,
      earlier: z
        .array(z.object({ ...redacted, expiresAt: timestamp.describe("When it stops signing.") }))
        .describe(
          "The secrets rotations replaced that still sign beside it, the newest first: at most " +
            "two, each for 24 hours from when it was replaced.",
        ),
    })
    .describe(
      "The signing secret, redacted: the secret itself is shown only when created or rotated.",
    ),
  lastFailure: z
    .object({
      at: timestamp,
      status: z
        .number()
        .int()
        .nullable()
        .describe("The receiver's HTTP status; null for an error."),
      errorClass: z
        .enum(WEBHOOK_ERROR_CLASSES)
        .nullable()
        .describe("What stopped the attempt; null when the receiver answered."),
      givenUp: z.boolean().describe("Whether the batch was given up, its events unsent."),
    })
    .nullable()
    .describe(
      "The last batch that failed; null when none did, or once one succeeds after it. Failed " +
        `batches are retried for about ${RETRY_HOURS} hours, then given up. ` +
        WHAT_A_RESULT_MEANS,
    ),
  lastGivenUpAt: timestamp
    .nullable()
    .describe(
      "When a batch was last given up, or an event dropped unsent; null when never. A success " +
        "does not clear it, so events lost in an outage still show: tell the user those events " +
        "were not delivered.",
    ),
  lastDeliveredAt: timestamp
    .nullable()
    .describe(
      "When a batch of events last reached the endpoint (it answered 2xx). Recorded at most once " +
        `every ${RECORD_MINUTES} minutes, so the latest delivery may be up to that much later; ` +
        "null if none has. A webhookEndpoints.test does not set it.",
    ),
  status: z
    .enum(WEBHOOK_ENDPOINT_STATUSES)
    .describe(
      "Whether the endpoint works, judged from its batches of message events (a word, unlike " +
        "the HTTP status numbers in lastFailure and in webhookEndpoints.test's answer). failing: " +
        "lastFailure is set, so a batch failed and none has succeeded since. Read lastFailure, " +
        "call webhookEndpoints.test, and act on the HTTP status or errorClass it answers. Once " +
        "the test answers 2xx the receiver works, but failing stays until the next batch is " +
        "delivered: a retry of the failed batch (lastFailure.givenUp false), or the next new " +
        "event. A disabled endpoint gets no batch. Never delete and recreate an endpoint to " +
        "clear failing: that drops its pending batches and gives it a new secret. active: a batch " +
        `reached it in the last ${RECENT_DAYS} days and none has failed since. no_recent_events: ` +
        "none in that time, which is not a fault by itself; if events were expected, check " +
        "enabled and eventTypes, and call webhookEndpoints.test. It does not " +
        "say whether the endpoint is enabled: read enabled.",
    ),
  createdAt: timestamp,
  updatedAt: timestamp,
});

/** The endpoint as the actions answer it, its `status` derived at `now`. */
export function toWebhookEndpointView(
  e: WebhookEndpointRecord,
  now: number,
): z.input<typeof webhookEndpointViewSchema> {
  return {
    id: e.id,
    name: e.name,
    url: e.url,
    eventTypes: e.eventTypes,
    frequency: e.frequency,
    enabled: e.enabled,
    signing: {
      prefix: PREFIX,
      last4: e.secret.last4,
      earlier: e.earlierSecrets.map((s) => ({
        prefix: PREFIX,
        last4: s.last4,
        expiresAt: s.expiresAt,
      })),
    },
    lastFailure: e.lastFailure,
    lastGivenUpAt: e.lastGivenUpAt,
    lastDeliveredAt: e.lastDeliveredAt,
    status: webhookEndpointStatus(e, now),
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  };
}

const withSecret = z.object({
  endpoint: webhookEndpointViewSchema,
  secret: z
    .string()
    .describe(
      `The signing secret (${PREFIX}…). Shown in this response only: give it to the user, and ` +
        "repeat it nowhere else. A Standard Webhooks library takes it without the leading cl_ " +
        "(as whsec_…).",
    ),
});

const name = singleLineText.min(1).max(100).describe("A name for people, 1 to 100 characters.");
const url = z
  .string()
  .max(MAX_WEBHOOK_URL_LENGTH)
  .describe(
    "An https: URL on the default port, with no user name or password, whose host is a domain " +
      "name (not localhost or an IP address) other than this installation's own app, API, MCP, and tracking hosts.",
  );
const eventTypes = z
  .array(z.enum(MESSAGE_EVENT_TYPES))
  .min(1)
  .max(MESSAGE_EVENT_TYPES.length)
  .describe("The message event types to send, at least one.");
const frequency = z
  .enum(WEBHOOK_FREQUENCIES)
  .describe(
    "every: every event of the types; first: only the first event of each type per message " +
      "(the first open, the first click). A change applies to events produced after it.",
  );
const enabled = z.boolean().describe("false keeps the endpoint and sends it nothing.");

/** The types, each once, in the catalog's order, so a list is stored one way. */
const inCatalogOrder = (types: readonly MessageEventType[]): MessageEventType[] =>
  MESSAGE_EVENT_TYPES.filter((type) => types.includes(type));

/** The URL as stored, or the validation error `create` and `update` both answer. */
function checkedUrl(deps: ApiActionDeps, value: string): string {
  const read = readWebhookUrl(value, deps.webhooks.ownHosts);
  if (read.ok) return read.url;
  throw new ActionError("validation_error", "invalid input", [
    { path: "url", message: read.message },
  ]);
}

/**
 * The cipher of an installation that can send webhooks, which needs both the queue and the key;
 * else `webhooks_unavailable`.
 */
function webhookCipherOf(deps: ApiActionDeps): SecretCipher {
  if (!deps.webhooks.queueBound) {
    throw new ActionError(
      "webhooks_unavailable",
      "this installation cannot send webhooks: its operator has not bound the webhooks queue",
    );
  }
  if (deps.webhooks.cipher !== null) return deps.webhooks.cipher;
  throw new ActionError(
    "webhooks_unavailable",
    "this installation cannot keep webhook signing secrets: its operator has not set SECRET_KEK_ID",
  );
}

const bindingOf = (scope: ProjectScope, endpointId: string): SecretBinding => ({
  projectId: scope.projectId,
  purpose: WEBHOOK_SIGNING_SECRET_PURPOSE,
  recordId: endpointId,
});

/** A new secret for the endpoint: its plaintext for the response, and what the store keeps. */
async function newSecret(deps: ApiActionDeps, cipher: SecretCipher, binding: SecretBinding) {
  const secret = mintWebhookSigningSecret(deps.ids);
  const ciphertext = await cipher.encrypt(secret, binding);
  return { secret, stored: { ciphertext, last4: webhookSecretLast4(secret) } };
}

const endpointNotFound = () => new ActionError("not_found", "webhook endpoint not found");

const ADMIN = {
  principal: "any",
  target: "project",
  role: "admin",
  scope: "admin",
} as const;

const AVAILABILITY =
  "An installation whose operator has not set SECRET_KEK_ID, or has not bound the webhooks " +
  "queue, answers webhooks_unavailable.";

export const webhookEndpointsCreate = defineApiAction({
  kind: "api",
  name: "webhookEndpoints.create",
  description:
    "Create a webhook endpoint: an https URL the project's message events (sent, delivered, " +
    "bounced, opened, clicked, and the other message.* types) are to be posted to in signed " +
    "batches, a few seconds after they happen. " +
    "These are not events.track events. Each event carries the recipient's email address, so the " +
    "endpoint receives personal data: where it points is your choice and responsibility. " +
    `A project has at most ${MAX_WEBHOOK_ENDPOINTS} endpoints; the next is endpoint_limit_reached. ` +
    "eventTypes defaults to every type, frequency to every, enabled to true. The signing secret is " +
    "in this response only: give it to the user, and repeat it nowhere else. It is stored " +
    "encrypted, and every other response shows its last four characters. Send an idempotency key if you may retry: a replay answers conflict and names the " +
    "endpoint the first call created, whose secret webhookEndpoints.rotateSecret replaces if it " +
    `was lost. ${AVAILABILITY}`,
  method: "POST",
  path: "/api/webhook-endpoints",
  ...ADMIN,
  annotations: { readOnly: false, idempotent: false, destructive: false },
  errors: [
    "validation_error",
    "unauthorized",
    "forbidden",
    "not_found",
    "conflict",
    "endpoint_limit_reached",
    "webhooks_unavailable",
  ],
  input: z.strictObject({
    name,
    url,
    eventTypes: eventTypes.optional(),
    frequency: frequency.optional(),
    enabled: enabled.optional(),
    idempotencyKey: z.string().min(1).max(256).optional(),
  }),
  output: withSecret,
  handler: async ({ scope, deps, caller }, input) => {
    const checked = checkedUrl(deps, input.url);
    const cipher = webhookCipherOf(deps);
    const id = deps.ids.next("whk");
    const { secret, stored } = await newSecret(deps, cipher, bindingOf(scope, id));
    const result = await deps.executor.execute(scope, "createWebhookEndpoint", {
      id,
      name: input.name,
      url: checked,
      eventTypes: inCatalogOrder(input.eventTypes ?? MESSAGE_EVENT_TYPES),
      frequency: input.frequency ?? "every",
      enabled: input.enabled ?? true,
      secret: stored,
      idempotencyKey: input.idempotencyKey ?? null,
      by: principalOf(caller),
    });
    if (result.status === "limit_reached") {
      throw new ActionError(
        "endpoint_limit_reached",
        `a project has at most ${MAX_WEBHOOK_ENDPOINTS} webhook endpoints; delete one first`,
      );
    }
    if (result.status === "duplicate") {
      throw new ActionError(
        "conflict",
        `this idempotency key already created the webhook endpoint ${result.endpoint.id}, whose ` +
          "secret was shown only then; rotate its secret if it was lost",
      );
    }
    return { endpoint: toWebhookEndpointView(result.endpoint, deps.clock.now()), secret };
  },
});

export const webhookEndpointsList = defineApiAction({
  kind: "api",
  name: "webhookEndpoints.list",
  description:
    "List the project's webhook endpoints, the oldest first, each with its URL, event types, " +
    "whether it is enabled, its status (active, no_recent_events, or failing), when it was last " +
    "delivered to, its last failure, and its signing secret redacted to its last four " +
    "characters. Use it to tell whether endpoints work: for a failing one, call " +
    "webhookEndpoints.test and act on the HTTP status or errorClass it answers. " +
    'Example: GET /api/webhook-endpoints answers {"webhookEndpoints":[{"id":"whk_…","name":"Warehouse",' +
    '"enabled":true,"status":"failing","lastDeliveredAt":1767225600000,"lastFailure":{"at":' +
    '1767229200000,"status":401,"givenUp":false,…},…}]}.',
  method: "GET",
  path: "/api/webhook-endpoints",
  ...ADMIN,
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.strictObject({}),
  output: z.object({ webhookEndpoints: z.array(webhookEndpointViewSchema) }),
  handler: async ({ scope, deps }) => {
    const now = deps.clock.now();
    return {
      webhookEndpoints: (await deps.executor.execute(scope, "listWebhookEndpoints", {})).map((e) =>
        toWebhookEndpointView(e, now),
      ),
    };
  },
});

export const webhookEndpointsGet = defineApiAction({
  kind: "api",
  name: "webhookEndpoints.get",
  description:
    "Get a webhook endpoint, with its status (active, no_recent_events, or failing), when it " +
    "was last delivered to, its last failure, and its signing secret redacted to its last four " +
    "characters. For a failing endpoint, call webhookEndpoints.test and act on the HTTP status or " +
    "errorClass it answers. " +
    'Example: GET /api/webhook-endpoints/whk_… answers {"id":"whk_…","status":' +
    '"active","lastDeliveredAt":1767225600000,…}.',
  method: "GET",
  path: "/api/webhook-endpoints/:id",
  ...ADMIN,
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.strictObject({ id: endpointId }),
  output: webhookEndpointViewSchema,
  handler: async ({ scope, deps }, input) => {
    const endpoint = await deps.executor.execute(scope, "getWebhookEndpoint", input);
    if (endpoint === null) throw endpointNotFound();
    return toWebhookEndpointView(endpoint, deps.clock.now());
  },
});

export const webhookEndpointsUpdate = defineApiAction({
  kind: "api",
  name: "webhookEndpoints.update",
  description:
    "Change a webhook endpoint's name, url, eventTypes, frequency, or enabled; a field left out " +
    "keeps its value. The url must pass the same rules as on create. A disabled endpoint is kept " +
    "and sent nothing, and events produced while it is disabled are not kept for it. Batches " +
    "pending when the url changes go to the new url.",
  method: "PUT",
  path: "/api/webhook-endpoints/:id",
  ...ADMIN,
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.strictObject({
    id: endpointId,
    name: name.optional(),
    url: url.optional(),
    eventTypes: eventTypes.optional(),
    frequency: frequency.optional(),
    enabled: enabled.optional(),
  }),
  output: webhookEndpointViewSchema,
  handler: async ({ scope, deps, caller }, input) => {
    const { id, url: newUrl, eventTypes: newTypes, ...rest } = input;
    const endpoint = await deps.executor.execute(scope, "updateWebhookEndpoint", {
      id,
      settings: {
        ...rest,
        ...(newUrl === undefined ? {} : { url: checkedUrl(deps, newUrl) }),
        ...(newTypes === undefined ? {} : { eventTypes: inCatalogOrder(newTypes) }),
      },
      by: principalOf(caller),
    });
    if (endpoint === null) throw endpointNotFound();
    return toWebhookEndpointView(endpoint, deps.clock.now());
  },
});

export const webhookEndpointsDelete = defineApiAction({
  kind: "api",
  name: "webhookEndpoints.delete",
  description:
    "Delete a webhook endpoint. Nothing more is sent to it, its pending batches included. An ID " +
    "that names no endpoint of this project answers not_found.",
  method: "POST",
  path: "/api/webhook-endpoints/:id/delete",
  ...ADMIN,
  annotations: { readOnly: false, idempotent: true, destructive: true },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.strictObject({ id: endpointId }),
  output: z.object({ id: z.string(), deleted: z.literal(true) }),
  handler: async ({ scope, deps, caller }, input) => {
    const deleted = await deps.executor.execute(scope, "deleteWebhookEndpoint", {
      id: input.id,
      by: principalOf(caller),
    });
    if (!deleted) throw endpointNotFound();
    return { id: input.id, deleted: true as const };
  },
});

export const webhookEndpointsRotateSecret = defineApiAction({
  kind: "api",
  name: "webhookEndpoints.rotateSecret",
  description:
    "Give a webhook endpoint a new signing secret, returned in this response only: give it to " +
    "the user, and repeat it nowhere else. The secret it replaces keeps signing beside it for " +
    `${WEBHOOK_SECRET_OVERLAP_MS / 3_600_000} hours from now, and each earlier one until its own ` +
    `expiry, at most ${MAX_EARLIER_WEBHOOK_SECRETS} of them, so a request carries at most ` +
    `${MAX_EARLIER_WEBHOOK_SECRETS + 1} signatures; a rotation while two still sign drops the ` +
    "older. So a receiver keeps working through up to two rotations within 24 hours, whichever " +
    `secret it deployed. Each call rotates again, so do not retry one whose answer was ` +
    `lost without checking the endpoint's signing secret first. ${AVAILABILITY}`,
  method: "POST",
  path: "/api/webhook-endpoints/:id/rotate-secret",
  ...ADMIN,
  annotations: { readOnly: false, idempotent: false, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found", "webhooks_unavailable"],
  input: z.strictObject({ id: endpointId }),
  output: withSecret,
  handler: async ({ scope, deps, caller }, input) => {
    const cipher = webhookCipherOf(deps);
    const { secret, stored } = await newSecret(deps, cipher, bindingOf(scope, input.id));
    const endpoint = await deps.executor.execute(scope, "rotateWebhookEndpointSecret", {
      id: input.id,
      secret: stored,
      by: principalOf(caller),
    });
    if (endpoint === null) throw endpointNotFound();
    return { endpoint: toWebhookEndpointView(endpoint, deps.clock.now()), secret };
  },
});

/** The type of the one event a test sends; it is not a message event, and no endpoint subscribes to it. */
export const WEBHOOK_TEST_EVENT_TYPE = "webhook.test";

export const webhookEndpointsTest = defineApiAction({
  kind: "api",
  name: "webhookEndpoints.test",
  description:
    `Send a webhook endpoint one signed batch now, holding a single ${WEBHOOK_TEST_EVENT_TYPE} ` +
    "event whose data is the endpoint's ID, in the same body and with the same Standard " +
    "Webhooks headers as its message events, so the receiver can be checked. It goes to a " +
    "disabled endpoint too, so one can be checked before it is enabled. It is sent once, outside " +
    "the queue, never retried, and changes nothing else: not the endpoint's lastFailure, " +
    "lastDeliveredAt, or status, which only its message events' batches change: a 2xx means the " +
    "receiver works now, and a failing status clears with the next delivered batch. Use it to " +
    "check a new endpoint, and to find why a failing one fails. Answers the receiver's HTTP status, or " +
    "the class of error that stopped the request: timeout (10 seconds), network, url_refused " +
    `(the URL rules refuse it now), or secret_unavailable. ${WHAT_A_RESULT_MEANS} A ` +
    `project sends at most one test every ${WEBHOOK_TEST_INTERVAL_MS / 1000} seconds, whatever ` +
    `the endpoint; the next is rate_limited, so wait that long before trying again. ` +
    'Example: POST /api/webhook-endpoints/whk_…/test answers {"eventId":"mev_…","status":401,…}. ' +
    AVAILABILITY,
  method: "POST",
  path: "/api/webhook-endpoints/:id/test",
  ...ADMIN,
  annotations: { readOnly: false, idempotent: false, destructive: false },
  errors: [
    "validation_error",
    "unauthorized",
    "forbidden",
    "not_found",
    "rate_limited",
    "webhooks_unavailable",
  ],
  input: z.strictObject({ id: endpointId }),
  output: z.object({
    eventId: z.string().describe("The test event's id (mev_…), as the receiver got it."),
    status: z
      .number()
      .int()
      .nullable()
      .describe(
        "The receiver's HTTP status; 2xx is a success, anything else a failure whose meaning " +
          "this action's description gives. Null when an error stopped it.",
      ),
    errorClass: z
      .enum(WEBHOOK_ERROR_CLASSES)
      .nullable()
      .describe(
        "What stopped the request (timeout, network, url_refused, secret_unavailable; see this " +
          "action's description for what to do); null when the receiver answered.",
      ),
  }),
  handler: async ({ scope, deps }, input) => {
    const cipher = webhookCipherOf(deps);
    const claim = await deps.executor.execute(scope, "claimWebhookTest", { id: input.id });
    if (claim.status === "not_found") throw endpointNotFound();
    if (claim.status === "rate_limited") {
      throw new ActionError(
        "rate_limited",
        `a project sends at most one webhook test every ${WEBHOOK_TEST_INTERVAL_MS / 1000} seconds; try again shortly`,
      );
    }
    const { endpoint } = claim;
    const now = deps.clock.now();
    const eventId = deps.ids.next("mev");
    const keys = await webhookSigningKeys(cipher, scope.projectId, endpoint);
    if (keys === null) return { eventId, status: null, errorClass: "secret_unavailable" as const };
    const sent = await sendWebhookEvents(
      { http: deps.webhooks.http, signer: deps.webhooks.signer, clock: deps.clock },
      { endpointId: endpoint.id, url: endpoint.url, keys },
      [
        {
          id: eventId,
          type: WEBHOOK_TEST_EVENT_TYPE,
          timestamp: now,
          projectId: scope.projectId,
          data: { endpointId: endpoint.id },
        },
      ],
    );
    return sent.delivered
      ? { eventId, status: sent.status, errorClass: null }
      : { eventId, ...sent.failure };
  },
});

export const webhookEndpointActions = [
  webhookEndpointsCreate,
  webhookEndpointsList,
  webhookEndpointsGet,
  webhookEndpointsUpdate,
  webhookEndpointsDelete,
  webhookEndpointsRotateSecret,
  webhookEndpointsTest,
];
