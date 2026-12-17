---
description: "The error body REST and MCP share, every error code with its HTTP status, the limits on workspaces, calls and data, and how to retry a call safely."
---

# Errors and limits

## The error body

REST and MCP refuse a call with the same body. REST returns it with the HTTP status below; MCP returns it as the text of a tool result with `isError: true`.

```json
{
  "error": {
    "code": "validation_error",
    "message": "invalid input",
    "issues": [
      {
        "path": "definition.steps.0.seconds",
        "message": "Too small: expected number to be >0"
      }
    ]
  }
}
```

`code` is stable: branch on it, not on `message`. Some codes add a field: `issues` for `validation_error`, `delivery` for `approval_delivery_failed`, and `preview` and `confirmation` for `confirmation_invalid`.

Two refusals do not reach a tool on MCP: `unauthorized` is an HTTP 401 before any tool runs, and `internal_error` is the JSON-RPC error `-32603`.

## Error codes

Each code, its HTTP status, what it means, and what to do. Each action's possible codes are listed with it in the [API reference](api/reference.md).

- **`validation_error`** (400): The input is invalid. `issues` gives each invalid field's path and what is wrong. Fix the fields named and call again. A field an input does not define is named at its own path; `customers.upsert` and `events.track` refuse one rather than ignore it ([Customers and events](concepts/customers-and-events.md)). A report's `from` and `to` are milliseconds since the Unix epoch, as `Date.now()` returns; a value that looks like seconds is refused.
- **`unauthorized`** (401): The credential is missing, invalid, or revoked. Check the `Authorization` header or sign in again.
- **`forbidden`** (403): The credential may not call this action: an API key on a session-only action, a role too low, or a session's write from another origin. Use the credential the reference names under "Caller".
- **`subscription_required`** (402): A project API key or an MCP connection was used, or a key created, for a project whose organization has no paid subscription in force, or a purchase of credit packs (`credits.checkout`) was started for such an organization, on an installation that requires one, as the managed service does. Credits only top up a plan. It is answered while the first payment is pending, after the subscription ended, after a refund or dispute, and once a renewal that is not paid is past its grace period; an operator's allowance or credits do not count. An admin of the organization subscribes under Billing in the dashboard; then call again. Revoking keys and connections still works. A self-hosted installation never answers it.
- **`not_found`** (404): The thing named does not exist in your project or workspace. Check the ID. An ID from another project answers `not_found` too.
- **`conflict`** (409): The call contradicts what exists: a second project in a workspace, a replay with a different input, removing the last admin, a `workflows.upsert` whose `expectedLatestVersion` is not the latest version, a sending domain being removed, or one set up by the installation's operator. Read the message; do not retry unchanged. For a workflow save, the body's `latestVersion` is the latest version: read the workflow, reapply your change, and save again with it.
- **`domain_in_use_by_sends`** (409): `sendingDomains.remove` refused, because the verified domain is still used to send: an active workflow that is not paused sends from it in its live version, or messages from it are still to be sent. The message names up to five workflows, each with its project, and counts the unsent messages. Pause those workflows (`workflows.pause`) or the project's sending (`sending.pause`), or move their send steps to another verified domain and activate the new version, then remove the domain again. Queued messages are sent first; mail a pause holds is skipped once the domain is gone ([Sending](concepts/sending.md#removing-a-domain)).
- **`confirmation_invalid`** (409): The `confirmation` token is expired, used for a different input, or not yours. The body has a fresh `preview` and `confirmation`. Show the fresh preview to the user and confirm again only if they agree.
- **`unsupported_media_type`** (415): A session's write without a JSON body. Send `content-type: application/json`.
- **`sender_not_verified`** (422): A `from` domain is not a verified sending domain of the workspace. Use a verified domain, or have it verified ([Sending](concepts/sending.md#verified-sending-domains)).
- **`sending_domain_refused`** (422): `sendingDomains.add` will not add this domain: it is a public suffix such as co.uk (add the domain you registered under it), it is the bounce (MAIL FROM) domain of one of the workspace's domains or the other way round, or the installation's screening refused it. The message says which. A screening refusal says no more; if the domain is yours, contact the installation's operator.
- **`domain_limit_reached`** (422): The workspace has as many sending domains as allowed, or as many not yet verified. Remove one with `sendingDomains.remove`, or wait until one is verified.
- **`no_approvers`** (422): The workspace has send approval on and no approvers, so a sending workflow cannot be approved. The approvers are the workspace's admins whose address is verified and may sign in: have an admin turn send approval off or, where no admin can sign in, ask the installation's operator to let one in.
- **`workspace_limit_reached`** (422): You have created as many workspaces as allowed. Use an existing workspace.
- **`endpoint_limit_reached`** (422): The project has as many webhook endpoints as allowed (10). Delete or reuse one with `webhookEndpoints.update`.
- **`rate_limited`** (429): A limit below was reached. Wait and call again later. For `sendingDomains.add`, the workspace added its most domains today (an add the installation's screening refused counts as one): add more after midnight UTC.
- **`approval_delivery_failed`** (502): Not every approval link could be mailed. `delivery` counts how many were. Preview and confirm the call again: it mails new links only to those who did not get one. If the project has used its approval links for the day, that call answers `rate_limited` until the next UTC day; the links already mailed still work.
- **`invitation_delivery_failed`** (502): The invitation mail did not reach the mail service, or may not have. The invitation is listed; issue it again with `invitations.create` for the same address, which replaces its link.
- **`payment_processor_failed`** (502): The payment processor did not answer a billing or credits action as expected. `message` says what to do: when nothing was charged, try again later; after `billing.confirmUpgrade`, confirm again with the same quote.
- **`webhooks_unavailable`** (503): This installation cannot sign webhooks, because its operator has not set the key that encrypts their secrets. Ask the operator; nothing you send changes it.
- **`payments_unavailable`** (503): This installation does not sell what the action needs, a plan or credits: it has no payment processor for it, is not set up to sell it, or cannot grant it yet. Nothing you send changes it.
- **`provisioning_unavailable`** (503): This installation sets up sending domains by hand, so `sendingDomains.add`, `verify`, and `remove` are off; `list` and `get` still work. Ask the installation's operator to add, check, or remove the domain. Nothing you send changes it.
- **`internal_error`** (500): Something failed on the server. The message gives no detail. Retry with backoff. Actions that take an `idempotencyKey` are safe to retry with the same key.

## Limits

| What | Limit |
| --- | --- |
| Workspaces a user can create | 3 by default (`MAX_WORKSPACES_PER_USER` on a self-hosted installation) |
| Projects per workspace | 1 |
| Invitations | A workspace, and one user across workspaces, issue at most 20 each in any 24 hours, re-issues included; a workspace invites one address at most 3 times in any 24 hours; a link works 7 days |
| Customer ID | 1 to 256 characters |
| Customer email | up to 320 characters |
| Attribute key, value | key up to 128 characters; a string value up to 10,000 characters |
| Event name | up to 128 characters |
| Idempotency key | 1 to 256 characters |
| Workflow and step IDs | lowercase letters, digits, `_` and `-`, up to 64 characters |
| Steps per workflow | 1 to 50 |
| Delay | 1 second to 365 days |
| Email subject, body | 998 and 100,000 characters |
| Template tags in an email's subject, body, and `html` | 200 each |
| Email body and `html` with their variables filled in | 500,000 characters each; a longer message is skipped (`content_too_large`) |
| Email HTML body (`html`, optional) | 1 to 100,000 characters, not only white space |
| Workflow definition | 1,000,000 bytes as JSON in UTF-8 |
| `messages.list` | up to 100 per call (50 by default), newest first; a filter checked row by row, a period included, reads at most 1,000 messages a page |
| Confirmation tokens | valid 15 minutes; 60 previews per project per hour by default |
| Approval links | valid 24 hours; none are minted for a project for the rest of a UTC day once it has minted 50, by default; a request before that is not refused for the number of approvers |
| Sign-in codes | 6 digits, valid 5 minutes, 3 attempts |
| Sending domains a workspace holds | 10 claimed (being set up, waiting for DNS, verified, or being removed), of which at most 3 not yet verified; a domain waiting for its TXT record, expired, or failed is not counted; one whose TXT record is found past a limit waits (`domain_limit`) |
| Sending domains added | 10 per workspace per UTC day; adding one the workspace already has is not counted |
| A sending domain's TXT record | must be seen within 72 hours of `sendingDomains.add`, or the domain expires |

The defaults are settings of a self-hosted installation: `SEND_CONFIRMATION_TTL`, `SEND_CONFIRMATION_RATE_LIMIT`, `SEND_APPROVAL_DAILY_LINK_CAP`, `SENDING_DOMAINS_PER_WORKSPACE`, `SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE`, and `SENDING_DOMAINS_ADDED_PER_DAY` ([Self-hosting](self-hosting.md#sending-domains)).

A general rate limit on API and MCP requests and request size limits are planned. The managed service limits a plan's emails per allowance period: at the limit, sends wait ([Sending](concepts/sending.md)).

## Retrying safely

- `customers.upsert`, `workflows.upsert`, and the read actions are idempotent: repeat them freely.
- `events.track`, `workspaces.create`, `projects.create`, and `apiKeys.create` take an `idempotencyKey`. Send one if you may retry: a replay with the same key creates nothing new. It returns the first result for `events.track`, `projects.create`, and a `workspaces.create` with the same name (the same workspace and project); `apiKeys.create` answers `conflict` and names the key it created, because the key itself cannot be shown again.
- A confirmed `workflows.activate` repeated with the same token returns the first result.
- A send whose provider answer was lost is never resent blindly ([message states](concepts/sending.md#message-states)).
