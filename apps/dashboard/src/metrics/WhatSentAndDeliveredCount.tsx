// SPDX-License-Identifier: AGPL-3.0-only
import { MIN_PERCENT_BASE } from "./share";

/**
 * What a workflow's Sent and Delivered figures count, and of what (DESIGN.md, "Figures and the
 * chart"): a native disclosure, closed until asked for. Workflows and a workflow's Delivery
 * section both show it, so the two explain the same figures in the same words.
 */
export function WhatSentAndDeliveredCount() {
  return (
    <details className="figures-count">
      <summary>How delivery and engagement are counted</summary>
      <div className="stack-tight">
        <p>
          Sent: the messages sent, of all messages the period counts, including those skipped,
          failed or still in progress.
        </p>
        <p>
          Delivered: the sent messages the email provider reported delivered, of the messages sent.
          One delivered and then complained about still counts.
        </p>
        <p>
          Opened and clicked each count a message once, even after repeated activity. Their
          denominators are sent messages with open tracking or a tracked link, respectively. Human
          opens and clicks are estimates.
        </p>
        <p>
          The period follows the first send attempt, or creation for a message never attempted.
          Later opens and clicks count in that original period.
        </p>
        <p>
          {`A percentage is shown only when the count after “of” is ${MIN_PERCENT_BASE} or more; below that, the two counts alone.`}
        </p>
      </div>
    </details>
  );
}
