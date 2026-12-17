// SPDX-License-Identifier: AGPL-3.0-only
import type { ApiAction } from "./define";
import {
  customersUpsert,
  eventsTrack,
  messagesGet,
  messagesList,
  metricsGet,
  metricsWorkflow,
  sendApprovalsGet,
  workflowsActivate,
  workflowsGet,
  workflowsUpsert,
} from "./registry";
import {
  sendingDomainsAdd,
  sendingDomainsGet,
  sendingDomainsList,
  sendingDomainsVerify,
} from "./sending-domains";

// What an AI assistant needs to know before its first call: how a sending action is confirmed,
// and the steps from nothing to a live workflow that sends email, with the traps a walk-through
// hit. The MCP server's instructions and llms.txt both carry them, each naming the actions as its
// readers call them (tool names on MCP, action names in llms.txt).

/** How every action that can start sends is confirmed (ADR 0050). */
export const SENDING_CONFIRMATION_NOTE =
  "An action that can start sending email (its errors include `confirmation_invalid`) first answers " +
  "`confirmation_required` with a `preview` of who would be sent what and a `confirmation` token, and " +
  "changes nothing. Show the preview to the user and wait for their answer; only if they agree, call " +
  "again with the same input and `confirmation` set to the token. A retry after success returns its " +
  "result again; a stale or foreign token answers `confirmation_invalid` with a fresh preview and token.";

export const GETTING_STARTED_HEADING = "From nothing to a live workflow that sends email";

/**
 * The steps, in order, with each action named as the reader calls it. Some clients cut a server's
 * instructions at 4,096 characters, so on MCP the whole text stays within that, and what keeps an
 * assistant from sending on its own is never lost.
 */
export function gettingStartedSteps(name: (action: ApiAction) => string): string[] {
  return [
    `${name(customersUpsert)} each customer, with your app's own user ID as \`id\`, an \`email\`, and ` +
      "flat `attributes`: strings, numbers, or booleans. " +
      `${name(eventsTrack)} for an unknown customer answers not_found.`,
    `${name(sendingDomainsList)} shows the workspace's sending domains; mail is sent only from a ` +
      "`verified` one, matched exactly (a subdomain is another domain). If the user's is not there, " +
      `a workspace admin adds it with ${name(sendingDomainsAdd)} (on an MCP connection with \`admin\`; ` +
      "`forbidden` means it lacks that or its user is not an admin: ask the user to have one add it; " +
      "`provisioning_unavailable` means the installation's operator adds domains). Give the user each " +
      "of its `records` to publish at their DNS host, by `host` (relative to the domain; for a " +
      "subdomain on a parent's DNS, append the subdomain, or use `name`) and `value`; on Cloudflare, every " +
      "record must be DNS only, never proxied. Once published, " +
      `${name(sendingDomainsVerify)} checks again now; ${name(sendingDomainsGet)} then shows the next ` +
      "records, each with its `state` and `advice`, until the domain is `verified`, which " +
      "takes minutes to hours. Do not add it again while it waits.",
    `${name(workflowsUpsert)} a definition: a trigger \`{ "type": "event", "event": "<event name>" }\` and ` +
      "steps (delay, condition, if_else, send_email, exit), run in order unless a `graph` gives " +
      "transitions, which if_else needs. A send_email step's `from` is a bare address at a verified " +
      "sending domain of the workspace: ask the user which if several are. Put HTML in `html` and plain " +
      "text in `body`; only `html` is tracked. Subject, body, and html fill in {{ customer.KEY }}, " +
      "{{ customer.id }}, {{ customer.email }}, and {{ event.KEY }}, with " +
      '| default: "there" where a value may be missing; `html` says where a tag may go. ' +
      "Read the answer's `warnings`. Saving changes nothing that runs.",
    `${name(workflowsActivate)} without \`confirmation\`: show the user the \`preview\`, and only if they agree call ` +
      "again with its token. If the answer holds a pending `sendApproval`, the version goes live only " +
      "after a person approves it through a link mailed to the workspace's approvers, not to you (with " +
      "SEND_APPROVAL_DELIVERY=response you get it as `approvalLink`: give it to the user, and do not open " +
      "it yourself). " +
      `Tell the user; ${name(sendApprovalsGet)} or ${name(workflowsGet)} ` +
      "(`liveVersion`) shows when it is live; do not activate again while it is pending: that voids the " +
      "approvers' links.",
    `${name(eventsTrack)} the trigger's event for a customer, with an \`idempotencyKey\` if you may retry. Only ` +
      "events recorded while a version is live start runs, and then the event sends real " +
      "email: send one only when the user asks, for a customer they name, such as a test customer with " +
      "their own address.",
    `${name(messagesList)} lists messages with their state and delivery; ${name(messagesGet)} adds ` +
      "`runLog`: why it was or was not sent. A run waiting at a delay, or ended at a condition, before its send step has no " +
      `message; ${name(metricsWorkflow)} counts those (\`waiting\`, \`exitedBy\`). An event that came ` +
      "during the customer's earlier run starts none. So an empty list is no reason to " +
      `track the event again. ${name(metricsGet)} and ${name(metricsWorkflow)} report delivery, opens, and ` +
      "clicks. Times are Unix milliseconds, not seconds.",
  ];
}
