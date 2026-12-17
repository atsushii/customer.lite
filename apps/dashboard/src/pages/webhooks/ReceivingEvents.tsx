// SPDX-License-Identifier: AGPL-3.0-only
import { MAX_BODY_BYTES } from "../../webhooks/limits";
import { Section } from "../../ui/layout";

// How a receiver takes the events (ADR 0059, "The request"): the batched body, verification
// with a Standard Webhooks library, deduplication by event ID, and the personal data it holds.

const EXAMPLE = `{"events":[
  {
    "id": "mev_…",
    "type": "message.clicked",
    "timestamp": 1764000000000,
    "projectId": "prj_…",
    "data": {
      "messageId": "msg_…",
      "customerId": "user-42",
      "email": "ada@example.com",
      "workflowId": "welcome",
      "workflowVersion": 3,
      "stepId": "send-welcome",
      "engagement": { "class": "direct", "reason": null, "classifierVersion": "2026-11-24" },
      "link": { "index": 0, "url": "https://example.com/pricing" }
    }
  }
]}`;

export const STANDARD_WEBHOOKS_URL = "https://www.standardwebhooks.com/";

export function ReceivingEvents() {
  return (
    <Section title="Receiving events">
      <p>
        Each request is a <code>POST</code> whose JSON body lists one or more events, so events that
        happen together arrive together:
      </p>
      <pre className="code-example">
        <code>{EXAMPLE}</code>
      </pre>
      <ul className="receiving-list">
        <li>
          Verify each request with one of the{" "}
          <a href={STANDARD_WEBHOOKS_URL} target="_blank" rel="noreferrer">
            Standard Webhooks libraries
          </a>
          : it checks the <code>webhook-id</code>, <code>webhook-timestamp</code> and{" "}
          <code>webhook-signature</code> headers against the raw body. Give it the secret without
          its leading <code>cl_</code>, as <code>whsec_…</code>.
        </li>
        <li>
          Deduplicate events by their <code>id</code>. A retry sends the same events again, and one
          batch can arrive as several requests, so <code>webhook-id</code> is not the key. Do not
          rely on the order of events, within a request or across requests.
        </li>
        <li>
          Accept request bodies of up to {MAX_BODY_BYTES.toLocaleString("en-US")} bytes: a larger
          batch arrives as several requests. A body refused as too large (HTTP 413) is tried again,
          and its events are lost once retries run out.
        </li>
        <li>
          Answer with a 2xx status. Any other answer, or none within 10 seconds, is tried again
          later.
        </li>
        <li>
          Each event carries the email address its message was sent to, so the endpoint holds
          personal data.
        </li>
        <li>
          A <code>message.failed</code> whose reason is <code>outcome_unknown</code> may still be
          followed by <code>message.sent</code>: never resend the email because of it.
        </li>
        <li>
          Fields are only ever added. Ignore fields, event types and values you do not know. The API
          reference lists every type and field under <code>webhookEndpoints</code>.
        </li>
      </ul>
    </Section>
  );
}
