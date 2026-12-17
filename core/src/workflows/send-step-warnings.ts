// SPDX-License-Identifier: AGPL-3.0-only
// Warnings on send steps that would not send what their author most likely meant (ADR 0054,
// amendments of 2026-11-24). They inform a save and an activation preview, and never refuse one:
// a text body may hold a `<` or a `{%` for good reason.

import type { SendEmailStep, WorkflowDefinition } from "../engine/definition";
import { configuredTracking, type TrackingSettings } from "../tracking/settings";

/**
 * body_looks_like_html: the step has no `html` and its text `body` has HTML tags, which the
 * recipient sees as written. tracking_needs_html: the step's settings track opens or clicks, and
 * without an `html` nothing can be tracked. template_syntax_sent_as_written: the step's `subject`, `body`,
 * or `html` has a Liquid or Jinja tag such as `{% if %}`, which is sent as written (ADR 0072).
 */
export const SEND_STEP_WARNINGS = [
  "body_looks_like_html",
  "tracking_needs_html",
  "template_syntax_sent_as_written",
] as const;
export type SendStepWarningCode = (typeof SEND_STEP_WARNINGS)[number];

export interface SendStepWarning {
  stepId: string;
  code: SendStepWarningCode;
}

// Common elements of an email body only, each a whole tag: `<p>`, `<br />`, `</div>`, or one with
// an attribute value, `<a href="…">`. A tag with words after its name but no `=` is taken as prose,
// so `<a or b>` and `<i am here>` are not tags, nor are `a < b`, `<3`, `<team@example.test>`, and
// `<https://…>`. Elements that are also common words and appear only in whole documents
// (`<title>`, `<link>`, `<head>`, `<meta>`) are left out, since such a document has `<html>` too.
// The attribute part excludes `=` before the first one so matching stays linear.
const ELEMENTS =
  "a|article|b|blockquote|body|br|button|caption|center|code|col|div|em|font|footer|h[1-6]|header|hr|html|i|img|li|nav|ol|p|pre|section|small|span|strong|style|sub|sup|table|tbody|td|tfoot|th|thead|tr|u|ul";
const TAG = new RegExp(
  `<\\/?(?:${ELEMENTS})(?:\\s*\\/?>|\\s[^<>=]*=[^<>]*>)|<!doctype\\s+html|<!--`,
  "i",
);

/** Whether `text` has an HTML tag of an element common in email bodies, a comment, or a doctype. */
export function looksLikeHtml(text: string): boolean {
  return TAG.test(text);
}

// A Liquid or Jinja tag, `{% if plan %}`, which is sent as written: only output tags (`{{ … }}`)
// are filled in, and a save refuses one that cannot be (ADR 0072). A single brace (`{name}`, JSON,
// CSS) is not a tag, and neither is an unclosed one. The repeated part stops at a brace or at `%}`,
// so matching stays linear.
const TEMPLATE_TAG = /\{%-?\s*\w(?:[^%{}]|%(?!\}))*%\}/;

/** Whether `text` has a Liquid or Jinja tag such as `{% if %}`. */
export function hasTemplateTag(text: string): boolean {
  return TEMPLATE_TAG.test(text);
}

/** The tracking a workflow's send steps start from: its project's and its own, as they are now. */
export interface WorkflowTracking {
  project: TrackingSettings;
  workflow: TrackingSettings;
}

/** The warnings on one send step, given the tracking its project and workflow have now. */
export function warningsOfSendStep(
  step: SendEmailStep,
  tracking: WorkflowTracking,
): SendStepWarningCode[] {
  const templated = [step.subject, step.body, step.html].some(
    (text) => text !== undefined && hasTemplateTag(text),
  );
  return [
    ...(step.html === undefined ? textOnlyWarnings(step, tracking) : []),
    ...(templated ? (["template_syntax_sent_as_written"] as const) : []),
  ];
}

/** The warnings on a step that has no `html`: HTML in its text body, and tracking that cannot happen. */
function textOnlyWarnings(step: SendEmailStep, tracking: WorkflowTracking): SendStepWarningCode[] {
  // The layers known before a message exists. Workflow mail is always the marketing stream
  // (WORKFLOW_STREAM), where tracking is allowed; a transactional step would need that layer here.
  const configured = configuredTracking(tracking.project, tracking.workflow, step);
  return [
    ...(looksLikeHtml(step.body) ? (["body_looks_like_html"] as const) : []),
    ...(configured.opens || configured.clicks ? (["tracking_needs_html"] as const) : []),
  ];
}

/** The warnings on each send step of `definition`, in step order. */
export function sendStepWarnings(
  definition: WorkflowDefinition,
  tracking: WorkflowTracking,
): SendStepWarning[] {
  return definition.steps.flatMap((step) =>
    step.type === "send_email"
      ? warningsOfSendStep(step, tracking).map((code) => ({ stepId: step.id, code }))
      : [],
  );
}
