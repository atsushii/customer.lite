---
description: "Every Customer.lite action as a REST endpoint and an MCP tool, with the same input, validation and errors, generated from the action registry."
---

# API reference

Generated from the action registry in `core/src/actions/registry.ts`; run `pnpm docs:generate` after changing an action.

Every action is a REST endpoint and an MCP tool with the same input, validation, and errors. Project actions authenticate with a project API key (`Authorization: Bearer cl_sk_…`), which acts on its own project, or, on REST, with a signed-in user's session cookie, which names the project in the `Customer-Lite-Project` header. MCP accepts a project API key or, when MCP OAuth is enabled, a grant for the selected project. Session-only actions need a signed-in user's session cookie from the dashboard; a key or an MCP connection gets `forbidden`. A session's writes must be same-origin with a JSON body, and an action on one workspace names it in the `Customer-Lite-Workspace` header. A session's membership and role in the project's or selected workspace are read when each request starts, before the action runs, so a call already running when the user is demoted or removed completes. On a session's call, `validation_error` (no header), `not_found` (such as `project not found`, for a project outside the user's workspaces), and `forbidden` (a role too low) can come from the header, before the input is read. A session's call can also get `rate_limited` with 429 when its session cannot be read for now, with `Retry-After` when the wait is known.

- REST: the paths below, on `<api-origin>` ([placeholders](../quickstart.md#before-you-start)); a session calls them on `<app-origin>`, since `<api-origin>` ignores cookies where it is a host of its own. Input is the merge of path parameters, the query string (GET), and the JSON body. The OpenAPI document with the full JSON Schemas is served at `<api-origin>/api/openapi.json`.
- MCP: Streamable HTTP at `<mcp-url>`. See [MCP setup](../mcp-setup.md) for authentication. A tool's arguments are the action's input; `tools/list` returns the same JSON Schemas.
- Sending: An action that can start sending email (its errors include `confirmation_invalid`) first answers `confirmation_required` with a `preview` of who would be sent what and a `confirmation` token, and changes nothing. Show the preview to the user and wait for their answer; only if they agree, call again with the same input and `confirmation` set to the token. A retry after success returns its result again; a stale or foreign token answers `confirmation_invalid` with a fresh preview and token.
- Errors: both surfaces return the error body below. REST returns it with the status shown, and `internal_error` with 500. MCP returns it as the text of a tool result with `isError: true`, except `unauthorized`, which MCP answers with HTTP 401 before any tool runs, and `internal_error`, which MCP answers with JSON-RPC error -32603. On a self-hosted installation on Postgres, a call whose store stayed busy with concurrent writes, with nothing written, gets `temporarily_unavailable` with 503 and `Retry-After`: try it again after that many seconds. MCP answers it with HTTP 503, `Retry-After`, and JSON-RPC error -32002, whose `data` is the error body. A call that had already written when its store stayed busy gets `internal_error` instead, since what it did is unknown.

Error body: an object with one field, `error`, which has:

- `code` ("validation_error" | "unauthorized" | "forbidden" | "not_found" | "conflict" | "confirmation_invalid" | "unsupported_media_type" | "rate_limited" | "sender_not_verified" | "no_approvers" | "workspace_limit_reached" | "endpoint_limit_reached" | "sending_domain_refused" | "domain_limit_reached" | "domain_in_use_by_sends" | "approval_delivery_failed" | "invitation_delivery_failed" | "webhooks_unavailable" | "payments_unavailable" | "provisioning_unavailable" | "payment_processor_failed" | "subscription_required" | "internal_error" | "temporarily_unavailable", required)
- `message` (string, required)
- `issues` (array, optional): For validation_error: each invalid field's path and what is wrong.
- `delivery` (object, optional): For approval_delivery_failed: how many of the approval links this call sent reached their approver.
- `preview` (object, optional): For confirmation_invalid: a fresh preview of the call, to show before confirming; absent when the project may not be issued a token now.
- `confirmation` (object, optional): For confirmation_invalid: the token of the fresh preview, with it.
- `latestVersion` (integer, optional): For conflict from workflows.upsert with expectedLatestVersion: the workflow's latest version now; 0 when it does not exist.

## audiences.create

Save a project audience from customer attributes, event history, or explicit customers. Reuse the same idempotency key to retry. Inactivity is unknown until the entire window has been observed.

- REST: `POST /api/audiences`
- MCP tool: `audiences_create`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `write`
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `conflict` (409), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `name` (string, required)
- `idempotencyKey` (string, required)
- `condition` (object | object | object | object | object | object | object | object, required)

Output:

- `id` (string, required)
- `name` (string, required)
- `condition` (object | object | object | object | object | object | object | object, required)
- `createdAt` (number, required)

## audiences.get

Read a saved audience in this project.

- REST: `GET /api/audiences/{id}`
- MCP tool: `audiences_get`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `id` (string, required)

Output:

- `id` (string, required)
- `name` (string, required)
- `condition` (object | object | object | object | object | object | object | object, required)
- `createdAt` (number, required)

## audiences.list

List saved audiences in creation order, newest first.

- REST: `GET /api/audiences`
- MCP tool: `audiences_list`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `limit` (integer, optional, default 50)
- `cursor` (string, optional): The `nextCursor` of the previous page, unchanged; omit it for the first page.

Output:

- `audiences` (array, required)
- `nextCursor` (string | null, required): Pass it as `cursor` to read the next page; null on the last page.

## audiences.preview

Inspect a page of matching customers and all email exclusions per customer, without starting sends. Counts apply to this scanned page. Follow nextCursor even when no rows match. fullyKnownFrom is when the complete event window can first be evaluated.

- REST: `POST /api/audiences/preview`
- MCP tool: `audiences_preview`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `recipients` (object | object, required)
- `limit` (integer, optional, default 50)
- `cursor` (string, optional): The `nextCursor` of the previous page, unchanged; omit it for the first page.

Output:

- `matches` (array, required)
- `matching` (number, required)
- `eligible` (number, required)
- `unknown` (number, required)
- `fullyKnownFrom` (number | null, required)
- `nextCursor` (string | null, required): Pass it as `cursor` to read the next page; null on the last page.

## customers.upsert

Create a customer or update its email and attributes; any other field is refused, so put the customer's data in attributes. The attribute trackingOptOut is reserved: true means the customer's mail is never tracked (no open pixel, no rewritten links), and a string or a number there is a validation_error.

- REST: `PUT /api/customers/{id}`
- MCP tool: `customers_upsert`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `write`
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `id` (string, required): Your application's own ID for this user, such as user_123: events and messages name the customer by it.
- `email` (string | null, optional): Where the customer's email goes: leave it out to keep the stored address, or send null to remove it. A customer without an address is never sent email.
- `attributes` (object, optional): Your data about the customer, which workflow conditions read: string, number, boolean, or null values, not objects or arrays. The keys you send replace their values; the others are kept.

Output:

- `id` (string, required)
- `email` (string | null, required)
- `attributes` (object, required)
- `unsubscribed` (boolean, required)
- `unsubscribedAt` (integer | null, required)
- `createdAt` (integer, required): Milliseconds since the Unix epoch.
- `updatedAt` (integer, required): Milliseconds since the Unix epoch.

## emails.preview

Render draft email content with the delivery renderer. Supply exactly one of sample or customerId. With customerId, eventId may select one of that customer's events. Previewing sends nothing and adds no tracking. Invalid tags are shown with problems. Oversized filled content is a validation_error.

- REST: `POST /api/emails/preview`
- MCP tool: `emails_preview`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `content` (object, required)
- `customerId` (string, optional)
- `eventId` (string, optional)
- `sample` (object, optional)
- `includeLocations` (boolean, optional): Include source locations for editing the submitted fields.

Output:

- `subject` (string, required)
- `text` (string, required)
- `html` (string | null, required)
- `variables` (array, required)
- `problems` (array, required)

## customers.get

Get a customer by its external ID.

- REST: `GET /api/customers/{id}`
- MCP tool: `customers_get`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `id` (string, required)

Output:

- `id` (string, required)
- `email` (string | null, required)
- `attributes` (object, required)
- `unsubscribed` (boolean, required)
- `unsubscribedAt` (integer | null, required)
- `createdAt` (integer, required): Milliseconds since the Unix epoch.
- `updatedAt` (integer, required): Milliseconds since the Unix epoch.

## customers.getByEmail

Get the customer whose email is this address, compared without regard to case. Emails are not unique: when several customers have it, the newest created is returned. The address is never part of a URL.

- REST: `POST /api/customers/by-email`
- MCP tool: `customers_getByEmail`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `email` (string, required)

Output:

- `id` (string, required)
- `email` (string | null, required)
- `attributes` (object, required)
- `unsubscribed` (boolean, required)
- `unsubscribedAt` (integer | null, required)
- `createdAt` (integer, required): Milliseconds since the Unix epoch.
- `updatedAt` (integer, required): Milliseconds since the Unix epoch.

## customers.list

List the project's customers, the newest created first, a page at a time. Pass a page's `nextCursor` as `cursor` to read the next one; customers created meanwhile do not shift the pages.

- REST: `GET /api/customers`
- MCP tool: `customers_list`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `limit` (integer, optional, default 50)
- `cursor` (string, optional): The `nextCursor` of the previous page, unchanged; omit it for the first page.

Output:

- `customers` (array, required)
- `nextCursor` (string | null, required): Pass it as `cursor` to read the next page; null on the last page.

## customers.unsubscribe

Unsubscribe a customer. Pending sends are rechecked and skipped.

- REST: `POST /api/customers/{id}/unsubscribe`
- MCP tool: `customers_unsubscribe`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `write`
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `id` (string, required)

Output:

- `id` (string, required)
- `email` (string | null, required)
- `attributes` (object, required)
- `unsubscribed` (boolean, required)
- `unsubscribedAt` (integer | null, required)
- `createdAt` (integer, required): Milliseconds since the Unix epoch.
- `updatedAt` (integer, required): Milliseconds since the Unix epoch.

## events.track

Record an event for an existing customer and start the workflows it triggers; put the event's data in properties, as any other field is refused. Clients that may retry must send an idempotency key; a replay returns the original event ID.

- REST: `POST /api/events`
- MCP tool: `events_track`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `write`
- Hints: none
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `customerId` (string, required): The customer's `id`, as customers.upsert saved it.
- `name` (string, required): The event's name, such as user.signed_up: each live workflow whose trigger names it exactly starts a run, unless the customer's earlier run of that workflow is still going.
- `properties` (object, optional): Data about the event: string, number, boolean, or null values, not objects or arrays. Workflow steps do not read them yet.
- `idempotencyKey` (string, optional): A key unique to this event in the project, such as signup-user_123: a call again with it, for any existing customer, records nothing new and returns the first event's ID with duplicate true.

Output:

- `eventId` (string, required)
- `duplicate` (boolean, required)

## events.list

List the project's events, or one customer's, the newest received first, a page at a time. Pass a page's `nextCursor` as `cursor` to read the next one. An event whose properties' JSON is longer than 2048 characters is listed without them, with `propertiesOmitted` true; no action reads them back yet.

- REST: `GET /api/events`
- MCP tool: `events_list`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `customerId` (string, optional): Only this customer's events, by external ID.
- `limit` (integer, optional, default 50)
- `cursor` (string, optional): The `nextCursor` of the previous page, unchanged; omit it for the first page.

Output:

- `events` (array, required)
- `nextCursor` (string | null, required): Pass it as `cursor` to read the next page; null on the last page.

## workflows.upsert

Create a workflow, or save a new version of it. Saving does not change the live version: new runs keep starting on it until the workflow is activated again, and started runs keep their version. Without a `graph`, steps run in array order. To branch, put an `if_else` step in the definition and supply `graph: { version: 1, entryStepId, transitions }`. Map continuing steps to `{ next }` and If / Else steps to `{ yes, no }`, using step IDs or an empty target to finish a path. Exit steps have no transition. All steps must form one tree with no joins or cycles. A send step's `from` is saved with its domain normalized (lower case, no trailing dot, IDNs as A-labels), so spellings of the same domain save as the same version; a `from` whose domain is not a domain name is a validation_error. The `name`, the trigger's `event`, and each send step's `subject` must be one line: a control character (including a line break) or a bidi embedding, override, or isolate in them is a validation_error. A send step may have an `html`, its HTML part beside the text `body`: HTML in `body` reaches the recipient as literal tags, and opens and clicks are tracked only in `html`. Output tags in `subject`, `body`, and `html` are filled in for each customer when the email is sent: {{ customer.KEY }} or {{ customer["KEY"] }} for an attribute, {{ customer.id }}, {{ customer.email }}, {{ event.KEY }} or {{ event["KEY"] }}, each with an optional | default: "there", and a quoted string such as {{ "{{" }} for a literal {{. Any other tag but an empty {{ }}, an unclosed {{, more than 200 tags in one field, or a tag in `html` where a value could change the markup (the field says where one goes) is a validation_error at that field. The answer's `warnings` name each send step whose `body` looks like HTML while it has no `html` (body_looks_like_html); each whose tracking is on while it has no `html` (tracking_needs_html); and each whose `subject`, `body`, or `html` has a Liquid or Jinja tag such as {% if %}, which is sent as written (template_syntax_sent_as_written); they do not refuse the save. A definition larger than 1,000,000 bytes as JSON in UTF-8 is a validation_error on `definition`. With `expectedLatestVersion`, a save that would write is refused with `conflict`, and the latest version in the error's `latestVersion`, unless the workflow's latest version is that one (0: the workflow does not exist yet), so a save based on an older version never replaces a newer one. Only a changed definition makes a new version: a rename alone does not, so the name is not guarded. A save that writes nothing (the same name and definition as the latest version) is answered with the workflow whatever it expects, so a retry of a save that was written is answered with it while no other save followed.

- REST: `PUT /api/workflows/{id}`
- MCP tool: `workflows_upsert`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `write`
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `conflict` (409), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `id` (string, required): Your ID for the workflow, such as welcome: lowercase letters, digits, '_' and '-', up to 64 characters. A save with an existing ID saves that workflow: a changed definition makes a new version, the same definition makes none.
- `name` (string, required): A name for people, on one line.
- `definition` (object, required)
- `expectedLatestVersion` (integer, optional): The latest version the caller based this save on (0 for a workflow it creates); omit it to save whatever the latest version is.

Output:

- `id` (string, required)
- `name` (string, required)
- `status` ("draft" | "active" | "stopped", required)
- `latestVersion` (integer, required): The last version saved, whose definition this is.
- `liveVersion` (integer | null, required): The version new runs start on; null until the workflow is first activated.
- `activationEpoch` (integer, required)
- `reentryPolicy` ("no-while-active", required)
- `tracking` (object, required): The workflow's own open and click tracking, changed by an admin with workflows.setTracking and applied at once, without a new version. It can only turn tracking off: true follows the project's settings (projects.getTracking), and a send step's tracking or a customer's trackingOptOut attribute can still turn it off for a message.
- `paused` (object | null, required): The pause of the workflow's sending, set by workflows.pause and cleared only by workflows.resume; null while not paused. While paused, its runs keep running and each message they reach waits as waiting:paused instead of being sent; a message still waiting 72 hours after it first waited is skipped as skipped:paused. sending.pause pauses every workflow's sending at once, whatever this says (sending.get).
- `definition` (object, required)
- `createdAt` (integer, required): Milliseconds since the Unix epoch.
- `updatedAt` (integer, required): Milliseconds since the Unix epoch.
- `warnings` (array, required): Warnings on the saved definition's send steps, in step order. body_looks_like_html: the step has no html and its body has HTML tags, which the recipient sees as written; put the HTML in html and keep body as plain text. tracking_needs_html: the step has no html while it tracks opens or clicks, by the project's and the workflow's tracking settings as they are now and the step's own tracking, and nothing can be tracked without an html; add an html, or turn the step's tracking off for a deliberately plain-text email. template_syntax_sent_as_written: the step's subject, body, or html has a Liquid or Jinja tag such as {% if %}, which the recipient sees as written, since only output tags such as {{ customer.first_name }} are filled in; write the text every recipient should read. None refuses the save or the activation.

## workflows.activate

Make the workflow's latest version live, so its trigger starts runs on it. A draft workflow becomes active; on an active workflow this publishes the latest version, and runs already started keep their version. Does nothing if the latest version is already live. A version whose send steps' `from` domains are not all verified sending domains of the workspace is refused with `sender_not_verified`. In a workspace that requires send approval (the preview's `approvalRequired`, off by default), a version that sends email goes live only after a person approves it through a link that is not sent to the caller: the workflow is left unchanged and the pending approval is returned in `sendApproval`; calling again for the same version returns the same approval and sends new links. There, it is refused with `no_approvers` when the workspace has no approvers, and if a link could not be mailed to every approver the call fails with `approval_delivery_failed`; calling again mails new links to those who did not get one. Elsewhere the version goes live on the confirming call with no `sendApproval`, and an approval still pending for it is cancelled. Sends start only on a confirmed call: called without `confirmation`, it changes nothing and answers `confirmation_required` with a `preview` of what would be sent and a token. Show the preview to the user, and only if they agree call again with the same input and `confirmation` set to the token before it expires; the result is then in `result`. A call that would start no sends runs at once and answers `done`. A retry with a used token commits nothing again: it returns the first result, or what the first call left when that needs no replay.

- REST: `POST /api/workflows/{id}/activate`
- MCP tool: `workflows_activate`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `admin` role or above
- Scope: `admin`
- Hints: destructive
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `rate_limited` (429), `sender_not_verified` (422), `no_approvers` (422), `approval_delivery_failed` (502), `subscription_required` (402), `unsupported_media_type` (415), `confirmation_invalid` (409)

Input:

- `id` (string, required)
- `confirmation` (string, optional): The token from a `confirmation_required` answer to the same call, to commit what it previewed.

Output:

- `status` ("confirmation_required" | "done", required): confirmation_required: nothing changed; `preview` shows what would be sent and `confirmation` holds the token. done: the call ran, and `result` holds its result.
- `preview` (object, optional): With confirmation_required: who would be sent what. Show it to the user.
- `confirmation` (object, optional): With confirmation_required: the token that confirms this preview.
- `result` (object, optional): With done: the action's result.

## workflows.cancelSchedule

Cancel the displayed one-time occurrence and stop its workflow. Supply the version from workflows.get's schedule. Pending recipients and unclaimed mail stop, including mail held after the occurrence started its runs. Mail already handed to the provider follows its existing delivery outcome. Retrying the same cancellation is safe.

- REST: `POST /api/workflows/{id}/cancel-schedule`
- MCP tool: `workflows_cancelSchedule`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `write`
- Hints: idempotent, destructive
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `id` (string, required)
- `version` (integer, required)

Output:

- `status` (string, required)

## workflows.pause

Pause a workflow's sending at once, in any status, a draft included, without losing anything: its trigger still starts runs and its runs still advance through delays and conditions, but each message they reach waits as waiting:paused instead of being sent. Only workflows.resume ends the pause: activating, publishing, and saving leave it, so a draft paused and then activated stays paused. A message still waiting 72 hours after it first waited is skipped as skipped:paused, and resuming and pausing again does not restart that time. Mail already handed to the provider is not called back. Pausing a paused workflow changes nothing. Any member may pause, so stop the mail first when something looks wrong, and resume once it is fixed.

- REST: `POST /api/workflows/{id}/pause`
- MCP tool: `workflows_pause`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `write`
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `id` (string, required)

Output:

- `id` (string, required)
- `name` (string, required)
- `status` ("draft" | "active" | "stopped", required)
- `latestVersion` (integer, required): The last version saved, whose definition this is.
- `liveVersion` (integer | null, required): The version new runs start on; null until the workflow is first activated.
- `activationEpoch` (integer, required)
- `reentryPolicy` ("no-while-active", required)
- `tracking` (object, required): The workflow's own open and click tracking, changed by an admin with workflows.setTracking and applied at once, without a new version. It can only turn tracking off: true follows the project's settings (projects.getTracking), and a send step's tracking or a customer's trackingOptOut attribute can still turn it off for a message.
- `paused` (object | null, required): The pause of the workflow's sending, set by workflows.pause and cleared only by workflows.resume; null while not paused. While paused, its runs keep running and each message they reach waits as waiting:paused instead of being sent; a message still waiting 72 hours after it first waited is skipped as skipped:paused. sending.pause pauses every workflow's sending at once, whatever this says (sending.get).
- `definition` (object, required)
- `createdAt` (integer, required): Milliseconds since the Unix epoch.
- `updatedAt` (integer, required): Milliseconds since the Unix epoch.

## workflows.resume

Resume a paused workflow's sending. When the pause holds messages (waiting:paused), the call first returns a preview with their count in `held` and a confirmation token, and acts only when called again with it: show the count to the user and wait for their answer. If more mail was held meanwhile, the call answers confirmation_invalid with a fresh preview and token. The confirmed call releases them to be sent, oldest first, in batches; each is checked again before it is sent, so one whose customer unsubscribed, whose address is suppressed, or whose sender is no longer verified is skipped, and one already waiting 72 hours is skipped as skipped:paused. A pause before every batch is released stops the rest. With nothing held it resumes at once. While all the project's sending is paused (sending.get), it resumes at once and releases nothing: sending.resume counts and releases those messages. Resuming needs no send approval, since the live version does not change. Resuming a workflow that is not paused changes nothing. Sends start only on a confirmed call: called without `confirmation`, it changes nothing and answers `confirmation_required` with a `preview` of what would be sent and a token. Show the preview to the user, and only if they agree call again with the same input and `confirmation` set to the token before it expires; the result is then in `result`. A call that would start no sends runs at once and answers `done`. A retry with a used token commits nothing again: it returns the first result, or what the first call left when that needs no replay.

- REST: `POST /api/workflows/{id}/resume`
- MCP tool: `workflows_resume`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `admin` role or above
- Scope: `admin`
- Hints: idempotent, destructive
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415), `confirmation_invalid` (409), `rate_limited` (429)

Input:

- `id` (string, required)
- `confirmation` (string, optional): The token from a `confirmation_required` answer to the same call, to commit what it previewed.

Output:

- `status` ("confirmation_required" | "done", required): confirmation_required: nothing changed; `preview` shows what would be sent and `confirmation` holds the token. done: the call ran, and `result` holds its result.
- `preview` (object, optional): With confirmation_required: who would be sent what. Show it to the user.
- `confirmation` (object, optional): With confirmation_required: the token that confirms this preview.
- `result` (object, optional): With done: the action's result.

## workflows.list

List the project's workflows, most recently updated first by default or paged by creation time with order=created. Each workflow includes its latest version's trigger, whether it sends email, and the approval it awaits, if any.

- REST: `GET /api/workflows`
- MCP tool: `workflows_list`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `limit` (integer, optional, default 100)
- `order` ("updated" | "created", optional, default "updated"): Updated gives the latest changes. Created pages all workflows newest created first, with ties by ID descending.
- `cursor` (string, optional): The `nextCursor` of the previous page, unchanged; omit it for the first page.

Output:

- `workflows` (array, required)
- `nextCursor` (string | null, optional): Pass it as `cursor` to read the next page; null on the last page.

## workflows.listScheduleFailures

List failed and missed one-time sends in this project, including historical recipient-limit failures, newest scheduled time first. Each occurrence identifies the workflow version that was scheduled, including older versions.

- REST: `GET /api/schedule-failures`
- MCP tool: `workflows_listScheduleFailures`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `limit` (integer, optional, default 50)
- `cursor` (string, optional): The `nextCursor` of the previous page, unchanged; omit it for the first page.

Output:

- `failures` (array, required)
- `nextCursor` (string | null, required): Pass it as `cursor` to read the next page; null on the last page.

## workflows.search

Find workflows by literal text in their names across the project, most recently updated first. ASCII matching is case-insensitive. The query is sent in the request body.

- REST: `POST /api/workflows/search`
- MCP tool: `workflows_search`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `query` (string, required)
- `limit` (integer, optional, default 100)

Output:

- `workflows` (array, required)
- `hasMore` (boolean, required)

## workflows.get

Get a workflow with the definition of its latest version and the approval that version awaits, if any. The live version's definition is read with workflows.getVersion.

- REST: `GET /api/workflows/{id}`
- MCP tool: `workflows_get`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `id` (string, required)

Output:

- `id` (string, required)
- `name` (string, required)
- `status` ("draft" | "active" | "stopped", required)
- `latestVersion` (integer, required): The last version saved, whose definition this is.
- `liveVersion` (integer | null, required): The version new runs start on; null until the workflow is first activated.
- `activationEpoch` (integer, required)
- `reentryPolicy` ("no-while-active", required)
- `tracking` (object, required): The workflow's own open and click tracking, changed by an admin with workflows.setTracking and applied at once, without a new version. It can only turn tracking off: true follows the project's settings (projects.getTracking), and a send step's tracking or a customer's trackingOptOut attribute can still turn it off for a message.
- `paused` (object | null, required): The pause of the workflow's sending, set by workflows.pause and cleared only by workflows.resume; null while not paused. While paused, its runs keep running and each message they reach waits as waiting:paused instead of being sent; a message still waiting 72 hours after it first waited is skipped as skipped:paused. sending.pause pauses every workflow's sending at once, whatever this says (sending.get).
- `definition` (object, required)
- `createdAt` (integer, required): Milliseconds since the Unix epoch.
- `updatedAt` (integer, required): Milliseconds since the Unix epoch.
- `schedule` (object, optional): The live one-time occurrence and its pinned version. selected counts eligible customers found so far.
- `pendingApproval` (object | null, required): The pending approval the latest version awaits before it goes live, as sendApprovals.get reports it; null when none is pending (never requested, decided, expired, or superseded).

## workflows.setTracking

Turn open and click tracking off, or back to the project's settings, for every message of one workflow. false turns it off for the workflow; true follows the project's settings (projects.setTracking), so a workflow never tracks what its project turned off. It applies at once, to messages sent from then on, including those already queued: it is not part of a version, so it makes no new version and needs no approval. workflows.get shows it as tracking. A send step's tracking and a customer's trackingOptOut attribute can still turn tracking off for a message. What open and click tracking record today is described under projects.setTracking.

- REST: `PUT /api/workflows/{id}/tracking`
- MCP tool: `workflows_setTracking`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `admin` role or above
- Scope: `admin`
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `id` (string, required)
- `opens` (boolean, required): false turns open tracking off for this workflow; true follows the project.
- `clicks` (boolean, required): false turns click tracking off for this workflow; true follows the project.

Output:

- `workflowId` (string, required)
- `tracking` (object, required): The workflow's own open and click tracking, changed by an admin with workflows.setTracking and applied at once, without a new version. It can only turn tracking off: true follows the project's settings (projects.getTracking), and a send step's tracking or a customer's trackingOptOut attribute can still turn it off for a message.

## workflows.listVersions

List a workflow's saved versions, the newest first, without their definitions: each version's number, definition hash, whether it sends email, and when it was saved.

- REST: `GET /api/workflows/{id}/versions`
- MCP tool: `workflows_listVersions`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `id` (string, required)
- `limit` (integer, optional, default 50)

Output:

- `versions` (array, required)

## workflows.getVersion

Get one saved version of a workflow with its definition.

- REST: `GET /api/workflows/{id}/versions/{version}`
- MCP tool: `workflows_getVersion`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `id` (string, required)
- `version` (integer, required)

Output:

- `workflowId` (string, required)
- `version` (integer, required)
- `definitionHash` (string, required): SHA-256 of the version's RFC 8785 canonical definition, which an approval binds.
- `sendsEmail` (boolean, required): Whether it has a send_email step.
- `definition` (object, required)
- `createdAt` (integer, required): When the version was saved.

## sendApprovals.get

Get a send approval: the workflow version it lets go live, its status, expiry, and who decided it.

- REST: `GET /api/send-approvals/{id}`
- MCP tool: `sendApprovals_get`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `id` (string, required)

Output:

- `id` (string, required)
- `workflowId` (string, required)
- `version` (integer, required): The workflow version the approval lets go live.
- `definitionHash` (string, required): SHA-256 of the version's RFC 8785 canonical definition, which the approval binds.
- `reentryPolicy` ("no-while-active", required)
- `status` ("pending" | "approved" | "declined" | "cancelled" | "expired" | "superseded", required): expired: not decided within its lifetime; superseded: the workflow has a newer latest version. Only a pending approval can be decided, by an approver through their link.
- `requestedAt` (integer, required): Milliseconds since the Unix epoch.
- `expiresAt` (integer, required): Milliseconds since the Unix epoch.
- `decidedBy` (string | null, required): The ID of the approver who decided: their user ID, where the workspace's admins are the approvers; null while undecided.
- `decidedAt` (integer | null, required)

## messages.list

List the project's messages, the newest created first, a page at a time. Pass a page's `nextCursor` as `cursor` to read the next one; messages created meanwhile do not shift the pages. Each message has its customer's ID, its workflow, version, and step, its send state and reason, its delivery result, and its first-time facts. The list reads one customer's messages when customerId is given, else one workflow step's or one workflow's when workflowId is, else all of the project's, and checks every other filter on the messages it reads, at most 1000 a page: such a page can hold fewer messages than limit, or none, and still have a nextCursor, so keep reading while a page has one. from and to (milliseconds since the Unix epoch; from included, to excluded; both or neither) select the messages metrics.get counts in that period, by cohort time: the first send attempt, or the creation when never attempted. The list still orders by creation, and a message created long before the period can be first attempted in it, so a period's pages go on, each with a nextCursor, to the oldest message of the order read: past its last message, and before its first when the period is long before the newest messages. engagement is sent (provider send fact), sent_delivered (both send and delivery facts, as in the delivery rate), sent_bounced, sent_complained, sent_human_opened or sent_human_clicked (the corresponding rate numerator, with send and applicable tracking confirmed), bounced, complained, unsubscribed (by the message's own one-click link), clicked (any recorded click on a tracked link), or human_clicked (a recorded click not taken for a machine's; an estimate, since the scanner list holds no user agents yet), opened (any recorded open), or human_opened (a recorded open not taken for a machine's; an estimate that leaves out Apple Mail readers whose opens look like Apple's mail proxy), from the message's first-time facts; unsubscribed counts only the unsubscribes recorded since those facts began. Conversions are not recorded yet, so neither is their engagement value.

- REST: `GET /api/messages`
- MCP tool: `messages_list`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `customerId` (string, optional): Only this customer's messages, by external ID.
- `workflowId` (string, optional): Only this workflow's messages; messages of no known workflow match none.
- `version` (integer, optional): Only this version's messages; needs workflowId.
- `stepId` (string, optional): Only this step's messages, of every version that has the step unless version is given; needs workflowId.
- `state` ("queued" | "waiting" | "sending" | "accepted" | "unknown" | "failed" | "skipped", optional): Only messages in this send state.
- `reason` ("unavailable" | "rejected" | "unconfirmed" | "retries_exhausted" | "outcome_unknown" | "plan_limit" | "paused" | "customer_missing" | "no_address" | "unsubscribed" | "suppressed" | "workflow_stopped" | "sender_not_verified" | "content_too_large", optional): Only messages whose state has this reason, as messages show it.
- `engagement` ("sent" | "sent_delivered" | "sent_bounced" | "sent_complained" | "sent_human_opened" | "sent_human_clicked" | "bounced" | "complained" | "unsubscribed" | "clicked" | "human_clicked" | "opened" | "human_opened", optional): Only messages with a send fact (sent), both send and delivery facts (sent_delivered), a matching sent rate numerator (sent_bounced, sent_complained, sent_human_opened, sent_human_clicked), or that bounced permanently, drew a complaint, unsubscribed their customer by their own link, had any recorded click (clicked), had a recorded click not taken for a machine's (human_clicked, an estimate while the scanner list holds no user agents), had any recorded open (opened), or had a recorded open not taken for a machine's (human_opened, an estimate that undercounts Apple Mail readers).
- `from` (integer, optional): The period's start, included: milliseconds since the Unix epoch, as Date.now() returns (not seconds).
- `to` (integer, optional): The period's end, excluded: milliseconds since the Unix epoch, as Date.now() returns (not seconds).
- `limit` (integer, optional, default 50)
- `cursor` (string, optional): The `nextCursor` of the previous page, unchanged; omit it for the first page.

Output:

- `messages` (array, required)
- `nextCursor` (string | null, required): Pass it as `cursor` to read the next page; null on the last page.

## messages.get

Get a message with its customer, workflow, version, and step, its send state, delivery result, first-time facts, its run's step log, and its recorded clicks and opens, oldest first: when, the kind, which link for a click (by its index in the HTML part; an open has none), and its class, direct, proxied, or machine, with the reason (Apple's mail proxy for an open, a scanner, a prefetch soon after it was accepted, a burst of clicks on several links, a bounced message). Opens are estimates: an open in Apple Mail with its privacy protections on is taken for Apple's proxy.

- REST: `GET /api/messages/{id}`
- MCP tool: `messages_get`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `id` (string, required)

Output:

- `id` (string, required)
- `runId` (string, required)
- `customerId` (string, required): The customer's external ID.
- `workflowId` (string | null, required): Null for a message of no known workflow, whose run was gone when workflows were first recorded.
- `version` (integer | null, required): The workflow version the message's run pinned; null with no known workflow.
- `stepId` (string, required)
- `state` ("queued" | "waiting" | "sending" | "accepted" | "unknown" | "failed" | "skipped", required)
- `reason` ("unavailable" | "rejected" | "unconfirmed" | "retries_exhausted" | "outcome_unknown" | "plan_limit" | "paused" | "customer_missing" | "no_address" | "unsubscribed" | "suppressed" | "workflow_stopped" | "sender_not_verified" | "content_too_large" | null, required): Why the message is in its state; null for a state that needs no reason. queued or failed: unavailable (sending could not take it for now; queued is tried again automatically, at nextAttemptAt and until retryUntil, failed was refused for a day), rejected (failed: refused, not sent), retries_exhausted (failed: retried until no tries were left, not sent). unknown: unconfirmed (the attempt got no clear answer, so it may have been sent; it is never sent again). failed: outcome_unknown (it stayed unknown; it may have been sent, and is never sent again). waiting or skipped: plan_limit, paused. skipped: customer_missing, no_address, unsubscribed, suppressed, workflow_stopped, sender_not_verified, content_too_large. Treat another value as a reason this list does not describe yet.
- `attemptId` (string | null, required)
- `attemptCount` (integer, required)
- `nextAttemptAt` (integer | null, required): A queued message that sending could not take: the earliest time it is tried again, automatically. It is past while that attempt is due, and stays past while nothing can send it, such as in a closed workspace. Null for any other message.
- `retryUntil` (integer | null, required): A queued message that sending could not take: about when its last attempt starts if every attempt is refused the same way, each one starting when the wait after the one before ends (30 seconds, doubled each attempt, at most 1 hour). A refusal of that attempt fails it. Attempts start when they are picked up, so the end comes no earlier than about one wait before this time, and later when attempts are picked up late or sending is paused. For most refusals the last attempt is the first to start 24 hours or more after its first attempt, and its refusal fails it as unavailable; for a refusal that counts toward its limit of 8 attempts it is the last attempt that counts, and its refusal fails it as retries_exhausted. Null for any other message.
- `deliveryStatus` ("delayed" | "soft_bounced" | "delivered" | "content_rejected" | "bounced" | "complained" | null, required)
- `facts` (object, required): When each first happened to the message, by the time we applied it, and for the click and open facts by the time the tracker answered the request; null until it does. Each is written once and never moved, so a click or open the queue delivers late does not move the first one earlier.
- `createdAt` (integer, required): Milliseconds since the Unix epoch.
- `updatedAt` (integer, required): Milliseconds since the Unix epoch.
- `runLog` (array, required)
- `engagements` (array, required)

## runs.list

List one workflow's or one customer's runs, the newest started first, a page at a time; give workflowId, customerId, or both. Use it to see who is in a workflow now and where (workflowId with status waiting), or which workflows a customer is in or has been through (customerId). Pass a page's `nextCursor` as `cursor` to read the next one; runs started meanwhile do not shift the pages. A run is one customer's pass through the workflow version it pinned. Each run identifies its triggering event by eventId and has its status, waiting or completed, exited, or failed, with the reason it exited or failed, currentStepId (the step it waits at, or the step it ended at), waitingUntil (when a waiting run is next due), quarantinedAt (when a waiting run stopped advancing after repeated failures; it stays waiting), startedAt, and updatedAt. The list reads one customer's runs when customerId is given, else one workflow's waiting runs when status is waiting, else all of the workflow's runs, and checks every other filter on the runs it reads, at most 1000 a page: such a page can hold fewer runs than limit, or none, and still have a nextCursor, so keep reading while a page has one. A filter that matches few of many runs, such as a finished status on a busy workflow, can take many calls: for how many runs are at each step or ended each way, call metrics.workflow instead. With status, a run whose status changes after a page passed it is not listed again. A run names its customer by external ID and its step by ID: call customers.get for the customer, and workflows.getVersion with the run's version for the step.

- REST: `GET /api/runs`
- MCP tool: `runs_list`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `workflowId` (string, optional): Only this workflow's runs, by the ID it was saved with. Give workflowId, customerId, or both.
- `customerId` (string, optional): Only this customer's runs, by the external ID your app gave the customer. Give workflowId, customerId, or both.
- `status` ("waiting" | "completed" | "exited" | "failed", optional): Only runs with this status: waiting (in the workflow now, at a delay; quarantined runs included), completed (went through every step), exited (left early: a condition did not hold, an exit step, or the workflow stopped), or failed.
- `limit` (integer, optional, default 50)
- `cursor` (string, optional): The `nextCursor` of the previous page, unchanged; omit it for the first page.

Output:

- `runs` (array, required)
- `nextCursor` (string | null, required): Pass it as `cursor` to read the next page; null on the last page.

Example:

- REST: `GET /api/runs?workflowId=welcome&status=waiting`
- MCP: `runs_list` with `{"workflowId":"welcome","status":"waiting"}`

## metrics.get

Sending figures for the project. Without a period: billableEmails, the ledger's billable emails, and the delivered, bounced, and complained totals, which count every retained message with that first-time fact (the first such provider event we applied), not its latest delivery status. With from and to (milliseconds since the Unix epoch; from included, to excluded), report counts the messages whose cohort time, their first send attempt or their creation when never attempted, is in the period (a message not attempted yet moves to the period of its first attempt): sent (messages with the provider's Send event, billed or not; not a billing figure), the delivered, bounced, and complained totals, delivery, bounce, and complaint rates over sent, each with its count, denominator, and the denominator's name, each sent message's one delivery outcome (problem, delivered_ok, pending, adding up to sent), and skipped and failed messages by reason, and clicks: clickTracked, the sent messages with a link rewritten to the tracker, clicks and humanClicks, those of them with a recorded click and with one not taken for a machine's, and the human click rate over clickTracked; and opens: openTracked, the sent messages that went out with the open pixel, opens and humanOpens, those of them with a recorded open and with one not taken for a machine's, the human open rate over openTracked, and machineOpenShare, the opened messages that only a machine opened, over opens. The caveat opens_unreliable is always present: opens are estimates, and Apple Mail readers with its privacy protections on count as machines, so humanOpens undercounts them. interval counts by day or by Monday-to-Sunday week in timezone, at most 92 of them; an interval the period cuts short is partial. groupBy splits the figures by workflow, version, or step, one group for each with messages, and workflowId, version, and stepId filter them (version and stepId with workflowId). interval, groupBy, and the filters need a period; timezone does not, and every answer repeats it. A report over a past period can change after a customer is deleted.

- REST: `GET /api/metrics`
- MCP tool: `metrics_get`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `from` (integer, optional): The period's start, included: milliseconds since the Unix epoch, as Date.now() returns (not seconds).
- `to` (integer, optional): The period's end, excluded: milliseconds since the Unix epoch, as Date.now() returns (not seconds).
- `timezone` (string, optional, default "UTC"): An IANA time zone name, such as Europe/Berlin; days and weeks are counted in it.
- `interval` ("none" | "day" | "week", optional, default "none"): Count by `day`, by `week` (Monday to Sunday), both in `timezone`, or `none` for the whole period.
- `groupBy` ("workflow" | "version" | "step", optional): Split the figures by workflow, by workflow version, or by workflow step.
- `workflowId` (string, optional): Only this workflow's messages; messages of no known workflow match none.
- `version` (integer, optional): Only this version's messages; needs workflowId.
- `stepId` (string, optional): Only this step's messages, of every version that has the step unless version is given; needs workflowId.

Output:

- `billableEmails` (integer, required): The ledger's billable emails: Send events, minus reversals.
- `delivered` (integer, required): Every retained message with a delivery, sent or not.
- `bounced` (integer, required): Every retained message with a permanent bounce, sent or not.
- `complained` (integer, required): Every retained message with a complaint, sent or not.
- `timezone` (string, required): The time zone the report's days and weeks are counted in.
- `report` (object | null, required): The period's figures; null without from and to.

## metrics.workflow

One workflow's funnel by version, over the runs started in the period (from included, to excluded; milliseconds since the Unix epoch; at most 92 days). For each version with such a run: firstRunAt, when its earliest retained run started (read it as when the version went live; a rollback does not move it); runs.started and how many of those runs are active, waiting, completed, exited, or failed now, with exits and failures by reason; and every step in order with reached, the runs that reached it, so every step of a version has the same denominator, runs.started, with waiting, those waiting there now, and exitedBy and failedBy, those that exited or failed there, by reason. A send step also has the figures of those runs' messages there, however late they were sent: sent, the delivered, bounced, and complained totals, delivery, bounce, and complaint rates over sent, each sent message's one delivery outcome, skipped and failed messages by reason, and the clicks and opens, as metrics.get counts them. It counts runs by when they started, not messages by when they were sent, so its figures differ from metrics.get's for the same period. There are no intervals and no time zone. The caveat versions_not_concurrent is always present: versions run at different times. So is opens_unreliable: opens are estimates, and humanOpens undercounts Apple Mail readers. Re-entry skips, conversions, variants, and per-link clicks are not counted yet. A report over a past period can change after a customer is deleted.

- REST: `GET /api/workflows/{id}/metrics`
- MCP tool: `metrics_workflow`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `id` (string, required)
- `from` (integer, required): The period's start, included: runs started at or after it, in milliseconds since the Unix epoch, as Date.now() returns (not seconds).
- `to` (integer, required): The period's end, excluded: runs started before it, in milliseconds since the Unix epoch, as Date.now() returns (not seconds).

Output:

- `workflowId` (string, required)
- `from` (integer, required): Milliseconds since the Unix epoch.
- `to` (integer, required): Milliseconds since the Unix epoch.
- `cohort` (string, required): The period selects the runs that started in it, and those runs' messages.
- `versions` (array, required): Each version with a run started in the period, the earliest version first.
- `caveats` (array, required): What to keep in mind reading the report: versions_not_concurrent, because versions run at different times and a difference between them is not evidence that the change caused it; and opens_unreliable, always, because open figures are estimates: an open in Apple Mail with Protect Mail Activity or Hide IP Address on cannot be told apart from Apple's mail proxy, which fetches images whether or not the message is read, so it counts as a machine's and humanOpens undercounts Apple Mail readers; and a mail app that blocks images reports no open at all.

## changes.list

List the changes made to the project, the newest first, a page at a time: each workflow version saved, each approval requested or declined, each version made live (activated, or published on an active workflow), each pause or resume of a workflow's sending or of all the project's sending (with no workflow), each change of the project's tracking or a workflow's, and each webhook endpoint created, changed (by the names of the settings changed), deleted, or given a new secret, by its ID, with who made it (an API key, a signed-in user, an MCP connection and its user, or an approver) by ID. To an admin's session, or an MCP connection with the admin scope whose user is an admin, it lists the workspace changes too: each of the project's API keys created or revoked, and each member of its workspace added, given another role, or removed through the members actions, each invitation issued (or issued again) or revoked, and each time send approval was turned on or off, by the admin who did it; and each invitation accepted, by the user who accepted it (listed as invitation_accepted, not member_added). `workspaceChanges` says whether they were included or are shown only to admins. A call that changed nothing is not listed, nor a change made before the record began. Pass a page's `nextCursor` as `cursor` to read the next one. A page can hold fewer changes than `limit`, or none, and still have a next one. A change can be listed after newer ones were read, below them by its time: to poll for what is new, read from the first page on until you pass the newest change you saw by a minute, and drop the IDs you have seen. More kinds of change, and of `by`, will be added: treat a `kind` you do not know as a change you cannot show.

- REST: `GET /api/changes`
- MCP tool: `changes_list`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `limit` (integer, optional, default 50)
- `cursor` (string, optional): The `nextCursor` of the previous page, unchanged; omit it for the first page.

Output:

- `changes` (array, required)
- `nextCursor` (string | null, required): Pass it as `cursor` to read the next page; null on the last page.
- `workspaceChanges` ("included" | "admin_only", required): included: the page lists the workspace's key, member, invitation, and send approval changes; admin_only: it lists none of them, since only an admin reads them, so none listed does not mean none made.

## workspaces.create

Create a workspace, with the caller as its admin, and its project, in one write. A user may create a limited number of workspaces. Without organizationId, the workspace gets a new organization, its billing account, with the caller as its only admin. With organizationId (from organizations.list), the workspace is created in that organization, whose workspaces share its billing and allowance; only an admin of that organization may, and an organization the caller is not an admin of answers not_found, as an unknown one does. The organization's other admins do not become members of the new workspace. While sign-in is limited to a list of addresses, a user whose address it does not name (let in by an invitation) answers forbidden. The answer's projectId is what a session names in the Customer-Lite-Project header to call the project actions. Its tracking shows that the new project tracks opens and clicks, which is the default; tell the user, who may turn it off with projects.setTracking. Clients that may retry should send an idempotency key; a replay with the same name returns the workspace and project the first call created. A replay that omits organizationId answers the first call's workspace wherever it is. A replay with another name, naming an organization other than the one the first call's workspace is in, by a creator who is no longer a member of that workspace, or of a workspace created before workspaces got their project (an admin creates it with projects.create) answers conflict. An internal error may leave the workspace created; retry with the same idempotency key to finish it (without a key, a retry creates another workspace, and the operator's resync finishes the first). Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/workspaces`
- MCP tool: `workspaces_create`
- Caller: a signed-in user (session cookie) only
- Hints: none
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `workspace_limit_reached` (422), `unsupported_media_type` (415)

Input:

- `name` (string, required)
- `idempotencyKey` (string, optional)
- `organizationId` (string, optional): An organization the caller is an admin of, to create the workspace in; without it, the workspace gets a new organization.

Output:

- `id` (string, required)
- `name` (string, required)
- `createdAt` (integer, required): Milliseconds since the Unix epoch.
- `sendApprovalRequired` (boolean, required): Whether a workflow version that sends email goes live only after a person approves it through a mailed link; off by default.
- `role` ("member" | "admin", required): The caller's role in the workspace.
- `projectId` (string, required): The workspace's project, which a session names in the Customer-Lite-Project header.
- `tracking` (object, required): The project's open and click tracking, both on until an admin changes them with projects.setTracking. A workflow's tracking (workflows.setTracking), a send step's tracking, or a customer's trackingOptOut attribute can turn it off for a message; text-only mail is never tracked. You are the controller of your recipients' data: where the law asks for their consent to tracking, obtaining it is yours.
- `organizationId` (string | null, required): The organization the workspace belongs to: the one the call named, or the new one it created. Null only on a replay for a workspace an older version created before it was linked to an organization.

## workspaces.list

List the workspaces the caller is a member of, with the caller's role in each. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `GET /api/workspaces`
- MCP tool: `workspaces_list`
- Caller: a signed-in user (session cookie) only
- Hints: read-only, idempotent
- Errors: `unauthorized` (401), `forbidden` (403)

Input:

- none

Output:

- `workspaces` (array, required)

## workspaces.get

Get the workspace the Customer-Lite-Workspace header selects; the caller must be a member of it. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `GET /api/workspace`
- MCP tool: `workspaces_get`
- Caller: a signed-in user (session cookie) in the workspace the `Customer-Lite-Workspace` header names, with the `member` role or above only
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404)

Input:

- none

Output:

- `id` (string, required)
- `name` (string, required)
- `createdAt` (integer, required): Milliseconds since the Unix epoch.
- `sendApprovalRequired` (boolean, required): Whether a workflow version that sends email goes live only after a person approves it through a mailed link; off by default.

## workspaces.setSendApproval

Turn send approval on or off for the workspace the Customer-Lite-Workspace header selects. While it is on, a new or changed workflow version that sends email goes live only after a person approves it through a mailed link; while it is off, the default, it goes live when workflows.activate is confirmed. Versions already live stay live either way, and an approval already pending can still be decided. Only a signed-in admin can change it: an API key or an MCP connection answers forbidden in both directions. Setting the current value changes nothing. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `PUT /api/workspace/send-approval`
- MCP tool: `workspaces_setSendApproval`
- Caller: a signed-in user (session cookie) in the workspace the `Customer-Lite-Workspace` header names, with the `admin` role or above only
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `unsupported_media_type` (415)

Input:

- `required` (boolean, required): Whether sending versions need a person's approval.

Output:

- `id` (string, required)
- `name` (string, required)
- `createdAt` (integer, required): Milliseconds since the Unix epoch.
- `sendApprovalRequired` (boolean, required): Whether a workflow version that sends email goes live only after a person approves it through a mailed link; off by default.

## credits.checkout

Start buying credit packs for the organization the Customer-Lite-Organization header selects: answers the URL of the payment processor's hosted checkout, where a person pays. A credit lets any workspace of the organization send one email beyond its plan's allowance until it expires. Nothing is charged until the person pays there, and a checkout left unpaid expires; each call starts a new one. The credits are granted to the organization once the processor reports the payment. Only a signed-in admin of the organization reaches it; an admin of one of its workspaces does not. An installation that sells no credits answers payments_unavailable. Credits only top up a plan: where the installation requires a paid subscription, as the managed service does, it answers subscription_required while the organization has none in a paid period. An organization with no open workspace is refused with conflict. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/organization/credits/checkout`
- MCP tool: `credits_checkout`
- Caller: a signed-in user (session cookie), an admin of the organization the `Customer-Lite-Organization` header names only
- Hints: none
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `payments_unavailable` (503), `subscription_required` (402), `payment_processor_failed` (502), `unsupported_media_type` (415)

Input:

- `packs` (integer, optional, default 1): How many packs to buy, from 1 to 10; 1 when omitted.

Output:

- `url` (string, required): The hosted checkout, to open in a browser.
- `packs` (integer, required): How many packs the checkout sells.
- `credits` (integer, required): The credits granted once it is paid.

Example:

- REST: `POST /api/organization/credits/checkout` with `{"packs":1}`
- MCP: `credits_checkout` with `{"packs":1}`

## organizations.list

List the organizations the caller is an admin of, oldest first, each with its name and its workspaces. A new organization is named after its first workspace until an admin renames it (organizations.rename). An organization is the billing account of its workspaces and is billed also once it has none. Its billing actions name it in the Customer-Lite-Organization header. Being a member or an admin of a workspace does not make one an admin of its organization. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `GET /api/organizations`
- MCP tool: `organizations_list`
- Caller: a signed-in user (session cookie) only
- Hints: read-only, idempotent
- Errors: `unauthorized` (401), `forbidden` (403)

Input:

- none

Output:

- `organizations` (array, required)

## organizations.rename

Rename the organization the Customer-Lite-Organization header names, as one of its admins: the name its admins see beside its workspaces, in the dashboard and in organizations.list. It changes no workspace's name. Renaming it to its current name changes nothing and answers it. An organization the caller is not an admin of answers not_found, as an unknown one does; being an admin of one of its workspaces does not make one an admin of it. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `PUT /api/organization/name`
- MCP tool: `organizations_rename`
- Caller: a signed-in user (session cookie), an admin of the organization the `Customer-Lite-Organization` header names only
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `unsupported_media_type` (415)

Input:

- `name` (string, required)

Output:

- `id` (string, required)
- `name` (string, required)

Example:

- REST: `PUT /api/organization/name` with `{"name":"Acme"}`
- MCP: `organizations_rename` with `{"name":"Acme"}`

## billing.get

Read the billing of the organization the Customer-Lite-Organization header selects: its standing, the one field a client gates on (`none` until it subscribes, `checkout_pending` while a Checkout started and not yet expired awaits payment, `subscribed` once a subscription is in force, whatever its payment status), its subscription's plan, status, renewal, a scheduled plan change, a renewal whose payment is failing, whether an invoice awaits payment, its unpaid invoices, a pending Checkout, how many workspaces it has (it is billed also with none), and its balance: the emails left of the allowance period and of its credits, with no balance while the send budget cannot be read, and the credit pack credits.checkout would sell it now, none where it would refuse. An installation that sells no subscription answers payments_unavailable. Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `GET /api/organization/billing`
- MCP tool: `billing_get`
- Caller: a signed-in user (session cookie), an admin of the organization the `Customer-Lite-Organization` header names only
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `payments_unavailable` (503)

Input:

- none

Output:

- `organizationId` (string, required)
- `standing` ("none" | "checkout_pending" | "subscribed", required): Whether the organization has a subscription in force (`subscribed`), else a pending Checkout (`checkout_pending`), else neither (`none`), also after one ended.
- `workspaces` (integer, required): How many workspaces the organization has.
- `pendingCheckout` (object | null, required): The subscription Checkout started and not yet expired; null when none is. A Checkout of the same price answers this one again; one of another plan expires it first.
- `subscription` (object | null, required): The subscription in force, else the one that ended last; null when it never had one.
- `balance` (object | null, required): What the organization's send budget has left; null when it cannot be read.
- `creditPack` (object | null, required): The credit pack credits.checkout sells, whose price its checkout shows; null where credits.checkout would refuse this organization now: the installation sells none, the organization has no paid subscription in force where one is required, or it has no open workspace.

## billing.history

List the billing history of the organization the Customer-Lite-Organization header selects, newest first, at most 100 entries: each billing action an admin took (a Checkout started, an upgrade confirmed, a plan change scheduled or cancelled, the customer portal opened), when, and the admin who took it (their user ID and address), none once that user is deleted. Invoices and receipts are in the customer portal (billing.portal). An installation that sells no subscription answers payments_unavailable. Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `GET /api/organization/billing/history`
- MCP tool: `billing_history`
- Caller: a signed-in user (session cookie), an admin of the organization the `Customer-Lite-Organization` header names only
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `payments_unavailable` (503)

Input:

- none

Output:

- `entries` (array, required)

## billing.plans

List the subscription plans on offer to the organization the Customer-Lite-Organization header selects, all billed monthly, by emails per month, with their prices. A Checkout, an upgrade, or a scheduled change names one of them by its emails per month; the server takes its price from this list. Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `GET /api/organization/billing/plans`
- MCP tool: `billing_plans`
- Caller: a signed-in user (session cookie), an admin of the organization the `Customer-Lite-Organization` header names only
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `payments_unavailable` (503), `payment_processor_failed` (502)

Input:

- none

Output:

- `plans` (array, required)

## billing.checkout

Start the subscription of the organization the Customer-Lite-Organization header selects to a plan of billing.plans: answers the URL of the payment processor's hosted Checkout, where an admin pays the first period before it starts. An organization has one pending Checkout at a time: calling again for the same plan answers the same Checkout, and another plan first expires the pending one and then starts its own. That is refused with conflict when the pending Checkout was paid before it could be expired, or while its creation has no answer yet, and with payment_processor_failed when its expiry is not confirmed; nothing new starts then, and the pending one stays. One that has a subscription in force is refused with conflict; it upgrades or schedules a change instead. Returning from the Checkout changes nothing by itself: the subscription starts once the processor reports the payment. Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/organization/billing/checkout`
- MCP tool: `billing_checkout`
- Caller: a signed-in user (session cookie), an admin of the organization the `Customer-Lite-Organization` header names only
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `payments_unavailable` (503), `conflict` (409), `payment_processor_failed` (502), `unsupported_media_type` (415)

Input:

- `emailsPerMonth` (integer, required): The plan's emails per month, as billing.plans lists it.

Output:

- `url` (string, required): The hosted Checkout, to open in a browser.
- `expiresAt` (integer, required): When the Checkout expires unpaid.

Example:

- REST: `POST /api/organization/billing/checkout` with `{"emailsPerMonth":20000}`
- MCP: `billing_checkout` with `{"emailsPerMonth":20000}`

## billing.previewUpgrade

Preview moving the subscription of the organization the Customer-Lite-Organization header selects at once to a plan of billing.plans with more emails: answers the prorated amount charged now, the emails it adds to the current allowance period (the difference, times the share of the period left), and a quote to confirm with billing.confirmUpgrade before it expires. Nothing changes until then. Refused with conflict while a plan change is scheduled, while an invoice awaits payment, and while the current period has no paid invoice recorded. Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/organization/billing/upgrade/preview`
- MCP tool: `billing_previewUpgrade`
- Caller: a signed-in user (session cookie), an admin of the organization the `Customer-Lite-Organization` header names only
- Hints: none
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `payments_unavailable` (503), `conflict` (409), `payment_processor_failed` (502), `unsupported_media_type` (415)

Input:

- `emailsPerMonth` (integer, required): The plan's emails per month, as billing.plans lists it.

Output:

- `quoteId` (string, required): What billing.confirmUpgrade confirms.
- `plan` (object, required)
- `amountDueCents` (integer, required): Charged at once when it is confirmed.
- `currency` (string, required)
- `emailsAdded` (integer, required): Emails added to the current allowance period once the charge is paid.
- `effectiveAt` (integer, required): The instant the upgrade is prorated from.
- `expiresAt` (integer, required): When the quote can no longer be confirmed.

Example:

- REST: `POST /api/organization/billing/upgrade/preview` with `{"emailsPerMonth":50000}`
- MCP: `billing_previewUpgrade` with `{"emailsPerMonth":50000}`

## billing.confirmUpgrade

Confirm the upgrade quote of billing.previewUpgrade for the organization the Customer-Lite-Organization header selects, as the admin who asked for it: the subscription moves to the quoted plan at once, prorated from the quoted instant, and the amount is charged now. While that payment is pending the old plan stays in force; the allowance rises only once the processor reports it paid, and `paymentUrl` is where an admin completes a payment that needs them. Refused with conflict once the quote expired or was used, once its allowance period ended, while a plan change is scheduled, while an invoice awaits payment, and when the processor refuses it. After an unknown outcome, calling again with the same quote within 23 hours never upgrades twice: when the processor shows the first try, it answers what that did and its invoice is recorded; else the call is checked as a first one. Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/organization/billing/upgrade/confirm`
- MCP tool: `billing_confirmUpgrade`
- Caller: a signed-in user (session cookie), an admin of the organization the `Customer-Lite-Organization` header names only
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `payments_unavailable` (503), `conflict` (409), `payment_processor_failed` (502), `unsupported_media_type` (415)

Input:

- `quoteId` (string, required): The quote billing.previewUpgrade answered.

Output:

- `status` (string, required)
- `paymentStatus` ("paid" | "pending", required)
- `paymentUrl` (string | null, required)

Example:

- REST: `POST /api/organization/billing/upgrade/confirm` with `{"quoteId":"quo_..."}`
- MCP: `billing_confirmUpgrade` with `{"quoteId":"quo_..."}`

## billing.schedulePlanChange

Schedule a plan change of the subscription of the organization the Customer-Lite-Organization header selects for the end of its current period: a plan of billing.plans with fewer emails. The current plan stays in force until then, and billing.cancelPlanChange cancels it. A plan with more emails is an upgrade (billing.previewUpgrade). Scheduling the plan already scheduled answers it again, and another plan replaces it. Refused with conflict for a subscription cancelled to end at renewal. Cancelling the subscription in the customer portal drops the change, and undoing that does not restore it: schedule it again. Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/organization/billing/plan-change`
- MCP tool: `billing_schedulePlanChange`
- Caller: a signed-in user (session cookie), an admin of the organization the `Customer-Lite-Organization` header names only
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `payments_unavailable` (503), `conflict` (409), `payment_processor_failed` (502), `unsupported_media_type` (415)

Input:

- `emailsPerMonth` (integer, required): The plan's emails per month, as billing.plans lists it.

Output:

- `scheduledChange` (object, required)

Example:

- REST: `POST /api/organization/billing/plan-change` with `{"emailsPerMonth":10000}`
- MCP: `billing_schedulePlanChange` with `{"emailsPerMonth":10000}`

## billing.cancelPlanChange

Cancel the plan change scheduled for the subscription of the organization the Customer-Lite-Organization header selects, so it renews on its current plan. With none scheduled it changes nothing and answers `cancelled: false`. Cancelling the subscription itself is done in the customer portal (billing.portal). Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/organization/billing/plan-change/cancel`
- MCP tool: `billing_cancelPlanChange`
- Caller: a signed-in user (session cookie), an admin of the organization the `Customer-Lite-Organization` header names only
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `payments_unavailable` (503), `conflict` (409), `payment_processor_failed` (502), `unsupported_media_type` (415)

Input:

- none

Output:

- `cancelled` (boolean, required): Whether a scheduled change was cancelled.

Example:

- REST: `POST /api/organization/billing/plan-change/cancel`
- MCP: `billing_cancelPlanChange` with `{}`

## billing.portal

Open the payment processor's customer portal for the subscription of the organization the Customer-Lite-Organization header selects: answers its URL, where an admin changes the payment method, reads invoices, and cancels the subscription at the end of its period, which drops a scheduled plan change (undoing it does not restore the change). While a renewal's payment is failing, adding a card there can pay its open invoice right away, though the portal mentions only future payments. Plan changes are not made there: they are billing.previewUpgrade and billing.schedulePlanChange. Refused with conflict once the subscription ended. Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/organization/billing/portal`
- MCP tool: `billing_portal`
- Caller: a signed-in user (session cookie), an admin of the organization the `Customer-Lite-Organization` header names only
- Hints: none
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `payments_unavailable` (503), `conflict` (409), `payment_processor_failed` (502), `unsupported_media_type` (415)

Input:

- none

Output:

- `url` (string, required): The customer portal, to open in a browser.

Example:

- REST: `POST /api/organization/billing/portal`
- MCP: `billing_portal` with `{}`

## members.list

List the members of the workspace the Customer-Lite-Workspace header selects, oldest first, with their addresses and roles. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `GET /api/workspace/members`
- MCP tool: `members_list`
- Caller: a signed-in user (session cookie) in the workspace the `Customer-Lite-Workspace` header names, with the `member` role or above only
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404)

Input:

- none

Output:

- `members` (array, required)

## members.add

Add a user to the workspace the Customer-Lite-Workspace header selects, by the address they sign in with, with a role. The user must have signed in before; no invitation is sent, and a pending invitation to the address is revoked. While anyone may sign in to the installation, it answers forbidden; invite people with invitations.create instead. While sign-in is limited to a list of addresses, an admin whose address it does not name answers forbidden, and an address it does not name answers not_found. Adding a member again with the same role returns them, so a retry succeeds; with another role it answers conflict. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/workspace/members`
- MCP tool: `members_add`
- Caller: a signed-in user (session cookie) in the workspace the `Customer-Lite-Workspace` header names, with the `admin` role or above only
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `unsupported_media_type` (415)

Input:

- `email` (string, required)
- `role` ("member" | "admin", required)

Output:

- `userId` (string, required)
- `email` (string, required): The address the member signs in with.
- `role` ("member" | "admin", required)
- `createdAt` (integer, required): When the user became a member.

## members.setRole

Set the role of a member of the workspace the Customer-Lite-Workspace header selects. Demoting the workspace's last admin answers conflict: a workspace always keeps an admin. On a self-hosted installation, demoting an installation admin (a user whose address ADMIN_EMAILS lists) answers conflict too. While sign-in is limited to a list of addresses, an admin whose address it does not name answers forbidden, except on themselves. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `PUT /api/workspace/members/{userId}/role`
- MCP tool: `members_setRole`
- Caller: a signed-in user (session cookie) in the workspace the `Customer-Lite-Workspace` header names, with the `admin` role or above only
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `unsupported_media_type` (415)

Input:

- `userId` (string, required)
- `role` ("member" | "admin", required)

Output:

- `userId` (string, required)
- `email` (string, required): The address the member signs in with.
- `role` ("member" | "admin", required)
- `createdAt` (integer, required): When the user became a member.

## members.remove

Remove a member from the workspace the Customer-Lite-Workspace header selects; an admin may remove themselves. Removing the workspace's last admin answers conflict: a workspace always keeps an admin. Removing someone who is not a member answers not_found, so a retry after success does too. A pending invitation to the removed address is revoked, and the one they accepted no longer works. On a self-hosted installation, removing an installation admin (a user whose address ADMIN_EMAILS lists) answers conflict too. While sign-in is limited to a list of addresses, an admin whose address it does not name answers forbidden, except on themselves. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/workspace/members/{userId}/remove`
- MCP tool: `members_remove`
- Caller: a signed-in user (session cookie) in the workspace the `Customer-Lite-Workspace` header names, with the `admin` role or above only
- Hints: destructive
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `unsupported_media_type` (415)

Input:

- `userId` (string, required)

Output:

- `userId` (string, required)
- `removed` (boolean, required)

## invitations.create

Invite an address to the workspace the Customer-Lite-Workspace header selects, with a role. The invitee gets a mail with a link that works once, for 7 days, and only for a person who signs in with that address. Inviting an address that has a pending invitation issues it again, with this role and a new link; the old link stops working. An address that is already a member answers conflict. A workspace, and one person across workspaces, may each issue at most 20 invitations in 24 hours, and a workspace may invite one address at most 3 times in 24 hours (rate_limited). If the mail does not reach the mail service, it answers invitation_delivery_failed and the invitation stays listed, to invite again. On a self-hosted installation without system mail, nothing is mailed: delivery is link and the answer holds the link, for the admin to pass on. While sign-in is limited to a list of addresses, an admin whose address it does not name answers forbidden. Only a signed-in admin can invite: an API key or an MCP connection answers forbidden. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/workspace/invitations`
- MCP tool: `invitations_create`
- Caller: a signed-in user (session cookie) in the workspace the `Customer-Lite-Workspace` header names, with the `admin` role or above only
- Hints: none
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `rate_limited` (429), `invitation_delivery_failed` (502), `unsupported_media_type` (415)

Input:

- `email` (string, required): The address to invite.
- `role` ("member" | "admin", required): The role the invitee gets on accepting.

Output:

- `invitation` (object, required)
- `delivery` ("email" | "link", required): email: the invitee was mailed the link. link: nothing was mailed (no system mail on this installation); pass the link on.
- `link` (string | null, required): With delivery link only, the invitation's link, which works once and only for the invited address; null when mailed.

## invitations.list

List the pending invitations of the workspace the Customer-Lite-Workspace header selects, oldest issued first: those neither accepted nor revoked, expired ones included (invite the address again to send a new link). Admins only. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `GET /api/workspace/invitations`
- MCP tool: `invitations_list`
- Caller: a signed-in user (session cookie) in the workspace the `Customer-Lite-Workspace` header names, with the `admin` role or above only
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404)

Input:

- none

Output:

- `invitations` (array, required)

## invitations.revoke

Revoke a pending invitation of the workspace the Customer-Lite-Workspace header selects: its link stops working at once. An invitation that is not pending (accepted, revoked, or unknown) answers not_found, so a retry after success does too. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/workspace/invitations/{invitationId}/revoke`
- MCP tool: `invitations_revoke`
- Caller: a signed-in user (session cookie) in the workspace the `Customer-Lite-Workspace` header names, with the `admin` role or above only
- Hints: destructive
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `unsupported_media_type` (415)

Input:

- `invitationId` (string, required)

Output:

- `invitationId` (string, required)
- `revoked` (boolean, required)

## invitations.accept

Accept an invitation to a workspace with the token from its link, as the signed-in user, whose address must be the invited one. It makes the caller a member with the invited role (a member keeps their role) and answers the workspace. Accepting again while a member answers the workspace again. An unknown or replaced link answers not_found, and so does the link of a member since removed; another address forbidden, before anything else is checked; a used, revoked, or expired invitation, or one whose inviter is no longer an admin (or, while sign-in is limited to a list of addresses, is off it), conflict. Only a signed-in user can accept. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/invitations/accept`
- MCP tool: `invitations_accept`
- Caller: a signed-in user (session cookie) only
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `unsupported_media_type` (415)

Input:

- `token` (string, required): The token from the invitation's link (cl_inv_…).

Output:

- `id` (string, required)
- `name` (string, required)
- `createdAt` (integer, required): Milliseconds since the Unix epoch.
- `sendApprovalRequired` (boolean, required): Whether a workflow version that sends email goes live only after a person approves it through a mailed link; off by default.
- `role` ("member" | "admin", required): The caller's role in the workspace.

## projects.create

Create the project of the workspace the Customer-Lite-Workspace header selects. workspaces.create already creates a workspace's project, so this is for a workspace created before that. A workspace has one project for now, so a second answers conflict. Clients that may retry should send an idempotency key; a replay returns the project the first call created. An internal error may leave the project created; retry (with the same key, or without one, which answers conflict) to finish it. The project's ID is what a session names in the Customer-Lite-Project header to call the project actions. Its tracking shows that the new project tracks opens and clicks, which is the default; tell the user, who may turn it off with projects.setTracking. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/workspace/projects`
- MCP tool: `projects_create`
- Caller: a signed-in user (session cookie) in the workspace the `Customer-Lite-Workspace` header names, with the `admin` role or above only
- Hints: none
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `unsupported_media_type` (415)

Input:

- `idempotencyKey` (string, optional)

Output:

- `id` (string, required): The project's ID, which a session names in the Customer-Lite-Project header.
- `createdAt` (integer, required): Milliseconds since the Unix epoch.
- `tracking` (object, required): The project's open and click tracking, both on until an admin changes them with projects.setTracking. A workflow's tracking (workflows.setTracking), a send step's tracking, or a customer's trackingOptOut attribute can turn it off for a message; text-only mail is never tracked. You are the controller of your recipients' data: where the law asks for their consent to tracking, obtaining it is yours.

## projects.list

List the projects of the workspace the Customer-Lite-Workspace header selects, oldest first. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `GET /api/workspace/projects`
- MCP tool: `projects_list`
- Caller: a signed-in user (session cookie) in the workspace the `Customer-Lite-Workspace` header names, with the `member` role or above only
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404)

Input:

- none

Output:

- `projects` (array, required)

## projects.getTracking

Get the open and click tracking of the project the Customer-Lite-Project header selects: both are on until an admin changes them with projects.setTracking. Opens and clicks are tracked and recorded where the installation has a tracking host.

- REST: `GET /api/project/tracking`
- MCP tool: `projects_getTracking`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `unauthorized` (401), `forbidden` (403), `not_found` (404), `validation_error` (400), `subscription_required` (402)

Input:

- none

Output:

- `projectId` (string, required)
- `tracking` (object, required): The project's open and click tracking, both on until an admin changes them with projects.setTracking. A workflow's tracking (workflows.setTracking), a send step's tracking, or a customer's trackingOptOut attribute can turn it off for a message; text-only mail is never tracked. You are the controller of your recipients' data: where the law asks for their consent to tracking, obtaining it is yours.

## projects.setTracking

Turn open and click tracking on or off for the project the Customer-Lite-Project header selects. Both are on until changed. Opens are recorded by an invisible image in HTML mail, clicks by links rewritten to redirect through the tracking host; text-only mail is never tracked. A workflow's tracking (workflows.setTracking), a send step's, and a customer's trackingOptOut attribute can only turn tracking off for a message, never on. The settings apply to messages sent from then on, including those already queued. Opens and clicks are tracked and recorded where the installation has a tracking host; opens are estimates (Apple Mail with its privacy protections on loads the image whether or not the email is read). You are the controller of your recipients' data: where the law asks for their consent to tracking (the EU's ePrivacy rules, for example), obtaining it is yours, and setting trackingOptOut to true for a customer is how you honour its absence.

- REST: `PUT /api/project/tracking`
- MCP tool: `projects_setTracking`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `admin` role or above
- Scope: `admin`
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `opens` (boolean, required): Record opens with an invisible image in HTML mail.
- `clicks` (boolean, required): Rewrite links in HTML mail to record clicks.

Output:

- `projectId` (string, required)
- `tracking` (object, required): The project's open and click tracking, both on until an admin changes them with projects.setTracking. A workflow's tracking (workflows.setTracking), a send step's tracking, or a customer's trackingOptOut attribute can turn it off for a message; text-only mail is never tracked. You are the controller of your recipients' data: where the law asks for their consent to tracking, obtaining it is yours.

## sending.get

Get the sending of the project the Customer-Lite-Project header selects: whether all its sending is paused (sending.pause), since when and by whom, and whether its workspace requires a person to approve a version that sends email before it goes live. A single workflow's pause is on the workflow (workflows.get). More fields will be added, such as why the operator or the provider holds the project's mail.

- REST: `GET /api/project/sending`
- MCP tool: `sending_get`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `unauthorized` (401), `forbidden` (403), `not_found` (404), `validation_error` (400), `subscription_required` (402)

Input:

- none

Output:

- `projectId` (string, required)
- `paused` (object | null, required): The pause of all the project's sending, set by sending.pause and cleared only by sending.resume; null while not paused. While paused, runs keep running and each message of every workflow waits as waiting:paused instead of being sent; a message still waiting 72 hours after it first waited is skipped as skipped:paused. A workflow paused by workflows.pause stays paused after sending.resume.
- `sendApprovalRequired` (boolean, required): Whether the workspace requires a person to approve, through a mailed link, a workflow version that sends email before it goes live; off by default.

## sending.pause

Pause all sending of the project the Customer-Lite-Project header selects at once, every workflow's, without losing anything: triggers still start runs and runs still advance through delays and conditions, but each message they reach waits as waiting:paused instead of being sent. Only sending.resume ends this pause, and a workflow paused with workflows.pause stays paused after it. A message still waiting 72 hours after it first waited is skipped as skipped:paused, and resuming and pausing again does not restart that time. Mail already handed to the provider is not called back. Pausing a paused project changes nothing. Any member may pause, so stop the mail first when something looks wrong, and resume once it is fixed. A call that fails may still have paused: call sending.get, or call it again.

- REST: `POST /api/project/sending/pause`
- MCP tool: `sending_pause`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `member` role or above
- Scope: `write`
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- none

Output:

- `projectId` (string, required)
- `paused` (object | null, required): The pause of all the project's sending, set by sending.pause and cleared only by sending.resume; null while not paused. While paused, runs keep running and each message of every workflow waits as waiting:paused instead of being sent; a message still waiting 72 hours after it first waited is skipped as skipped:paused. A workflow paused by workflows.pause stays paused after sending.resume.
- `sendApprovalRequired` (boolean, required): Whether the workspace requires a person to approve, through a mailed link, a workflow version that sends email before it goes live; off by default.

## sending.resume

Resume all sending of the project the Customer-Lite-Project header selects. When the pause holds messages (waiting:paused) that it would release, the call first returns a preview with their count in `held` and a confirmation token, and acts only when called again with it: show the count to the user and wait for their answer. If more mail was held meanwhile, the call answers confirmation_invalid with a fresh preview and token. The confirmed call releases them to be sent in batches, workflow by workflow and each one's oldest first; each is checked again before it is sent, so one whose customer unsubscribed, whose address is suppressed, or whose sender is no longer verified is skipped, and one already waiting 72 hours is skipped as skipped:paused. A pause before every batch is released stops the rest. The messages of a workflow paused with workflows.pause are neither counted nor released: they wait for that workflow's resume. With nothing to release it resumes at once. Resuming needs no send approval, since no live version changes. Resuming a project that is not paused changes nothing. Sends start only on a confirmed call: called without `confirmation`, it changes nothing and answers `confirmation_required` with a `preview` of what would be sent and a token. Show the preview to the user, and only if they agree call again with the same input and `confirmation` set to the token before it expires; the result is then in `result`. A call that would start no sends runs at once and answers `done`. A retry with a used token commits nothing again: it returns the first result, or what the first call left when that needs no replay.

- REST: `POST /api/project/sending/resume`
- MCP tool: `sending_resume`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `admin` role or above
- Scope: `admin`
- Hints: idempotent, destructive
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415), `confirmation_invalid` (409), `rate_limited` (429)

Input:

- `confirmation` (string, optional): The token from a `confirmation_required` answer to the same call, to commit what it previewed.

Output:

- `status` ("confirmation_required" | "done", required): confirmation_required: nothing changed; `preview` shows what would be sent and `confirmation` holds the token. done: the call ran, and `result` holds its result.
- `preview` (object, optional): With confirmation_required: who would be sent what. Show it to the user.
- `confirmation` (object, optional): With confirmation_required: the token that confirms this preview.
- `result` (object, optional): With done: the action's result.

## sendingDomains.add

Add a domain to send email from, to the workspace the Customer-Lite-Workspace header selects (an MCP connection: its own project's workspace), and get the DNS record that proves the workspace controls it. The domain may be written as example.com, an address (jane@example.com), or a URL (https://example.com/pricing); a subdomain such as mail.example.com is a domain of its own. The answer is the domain in pending_ownership with one TXT record in records: publish it at the DNS host. Once our check sees it (every 15 minutes, or at once with sendingDomains.verify), the domain is claimed for this workspace and set up, and sendingDomains.get then shows the DKIM, MAIL FROM, and DMARC records to publish; it is verified when the provider sees them, often within an hour, and expires if that has not happened 72 hours after it was claimed. On Cloudflare, set every record to DNS only (grey cloud), never Proxied (orange cloud); on any other DNS host that can proxy, turn proxying off. Adding a domain the workspace already has returns it unchanged; one that expired or failed starts over with new records. Whether another workspace holds the domain is never told here: that shows as failed with domain_in_use once the TXT record is seen. Refusals: sending_domain_refused (a public suffix such as co.uk, the bounce domain of one of the workspace's domains, or refused by screening), domain_limit_reached (the workspace has its most domains, or its most not yet verified), rate_limited (too many adds today, UTC), conflict (the domain is being removed: wait until it is gone), provisioning_unavailable (this installation adds domains by hand). Needs a workspace member's session or MCP connection with this role and scope; a project API key gets forbidden, since it may only read its workspace.

- REST: `POST /api/sending-domains`
- MCP tool: `sendingDomains_add`
- Caller: a signed-in user (session cookie) in the workspace the `Customer-Lite-Workspace` header names, with the `admin` role or above, or that user's MCP connection; a project API key gets forbidden
- Scope: `admin`
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `sending_domain_refused` (422), `domain_limit_reached` (422), `rate_limited` (429), `provisioning_unavailable` (503), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `domain` (string, required): The domain to send from, such as example.com; an address or a URL is reduced to its domain.

Output:

- `id` (string, required): The domain's ID (sdm_…), which get, verify, and remove take.
- `domain` (string, required): The domain as stored: lower case, without a trailing dot, IDNs as A-labels.
- `status` ("pending_ownership" | "provisioning" | "pending_dns" | "verified" | "removing" | "expired" | "failed", required): pending_ownership: publish the ownership TXT record. provisioning: ownership is proven and the provider sets the domain up; its records follow within minutes. pending_dns: publish the DKIM and MAIL FROM records; it expires if the provider has not verified them by expiresAt, 72 hours after the claim. verified: mail may be sent from the domain. removing: being removed; it sends nothing. expired: not proven or verified in time; add it again to start over. failed: see failureReason; add it again to start over, except for domain_in_use, which the installation's operator settles.
- `managedBy` ("runtime" | "operator", required): runtime: added through sendingDomains.add and set up automatically; operator: set up by the installation's operator, who also removes it.
- `mailFromDomain` (string | null, required): The bounce (MAIL FROM) domain, such as bounce.example.com, which needs its own MX and SPF records; null for an operator's domain.
- `waitingReason` ("sending_held" | "no_plan" | "domain_limit" | null, required): Why a pending_ownership domain whose TXT record was found is not set up yet: no_plan (the organization needs a plan or credits first), sending_held (the operator holds this user's sending), or domain_limit (the workspace is at a limit on its domains: at the limit on domains not yet verified, one being verified makes room; at the limit on all its domains, only one being removed, expiring, or failing does). It is set up at the next check once that is resolved, unless its 72-hour window ends first and it expires; null otherwise.
- `failureReason` ("domain_in_use" | "revoked" | "setup_failed" | null, required): Why a domain failed: domain_in_use (another workspace holds it, or a parent domain of it), revoked (sending from it was revoked), or setup_failed (setting it up for sending failed; the installation's operator is told why). Null otherwise. Treat another value as a reason this list does not describe yet.
- `removalReason` ("removed" | "expired" | "failed" | "revoked" | null, required): While removing: removed (by a user), expired, failed, or revoked (by the provider); null otherwise.
- `expiresAt` (integer | null, required): When the current step must be done by: proving ownership (72 hours from add) or the provider's verification (72 hours); null otherwise.
- `verifiedAt` (integer | null, required)
- `lastCheckedAt` (integer | null, required): When our DNS check last looked at the records shown in records, whose states are from it. Null until the records shown have been checked: a domain claimed (provisioning) shows new records, checked first once the provider has set them up. Compare it with an earlier answer to tell whether a new check ran. Once every record is seen, the provider's own checks follow, and verifiedAt says when they succeeded.
- `dnsWarningSince` (integer | null, required): On a verified domain: since when our daily check finds one of its required records missing, changed, or proxied. Sending goes on; fix the records sendingDomains.get lists with their advice, and the next daily check clears it. Null otherwise.
- `records` (array, required): The DNS records to publish now, each with what our last check saw: the ownership TXT while pending_ownership, then the DKIM, MAIL FROM, and DMARC records. On Cloudflare, set every record to DNS only (grey cloud), never Proxied (orange cloud).

Example:

- REST: `POST /api/sending-domains` with `{"domain":"example.com"}`
- MCP: `sendingDomains_add` with `{"domain":"example.com"}`

## sendingDomains.list

List the sending domains of the workspace the Customer-Lite-Workspace header selects (an API key or MCP connection: its own project's workspace), with their status, by name; sendingDomains.get shows one with its DNS records. Mail may be sent only from a verified domain, matched exactly: a subdomain is another domain.

- REST: `GET /api/sending-domains`
- MCP tool: `sendingDomains_list`
- Caller: a project API key, or a signed-in user (session cookie) in the workspace the `Customer-Lite-Workspace` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `unauthorized` (401), `forbidden` (403), `not_found` (404), `validation_error` (400), `subscription_required` (402)

Input:

- none

Output:

- `sendingDomains` (array, required)

## sendingDomains.get

Get a sending domain of the workspace the Customer-Lite-Workspace header selects (an API key or MCP connection: its own project's workspace) with the DNS records to publish now and what our last check saw of each: each record has its full name and its host relative to the domain (as most DNS hosts ask for it), its value, its state, and advice. host is relative to the domain added: if your DNS host manages a parent domain (you added mail.example.com and it manages example.com), add the subdomain to it (bounce.mail, and mail for @), or use the full name. On Cloudflare, set every record to DNS only (grey cloud), never Proxied (orange cloud); on any other DNS host that can proxy, turn proxying off. An unknown ID, and another workspace's, answer not_found.

- REST: `GET /api/sending-domains/{domainId}`
- MCP tool: `sendingDomains_get`
- Caller: a project API key, or a signed-in user (session cookie) in the workspace the `Customer-Lite-Workspace` header names, with the `member` role or above
- Scope: `read`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `domainId` (string, required): The domain's ID (sdm_…), from sendingDomains.add or sendingDomains.list.

Output:

- `id` (string, required): The domain's ID (sdm_…), which get, verify, and remove take.
- `domain` (string, required): The domain as stored: lower case, without a trailing dot, IDNs as A-labels.
- `status` ("pending_ownership" | "provisioning" | "pending_dns" | "verified" | "removing" | "expired" | "failed", required): pending_ownership: publish the ownership TXT record. provisioning: ownership is proven and the provider sets the domain up; its records follow within minutes. pending_dns: publish the DKIM and MAIL FROM records; it expires if the provider has not verified them by expiresAt, 72 hours after the claim. verified: mail may be sent from the domain. removing: being removed; it sends nothing. expired: not proven or verified in time; add it again to start over. failed: see failureReason; add it again to start over, except for domain_in_use, which the installation's operator settles.
- `managedBy` ("runtime" | "operator", required): runtime: added through sendingDomains.add and set up automatically; operator: set up by the installation's operator, who also removes it.
- `mailFromDomain` (string | null, required): The bounce (MAIL FROM) domain, such as bounce.example.com, which needs its own MX and SPF records; null for an operator's domain.
- `waitingReason` ("sending_held" | "no_plan" | "domain_limit" | null, required): Why a pending_ownership domain whose TXT record was found is not set up yet: no_plan (the organization needs a plan or credits first), sending_held (the operator holds this user's sending), or domain_limit (the workspace is at a limit on its domains: at the limit on domains not yet verified, one being verified makes room; at the limit on all its domains, only one being removed, expiring, or failing does). It is set up at the next check once that is resolved, unless its 72-hour window ends first and it expires; null otherwise.
- `failureReason` ("domain_in_use" | "revoked" | "setup_failed" | null, required): Why a domain failed: domain_in_use (another workspace holds it, or a parent domain of it), revoked (sending from it was revoked), or setup_failed (setting it up for sending failed; the installation's operator is told why). Null otherwise. Treat another value as a reason this list does not describe yet.
- `removalReason` ("removed" | "expired" | "failed" | "revoked" | null, required): While removing: removed (by a user), expired, failed, or revoked (by the provider); null otherwise.
- `expiresAt` (integer | null, required): When the current step must be done by: proving ownership (72 hours from add) or the provider's verification (72 hours); null otherwise.
- `verifiedAt` (integer | null, required)
- `lastCheckedAt` (integer | null, required): When our DNS check last looked at the records shown in records, whose states are from it. Null until the records shown have been checked: a domain claimed (provisioning) shows new records, checked first once the provider has set them up. Compare it with an earlier answer to tell whether a new check ran. Once every record is seen, the provider's own checks follow, and verifiedAt says when they succeeded.
- `dnsWarningSince` (integer | null, required): On a verified domain: since when our daily check finds one of its required records missing, changed, or proxied. Sending goes on; fix the records sendingDomains.get lists with their advice, and the next daily check clears it. Null otherwise.
- `records` (array, required): The DNS records to publish now, each with what our last check saw: the ownership TXT while pending_ownership, then the DKIM, MAIL FROM, and DMARC records. On Cloudflare, set every record to DNS only (grey cloud), never Proxied (orange cloud).

## sendingDomains.verify

Check a sending domain of the workspace the Customer-Lite-Workspace header selects (an MCP connection: its own project's workspace) again now, once its records are published, rather than at its next scheduled check: while pending_ownership, its TXT record; while pending_dns, its DKIM and MAIL FROM records. A verified domain's records are checked daily on their own schedule (which clears a DNS warning), not by this call. The answer is the domain as stored when the call came, with check saying what the call did: queued (the check runs within seconds: the records are still the previous check's, so call sendingDomains.get a few seconds later and look for a newer lastCheckedAt or a new status; a TXT record that is seen moves the domain to provisioning, where lastCheckedAt is empty until its new records are checked), checked_recently (our DNS check ran less than a minute ago, so this answer is that check's result; a call after check.nextAllowedAt queues one), or on_schedule (nothing to bring forward, and calling again does not hurry it: the domain is being set up at the email provider (provisioning), its DNS records are seen and the provider's own checks keep their schedule (pending_dns), it is verified and checked daily, or the installation's operator manages it). A domain being removed, expired, or failed answers conflict: add a domain that expired or failed again to start over. Needs a workspace member's session or MCP connection with this role and scope; a project API key gets forbidden, since it may only read its workspace.

- REST: `POST /api/sending-domains/{domainId}/verify`
- MCP tool: `sendingDomains_verify`
- Caller: a signed-in user (session cookie) in the workspace the `Customer-Lite-Workspace` header names, with the `admin` role or above, or that user's MCP connection; a project API key gets forbidden
- Scope: `admin`
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `provisioning_unavailable` (503), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `domainId` (string, required): The domain's ID (sdm_…), from sendingDomains.add or sendingDomains.list.

Output:

- `id` (string, required): The domain's ID (sdm_…), which get, verify, and remove take.
- `domain` (string, required): The domain as stored: lower case, without a trailing dot, IDNs as A-labels.
- `status` ("pending_ownership" | "provisioning" | "pending_dns" | "verified" | "removing" | "expired" | "failed", required): pending_ownership: publish the ownership TXT record. provisioning: ownership is proven and the provider sets the domain up; its records follow within minutes. pending_dns: publish the DKIM and MAIL FROM records; it expires if the provider has not verified them by expiresAt, 72 hours after the claim. verified: mail may be sent from the domain. removing: being removed; it sends nothing. expired: not proven or verified in time; add it again to start over. failed: see failureReason; add it again to start over, except for domain_in_use, which the installation's operator settles.
- `managedBy` ("runtime" | "operator", required): runtime: added through sendingDomains.add and set up automatically; operator: set up by the installation's operator, who also removes it.
- `mailFromDomain` (string | null, required): The bounce (MAIL FROM) domain, such as bounce.example.com, which needs its own MX and SPF records; null for an operator's domain.
- `waitingReason` ("sending_held" | "no_plan" | "domain_limit" | null, required): Why a pending_ownership domain whose TXT record was found is not set up yet: no_plan (the organization needs a plan or credits first), sending_held (the operator holds this user's sending), or domain_limit (the workspace is at a limit on its domains: at the limit on domains not yet verified, one being verified makes room; at the limit on all its domains, only one being removed, expiring, or failing does). It is set up at the next check once that is resolved, unless its 72-hour window ends first and it expires; null otherwise.
- `failureReason` ("domain_in_use" | "revoked" | "setup_failed" | null, required): Why a domain failed: domain_in_use (another workspace holds it, or a parent domain of it), revoked (sending from it was revoked), or setup_failed (setting it up for sending failed; the installation's operator is told why). Null otherwise. Treat another value as a reason this list does not describe yet.
- `removalReason` ("removed" | "expired" | "failed" | "revoked" | null, required): While removing: removed (by a user), expired, failed, or revoked (by the provider); null otherwise.
- `expiresAt` (integer | null, required): When the current step must be done by: proving ownership (72 hours from add) or the provider's verification (72 hours); null otherwise.
- `verifiedAt` (integer | null, required)
- `lastCheckedAt` (integer | null, required): When our DNS check last looked at the records shown in records, whose states are from it. Null until the records shown have been checked: a domain claimed (provisioning) shows new records, checked first once the provider has set them up. Compare it with an earlier answer to tell whether a new check ran. Once every record is seen, the provider's own checks follow, and verifiedAt says when they succeeded.
- `dnsWarningSince` (integer | null, required): On a verified domain: since when our daily check finds one of its required records missing, changed, or proxied. Sending goes on; fix the records sendingDomains.get lists with their advice, and the next daily check clears it. Null otherwise.
- `records` (array, required): The DNS records to publish now, each with what our last check saw: the ownership TXT while pending_ownership, then the DKIM, MAIL FROM, and DMARC records. On Cloudflare, set every record to DNS only (grey cloud), never Proxied (orange cloud).
- `check` (object, required): What this call did about a new check. A record's state in records is what the last check saw, not the result of this call.

## sendingDomains.remove

Remove a sending domain from the workspace the Customer-Lite-Workspace header selects (an MCP connection: its own project's workspace). A verified domain stops being verified at once: its mail is skipped from the moment the project stores take the change, within minutes, and it is then deleted at the provider. One that was never verified is deleted. It answers removing with the domain, or deleted with no domain for one that held nothing yet (pending_ownership, expired, failed), which is deleted at once. While a verified domain is still used to send, it answers domain_in_use_by_sends and removes nothing: an active workflow that is not paused has a send step from it in its live version, or messages from it are still to be sent. The message names the workflows: pause them (workflows.pause) or the project's sending (sending.pause), or move their send steps to another verified domain and activate the new version, then remove the domain. Mail a pause holds, and runs that reach a send step from the domain later, are then skipped as skipped:sender_not_verified. Removing a domain already removing returns it unchanged; after it is gone, not_found. A domain the installation's operator set up (managedBy operator) answers conflict: the operator removes it. Needs a workspace member's session or MCP connection with this role and scope; a project API key gets forbidden, since it may only read its workspace.

- REST: `POST /api/sending-domains/{domainId}/remove`
- MCP tool: `sendingDomains_remove`
- Caller: a signed-in user (session cookie) in the workspace the `Customer-Lite-Workspace` header names, with the `admin` role or above, or that user's MCP connection; a project API key gets forbidden
- Scope: `admin`
- Hints: idempotent, destructive
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `domain_in_use_by_sends` (409), `provisioning_unavailable` (503), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `domainId` (string, required): The domain's ID (sdm_…), from sendingDomains.add or sendingDomains.list.

Output:

- `outcome` ("removing" | "deleted", required): removing: it sends nothing more and is being deleted at the provider; sendingDomains.list shows it until that is done. deleted: it is gone.
- `sendingDomain` (object | null, required): The domain while removing; null once deleted.

## apiKeys.create

Create a secret API key (cl_sk_) for the project the Customer-Lite-Project header selects. The key acts on that project with every API scope, and an optional name tells it apart from the project's other keys. Its plaintext is in this response only: it is stored hashed, and every other response shows its prefix and last four characters. Clients that may retry should send an idempotency key; since the plaintext cannot be shown again, a replay answers conflict and names the key the first call created, which the caller can revoke if the plaintext was lost. Where the installation requires a paid subscription for API access, as the managed service does, it answers subscription_required while the project's organization has none in a paid period. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/api-keys`
- MCP tool: `apiKeys_create`
- Caller: a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `admin` role or above only
- Hints: none
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `name` (string | null, optional): A name for people, 1 to 100 characters on one line, such as where the key is used. Control, format (invisible), and line or paragraph separator characters, and a key or secret (cl_…), are refused with validation_error; leading and trailing spaces are dropped. It cannot be changed later. Omit it, or send null, for a key without a name.
- `idempotencyKey` (string, optional): A unique string for this create call, such as a UUID. Send the same one when retrying a call whose answer was lost, so the retry creates no second key.

Output:

- `key` (object, required)
- `secret` (string, required): The key itself (cl_sk_…), as a Bearer token. Shown in this response only.

## apiKeys.list

List the API keys of the project the Customer-Lite-Project header selects, revoked ones included, oldest first. Each shows its ID, name, prefix, last four characters, and when it was last used; never the key. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `GET /api/api-keys`
- MCP tool: `apiKeys_list`
- Caller: a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `admin` role or above only
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404)

Input:

- none

Output:

- `keys` (array, required)

## apiKeys.revoke

Revoke an API key of the project the Customer-Lite-Project header selects: from the next request on, the key answers unauthorized on REST and MCP, so every backend or assistant that uses it stops working until given another key. Check its lastUsedAt in apiKeys.list first to see whether it is still in use. Revoking a revoked key returns it unchanged. An ID that names no key of this project answers not_found. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/api-keys/{id}/revoke`
- MCP tool: `apiKeys_revoke`
- Caller: a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `admin` role or above only
- Hints: idempotent, destructive
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `unsupported_media_type` (415)

Input:

- `id` (string, required)

Output:

- `id` (string, required): The key's ID, which apiKeys.revoke takes; not the key.
- `name` (string | null, required): The name given when the key was created; null without one. Written by a person.
- `prefix` (string, required): The key's type prefix: cl_sk_ for a secret key.
- `last4` (string, required): The last four characters of the key.
- `createdAt` (integer, required): Milliseconds since the Unix epoch.
- `createdBy` (string | null, required): The ID of the user who created it; null for a key made before users.
- `revokedAt` (integer | null, required): When it was revoked; null while it authenticates.
- `lastUsedAt` (integer | null, required): When the key last authenticated a request, on REST or MCP. It is recorded at most once every 5 minutes, so the latest use may be up to that much later; null if it never has. Check it before revoking a key, to see whether something still uses it.

## webhookEndpoints.create

Create a webhook endpoint: an https URL the project's message events (sent, delivered, bounced, opened, clicked, and the other message.* types) are to be posted to in signed batches, a few seconds after they happen. These are not events.track events. Each event carries the recipient's email address, so the endpoint receives personal data: where it points is your choice and responsibility. A project has at most 10 endpoints; the next is endpoint_limit_reached. eventTypes defaults to every type, frequency to every, enabled to true. The signing secret is in this response only: give it to the user, and repeat it nowhere else. It is stored encrypted, and every other response shows its last four characters. Send an idempotency key if you may retry: a replay answers conflict and names the endpoint the first call created, whose secret webhookEndpoints.rotateSecret replaces if it was lost. An installation whose operator has not set SECRET_KEK_ID, or has not bound the webhooks queue, answers webhooks_unavailable.

- REST: `POST /api/webhook-endpoints`
- MCP tool: `webhookEndpoints_create`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `admin` role or above
- Scope: `admin`
- Hints: none
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `endpoint_limit_reached` (422), `webhooks_unavailable` (503), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `name` (string, required): A name for people, 1 to 100 characters.
- `url` (string, required): An https: URL on the default port, with no user name or password, whose host is a domain name (not localhost or an IP address) other than this installation's own app, API, MCP, and tracking hosts.
- `eventTypes` (array, optional): The message event types to send, at least one.
- `frequency` ("every" | "first", optional): every: every event of the types; first: only the first event of each type per message (the first open, the first click). A change applies to events produced after it.
- `enabled` (boolean, optional): false keeps the endpoint and sends it nothing.
- `idempotencyKey` (string, optional)

Output:

- `endpoint` (object, required)
- `secret` (string, required): The signing secret (cl_whsec_…). Shown in this response only: give it to the user, and repeat it nowhere else. A Standard Webhooks library takes it without the leading cl_ (as whsec_…).

## webhookEndpoints.list

List the project's webhook endpoints, the oldest first, each with its URL, event types, whether it is enabled, its status (active, no_recent_events, or failing), when it was last delivered to, its last failure, and its signing secret redacted to its last four characters. Use it to tell whether endpoints work: for a failing one, call webhookEndpoints.test and act on the HTTP status or errorClass it answers. Example: GET /api/webhook-endpoints answers {"webhookEndpoints":[{"id":"whk_…","name":"Warehouse","enabled":true,"status":"failing","lastDeliveredAt":1767225600000,"lastFailure":{"at":1767229200000,"status":401,"givenUp":false,…},…}]}.

- REST: `GET /api/webhook-endpoints`
- MCP tool: `webhookEndpoints_list`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `admin` role or above
- Scope: `admin`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- none

Output:

- `webhookEndpoints` (array, required)

## webhookEndpoints.get

Get a webhook endpoint, with its status (active, no_recent_events, or failing), when it was last delivered to, its last failure, and its signing secret redacted to its last four characters. For a failing endpoint, call webhookEndpoints.test and act on the HTTP status or errorClass it answers. Example: GET /api/webhook-endpoints/whk_… answers {"id":"whk_…","status":"active","lastDeliveredAt":1767225600000,…}.

- REST: `GET /api/webhook-endpoints/{id}`
- MCP tool: `webhookEndpoints_get`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `admin` role or above
- Scope: `admin`
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402)

Input:

- `id` (string, required): The endpoint's ID (whk_…).

Output:

- `id` (string, required): The endpoint's ID (whk_…).
- `name` (string, required)
- `url` (string, required): Where batches are posted.
- `eventTypes` (array, required): The message event types it takes.
- `frequency` ("every" | "first", required): every: every event; first: only the first event of each type per message.
- `enabled` (boolean, required): A disabled endpoint is kept and sent nothing.
- `signing` (object, required): The signing secret, redacted: the secret itself is shown only when created or rotated.
- `lastFailure` (object | null, required): The last batch that failed; null when none did, or once one succeeds after it. Failed batches are retried for about 28 hours, then given up. What an HTTP status or errorClass means: 2xx: the receiver accepted it. 3xx: the URL redirects, and redirects are not followed; ask the user for the URL it should be, and update url. 401 or 403: the receiver refused the request; ask the user to check that it verifies with this endpoint's signing secret (the last four characters are in signing) and needs no other credential. Rotating the secret does not fix this until the receiver deploys the new one: rotate only if the secret was lost or leaked. 404 or 405: the path is wrong, or does not take POST. 413: the receiver must accept bodies of 96,000 bytes. 429 or 5xx: the receiver was busy or failed; look at its logs. timeout: it did not answer within 10 seconds; answer 2xx first and process afterwards. network: the request failed on the network (DNS, TLS certificate, or connection), and may have reached the receiver; check that the host is public, its server or tunnel is up, and it serves a valid certificate. url_refused: the URL rules refuse the url now; update it. secret_unavailable: this installation cannot decrypt the signing secret; its operator must restore the encryption key, so tell the user.
- `lastGivenUpAt` (integer | null, required): When a batch was last given up, or an event dropped unsent; null when never. A success does not clear it, so events lost in an outage still show: tell the user those events were not delivered.
- `lastDeliveredAt` (integer | null, required): When a batch of events last reached the endpoint (it answered 2xx). Recorded at most once every 5 minutes, so the latest delivery may be up to that much later; null if none has. A webhookEndpoints.test does not set it.
- `status` ("active" | "no_recent_events" | "failing", required): Whether the endpoint works, judged from its batches of message events (a word, unlike the HTTP status numbers in lastFailure and in webhookEndpoints.test's answer). failing: lastFailure is set, so a batch failed and none has succeeded since. Read lastFailure, call webhookEndpoints.test, and act on the HTTP status or errorClass it answers. Once the test answers 2xx the receiver works, but failing stays until the next batch is delivered: a retry of the failed batch (lastFailure.givenUp false), or the next new event. A disabled endpoint gets no batch. Never delete and recreate an endpoint to clear failing: that drops its pending batches and gives it a new secret. active: a batch reached it in the last 7 days and none has failed since. no_recent_events: none in that time, which is not a fault by itself; if events were expected, check enabled and eventTypes, and call webhookEndpoints.test. It does not say whether the endpoint is enabled: read enabled.
- `createdAt` (integer, required): Milliseconds since the Unix epoch.
- `updatedAt` (integer, required): Milliseconds since the Unix epoch.

## webhookEndpoints.update

Change a webhook endpoint's name, url, eventTypes, frequency, or enabled; a field left out keeps its value. The url must pass the same rules as on create. A disabled endpoint is kept and sent nothing, and events produced while it is disabled are not kept for it. Batches pending when the url changes go to the new url.

- REST: `PUT /api/webhook-endpoints/{id}`
- MCP tool: `webhookEndpoints_update`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `admin` role or above
- Scope: `admin`
- Hints: idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `id` (string, required): The endpoint's ID (whk_…).
- `name` (string, optional): A name for people, 1 to 100 characters.
- `url` (string, optional): An https: URL on the default port, with no user name or password, whose host is a domain name (not localhost or an IP address) other than this installation's own app, API, MCP, and tracking hosts.
- `eventTypes` (array, optional): The message event types to send, at least one.
- `frequency` ("every" | "first", optional): every: every event of the types; first: only the first event of each type per message (the first open, the first click). A change applies to events produced after it.
- `enabled` (boolean, optional): false keeps the endpoint and sends it nothing.

Output:

- `id` (string, required): The endpoint's ID (whk_…).
- `name` (string, required)
- `url` (string, required): Where batches are posted.
- `eventTypes` (array, required): The message event types it takes.
- `frequency` ("every" | "first", required): every: every event; first: only the first event of each type per message.
- `enabled` (boolean, required): A disabled endpoint is kept and sent nothing.
- `signing` (object, required): The signing secret, redacted: the secret itself is shown only when created or rotated.
- `lastFailure` (object | null, required): The last batch that failed; null when none did, or once one succeeds after it. Failed batches are retried for about 28 hours, then given up. What an HTTP status or errorClass means: 2xx: the receiver accepted it. 3xx: the URL redirects, and redirects are not followed; ask the user for the URL it should be, and update url. 401 or 403: the receiver refused the request; ask the user to check that it verifies with this endpoint's signing secret (the last four characters are in signing) and needs no other credential. Rotating the secret does not fix this until the receiver deploys the new one: rotate only if the secret was lost or leaked. 404 or 405: the path is wrong, or does not take POST. 413: the receiver must accept bodies of 96,000 bytes. 429 or 5xx: the receiver was busy or failed; look at its logs. timeout: it did not answer within 10 seconds; answer 2xx first and process afterwards. network: the request failed on the network (DNS, TLS certificate, or connection), and may have reached the receiver; check that the host is public, its server or tunnel is up, and it serves a valid certificate. url_refused: the URL rules refuse the url now; update it. secret_unavailable: this installation cannot decrypt the signing secret; its operator must restore the encryption key, so tell the user.
- `lastGivenUpAt` (integer | null, required): When a batch was last given up, or an event dropped unsent; null when never. A success does not clear it, so events lost in an outage still show: tell the user those events were not delivered.
- `lastDeliveredAt` (integer | null, required): When a batch of events last reached the endpoint (it answered 2xx). Recorded at most once every 5 minutes, so the latest delivery may be up to that much later; null if none has. A webhookEndpoints.test does not set it.
- `status` ("active" | "no_recent_events" | "failing", required): Whether the endpoint works, judged from its batches of message events (a word, unlike the HTTP status numbers in lastFailure and in webhookEndpoints.test's answer). failing: lastFailure is set, so a batch failed and none has succeeded since. Read lastFailure, call webhookEndpoints.test, and act on the HTTP status or errorClass it answers. Once the test answers 2xx the receiver works, but failing stays until the next batch is delivered: a retry of the failed batch (lastFailure.givenUp false), or the next new event. A disabled endpoint gets no batch. Never delete and recreate an endpoint to clear failing: that drops its pending batches and gives it a new secret. active: a batch reached it in the last 7 days and none has failed since. no_recent_events: none in that time, which is not a fault by itself; if events were expected, check enabled and eventTypes, and call webhookEndpoints.test. It does not say whether the endpoint is enabled: read enabled.
- `createdAt` (integer, required): Milliseconds since the Unix epoch.
- `updatedAt` (integer, required): Milliseconds since the Unix epoch.

## webhookEndpoints.delete

Delete a webhook endpoint. Nothing more is sent to it, its pending batches included. An ID that names no endpoint of this project answers not_found.

- REST: `POST /api/webhook-endpoints/{id}/delete`
- MCP tool: `webhookEndpoints_delete`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `admin` role or above
- Scope: `admin`
- Hints: idempotent, destructive
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `id` (string, required): The endpoint's ID (whk_…).

Output:

- `id` (string, required)
- `deleted` (boolean, required)

## webhookEndpoints.rotateSecret

Give a webhook endpoint a new signing secret, returned in this response only: give it to the user, and repeat it nowhere else. The secret it replaces keeps signing beside it for 24 hours from now, and each earlier one until its own expiry, at most 2 of them, so a request carries at most 3 signatures; a rotation while two still sign drops the older. So a receiver keeps working through up to two rotations within 24 hours, whichever secret it deployed. Each call rotates again, so do not retry one whose answer was lost without checking the endpoint's signing secret first. An installation whose operator has not set SECRET_KEK_ID, or has not bound the webhooks queue, answers webhooks_unavailable.

- REST: `POST /api/webhook-endpoints/{id}/rotate-secret`
- MCP tool: `webhookEndpoints_rotateSecret`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `admin` role or above
- Scope: `admin`
- Hints: none
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `webhooks_unavailable` (503), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `id` (string, required): The endpoint's ID (whk_…).

Output:

- `endpoint` (object, required)
- `secret` (string, required): The signing secret (cl_whsec_…). Shown in this response only: give it to the user, and repeat it nowhere else. A Standard Webhooks library takes it without the leading cl_ (as whsec_…).

## webhookEndpoints.test

Send a webhook endpoint one signed batch now, holding a single webhook.test event whose data is the endpoint's ID, in the same body and with the same Standard Webhooks headers as its message events, so the receiver can be checked. It goes to a disabled endpoint too, so one can be checked before it is enabled. It is sent once, outside the queue, never retried, and changes nothing else: not the endpoint's lastFailure, lastDeliveredAt, or status, which only its message events' batches change: a 2xx means the receiver works now, and a failing status clears with the next delivered batch. Use it to check a new endpoint, and to find why a failing one fails. Answers the receiver's HTTP status, or the class of error that stopped the request: timeout (10 seconds), network, url_refused (the URL rules refuse it now), or secret_unavailable. What an HTTP status or errorClass means: 2xx: the receiver accepted it. 3xx: the URL redirects, and redirects are not followed; ask the user for the URL it should be, and update url. 401 or 403: the receiver refused the request; ask the user to check that it verifies with this endpoint's signing secret (the last four characters are in signing) and needs no other credential. Rotating the secret does not fix this until the receiver deploys the new one: rotate only if the secret was lost or leaked. 404 or 405: the path is wrong, or does not take POST. 413: the receiver must accept bodies of 96,000 bytes. 429 or 5xx: the receiver was busy or failed; look at its logs. timeout: it did not answer within 10 seconds; answer 2xx first and process afterwards. network: the request failed on the network (DNS, TLS certificate, or connection), and may have reached the receiver; check that the host is public, its server or tunnel is up, and it serves a valid certificate. url_refused: the URL rules refuse the url now; update it. secret_unavailable: this installation cannot decrypt the signing secret; its operator must restore the encryption key, so tell the user. A project sends at most one test every 10 seconds, whatever the endpoint; the next is rate_limited, so wait that long before trying again. Example: POST /api/webhook-endpoints/whk_…/test answers {"eventId":"mev_…","status":401,…}. An installation whose operator has not set SECRET_KEK_ID, or has not bound the webhooks queue, answers webhooks_unavailable.

- REST: `POST /api/webhook-endpoints/{id}/test`
- MCP tool: `webhookEndpoints_test`
- Caller: a project API key, or a signed-in user (session cookie) in the project the `Customer-Lite-Project` header names, with the `admin` role or above
- Scope: `admin`
- Hints: none
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `rate_limited` (429), `webhooks_unavailable` (503), `subscription_required` (402), `unsupported_media_type` (415)

Input:

- `id` (string, required): The endpoint's ID (whk_…).

Output:

- `eventId` (string, required): The test event's id (mev_…), as the receiver got it.
- `status` (integer | null, required): The receiver's HTTP status; 2xx is a success, anything else a failure whose meaning this action's description gives. Null when an error stopped it.
- `errorClass` ("timeout" | "network" | "url_refused" | "secret_unavailable" | null, required): What stopped the request (timeout, network, url_refused, secret_unavailable; see this action's description for what to do); null when the receiver answered.

## grants.list

List the caller's own connected AI assistants (OAuth grants on MCP), newest first: only those that can still be used, on projects of workspaces the caller is still a member of. Each shows its client, workspace, scopes, and when it was created, expires, and was last used; never a token. Use it to find the ID grants.revoke takes. An AI assistant that gets forbidden over MCP should ask the user to see and revoke connected assistants in the dashboard, signed in. Example: GET /api/grants answers {"grants":[{"id":"grt_…","clientName":"Claude Code","scopes":["read","write"],"lastUsedAt":1767225600000,…}]}. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `GET /api/grants`
- MCP tool: `grants_list`
- Caller: a signed-in user (session cookie) only
- Hints: read-only, idempotent
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403)

Input:

- none

Output:

- `grants` (array, required)

## grants.revoke

Revoke one of the caller's own connected AI assistants (an OAuth grant on MCP): from the next request on, its access and refresh tokens are refused, and the assistant must be connected again. Revoking a grant that has ended already succeeds, so a retry does too. An ID that names no grant of the caller answers not_found: list the caller's grants with grants.list for a current ID. Over MCP it answers forbidden, so an assistant cannot disconnect itself or another. Example: POST /api/grants/grt_…/revoke answers {"id":"grt_…","revoked":true}. Needs a signed-in user's session; an API key or an MCP connection gets forbidden.

- REST: `POST /api/grants/{id}/revoke`
- MCP tool: `grants_revoke`
- Caller: a signed-in user (session cookie) only
- Hints: idempotent, destructive
- Errors: `validation_error` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `unsupported_media_type` (415)

Input:

- `id` (string, required): The grant's ID (grt_…), from grants.list.

Output:

- `id` (string, required): The revoked grant's ID.
- `revoked` (boolean, required): Always true: the grant's tokens are refused from the next request on.
