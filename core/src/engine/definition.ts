// SPDX-License-Identifier: AGPL-3.0-only
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { z } from "zod";
import { audienceRecipientsSchema, type AudienceCondition } from "../audiences/conditions";
import { onceInstant } from "./once-time";
import { normalizeSenderAddress } from "../sending-domains/normalize";
import {
  MAX_FILLED_CHARACTERS,
  MAX_TEMPLATE_TAGS,
  TAG_PLACES,
  templateProblems,
  type TemplatePart,
} from "../templates/render";
import {
  eventName,
  MAX_ATTRIBUTE_KEY_CHARACTERS,
  MAX_SUBJECT_CHARACTERS,
  singleLineText,
} from "../text";

// Workflow definitions are data, validated when a version is saved (ADR 0015).
// Each step has a stable ID that run state refers to.

const stepId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, "step IDs are lowercase letters, digits, '_' and '-'");

const MAX_DELAY_SECONDS = 365 * 24 * 60 * 60;

export const delayStepSchema = z
  .object({
    id: stepId,
    type: z.literal("delay"),
    seconds: z
      .number()
      .int()
      .positive()
      .max(MAX_DELAY_SECONDS)
      .describe("How long to wait, in whole seconds: 3600 is an hour, 86400 a day."),
  })
  .describe("Waits, then goes on to the next step.");

const attributeComparison = {
  attribute: z
    .string()
    .min(1)
    .max(MAX_ATTRIBUTE_KEY_CHARACTERS)
    .describe("The name of a customer attribute, as customers.upsert saved it."),
  operator: z.enum(["equals", "not_equals", "exists", "not_exists"]),
  value: z
    .union([z.string(), z.number(), z.boolean()])
    .optional()
    .describe(
      'With equals and not_equals only; compared with the attribute\'s value exactly, type included: "1" does not equal 1.',
    ),
};

function hasComparisonValue(s: {
  operator: z.infer<typeof attributeComparison.operator>;
  value?: z.infer<typeof attributeComparison.value>;
}): boolean {
  return (s.operator === "equals" || s.operator === "not_equals") === (s.value !== undefined);
}

const comparisonIssue = {
  message: "equals and not_equals need a value; exists and not_exists take none",
  path: ["value"],
};

export const conditionStepSchema = z
  .object({ id: stepId, type: z.literal("condition"), ...attributeComparison })
  .refine(hasComparisonValue, comparisonIssue)
  .describe(
    "Reads the customer's attribute when the step runs: if the condition holds, the run goes on; if not, the run ends (condition_not_met).",
  );

const attributePredicateSchema = z
  .strictObject({ source: z.literal("attribute"), ...attributeComparison })
  .refine(hasComparisonValue, comparisonIssue);

export const ifElseStepSchema = z
  .strictObject({
    id: stepId,
    type: z.literal("if_else"),
    match: z.enum(["all", "any"]).describe("Whether all or any of the conditions must match."),
    conditions: z.array(attributePredicateSchema).min(1),
  })
  .describe("Selects the graph's Yes or No branch based on the customer's current attributes.");

export type AttributePredicate = z.infer<typeof attributePredicateSchema>;

// A `from` address: zod's email local part, at a domain that is a sending
// domain. The domain may be written in U-labels; it is saved in the normal form
// (ADR 0034), so the definition hash and both sender checks see one spelling.
const SENDER_ADDRESS = /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@[^\s@]+$/;
// A plain pattern, not `format: "email"`, which is ASCII only: clients that check
// formats would refuse a U-label domain the server accepts.
const senderAddress = z
  .string()
  .regex(SENDER_ADDRESS, { message: "Invalid email address", abort: true })
  .refine((address) => normalizeSenderAddress(address) !== null, {
    message: "the from address's domain is not a domain name",
  })
  .overwrite((address) => normalizeSenderAddress(address) ?? address);

/**
 * Refuses each output tag of a send step's field that cannot be filled in, and a field with too
 * many tags (ADR 0072), at that field. A whole-field HTML problem has one reason without a
 * tag name. Individual tag problems name the first few tags, then count the rest.
 */
function fillableTemplate(part: TemplatePart) {
  return (text: string, ctx: z.RefinementCtx): void => {
    for (const { tag, reason } of templateProblems(text, part)) {
      ctx.addIssue({ code: "custom", message: tag === null ? reason : `${tag}: ${reason}` });
    }
  };
}

/** The most characters of a send step's text body, and of its HTML body. */
export const MAX_BODY_CHARACTERS = 100_000;

export const sendEmailStepSchema = z
  .object({
    id: stepId,
    type: z.literal("send_email"),
    from: senderAddress.describe(
      "A bare address, such as hello@yourdomain.example, at a verified sending domain of the workspace; no display name.",
    ),
    subject: singleLineText
      .min(1)
      .max(MAX_SUBJECT_CHARACTERS, { abort: true })
      .superRefine(fillableTemplate("subject"))
      .describe(
        `One line. Variables are filled in as in \`body\`; a value's line breaks, control characters, and bidirectional formatting characters become spaces, and the subject as filled in is cut at ${MAX_SUBJECT_CHARACTERS} characters.`,
      ),
    /** The text part, which every message has (ADR 0054). */
    body: z
      .string()
      .min(1)
      .max(MAX_BODY_CHARACTERS, { abort: true })
      .superRefine(fillableTemplate("body"))
      .describe(
        `The plain-text part: HTML tags here reach the recipient as literal text, so put HTML in \`html\`. Output tags are filled in for the customer when the email is sent: {{ customer.KEY }} or {{ customer["KEY"] }} is an attribute, the brackets for a key that is not a plain name (letters, digits, _ and -); {{ customer.email }} and {{ customer.id }} are the customer's own, so attributes of those names cannot be read; {{ event.KEY }} or {{ event["KEY"] }} is a property of the event that started the run; and {{ "text" }} writes the quoted text, such as {{ "{{" }} for a literal {{. A variable may have | default: "…" for a value that is absent, null, false or empty; without one a missing value outputs nothing. A quoted string cannot hold a }. Any other tag with something in it, a {{ that is not closed by }}, Handlebars' {{{ }}}, or more than ${MAX_TEMPLATE_TAGS} tags, is a validation_error; an empty {{ }} and {% %} tags are sent as written. If the text or html as filled in is longer than ${MAX_FILLED_CHARACTERS.toLocaleString("en-US")} characters, the message is skipped (content_too_large).`,
      ),
    /**
     * The HTML part beside `body` (ADR 0054), its variables filled in at send time (ADR 0072). Absent, the message is
     * text only, and the definition hash is what it was before steps had an html.
     */
    html: z
      .string()
      .min(1, { abort: true })
      .max(MAX_BODY_CHARACTERS, { abort: true })
      .refine((html) => html.trim() !== "", { message: "must not be only white space" })
      .superRefine(fillableTemplate("html"))
      .optional()
      .describe(
        `Optional HTML part beside the text body (multipart/alternative). Without this part the email is text only, and no opens or clicks are tracked: the open pixel and tracked links go in it only. Variables are filled in as in \`body\`, and everything a tag outputs is HTML-escaped. A tag goes in ${TAG_PLACES}; anywhere else, comments, <title>, <style> and other attributes included, it is a validation_error. So is any tag in an html that holds <svg>, <math>, <noscript>, <select>, <template>, or another element around which mail clients read markup differently, and one in a URL whose own text is a javascript:, vbscript: or data: URL or does not show its scheme, such as one with &eacute; before its first / or ?. A variable that makes such a URL outputs nothing. In a URL a value's spaces become %20 and nothing else is percent-encoded. A tracked link holds its whole URL, so add data-cl-no-track to an <a> whose href holds a secret, such as a sign-in or password-reset link. An html that is blank as filled in is left out.`,
      ),
    /**
     * Turns open or click tracking off for this step's messages (ADR 0046). It can
     * only turn tracking off: `true` is refused, so a step never tracks what its
     * project turned off. Absent, the step follows its project's settings.
     */
    tracking: z
      .strictObject({
        opens: z.literal(false).optional(),
        clicks: z.literal(false).optional(),
      })
      .refine((tracking) => Object.keys(tracking).length > 0, {
        message: "must turn off opens, clicks, or both; omit tracking to follow the project",
      })
      .optional()
      .describe(
        "Optional: { opens: false } and/or { clicks: false } turns that tracking off for this step's messages. Only false is accepted; without it the step follows the workflow's and the project's tracking settings (workflows.setTracking, projects.setTracking).",
      ),
  })
  .describe(
    "Sends one email to the customer's address, after the checks made before every send, such as that the customer has an address, has not unsubscribed, and is not suppressed, and that the from domain is verified.",
  );

export type SendEmailStep = z.infer<typeof sendEmailStepSchema>;

export const exitStepSchema = z
  .object({ id: stepId, type: z.literal("exit") })
  .describe("Ends the run.");

export const workflowStepSchema = z.discriminatedUnion("type", [
  delayStepSchema,
  conditionStepSchema,
  sendEmailStepSchema,
  exitStepSchema,
  ifElseStepSchema,
]);

/**
 * The most bytes a definition takes as stored, JSON in UTF-8 (ADR 0054): half the
 * 2 MB a row may hold in Cloudflare's SQLite stores (D1 and Durable Objects), the
 * smallest of the targets, so the version's other columns always fit beside it.
 */
export const MAX_DEFINITION_BYTES = 1_000_000;

/** Applies equally to author input and the stored version after resolving an audience. */
export function exceedsDefinitionSize(definition: object): boolean {
  return utf8ToBytes(JSON.stringify(definition)).length > MAX_DEFINITION_BYTES;
}

const graphTransitionSchema = z.union([
  z.strictObject({ next: stepId.nullable() }),
  z.strictObject({ yes: stepId.nullable(), no: stepId.nullable() }),
]);

const workflowGraphSchema = z
  .strictObject({
    version: z.literal(1),
    entryStepId: stepId,
    transitions: z.record(stepId, graphTransitionSchema),
  })
  .describe(
    "Optional explicit graph. Continuing steps specify next; if_else specifies yes and no; exit has no transition. Null targets complete the run. The graph must be a tree rooted at entryStepId.",
  );

type WorkflowGraph = z.infer<typeof workflowGraphSchema>;

function validateGraph(
  graph: WorkflowGraph,
  steps: readonly WorkflowStep[],
  ctx: z.RefinementCtx,
): void {
  const ids = new Set(steps.map((step) => step.id));
  const transitions = new Map(Object.entries(graph.transitions));
  const incoming = new Set<string>();
  const outgoing = new Map<string, string[]>();

  const issue = (message: string, path: (string | number)[]) =>
    ctx.addIssue({ code: "custom", message, path });

  if (!ids.has(graph.entryStepId)) {
    issue("entry step must exist", ["graph", "entryStepId"]);
  }
  for (const id of transitions.keys()) {
    if (!ids.has(id)) issue("transition's step must exist", ["graph", "transitions", id]);
  }
  for (const step of steps) {
    const path = ["graph", "transitions", step.id];
    const transition = transitions.get(step.id);
    if (step.type === "exit") {
      if (transition !== undefined) issue("exit has no transition", path);
      continue;
    }
    if (transition === undefined || (step.type === "if_else") !== "yes" in transition) {
      issue(step.type === "if_else" ? "provide yes and no targets" : "provide a next target", path);
      continue;
    }
    const targets = [];
    for (const [branch, target] of Object.entries(transition)) {
      if (target === null) continue;
      const targetPath = [...path, branch];
      if (!ids.has(target) || target === graph.entryStepId || incoming.has(target)) {
        issue(
          "target must exist and have one incoming transition, and cannot be the entry",
          targetPath,
        );
        continue;
      }
      incoming.add(target);
      targets.push(target);
    }
    outgoing.set(step.id, targets);
  }

  const reached = new Set<string>();
  const pending = [graph.entryStepId];
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (reached.has(id)) continue;
    reached.add(id);
    pending.push(...(outgoing.get(id) ?? []));
  }
  steps.forEach((step, index) => {
    if (!reached.has(step.id))
      issue("step must be reachable from the graph entry", ["steps", index, "id"]);
  });
}

export const workflowDefinitionSchema = z
  .object({
    trigger: z
      .discriminatedUnion("type", [
        z.object({ type: z.literal("event"), event: eventName }),
        z
          .strictObject({
            type: z.literal("once"),
            at: z.string(),
            timezone: z.string().min(1).max(64),
            recipients: z.union([
              audienceRecipientsSchema,
              z
                .strictObject({ customerCount: z.number().int().min(1).max(1000) })
                .describe(
                  "Keep the explicit recipients pinned in this workflow version. Round-trip this value with expectedLatestVersion from the saved workflow.",
                ),
            ]),
          })
          .refine((t) => onceInstant(t.at, t.timezone) !== null, {
            path: ["at"],
            message: "use a calendar date and minute (YYYY-MM-DDTHH:mm) in a named IANA timezone",
          }),
      ])
      .describe(
        "A once trigger sends once at its local date and minute to the recipients selected from the project's customers. The server pins their selection when saved. An event trigger starts a run for a customer each time events.track records this event's name for them while a version is live, unless their earlier run of this workflow is still going; names are compared exactly.",
      ),
    steps: z
      .array(workflowStepSchema)
      .min(1)
      .max(50)
      .describe(
        "Each step's id is unique in the workflow. Without a graph, steps run in this order. With a graph, transitions determine the order.",
      ),
    graph: workflowGraphSchema.optional(),
  })
  .superRefine((d, ctx) => {
    const seen = new Set<string>();
    d.steps.forEach((step, index) => {
      if (seen.has(step.id)) {
        ctx.addIssue({
          code: "custom",
          message: `step ID "${step.id}" is already used by an earlier step; step IDs must be unique`,
          path: ["steps", index, "id"],
        });
      }
      seen.add(step.id);
    });
    if (d.graph === undefined) {
      if (d.steps.some((step) => step.type === "if_else")) {
        ctx.addIssue({ code: "custom", message: "if_else requires a graph", path: ["graph"] });
      }
    } else if (seen.size === d.steps.length) {
      validateGraph(d.graph, d.steps, ctx);
    }
    if (exceedsDefinitionSize(d)) {
      ctx.addIssue({
        code: "custom",
        message: `the definition is larger than ${MAX_DEFINITION_BYTES.toLocaleString("en")} bytes as JSON in UTF-8; shorten the bodies and HTML bodies, or use fewer send steps`,
        path: [],
      });
    }
  })
  .overwrite((definition) =>
    definition.graph === undefined
      ? definition
      : {
          ...definition,
          steps: definition.steps.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
        },
  );

export type WorkflowStep = z.infer<typeof workflowStepSchema>;
type InputDefinition = z.infer<typeof workflowDefinitionSchema>;
type OnceTrigger = Extract<InputDefinition["trigger"], { type: "once" }>;
export type WorkflowDefinition = Omit<InputDefinition, "trigger"> & {
  trigger:
    | Exclude<InputDefinition["trigger"], OnceTrigger>
    | (OnceTrigger & { pinned?: AudienceCondition; audienceName?: string });
};
