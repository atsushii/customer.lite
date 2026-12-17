// SPDX-License-Identifier: AGPL-3.0-only
import type { SendApprovalRefusal } from "@customer-lite/core";
import type { Context, Hono } from "hono";

// The approval page (ADR 0033). A GET of an approval link returns this static
// page, the same for every link: link scanners follow GET links, so it reads
// nothing and decides nothing. Its script reads the secret from the link's
// fragment, which browsers never send, and posts it to the view and decision
// endpoints. The content it shows was written by an AI, so it is set only as
// text, and the CSP allows no inline script or style.

/** Every path under it is served with `APPROVAL_SECURITY_HEADERS`. */
export const APPROVAL_PATH_PREFIX = "/approvals/";
/** The approval link's path; the decision and view endpoints are below it. */
export const APPROVAL_PAGE_PATH = `${APPROVAL_PATH_PREFIX}:projectId/:linkId`;
const SCRIPT_PATH = `${APPROVAL_PATH_PREFIX}page.js`;
const STYLE_PATH = `${APPROVAL_PATH_PREFIX}page.css`;

/**
 * What the page says for each reason a link's approval cannot be decided. The
 * type makes a new reason in core fail to compile until it has its text.
 */
export const REFUSAL_TEXT: Record<SendApprovalRefusal, string> = {
  approved: "This approval was already approved.",
  declined: "This approval was declined.",
  cancelled: "This approval was cancelled.",
  expired: "This approval expired. Ask for a new one by activating the workflow again.",
  superseded:
    "The workflow has a newer version since this approval was requested. Use the newest approval mail.",
  reentry_policy_changed:
    "The workflow's re-entry policy changed since this approval was requested. Ask for a new one.",
  sender_not_verified:
    "A send step's from address is no longer on a verified sending domain. Verify the domain, then approve again, or decline.",
  approver_removed:
    "This link is no longer one of the links that can decide this approval, for example because its approver was removed. Use a link from the newest approval mail.",
};

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Send approval</title>
<link rel="stylesheet" href="${STYLE_PATH}">
<script src="${SCRIPT_PATH}" defer></script>
</head>
<body>
<main>
<h1>Send approval</h1>
<p id="status" role="status">Loading…</p>
<section id="approval" hidden>
<h2 id="workflow"></h2>
<dl id="summary"></dl>
<h3>Trigger</h3>
<pre id="trigger"></pre>
<h3>Steps</h3>
<ol id="steps"></ol>
<h3 id="other-heading" hidden>Other fields</h3>
<pre id="other" hidden></pre>
<p class="actions">
<button type="button" id="approve">Approve</button>
<button type="button" id="decline">Decline</button>
</p>
</section>
</main>
</body>
</html>
`;

/** Plain ES2020 for the browser. Every value from the server is set with `textContent`. */
export const APPROVAL_PAGE_SCRIPT = `"use strict";
(function () {
  var secret = location.hash.slice(1);
  var base = location.pathname;
  var byId = function (id) { return document.getElementById(id); };
  var status = byId("status");
  var REASONS = ${JSON.stringify(REFUSAL_TEXT)};

  function post(endpoint, body) {
    body.secret = secret;
    return fetch(base + "/" + endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store"
    }).then(function (response) {
      return response.json().then(
        function (json) { return { status: response.status, body: json }; },
        function () { return { status: response.status, body: null }; }
      );
    });
  }

  function explain(result) {
    var error = result.body && result.body.error;
    if (result.status === 404) return "This link is not valid. A newer approval mail may have replaced it.";
    if (error && Object.prototype.hasOwnProperty.call(REASONS, error.reason)) return REASONS[error.reason];
    if (result.status === 409) return "This approval can no longer be decided.";
    return "Something went wrong. Reload the page to try again.";
  }

  function failed() { status.textContent = "Something went wrong. Reload the page to try again."; }

  function textElement(tag, text) {
    var element = document.createElement(tag);
    element.textContent = text;
    return element;
  }

  // Source with every invisible character and space other than the plain one, but line breaks
  // and tabs, shown as its code point, so a bidi override cannot make the HTML read differently
  // from what is sent (ADR 0054).
  var INVISIBLE = /[^\\S ]|[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\p{Default_Ignorable_Code_Point}\\u2800]/gu;
  function revealInvisible(text) {
    return text.replace(INVISIBLE, function (char) {
      if (char === "\\n" || char === "\\r" || char === "\\t") return char;
      return "\\u27e8U+" + char.codePointAt(0).toString(16).toUpperCase().padStart(4, "0") + "\\u27e9";
    });
  }

  // Fields the page does not name are shown as JSON, so a field added later is never approved unseen.
  function unnamed(object, named) {
    var rest = {};
    Object.keys(object).forEach(function (key) {
      if (named.indexOf(key) === -1) rest[key] = object[key];
    });
    return Object.keys(rest).length > 0 ? JSON.stringify(rest, null, 2) : null;
  }

  function render(content) {
    var approval = content.sendApproval;
    byId("workflow").textContent = content.workflow.name + " (version " + approval.version + ")";
    byId("summary").replaceChildren(
      textElement("dt", "Workflow ID"), textElement("dd", content.workflow.id),
      textElement("dt", "Re-entry policy"), textElement("dd", approval.reentryPolicy),
      textElement("dt", "Decide before"), textElement("dd", new Date(approval.expiresAt).toLocaleString())
    );
    byId("trigger").textContent = content.schedule
      ? "Scheduled: " + content.definition.trigger.at + " (" + content.definition.trigger.timezone + ")\\nAudience: " + revealInvisible(content.schedule.audience) + "\\nEligibility is checked at the scheduled time."
      : JSON.stringify(content.definition.trigger, null, 2);
    byId("steps").replaceChildren.apply(byId("steps"), content.definition.steps.map(function (step) {
      var item = textElement("li", "");
      if (step.type === "send_email") {
        var body = textElement("dd", "");
        body.append(textElement("pre", step.body));
        var fields = document.createElement("dl");
        fields.replaceChildren(
          textElement("dt", "Send email"), textElement("dd", step.id),
          textElement("dt", "From"), textElement("dd", step.from),
          textElement("dt", "Subject"), textElement("dd", step.subject),
          textElement("dt", "Body"), body
        );
        var named = ["id", "type", "from", "subject", "body"];
        // The HTML part as its source, never rendered (ADR 0054).
        if (typeof step.html === "string") {
          var html = textElement("dd", "");
          html.append(textElement("pre", revealInvisible(step.html)));
          fields.append(textElement("dt", "HTML body"), html);
          named.push("html");
        }
        item.append(fields);
        var rest = unnamed(step, named);
        if (rest !== null) item.append(textElement("pre", rest));
      } else {
        item.append(textElement("pre", JSON.stringify(step, null, 2)));
      }
      return item;
    }));
    var other = unnamed(content.definition, ["trigger", "steps"]);
    if (other !== null) {
      byId("other").textContent = other;
      byId("other").hidden = false;
      byId("other-heading").hidden = false;
    }
    byId("approval").hidden = false;
  }

  function decide(decision) {
    byId("approve").disabled = true;
    byId("decline").disabled = true;
    status.textContent = "Sending your decision…";
    post("decision", { decision: decision }).then(function (result) {
      if (result.status === 200) {
        byId("approval").hidden = true;
        status.textContent = decision === "approve"
          ? "Approved. The workflow version is now live."
          : "Declined. The workflow is unchanged.";
        return;
      }
      status.textContent = explain(result);
      if (result.body && result.body.error && result.body.error.reason === "sender_not_verified") {
        byId("approve").disabled = false;
        byId("decline").disabled = false;
      }
    }).catch(failed);
  }

  if (secret === "") {
    status.textContent = "This link is incomplete. Open the whole link from the approval mail.";
    return;
  }
  byId("approve").addEventListener("click", function () { decide("approve"); });
  byId("decline").addEventListener("click", function () { decide("decline"); });
  post("view", {}).then(function (result) {
    if (result.status !== 200) {
      status.textContent = explain(result);
      return;
    }
    render(result.body);
    status.textContent = "Review what this approval lets go live, then approve or decline.";
  }).catch(failed);
})();
`;

const STYLE = `body { font-family: system-ui, sans-serif; line-height: 1.5; margin: 0; }
main { max-width: 44rem; margin: 0 auto; padding: 1rem; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; background: #f4f4f5; padding: 0.5rem; }
dt { font-weight: 600; }
dd { margin: 0 0 0.5rem; overflow-wrap: anywhere; }
.actions button { font-size: 1rem; padding: 0.5rem 1rem; margin-right: 0.5rem; }
`;

/**
 * Headers on every response under `/approvals`: the page, its files, and the
 * view and decision endpoints. Only same-origin script, style, and requests;
 * never framed, sniffed, cached, or referred from. No cookie is read or set.
 */
export const APPROVAL_SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
    "form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
};

const asset = (body: string, contentType: string) => (c: Context) =>
  c.body(body, 200, { "content-type": contentType });

/** Mounts the page and its files, and the security headers on every `/approvals` response. */
export function mountApprovalPage(app: Hono): void {
  app.use(`${APPROVAL_PATH_PREFIX}*`, async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(APPROVAL_SECURITY_HEADERS)) {
      c.res.headers.set(name, value);
    }
  });
  app.get(SCRIPT_PATH, asset(APPROVAL_PAGE_SCRIPT, "text/javascript; charset=utf-8"));
  app.get(STYLE_PATH, asset(STYLE, "text/css; charset=utf-8"));
  app.get(APPROVAL_PAGE_PATH, (c) => c.html(PAGE));
}
