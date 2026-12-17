// SPDX-License-Identifier: AGPL-3.0-only
import type { RawObject } from "../../src/workflows/definition";
import type { StepNode } from "../../src/workflows/nodes/contract";

// A step type core does not have, as a node module would add it (ADR 0065): it imports only
// the node contract and the definition, and nothing else of the dashboard changes for it.

type SendWebhook = { id: string; type: "send_webhook"; url: string };

export const sendWebhookNode: StepNode<SendWebhook> = {
  type: "send_webhook",
  label: "Send webhook",
  about: "Posts the run to a URL.",
  fields: ["id", "type", "url"],
  read: (step: RawObject) => (typeof step.url === "string" ? (step as SendWebhook) : null),
  create: (id) => ({ id, type: "send_webhook", url: "" }),
  inWords: () => "a webhook",
  unreadableInWords: "a Send webhook step this dashboard cannot read",
  Summary: ({ step }) => `Post to ${step.url}`,
  Content: ({ step, mode }) => (
    <div className="step-content">
      <p>
        {mode === "edit" ? "Editing" : "Posts"} to {step.url}
      </p>
    </div>
  ),
};
