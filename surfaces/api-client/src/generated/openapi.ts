// SPDX-License-Identifier: AGPL-3.0-only
// Generated from the OpenAPI document by surfaces/api-client/test/generated.test.ts
// (`pnpm docs:generate`). Do not edit.

export interface paths {
    "/api/audiences": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List saved audiences in creation order, newest first. */
        get: operations["audiences.list"];
        put?: never;
        /** Save a project audience from customer attributes, event history, or explicit customers. Reuse the same idempotency key to retry. Inactivity is unknown until the entire window has been observed. */
        post: operations["audiences.create"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/audiences/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read a saved audience in this project. */
        get: operations["audiences.get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/audiences/preview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Inspect a page of matching customers and all email exclusions per customer, without starting sends. Counts apply to this scanned page. Follow nextCursor even when no rows match. fullyKnownFrom is when the complete event window can first be evaluated. */
        post: operations["audiences.preview"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/customers/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get a customer by its external ID. */
        get: operations["customers.get"];
        /** Create a customer or update its email and attributes; any other field is refused, so put the customer's data in attributes. The attribute trackingOptOut is reserved: true means the customer's mail is never tracked (no open pixel, no rewritten links), and a string or a number there is a validation_error. */
        put: operations["customers.upsert"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/emails/preview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Render draft email content with the delivery renderer. Supply exactly one of sample or customerId. With customerId, eventId may select one of that customer's events. Previewing sends nothing and adds no tracking. Invalid tags are shown with problems. Oversized filled content is a validation_error. */
        post: operations["emails.preview"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/customers/by-email": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Get the customer whose email is this address, compared without regard to case. Emails are not unique: when several customers have it, the newest created is returned. The address is never part of a URL. */
        post: operations["customers.getByEmail"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/customers": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the project's customers, the newest created first, a page at a time. Pass a page's `nextCursor` as `cursor` to read the next one; customers created meanwhile do not shift the pages. */
        get: operations["customers.list"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/customers/{id}/unsubscribe": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Unsubscribe a customer. Pending sends are rechecked and skipped. */
        post: operations["customers.unsubscribe"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/events": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the project's events, or one customer's, the newest received first, a page at a time. Pass a page's `nextCursor` as `cursor` to read the next one. An event whose properties' JSON is longer than 2048 characters is listed without them, with `propertiesOmitted` true; no action reads them back yet. */
        get: operations["events.list"];
        put?: never;
        /** Record an event for an existing customer and start the workflows it triggers; put the event's data in properties, as any other field is refused. Clients that may retry must send an idempotency key; a replay returns the original event ID. */
        post: operations["events.track"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workflows/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get a workflow with the definition of its latest version and the approval that version awaits, if any. The live version's definition is read with workflows.getVersion. */
        get: operations["workflows.get"];
        /** Create a workflow, or save a new version of it. Saving does not change the live version: new runs keep starting on it until the workflow is activated again, and started runs keep their version. Without a `graph`, steps run in array order. To branch, put an `if_else` step in the definition and supply `graph: { version: 1, entryStepId, transitions }`. Map continuing steps to `{ next }` and If / Else steps to `{ yes, no }`, using step IDs or an empty target to finish a path. Exit steps have no transition. All steps must form one tree with no joins or cycles. A send step's `from` is saved with its domain normalized (lower case, no trailing dot, IDNs as A-labels), so spellings of the same domain save as the same version; a `from` whose domain is not a domain name is a validation_error. The `name`, the trigger's `event`, and each send step's `subject` must be one line: a control character (including a line break) or a bidi embedding, override, or isolate in them is a validation_error. A send step may have an `html`, its HTML part beside the text `body`: HTML in `body` reaches the recipient as literal tags, and opens and clicks are tracked only in `html`. Output tags in `subject`, `body`, and `html` are filled in for each customer when the email is sent: {{ customer.KEY }} or {{ customer["KEY"] }} for an attribute, {{ customer.id }}, {{ customer.email }}, {{ event.KEY }} or {{ event["KEY"] }}, each with an optional | default: "there", and a quoted string such as {{ "{{" }} for a literal {{. Any other tag but an empty {{ }}, an unclosed {{, more than 200 tags in one field, or a tag in `html` where a value could change the markup (the field says where one goes) is a validation_error at that field. The answer's `warnings` name each send step whose `body` looks like HTML while it has no `html` (body_looks_like_html); each whose tracking is on while it has no `html` (tracking_needs_html); and each whose `subject`, `body`, or `html` has a Liquid or Jinja tag such as {% if %}, which is sent as written (template_syntax_sent_as_written); they do not refuse the save. A definition larger than 1,000,000 bytes as JSON in UTF-8 is a validation_error on `definition`. With `expectedLatestVersion`, a save that would write is refused with `conflict`, and the latest version in the error's `latestVersion`, unless the workflow's latest version is that one (0: the workflow does not exist yet), so a save based on an older version never replaces a newer one. Only a changed definition makes a new version: a rename alone does not, so the name is not guarded. A save that writes nothing (the same name and definition as the latest version) is answered with the workflow whatever it expects, so a retry of a save that was written is answered with it while no other save followed. */
        put: operations["workflows.upsert"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workflows/{id}/activate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Make the workflow's latest version live, so its trigger starts runs on it. A draft workflow becomes active; on an active workflow this publishes the latest version, and runs already started keep their version. Does nothing if the latest version is already live. A version whose send steps' `from` domains are not all verified sending domains of the workspace is refused with `sender_not_verified`. In a workspace that requires send approval (the preview's `approvalRequired`, off by default), a version that sends email goes live only after a person approves it through a link that is not sent to the caller: the workflow is left unchanged and the pending approval is returned in `sendApproval`; calling again for the same version returns the same approval and sends new links. There, it is refused with `no_approvers` when the workspace has no approvers, and if a link could not be mailed to every approver the call fails with `approval_delivery_failed`; calling again mails new links to those who did not get one. Elsewhere the version goes live on the confirming call with no `sendApproval`, and an approval still pending for it is cancelled. Sends start only on a confirmed call: called without `confirmation`, it changes nothing and answers `confirmation_required` with a `preview` of what would be sent and a token. Show the preview to the user, and only if they agree call again with the same input and `confirmation` set to the token before it expires; the result is then in `result`. A call that would start no sends runs at once and answers `done`. A retry with a used token commits nothing again: it returns the first result, or what the first call left when that needs no replay. */
        post: operations["workflows.activate"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workflows/{id}/cancel-schedule": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Cancel the displayed one-time occurrence and stop its workflow. Supply the version from workflows.get's schedule. Pending recipients and unclaimed mail stop, including mail held after the occurrence started its runs. Mail already handed to the provider follows its existing delivery outcome. Retrying the same cancellation is safe. */
        post: operations["workflows.cancelSchedule"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workflows/{id}/pause": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Pause a workflow's sending at once, in any status, a draft included, without losing anything: its trigger still starts runs and its runs still advance through delays and conditions, but each message they reach waits as waiting:paused instead of being sent. Only workflows.resume ends the pause: activating, publishing, and saving leave it, so a draft paused and then activated stays paused. A message still waiting 72 hours after it first waited is skipped as skipped:paused, and resuming and pausing again does not restart that time. Mail already handed to the provider is not called back. Pausing a paused workflow changes nothing. Any member may pause, so stop the mail first when something looks wrong, and resume once it is fixed. */
        post: operations["workflows.pause"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workflows/{id}/resume": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Resume a paused workflow's sending. When the pause holds messages (waiting:paused), the call first returns a preview with their count in `held` and a confirmation token, and acts only when called again with it: show the count to the user and wait for their answer. If more mail was held meanwhile, the call answers confirmation_invalid with a fresh preview and token. The confirmed call releases them to be sent, oldest first, in batches; each is checked again before it is sent, so one whose customer unsubscribed, whose address is suppressed, or whose sender is no longer verified is skipped, and one already waiting 72 hours is skipped as skipped:paused. A pause before every batch is released stops the rest. With nothing held it resumes at once. While all the project's sending is paused (sending.get), it resumes at once and releases nothing: sending.resume counts and releases those messages. Resuming needs no send approval, since the live version does not change. Resuming a workflow that is not paused changes nothing. Sends start only on a confirmed call: called without `confirmation`, it changes nothing and answers `confirmation_required` with a `preview` of what would be sent and a token. Show the preview to the user, and only if they agree call again with the same input and `confirmation` set to the token before it expires; the result is then in `result`. A call that would start no sends runs at once and answers `done`. A retry with a used token commits nothing again: it returns the first result, or what the first call left when that needs no replay. */
        post: operations["workflows.resume"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workflows": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the project's workflows, most recently updated first by default or paged by creation time with order=created. Each workflow includes its latest version's trigger, whether it sends email, and the approval it awaits, if any. */
        get: operations["workflows.list"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/schedule-failures": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List failed and missed one-time sends in this project, including historical recipient-limit failures, newest scheduled time first. Each occurrence identifies the workflow version that was scheduled, including older versions. */
        get: operations["workflows.listScheduleFailures"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workflows/search": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Find workflows by literal text in their names across the project, most recently updated first. ASCII matching is case-insensitive. The query is sent in the request body. */
        post: operations["workflows.search"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workflows/{id}/tracking": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Turn open and click tracking off, or back to the project's settings, for every message of one workflow. false turns it off for the workflow; true follows the project's settings (projects.setTracking), so a workflow never tracks what its project turned off. It applies at once, to messages sent from then on, including those already queued: it is not part of a version, so it makes no new version and needs no approval. workflows.get shows it as tracking. A send step's tracking and a customer's trackingOptOut attribute can still turn tracking off for a message. What open and click tracking record today is described under projects.setTracking. */
        put: operations["workflows.setTracking"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workflows/{id}/versions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List a workflow's saved versions, the newest first, without their definitions: each version's number, definition hash, whether it sends email, and when it was saved. */
        get: operations["workflows.listVersions"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workflows/{id}/versions/{version}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get one saved version of a workflow with its definition. */
        get: operations["workflows.getVersion"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/send-approvals/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get a send approval: the workflow version it lets go live, its status, expiry, and who decided it. */
        get: operations["sendApprovals.get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/messages": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the project's messages, the newest created first, a page at a time. Pass a page's `nextCursor` as `cursor` to read the next one; messages created meanwhile do not shift the pages. Each message has its customer's ID, its workflow, version, and step, its send state and reason, its delivery result, and its first-time facts. The list reads one customer's messages when customerId is given, else one workflow step's or one workflow's when workflowId is, else all of the project's, and checks every other filter on the messages it reads, at most 1000 a page: such a page can hold fewer messages than limit, or none, and still have a nextCursor, so keep reading while a page has one. from and to (milliseconds since the Unix epoch; from included, to excluded; both or neither) select the messages metrics.get counts in that period, by cohort time: the first send attempt, or the creation when never attempted. The list still orders by creation, and a message created long before the period can be first attempted in it, so a period's pages go on, each with a nextCursor, to the oldest message of the order read: past its last message, and before its first when the period is long before the newest messages. engagement is sent (provider send fact), sent_delivered (both send and delivery facts, as in the delivery rate), sent_bounced, sent_complained, sent_human_opened or sent_human_clicked (the corresponding rate numerator, with send and applicable tracking confirmed), bounced, complained, unsubscribed (by the message's own one-click link), clicked (any recorded click on a tracked link), or human_clicked (a recorded click not taken for a machine's; an estimate, since the scanner list holds no user agents yet), opened (any recorded open), or human_opened (a recorded open not taken for a machine's; an estimate that leaves out Apple Mail readers whose opens look like Apple's mail proxy), from the message's first-time facts; unsubscribed counts only the unsubscribes recorded since those facts began. Conversions are not recorded yet, so neither is their engagement value. */
        get: operations["messages.list"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/messages/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get a message with its customer, workflow, version, and step, its send state, delivery result, first-time facts, its run's step log, and its recorded clicks and opens, oldest first: when, the kind, which link for a click (by its index in the HTML part; an open has none), and its class, direct, proxied, or machine, with the reason (Apple's mail proxy for an open, a scanner, a prefetch soon after it was accepted, a burst of clicks on several links, a bounced message). Opens are estimates: an open in Apple Mail with its privacy protections on is taken for Apple's proxy. */
        get: operations["messages.get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/runs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List one workflow's or one customer's runs, the newest started first, a page at a time; give workflowId, customerId, or both. Use it to see who is in a workflow now and where (workflowId with status waiting), or which workflows a customer is in or has been through (customerId). Pass a page's `nextCursor` as `cursor` to read the next one; runs started meanwhile do not shift the pages. A run is one customer's pass through the workflow version it pinned. Each run identifies its triggering event by eventId and has its status, waiting or completed, exited, or failed, with the reason it exited or failed, currentStepId (the step it waits at, or the step it ended at), waitingUntil (when a waiting run is next due), quarantinedAt (when a waiting run stopped advancing after repeated failures; it stays waiting), startedAt, and updatedAt. The list reads one customer's runs when customerId is given, else one workflow's waiting runs when status is waiting, else all of the workflow's runs, and checks every other filter on the runs it reads, at most 1000 a page: such a page can hold fewer runs than limit, or none, and still have a nextCursor, so keep reading while a page has one. A filter that matches few of many runs, such as a finished status on a busy workflow, can take many calls: for how many runs are at each step or ended each way, call metrics.workflow instead. With status, a run whose status changes after a page passed it is not listed again. A run names its customer by external ID and its step by ID: call customers.get for the customer, and workflows.getVersion with the run's version for the step. */
        get: operations["runs.list"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/metrics": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Sending figures for the project. Without a period: billableEmails, the ledger's billable emails, and the delivered, bounced, and complained totals, which count every retained message with that first-time fact (the first such provider event we applied), not its latest delivery status. With from and to (milliseconds since the Unix epoch; from included, to excluded), report counts the messages whose cohort time, their first send attempt or their creation when never attempted, is in the period (a message not attempted yet moves to the period of its first attempt): sent (messages with the provider's Send event, billed or not; not a billing figure), the delivered, bounced, and complained totals, delivery, bounce, and complaint rates over sent, each with its count, denominator, and the denominator's name, each sent message's one delivery outcome (problem, delivered_ok, pending, adding up to sent), and skipped and failed messages by reason, and clicks: clickTracked, the sent messages with a link rewritten to the tracker, clicks and humanClicks, those of them with a recorded click and with one not taken for a machine's, and the human click rate over clickTracked; and opens: openTracked, the sent messages that went out with the open pixel, opens and humanOpens, those of them with a recorded open and with one not taken for a machine's, the human open rate over openTracked, and machineOpenShare, the opened messages that only a machine opened, over opens. The caveat opens_unreliable is always present: opens are estimates, and Apple Mail readers with its privacy protections on count as machines, so humanOpens undercounts them. interval counts by day or by Monday-to-Sunday week in timezone, at most 92 of them; an interval the period cuts short is partial. groupBy splits the figures by workflow, version, or step, one group for each with messages, and workflowId, version, and stepId filter them (version and stepId with workflowId). interval, groupBy, and the filters need a period; timezone does not, and every answer repeats it. A report over a past period can change after a customer is deleted. */
        get: operations["metrics.get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workflows/{id}/metrics": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** One workflow's funnel by version, over the runs started in the period (from included, to excluded; milliseconds since the Unix epoch; at most 92 days). For each version with such a run: firstRunAt, when its earliest retained run started (read it as when the version went live; a rollback does not move it); runs.started and how many of those runs are active, waiting, completed, exited, or failed now, with exits and failures by reason; and every step in order with reached, the runs that reached it, so every step of a version has the same denominator, runs.started, with waiting, those waiting there now, and exitedBy and failedBy, those that exited or failed there, by reason. A send step also has the figures of those runs' messages there, however late they were sent: sent, the delivered, bounced, and complained totals, delivery, bounce, and complaint rates over sent, each sent message's one delivery outcome, skipped and failed messages by reason, and the clicks and opens, as metrics.get counts them. It counts runs by when they started, not messages by when they were sent, so its figures differ from metrics.get's for the same period. There are no intervals and no time zone. The caveat versions_not_concurrent is always present: versions run at different times. So is opens_unreliable: opens are estimates, and humanOpens undercounts Apple Mail readers. Re-entry skips, conversions, variants, and per-link clicks are not counted yet. A report over a past period can change after a customer is deleted. */
        get: operations["metrics.workflow"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/changes": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the changes made to the project, the newest first, a page at a time: each workflow version saved, each approval requested or declined, each version made live (activated, or published on an active workflow), each pause or resume of a workflow's sending or of all the project's sending (with no workflow), each change of the project's tracking or a workflow's, and each webhook endpoint created, changed (by the names of the settings changed), deleted, or given a new secret, by its ID, with who made it (an API key, a signed-in user, an MCP connection and its user, or an approver) by ID. To an admin's session, or an MCP connection with the admin scope whose user is an admin, it lists the workspace changes too: each of the project's API keys created or revoked, and each member of its workspace added, given another role, or removed through the members actions, each invitation issued (or issued again) or revoked, and each time send approval was turned on or off, by the admin who did it; and each invitation accepted, by the user who accepted it (listed as invitation_accepted, not member_added). `workspaceChanges` says whether they were included or are shown only to admins. A call that changed nothing is not listed, nor a change made before the record began. Pass a page's `nextCursor` as `cursor` to read the next one. A page can hold fewer changes than `limit`, or none, and still have a next one. A change can be listed after newer ones were read, below them by its time: to poll for what is new, read from the first page on until you pass the newest change you saw by a minute, and drop the IDs you have seen. More kinds of change, and of `by`, will be added: treat a `kind` you do not know as a change you cannot show. */
        get: operations["changes.list"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workspaces": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the workspaces the caller is a member of, with the caller's role in each. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        get: operations["workspaces.list"];
        put?: never;
        /** Create a workspace, with the caller as its admin, and its project, in one write. A user may create a limited number of workspaces. Without organizationId, the workspace gets a new organization, its billing account, with the caller as its only admin. With organizationId (from organizations.list), the workspace is created in that organization, whose workspaces share its billing and allowance; only an admin of that organization may, and an organization the caller is not an admin of answers not_found, as an unknown one does. The organization's other admins do not become members of the new workspace. While sign-in is limited to a list of addresses, a user whose address it does not name (let in by an invitation) answers forbidden. The answer's projectId is what a session names in the Customer-Lite-Project header to call the project actions. Its tracking shows that the new project tracks opens and clicks, which is the default; tell the user, who may turn it off with projects.setTracking. Clients that may retry should send an idempotency key; a replay with the same name returns the workspace and project the first call created. A replay that omits organizationId answers the first call's workspace wherever it is. A replay with another name, naming an organization other than the one the first call's workspace is in, by a creator who is no longer a member of that workspace, or of a workspace created before workspaces got their project (an admin creates it with projects.create) answers conflict. An internal error may leave the workspace created; retry with the same idempotency key to finish it (without a key, a retry creates another workspace, and the operator's resync finishes the first). Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["workspaces.create"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workspace": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get the workspace the Customer-Lite-Workspace header selects; the caller must be a member of it. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        get: operations["workspaces.get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workspace/send-approval": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Turn send approval on or off for the workspace the Customer-Lite-Workspace header selects. While it is on, a new or changed workflow version that sends email goes live only after a person approves it through a mailed link; while it is off, the default, it goes live when workflows.activate is confirmed. Versions already live stay live either way, and an approval already pending can still be decided. Only a signed-in admin can change it: an API key or an MCP connection answers forbidden in both directions. Setting the current value changes nothing. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        put: operations["workspaces.setSendApproval"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/organization/credits/checkout": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Start buying credit packs for the organization the Customer-Lite-Organization header selects: answers the URL of the payment processor's hosted checkout, where a person pays. A credit lets any workspace of the organization send one email beyond its plan's allowance until it expires. Nothing is charged until the person pays there, and a checkout left unpaid expires; each call starts a new one. The credits are granted to the organization once the processor reports the payment. Only a signed-in admin of the organization reaches it; an admin of one of its workspaces does not. An installation that sells no credits answers payments_unavailable. Credits only top up a plan: where the installation requires a paid subscription, as the managed service does, it answers subscription_required while the organization has none in a paid period. An organization with no open workspace is refused with conflict. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["credits.checkout"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/organizations": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the organizations the caller is an admin of, oldest first, each with its name and its workspaces. A new organization is named after its first workspace until an admin renames it (organizations.rename). An organization is the billing account of its workspaces and is billed also once it has none. Its billing actions name it in the Customer-Lite-Organization header. Being a member or an admin of a workspace does not make one an admin of its organization. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        get: operations["organizations.list"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/organization/name": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Rename the organization the Customer-Lite-Organization header names, as one of its admins: the name its admins see beside its workspaces, in the dashboard and in organizations.list. It changes no workspace's name. Renaming it to its current name changes nothing and answers it. An organization the caller is not an admin of answers not_found, as an unknown one does; being an admin of one of its workspaces does not make one an admin of it. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        put: operations["organizations.rename"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/organization/billing": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read the billing of the organization the Customer-Lite-Organization header selects: its standing, the one field a client gates on (`none` until it subscribes, `checkout_pending` while a Checkout started and not yet expired awaits payment, `subscribed` once a subscription is in force, whatever its payment status), its subscription's plan, status, renewal, a scheduled plan change, a renewal whose payment is failing, whether an invoice awaits payment, its unpaid invoices, a pending Checkout, how many workspaces it has (it is billed also with none), and its balance: the emails left of the allowance period and of its credits, with no balance while the send budget cannot be read, and the credit pack credits.checkout would sell it now, none where it would refuse. An installation that sells no subscription answers payments_unavailable. Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        get: operations["billing.get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/organization/billing/history": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the billing history of the organization the Customer-Lite-Organization header selects, newest first, at most 100 entries: each billing action an admin took (a Checkout started, an upgrade confirmed, a plan change scheduled or cancelled, the customer portal opened), when, and the admin who took it (their user ID and address), none once that user is deleted. Invoices and receipts are in the customer portal (billing.portal). An installation that sells no subscription answers payments_unavailable. Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        get: operations["billing.history"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/organization/billing/plans": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the subscription plans on offer to the organization the Customer-Lite-Organization header selects, all billed monthly, by emails per month, with their prices. A Checkout, an upgrade, or a scheduled change names one of them by its emails per month; the server takes its price from this list. Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        get: operations["billing.plans"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/organization/billing/checkout": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Start the subscription of the organization the Customer-Lite-Organization header selects to a plan of billing.plans: answers the URL of the payment processor's hosted Checkout, where an admin pays the first period before it starts. An organization has one pending Checkout at a time: calling again for the same plan answers the same Checkout, and another plan first expires the pending one and then starts its own. That is refused with conflict when the pending Checkout was paid before it could be expired, or while its creation has no answer yet, and with payment_processor_failed when its expiry is not confirmed; nothing new starts then, and the pending one stays. One that has a subscription in force is refused with conflict; it upgrades or schedules a change instead. Returning from the Checkout changes nothing by itself: the subscription starts once the processor reports the payment. Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["billing.checkout"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/organization/billing/upgrade/preview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Preview moving the subscription of the organization the Customer-Lite-Organization header selects at once to a plan of billing.plans with more emails: answers the prorated amount charged now, the emails it adds to the current allowance period (the difference, times the share of the period left), and a quote to confirm with billing.confirmUpgrade before it expires. Nothing changes until then. Refused with conflict while a plan change is scheduled, while an invoice awaits payment, and while the current period has no paid invoice recorded. Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["billing.previewUpgrade"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/organization/billing/upgrade/confirm": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Confirm the upgrade quote of billing.previewUpgrade for the organization the Customer-Lite-Organization header selects, as the admin who asked for it: the subscription moves to the quoted plan at once, prorated from the quoted instant, and the amount is charged now. While that payment is pending the old plan stays in force; the allowance rises only once the processor reports it paid, and `paymentUrl` is where an admin completes a payment that needs them. Refused with conflict once the quote expired or was used, once its allowance period ended, while a plan change is scheduled, while an invoice awaits payment, and when the processor refuses it. After an unknown outcome, calling again with the same quote within 23 hours never upgrades twice: when the processor shows the first try, it answers what that did and its invoice is recorded; else the call is checked as a first one. Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["billing.confirmUpgrade"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/organization/billing/plan-change": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Schedule a plan change of the subscription of the organization the Customer-Lite-Organization header selects for the end of its current period: a plan of billing.plans with fewer emails. The current plan stays in force until then, and billing.cancelPlanChange cancels it. A plan with more emails is an upgrade (billing.previewUpgrade). Scheduling the plan already scheduled answers it again, and another plan replaces it. Refused with conflict for a subscription cancelled to end at renewal. Cancelling the subscription in the customer portal drops the change, and undoing that does not restore it: schedule it again. Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["billing.schedulePlanChange"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/organization/billing/plan-change/cancel": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Cancel the plan change scheduled for the subscription of the organization the Customer-Lite-Organization header selects, so it renews on its current plan. With none scheduled it changes nothing and answers `cancelled: false`. Cancelling the subscription itself is done in the customer portal (billing.portal). Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["billing.cancelPlanChange"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/organization/billing/portal": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Open the payment processor's customer portal for the subscription of the organization the Customer-Lite-Organization header selects: answers its URL, where an admin changes the payment method, reads invoices, and cancels the subscription at the end of its period, which drops a scheduled plan change (undoing it does not restore the change). While a renewal's payment is failing, adding a card there can pay its open invoice right away, though the portal mentions only future payments. Plan changes are not made there: they are billing.previewUpgrade and billing.schedulePlanChange. Refused with conflict once the subscription ended. Only an admin of the organization reaches it; an admin of one of its workspaces does not. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["billing.portal"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workspace/members": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the members of the workspace the Customer-Lite-Workspace header selects, oldest first, with their addresses and roles. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        get: operations["members.list"];
        put?: never;
        /** Add a user to the workspace the Customer-Lite-Workspace header selects, by the address they sign in with, with a role. The user must have signed in before; no invitation is sent, and a pending invitation to the address is revoked. While anyone may sign in to the installation, it answers forbidden; invite people with invitations.create instead. While sign-in is limited to a list of addresses, an admin whose address it does not name answers forbidden, and an address it does not name answers not_found. Adding a member again with the same role returns them, so a retry succeeds; with another role it answers conflict. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["members.add"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workspace/members/{userId}/role": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Set the role of a member of the workspace the Customer-Lite-Workspace header selects. Demoting the workspace's last admin answers conflict: a workspace always keeps an admin. On a self-hosted installation, demoting an installation admin (a user whose address ADMIN_EMAILS lists) answers conflict too. While sign-in is limited to a list of addresses, an admin whose address it does not name answers forbidden, except on themselves. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        put: operations["members.setRole"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workspace/members/{userId}/remove": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Remove a member from the workspace the Customer-Lite-Workspace header selects; an admin may remove themselves. Removing the workspace's last admin answers conflict: a workspace always keeps an admin. Removing someone who is not a member answers not_found, so a retry after success does too. A pending invitation to the removed address is revoked, and the one they accepted no longer works. On a self-hosted installation, removing an installation admin (a user whose address ADMIN_EMAILS lists) answers conflict too. While sign-in is limited to a list of addresses, an admin whose address it does not name answers forbidden, except on themselves. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["members.remove"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workspace/invitations": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the pending invitations of the workspace the Customer-Lite-Workspace header selects, oldest issued first: those neither accepted nor revoked, expired ones included (invite the address again to send a new link). Admins only. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        get: operations["invitations.list"];
        put?: never;
        /** Invite an address to the workspace the Customer-Lite-Workspace header selects, with a role. The invitee gets a mail with a link that works once, for 7 days, and only for a person who signs in with that address. Inviting an address that has a pending invitation issues it again, with this role and a new link; the old link stops working. An address that is already a member answers conflict. A workspace, and one person across workspaces, may each issue at most 20 invitations in 24 hours, and a workspace may invite one address at most 3 times in 24 hours (rate_limited). If the mail does not reach the mail service, it answers invitation_delivery_failed and the invitation stays listed, to invite again. On a self-hosted installation without system mail, nothing is mailed: delivery is link and the answer holds the link, for the admin to pass on. While sign-in is limited to a list of addresses, an admin whose address it does not name answers forbidden. Only a signed-in admin can invite: an API key or an MCP connection answers forbidden. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["invitations.create"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workspace/invitations/{invitationId}/revoke": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Revoke a pending invitation of the workspace the Customer-Lite-Workspace header selects: its link stops working at once. An invitation that is not pending (accepted, revoked, or unknown) answers not_found, so a retry after success does too. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["invitations.revoke"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/invitations/accept": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Accept an invitation to a workspace with the token from its link, as the signed-in user, whose address must be the invited one. It makes the caller a member with the invited role (a member keeps their role) and answers the workspace. Accepting again while a member answers the workspace again. An unknown or replaced link answers not_found, and so does the link of a member since removed; another address forbidden, before anything else is checked; a used, revoked, or expired invitation, or one whose inviter is no longer an admin (or, while sign-in is limited to a list of addresses, is off it), conflict. Only a signed-in user can accept. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["invitations.accept"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/workspace/projects": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the projects of the workspace the Customer-Lite-Workspace header selects, oldest first. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        get: operations["projects.list"];
        put?: never;
        /** Create the project of the workspace the Customer-Lite-Workspace header selects. workspaces.create already creates a workspace's project, so this is for a workspace created before that. A workspace has one project for now, so a second answers conflict. Clients that may retry should send an idempotency key; a replay returns the project the first call created. An internal error may leave the project created; retry (with the same key, or without one, which answers conflict) to finish it. The project's ID is what a session names in the Customer-Lite-Project header to call the project actions. Its tracking shows that the new project tracks opens and clicks, which is the default; tell the user, who may turn it off with projects.setTracking. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["projects.create"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/project/tracking": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get the open and click tracking of the project the Customer-Lite-Project header selects: both are on until an admin changes them with projects.setTracking. Opens and clicks are tracked and recorded where the installation has a tracking host. */
        get: operations["projects.getTracking"];
        /** Turn open and click tracking on or off for the project the Customer-Lite-Project header selects. Both are on until changed. Opens are recorded by an invisible image in HTML mail, clicks by links rewritten to redirect through the tracking host; text-only mail is never tracked. A workflow's tracking (workflows.setTracking), a send step's, and a customer's trackingOptOut attribute can only turn tracking off for a message, never on. The settings apply to messages sent from then on, including those already queued. Opens and clicks are tracked and recorded where the installation has a tracking host; opens are estimates (Apple Mail with its privacy protections on loads the image whether or not the email is read). You are the controller of your recipients' data: where the law asks for their consent to tracking (the EU's ePrivacy rules, for example), obtaining it is yours, and setting trackingOptOut to true for a customer is how you honour its absence. */
        put: operations["projects.setTracking"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/project/sending": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get the sending of the project the Customer-Lite-Project header selects: whether all its sending is paused (sending.pause), since when and by whom, and whether its workspace requires a person to approve a version that sends email before it goes live. A single workflow's pause is on the workflow (workflows.get). More fields will be added, such as why the operator or the provider holds the project's mail. */
        get: operations["sending.get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/project/sending/pause": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Pause all sending of the project the Customer-Lite-Project header selects at once, every workflow's, without losing anything: triggers still start runs and runs still advance through delays and conditions, but each message they reach waits as waiting:paused instead of being sent. Only sending.resume ends this pause, and a workflow paused with workflows.pause stays paused after it. A message still waiting 72 hours after it first waited is skipped as skipped:paused, and resuming and pausing again does not restart that time. Mail already handed to the provider is not called back. Pausing a paused project changes nothing. Any member may pause, so stop the mail first when something looks wrong, and resume once it is fixed. A call that fails may still have paused: call sending.get, or call it again. */
        post: operations["sending.pause"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/project/sending/resume": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Resume all sending of the project the Customer-Lite-Project header selects. When the pause holds messages (waiting:paused) that it would release, the call first returns a preview with their count in `held` and a confirmation token, and acts only when called again with it: show the count to the user and wait for their answer. If more mail was held meanwhile, the call answers confirmation_invalid with a fresh preview and token. The confirmed call releases them to be sent in batches, workflow by workflow and each one's oldest first; each is checked again before it is sent, so one whose customer unsubscribed, whose address is suppressed, or whose sender is no longer verified is skipped, and one already waiting 72 hours is skipped as skipped:paused. A pause before every batch is released stops the rest. The messages of a workflow paused with workflows.pause are neither counted nor released: they wait for that workflow's resume. With nothing to release it resumes at once. Resuming needs no send approval, since no live version changes. Resuming a project that is not paused changes nothing. Sends start only on a confirmed call: called without `confirmation`, it changes nothing and answers `confirmation_required` with a `preview` of what would be sent and a token. Show the preview to the user, and only if they agree call again with the same input and `confirmation` set to the token before it expires; the result is then in `result`. A call that would start no sends runs at once and answers `done`. A retry with a used token commits nothing again: it returns the first result, or what the first call left when that needs no replay. */
        post: operations["sending.resume"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sending-domains": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the sending domains of the workspace the Customer-Lite-Workspace header selects (an API key or MCP connection: its own project's workspace), with their status, by name; sendingDomains.get shows one with its DNS records. Mail may be sent only from a verified domain, matched exactly: a subdomain is another domain. */
        get: operations["sendingDomains.list"];
        put?: never;
        /** Add a domain to send email from, to the workspace the Customer-Lite-Workspace header selects (an MCP connection: its own project's workspace), and get the DNS record that proves the workspace controls it. The domain may be written as example.com, an address (jane@example.com), or a URL (https://example.com/pricing); a subdomain such as mail.example.com is a domain of its own. The answer is the domain in pending_ownership with one TXT record in records: publish it at the DNS host. Once our check sees it (every 15 minutes, or at once with sendingDomains.verify), the domain is claimed for this workspace and set up, and sendingDomains.get then shows the DKIM, MAIL FROM, and DMARC records to publish; it is verified when the provider sees them, often within an hour, and expires if that has not happened 72 hours after it was claimed. On Cloudflare, set every record to DNS only (grey cloud), never Proxied (orange cloud); on any other DNS host that can proxy, turn proxying off. Adding a domain the workspace already has returns it unchanged; one that expired or failed starts over with new records. Whether another workspace holds the domain is never told here: that shows as failed with domain_in_use once the TXT record is seen. Refusals: sending_domain_refused (a public suffix such as co.uk, the bounce domain of one of the workspace's domains, or refused by screening), domain_limit_reached (the workspace has its most domains, or its most not yet verified), rate_limited (too many adds today, UTC), conflict (the domain is being removed: wait until it is gone), provisioning_unavailable (this installation adds domains by hand). Needs a workspace member's session or MCP connection with this role and scope; a project API key gets forbidden, since it may only read its workspace. */
        post: operations["sendingDomains.add"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sending-domains/{domainId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get a sending domain of the workspace the Customer-Lite-Workspace header selects (an API key or MCP connection: its own project's workspace) with the DNS records to publish now and what our last check saw of each: each record has its full name and its host relative to the domain (as most DNS hosts ask for it), its value, its state, and advice. host is relative to the domain added: if your DNS host manages a parent domain (you added mail.example.com and it manages example.com), add the subdomain to it (bounce.mail, and mail for @), or use the full name. On Cloudflare, set every record to DNS only (grey cloud), never Proxied (orange cloud); on any other DNS host that can proxy, turn proxying off. An unknown ID, and another workspace's, answer not_found. */
        get: operations["sendingDomains.get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sending-domains/{domainId}/verify": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Check a sending domain of the workspace the Customer-Lite-Workspace header selects (an MCP connection: its own project's workspace) again now, once its records are published, rather than at its next scheduled check: while pending_ownership, its TXT record; while pending_dns, its DKIM and MAIL FROM records. A verified domain's records are checked daily on their own schedule (which clears a DNS warning), not by this call. The answer is the domain as stored when the call came, with check saying what the call did: queued (the check runs within seconds: the records are still the previous check's, so call sendingDomains.get a few seconds later and look for a newer lastCheckedAt or a new status; a TXT record that is seen moves the domain to provisioning, where lastCheckedAt is empty until its new records are checked), checked_recently (our DNS check ran less than a minute ago, so this answer is that check's result; a call after check.nextAllowedAt queues one), or on_schedule (nothing to bring forward, and calling again does not hurry it: the domain is being set up at the email provider (provisioning), its DNS records are seen and the provider's own checks keep their schedule (pending_dns), it is verified and checked daily, or the installation's operator manages it). A domain being removed, expired, or failed answers conflict: add a domain that expired or failed again to start over. Needs a workspace member's session or MCP connection with this role and scope; a project API key gets forbidden, since it may only read its workspace. */
        post: operations["sendingDomains.verify"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/sending-domains/{domainId}/remove": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Remove a sending domain from the workspace the Customer-Lite-Workspace header selects (an MCP connection: its own project's workspace). A verified domain stops being verified at once: its mail is skipped from the moment the project stores take the change, within minutes, and it is then deleted at the provider. One that was never verified is deleted. It answers removing with the domain, or deleted with no domain for one that held nothing yet (pending_ownership, expired, failed), which is deleted at once. While a verified domain is still used to send, it answers domain_in_use_by_sends and removes nothing: an active workflow that is not paused has a send step from it in its live version, or messages from it are still to be sent. The message names the workflows: pause them (workflows.pause) or the project's sending (sending.pause), or move their send steps to another verified domain and activate the new version, then remove the domain. Mail a pause holds, and runs that reach a send step from the domain later, are then skipped as skipped:sender_not_verified. Removing a domain already removing returns it unchanged; after it is gone, not_found. A domain the installation's operator set up (managedBy operator) answers conflict: the operator removes it. Needs a workspace member's session or MCP connection with this role and scope; a project API key gets forbidden, since it may only read its workspace. */
        post: operations["sendingDomains.remove"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/api-keys": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the API keys of the project the Customer-Lite-Project header selects, revoked ones included, oldest first. Each shows its ID, name, prefix, last four characters, and when it was last used; never the key. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        get: operations["apiKeys.list"];
        put?: never;
        /** Create a secret API key (cl_sk_) for the project the Customer-Lite-Project header selects. The key acts on that project with every API scope, and an optional name tells it apart from the project's other keys. Its plaintext is in this response only: it is stored hashed, and every other response shows its prefix and last four characters. Clients that may retry should send an idempotency key; since the plaintext cannot be shown again, a replay answers conflict and names the key the first call created, which the caller can revoke if the plaintext was lost. Where the installation requires a paid subscription for API access, as the managed service does, it answers subscription_required while the project's organization has none in a paid period. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["apiKeys.create"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/api-keys/{id}/revoke": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Revoke an API key of the project the Customer-Lite-Project header selects: from the next request on, the key answers unauthorized on REST and MCP, so every backend or assistant that uses it stops working until given another key. Check its lastUsedAt in apiKeys.list first to see whether it is still in use. Revoking a revoked key returns it unchanged. An ID that names no key of this project answers not_found. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["apiKeys.revoke"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/webhook-endpoints": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the project's webhook endpoints, the oldest first, each with its URL, event types, whether it is enabled, its status (active, no_recent_events, or failing), when it was last delivered to, its last failure, and its signing secret redacted to its last four characters. Use it to tell whether endpoints work: for a failing one, call webhookEndpoints.test and act on the HTTP status or errorClass it answers. Example: GET /api/webhook-endpoints answers {"webhookEndpoints":[{"id":"whk_…","name":"Warehouse","enabled":true,"status":"failing","lastDeliveredAt":1767225600000,"lastFailure":{"at":1767229200000,"status":401,"givenUp":false,…},…}]}. */
        get: operations["webhookEndpoints.list"];
        put?: never;
        /** Create a webhook endpoint: an https URL the project's message events (sent, delivered, bounced, opened, clicked, and the other message.* types) are to be posted to in signed batches, a few seconds after they happen. These are not events.track events. Each event carries the recipient's email address, so the endpoint receives personal data: where it points is your choice and responsibility. A project has at most 10 endpoints; the next is endpoint_limit_reached. eventTypes defaults to every type, frequency to every, enabled to true. The signing secret is in this response only: give it to the user, and repeat it nowhere else. It is stored encrypted, and every other response shows its last four characters. Send an idempotency key if you may retry: a replay answers conflict and names the endpoint the first call created, whose secret webhookEndpoints.rotateSecret replaces if it was lost. An installation whose operator has not set SECRET_KEK_ID, or has not bound the webhooks queue, answers webhooks_unavailable. */
        post: operations["webhookEndpoints.create"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/webhook-endpoints/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get a webhook endpoint, with its status (active, no_recent_events, or failing), when it was last delivered to, its last failure, and its signing secret redacted to its last four characters. For a failing endpoint, call webhookEndpoints.test and act on the HTTP status or errorClass it answers. Example: GET /api/webhook-endpoints/whk_… answers {"id":"whk_…","status":"active","lastDeliveredAt":1767225600000,…}. */
        get: operations["webhookEndpoints.get"];
        /** Change a webhook endpoint's name, url, eventTypes, frequency, or enabled; a field left out keeps its value. The url must pass the same rules as on create. A disabled endpoint is kept and sent nothing, and events produced while it is disabled are not kept for it. Batches pending when the url changes go to the new url. */
        put: operations["webhookEndpoints.update"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/webhook-endpoints/{id}/delete": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Delete a webhook endpoint. Nothing more is sent to it, its pending batches included. An ID that names no endpoint of this project answers not_found. */
        post: operations["webhookEndpoints.delete"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/webhook-endpoints/{id}/rotate-secret": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Give a webhook endpoint a new signing secret, returned in this response only: give it to the user, and repeat it nowhere else. The secret it replaces keeps signing beside it for 24 hours from now, and each earlier one until its own expiry, at most 2 of them, so a request carries at most 3 signatures; a rotation while two still sign drops the older. So a receiver keeps working through up to two rotations within 24 hours, whichever secret it deployed. Each call rotates again, so do not retry one whose answer was lost without checking the endpoint's signing secret first. An installation whose operator has not set SECRET_KEK_ID, or has not bound the webhooks queue, answers webhooks_unavailable. */
        post: operations["webhookEndpoints.rotateSecret"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/webhook-endpoints/{id}/test": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Send a webhook endpoint one signed batch now, holding a single webhook.test event whose data is the endpoint's ID, in the same body and with the same Standard Webhooks headers as its message events, so the receiver can be checked. It goes to a disabled endpoint too, so one can be checked before it is enabled. It is sent once, outside the queue, never retried, and changes nothing else: not the endpoint's lastFailure, lastDeliveredAt, or status, which only its message events' batches change: a 2xx means the receiver works now, and a failing status clears with the next delivered batch. Use it to check a new endpoint, and to find why a failing one fails. Answers the receiver's HTTP status, or the class of error that stopped the request: timeout (10 seconds), network, url_refused (the URL rules refuse it now), or secret_unavailable. What an HTTP status or errorClass means: 2xx: the receiver accepted it. 3xx: the URL redirects, and redirects are not followed; ask the user for the URL it should be, and update url. 401 or 403: the receiver refused the request; ask the user to check that it verifies with this endpoint's signing secret (the last four characters are in signing) and needs no other credential. Rotating the secret does not fix this until the receiver deploys the new one: rotate only if the secret was lost or leaked. 404 or 405: the path is wrong, or does not take POST. 413: the receiver must accept bodies of 96,000 bytes. 429 or 5xx: the receiver was busy or failed; look at its logs. timeout: it did not answer within 10 seconds; answer 2xx first and process afterwards. network: the request failed on the network (DNS, TLS certificate, or connection), and may have reached the receiver; check that the host is public, its server or tunnel is up, and it serves a valid certificate. url_refused: the URL rules refuse the url now; update it. secret_unavailable: this installation cannot decrypt the signing secret; its operator must restore the encryption key, so tell the user. A project sends at most one test every 10 seconds, whatever the endpoint; the next is rate_limited, so wait that long before trying again. Example: POST /api/webhook-endpoints/whk_…/test answers {"eventId":"mev_…","status":401,…}. An installation whose operator has not set SECRET_KEK_ID, or has not bound the webhooks queue, answers webhooks_unavailable. */
        post: operations["webhookEndpoints.test"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/grants": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the caller's own connected AI assistants (OAuth grants on MCP), newest first: only those that can still be used, on projects of workspaces the caller is still a member of. Each shows its client, workspace, scopes, and when it was created, expires, and was last used; never a token. Use it to find the ID grants.revoke takes. An AI assistant that gets forbidden over MCP should ask the user to see and revoke connected assistants in the dashboard, signed in. Example: GET /api/grants answers {"grants":[{"id":"grt_…","clientName":"Claude Code","scopes":["read","write"],"lastUsedAt":1767225600000,…}]}. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        get: operations["grants.list"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/grants/{id}/revoke": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Revoke one of the caller's own connected AI assistants (an OAuth grant on MCP): from the next request on, its access and refresh tokens are refused, and the assistant must be connected again. Revoking a grant that has ended already succeeds, so a retry does too. An ID that names no grant of the caller answers not_found: list the caller's grants with grants.list for a current ID. Over MCP it answers forbidden, so an assistant cannot disconnect itself or another. Example: POST /api/grants/grt_…/revoke answers {"id":"grt_…","revoked":true}. Needs a signed-in user's session; an API key or an MCP connection gets forbidden. */
        post: operations["grants.revoke"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        Error: {
            error: {
                /** @enum {string} */
                code: "validation_error" | "unauthorized" | "forbidden" | "not_found" | "conflict" | "confirmation_invalid" | "unsupported_media_type" | "rate_limited" | "sender_not_verified" | "no_approvers" | "workspace_limit_reached" | "endpoint_limit_reached" | "sending_domain_refused" | "domain_limit_reached" | "domain_in_use_by_sends" | "approval_delivery_failed" | "invitation_delivery_failed" | "webhooks_unavailable" | "payments_unavailable" | "provisioning_unavailable" | "payment_processor_failed" | "subscription_required" | "internal_error" | "temporarily_unavailable";
                message: string;
                /** @description For validation_error: each invalid field's path and what is wrong. */
                issues?: {
                    path: string;
                    message: string;
                }[];
                /** @description For approval_delivery_failed: how many of the approval links this call sent reached their approver. */
                delivery?: {
                    delivered: number;
                    total: number;
                };
                /** @description For confirmation_invalid: a fresh preview of the call, to show before confirming; absent when the project may not be issued a token now. */
                preview?: {
                    /** @description The action the preview is of; its token confirms only that action. */
                    action: string;
                    workflow?: {
                        id: string;
                        name: string;
                        /** @description The version that would go live; for a resume, which changes no version, the live version. */
                        version: number;
                        /** @description The version live now; null if none. */
                        liveVersion: number | null;
                    };
                    recipients: {
                        /** @description Whether the counts are exact; an estimate can change before mail is sent. */
                        exact: boolean;
                        /** @description Milliseconds since the Unix epoch. */
                        scheduledAt?: number;
                        localTime?: string;
                        audience?: string;
                        timezone?: string;
                        triggerEvent?: string;
                        /** @description An estimate for an event-triggered workflow: the customers who had its trigger event in the last 30 days. */
                        customersWithTriggerEventLast30Days?: number;
                    };
                    /** @description Each send step's sender, subject, body, and html (when it has one) as written; show them as text, the html as its source, never rendered. */
                    sends: {
                        stepId: string;
                        from: string;
                        subject: string;
                        body: string;
                        html?: string;
                        /** @description The branch decisions, in order, that a run must take to reach this email. */
                        branchPath?: {
                            stepId: string;
                            /** @enum {string} */
                            branch: "yes" | "no";
                        }[];
                        /** @description The warnings on this send step. body_looks_like_html: the step has no html and its body has HTML tags, which the recipient sees as written; put the HTML in html and keep body as plain text. tracking_needs_html: the step has no html while it tracks opens or clicks, by the project's and the workflow's tracking settings as they are now and the step's own tracking, and nothing can be tracked without an html; add an html, or turn the step's tracking off for a deliberately plain-text email. template_syntax_sent_as_written: the step's subject, body, or html has a Liquid or Jinja tag such as {% if %}, which the recipient sees as written, since only output tags such as {{ customer.first_name }} are filled in; write the text every recipient should read. None refuses the save or the activation. */
                        warnings: ("body_looks_like_html" | "tracking_needs_html" | "template_syntax_sent_as_written")[];
                    }[];
                    /** @description Whether the workspace requires send approval (off by default). True: the confirmed call creates a send approval that a person decides through a link before anything is sent. False: the confirmed call makes the version live at once. Always false for a resume, which needs no approval since the live version does not change. */
                    approvalRequired: boolean;
                    /** @description sender_not_verified: a send step's from domain is not a verified sending domain, so the confirmed call is refused until it is. body_looks_like_html, tracking_needs_html, and template_syntax_sent_as_written: at least one send step has that warning, named in its `sends` entry; they do not refuse the confirmed call. Only sender_not_verified refuses it; more codes may be added, so treat a code you do not know as one that does not refuse. */
                    warnings: ("sender_not_verified" | "body_looks_like_html" | "tracking_needs_html" | "template_syntax_sent_as_written")[];
                    /** @description For a resume: the held mail it releases. Each released message is checked again before it is sent, so one whose customer unsubscribed or whose sender is no longer verified is skipped; `sends` is empty. */
                    held?: {
                        /** @description The messages the pause holds, which the confirmed call releases to be sent. */
                        messages: number;
                    };
                };
                /** @description For confirmation_invalid: the token of the fresh preview, with it. */
                confirmation?: {
                    /** @description Pass it as `confirmation` in the same call, once. */
                    token: string;
                    /** @description Milliseconds since the Unix epoch. */
                    expiresAt: number;
                };
                /** @description For conflict from workflows.upsert with expectedLatestVersion: the workflow's latest version now; 0 when it does not exist. */
                latestVersion?: number;
            };
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    "audiences.list": {
        parameters: {
            query?: {
                limit?: number;
                cursor?: string;
            };
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        audiences: {
                            id: string;
                            name: string;
                            condition: ((({
                                attribute: string;
                                /** @enum {string} */
                                operator: "exists" | "not_exists";
                            } | {
                                attribute: string;
                                /** @enum {string} */
                                operator: "equals" | "not_equals";
                                value: number | boolean | string | null;
                            } | {
                                attribute: string;
                                /** @enum {string} */
                                operator: "gt" | "gte" | "lt" | "lte";
                                value: number | string;
                            } | {
                                attribute: string;
                                /** @enum {string} */
                                operator: "within_last" | "not_within_last" | "at_least_days_ago";
                                value: string;
                            }) | {
                                event: string;
                                /** @enum {string} */
                                operator: "performed" | "not_performed";
                                within: string;
                            }) | {
                                all: (({
                                    attribute: string;
                                    /** @enum {string} */
                                    operator: "exists" | "not_exists";
                                } | {
                                    attribute: string;
                                    /** @enum {string} */
                                    operator: "equals" | "not_equals";
                                    value: number | boolean | string | null;
                                } | {
                                    attribute: string;
                                    /** @enum {string} */
                                    operator: "gt" | "gte" | "lt" | "lte";
                                    value: number | string;
                                } | {
                                    attribute: string;
                                    /** @enum {string} */
                                    operator: "within_last" | "not_within_last" | "at_least_days_ago";
                                    value: string;
                                }) | {
                                    event: string;
                                    /** @enum {string} */
                                    operator: "performed" | "not_performed";
                                    within: string;
                                })[];
                            } | {
                                any: (({
                                    attribute: string;
                                    /** @enum {string} */
                                    operator: "exists" | "not_exists";
                                } | {
                                    attribute: string;
                                    /** @enum {string} */
                                    operator: "equals" | "not_equals";
                                    value: number | boolean | string | null;
                                } | {
                                    attribute: string;
                                    /** @enum {string} */
                                    operator: "gt" | "gte" | "lt" | "lte";
                                    value: number | string;
                                } | {
                                    attribute: string;
                                    /** @enum {string} */
                                    operator: "within_last" | "not_within_last" | "at_least_days_ago";
                                    value: string;
                                }) | {
                                    event: string;
                                    /** @enum {string} */
                                    operator: "performed" | "not_performed";
                                    within: string;
                                })[];
                            }) | {
                                customerKeys: string[];
                            };
                            createdAt: number;
                        }[];
                        /** @description Pass it as `cursor` to read the next page; null on the last page. */
                        nextCursor: string | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "audiences.create": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name: string;
                    idempotencyKey: string;
                    condition: ((({
                        attribute: string;
                        /** @enum {string} */
                        operator: "exists" | "not_exists";
                    } | {
                        attribute: string;
                        /** @enum {string} */
                        operator: "equals" | "not_equals";
                        value: (number | boolean | string) | null;
                    } | {
                        attribute: string;
                        /** @enum {string} */
                        operator: "gt" | "gte" | "lt" | "lte";
                        value: number | (string);
                    } | {
                        attribute: string;
                        /** @enum {string} */
                        operator: "within_last" | "not_within_last" | "at_least_days_ago";
                        value: string;
                    }) | {
                        event: string;
                        /** @enum {string} */
                        operator: "performed" | "not_performed";
                        within: string;
                    }) | {
                        all: (({
                            attribute: string;
                            /** @enum {string} */
                            operator: "exists" | "not_exists";
                        } | {
                            attribute: string;
                            /** @enum {string} */
                            operator: "equals" | "not_equals";
                            value: (number | boolean | string) | null;
                        } | {
                            attribute: string;
                            /** @enum {string} */
                            operator: "gt" | "gte" | "lt" | "lte";
                            value: number | (string);
                        } | {
                            attribute: string;
                            /** @enum {string} */
                            operator: "within_last" | "not_within_last" | "at_least_days_ago";
                            value: string;
                        }) | {
                            event: string;
                            /** @enum {string} */
                            operator: "performed" | "not_performed";
                            within: string;
                        })[];
                    } | {
                        any: (({
                            attribute: string;
                            /** @enum {string} */
                            operator: "exists" | "not_exists";
                        } | {
                            attribute: string;
                            /** @enum {string} */
                            operator: "equals" | "not_equals";
                            value: (number | boolean | string) | null;
                        } | {
                            attribute: string;
                            /** @enum {string} */
                            operator: "gt" | "gte" | "lt" | "lte";
                            value: number | (string);
                        } | {
                            attribute: string;
                            /** @enum {string} */
                            operator: "within_last" | "not_within_last" | "at_least_days_ago";
                            value: string;
                        }) | {
                            event: string;
                            /** @enum {string} */
                            operator: "performed" | "not_performed";
                            within: string;
                        })[];
                    }) | {
                        customers: string[];
                    };
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        name: string;
                        condition: ((({
                            attribute: string;
                            /** @enum {string} */
                            operator: "exists" | "not_exists";
                        } | {
                            attribute: string;
                            /** @enum {string} */
                            operator: "equals" | "not_equals";
                            value: number | boolean | string | null;
                        } | {
                            attribute: string;
                            /** @enum {string} */
                            operator: "gt" | "gte" | "lt" | "lte";
                            value: number | string;
                        } | {
                            attribute: string;
                            /** @enum {string} */
                            operator: "within_last" | "not_within_last" | "at_least_days_ago";
                            value: string;
                        }) | {
                            event: string;
                            /** @enum {string} */
                            operator: "performed" | "not_performed";
                            within: string;
                        }) | {
                            all: (({
                                attribute: string;
                                /** @enum {string} */
                                operator: "exists" | "not_exists";
                            } | {
                                attribute: string;
                                /** @enum {string} */
                                operator: "equals" | "not_equals";
                                value: number | boolean | string | null;
                            } | {
                                attribute: string;
                                /** @enum {string} */
                                operator: "gt" | "gte" | "lt" | "lte";
                                value: number | string;
                            } | {
                                attribute: string;
                                /** @enum {string} */
                                operator: "within_last" | "not_within_last" | "at_least_days_ago";
                                value: string;
                            }) | {
                                event: string;
                                /** @enum {string} */
                                operator: "performed" | "not_performed";
                                within: string;
                            })[];
                        } | {
                            any: (({
                                attribute: string;
                                /** @enum {string} */
                                operator: "exists" | "not_exists";
                            } | {
                                attribute: string;
                                /** @enum {string} */
                                operator: "equals" | "not_equals";
                                value: number | boolean | string | null;
                            } | {
                                attribute: string;
                                /** @enum {string} */
                                operator: "gt" | "gte" | "lt" | "lte";
                                value: number | string;
                            } | {
                                attribute: string;
                                /** @enum {string} */
                                operator: "within_last" | "not_within_last" | "at_least_days_ago";
                                value: string;
                            }) | {
                                event: string;
                                /** @enum {string} */
                                operator: "performed" | "not_performed";
                                within: string;
                            })[];
                        }) | {
                            customerKeys: string[];
                        };
                        createdAt: number;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "audiences.get": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        name: string;
                        condition: ((({
                            attribute: string;
                            /** @enum {string} */
                            operator: "exists" | "not_exists";
                        } | {
                            attribute: string;
                            /** @enum {string} */
                            operator: "equals" | "not_equals";
                            value: number | boolean | string | null;
                        } | {
                            attribute: string;
                            /** @enum {string} */
                            operator: "gt" | "gte" | "lt" | "lte";
                            value: number | string;
                        } | {
                            attribute: string;
                            /** @enum {string} */
                            operator: "within_last" | "not_within_last" | "at_least_days_ago";
                            value: string;
                        }) | {
                            event: string;
                            /** @enum {string} */
                            operator: "performed" | "not_performed";
                            within: string;
                        }) | {
                            all: (({
                                attribute: string;
                                /** @enum {string} */
                                operator: "exists" | "not_exists";
                            } | {
                                attribute: string;
                                /** @enum {string} */
                                operator: "equals" | "not_equals";
                                value: number | boolean | string | null;
                            } | {
                                attribute: string;
                                /** @enum {string} */
                                operator: "gt" | "gte" | "lt" | "lte";
                                value: number | string;
                            } | {
                                attribute: string;
                                /** @enum {string} */
                                operator: "within_last" | "not_within_last" | "at_least_days_ago";
                                value: string;
                            }) | {
                                event: string;
                                /** @enum {string} */
                                operator: "performed" | "not_performed";
                                within: string;
                            })[];
                        } | {
                            any: (({
                                attribute: string;
                                /** @enum {string} */
                                operator: "exists" | "not_exists";
                            } | {
                                attribute: string;
                                /** @enum {string} */
                                operator: "equals" | "not_equals";
                                value: number | boolean | string | null;
                            } | {
                                attribute: string;
                                /** @enum {string} */
                                operator: "gt" | "gte" | "lt" | "lte";
                                value: number | string;
                            } | {
                                attribute: string;
                                /** @enum {string} */
                                operator: "within_last" | "not_within_last" | "at_least_days_ago";
                                value: string;
                            }) | {
                                event: string;
                                /** @enum {string} */
                                operator: "performed" | "not_performed";
                                within: string;
                            })[];
                        }) | {
                            customerKeys: string[];
                        };
                        createdAt: number;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "audiences.preview": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    recipients: {
                        inAudience: string;
                    } | {
                        customers: string[];
                    };
                    /** @default 50 */
                    limit?: number;
                    /** @description The `nextCursor` of the previous page, unchanged; omit it for the first page. */
                    cursor?: string;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        matches: {
                            id: string;
                            exclusions: ("no_address" | "unsubscribed" | "suppressed")[];
                        }[];
                        matching: number;
                        eligible: number;
                        unknown: number;
                        fullyKnownFrom: number | null;
                        /** @description Pass it as `cursor` to read the next page; null on the last page. */
                        nextCursor: string | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "customers.get": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        email: string | null;
                        attributes: {
                            [key: string]: string | number | boolean | null;
                        };
                        unsubscribed: boolean;
                        unsubscribedAt: number | null;
                        /** @description Milliseconds since the Unix epoch. */
                        createdAt: number;
                        /** @description Milliseconds since the Unix epoch. */
                        updatedAt: number;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "customers.upsert": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": {
                    /** @description Where the customer's email goes: leave it out to keep the stored address, or send null to remove it. A customer without an address is never sent email. */
                    email?: string | null;
                    /** @description Your data about the customer, which workflow conditions read: string, number, boolean, or null values, not objects or arrays. The keys you send replace their values; the others are kept. */
                    attributes?: {
                        [key: string]: string | number | boolean | null;
                    };
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        email: string | null;
                        attributes: {
                            [key: string]: string | number | boolean | null;
                        };
                        unsubscribed: boolean;
                        unsubscribedAt: number | null;
                        /** @description Milliseconds since the Unix epoch. */
                        createdAt: number;
                        /** @description Milliseconds since the Unix epoch. */
                        updatedAt: number;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "emails.preview": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    content: {
                        subject: string;
                        body: string;
                        html?: string;
                    };
                    customerId?: string;
                    eventId?: string;
                    sample?: {
                        /** Format: email */
                        email?: string;
                        attributes?: {
                            trackingOptOut?: boolean | null;
                        } & {
                            [key: string]: string | number | boolean | null;
                        };
                        event?: {
                            [key: string]: string | number | boolean | null;
                        };
                    };
                    /** @description Include source locations for editing the submitted fields. */
                    includeLocations?: boolean;
                } & ({
                    customerId: string;
                    sample?: never;
                } | {
                    sample: {
                        /** Format: email */
                        email?: string;
                        attributes?: {
                            trackingOptOut?: boolean | null;
                        } & {
                            [key: string]: string | number | boolean | null;
                        };
                        event?: {
                            [key: string]: string | number | boolean | null;
                        };
                    };
                    customerId?: never;
                    eventId?: never;
                });
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        subject: string;
                        text: string;
                        html: string | null;
                        variables: {
                            expression: string;
                            parts: ("subject" | "body" | "html")[];
                            /** @enum {string} */
                            state: "filled" | "default" | "empty";
                            /** @description Half-open UTF-16 offsets in the submitted field, when requested and the diagnostic refers to a specific tag. */
                            locations?: {
                                /** @enum {string} */
                                part: "subject" | "body" | "html";
                                start: number;
                                end: number;
                            }[];
                        }[];
                        problems: {
                            /** @enum {string} */
                            part: "subject" | "body" | "html";
                            tag: string | null;
                            reason: string;
                            /** @description Half-open UTF-16 offsets in the submitted field, when requested and the diagnostic refers to a specific tag. */
                            locations?: {
                                /** @enum {string} */
                                part: "subject" | "body" | "html";
                                start: number;
                                end: number;
                            }[];
                        }[];
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "customers.getByEmail": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** Format: email */
                    email: string;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        email: string | null;
                        attributes: {
                            [key: string]: string | number | boolean | null;
                        };
                        unsubscribed: boolean;
                        unsubscribedAt: number | null;
                        /** @description Milliseconds since the Unix epoch. */
                        createdAt: number;
                        /** @description Milliseconds since the Unix epoch. */
                        updatedAt: number;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "customers.list": {
        parameters: {
            query?: {
                limit?: number;
                cursor?: string;
            };
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        customers: {
                            id: string;
                            email: string | null;
                            attributes: {
                                [key: string]: string | number | boolean | null;
                            };
                            unsubscribed: boolean;
                            unsubscribedAt: number | null;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Milliseconds since the Unix epoch. */
                            updatedAt: number;
                        }[];
                        /** @description Pass it as `cursor` to read the next page; null on the last page. */
                        nextCursor: string | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "customers.unsubscribe": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        email: string | null;
                        attributes: {
                            [key: string]: string | number | boolean | null;
                        };
                        unsubscribed: boolean;
                        unsubscribedAt: number | null;
                        /** @description Milliseconds since the Unix epoch. */
                        createdAt: number;
                        /** @description Milliseconds since the Unix epoch. */
                        updatedAt: number;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "events.list": {
        parameters: {
            query?: {
                customerId?: string;
                limit?: number;
                cursor?: string;
            };
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        events: {
                            id: string;
                            /** @description The customer's external ID. */
                            customerId: string;
                            name: string;
                            /** @description The event's properties; null when their JSON is longer than 2048 characters. */
                            properties: {
                                [key: string]: string | number | boolean | null;
                            } | null;
                            /** @description Whether the properties were left out for their size (then `properties` is null). */
                            propertiesOmitted: boolean;
                            /** @description Milliseconds since the Unix epoch. */
                            receivedAt: number;
                        }[];
                        /** @description Pass it as `cursor` to read the next page; null on the last page. */
                        nextCursor: string | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "events.track": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @description The customer's `id`, as customers.upsert saved it. */
                    customerId: string;
                    /** @description The event's name, such as user.signed_up: each live workflow whose trigger names it exactly starts a run, unless the customer's earlier run of that workflow is still going. */
                    name: string;
                    /** @description Data about the event: string, number, boolean, or null values, not objects or arrays. Workflow steps do not read them yet. */
                    properties?: {
                        [key: string]: string | number | boolean | null;
                    };
                    /** @description A key unique to this event in the project, such as signup-user_123: a call again with it, for any existing customer, records nothing new and returns the first event's ID with duplicate true. */
                    idempotencyKey?: string;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        eventId: string;
                        duplicate: boolean;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "workflows.get": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        name: string;
                        /** @enum {string} */
                        status: "draft" | "active" | "stopped";
                        /** @description The last version saved, whose definition this is. */
                        latestVersion: number;
                        /** @description The version new runs start on; null until the workflow is first activated. */
                        liveVersion: number | null;
                        activationEpoch: number;
                        /** @enum {string} */
                        reentryPolicy: "no-while-active";
                        /** @description The workflow's own open and click tracking, changed by an admin with workflows.setTracking and applied at once, without a new version. It can only turn tracking off: true follows the project's settings (projects.getTracking), and a send step's tracking or a customer's trackingOptOut attribute can still turn it off for a message. */
                        tracking: {
                            /** @description false: open tracking is off for this workflow; true: it follows the project, so it is on only if the project's is. */
                            opens: boolean;
                            /** @description false: click tracking is off for this workflow; true: it follows the project, so it is on only if the project's is. */
                            clicks: boolean;
                        };
                        /** @description The pause of the workflow's sending, set by workflows.pause and cleared only by workflows.resume; null while not paused. While paused, its runs keep running and each message they reach waits as waiting:paused instead of being sent; a message still waiting 72 hours after it first waited is skipped as skipped:paused. sending.pause pauses every workflow's sending at once, whatever this says (sending.get). */
                        paused: {
                            /** @description When the workflow was paused. */
                            at: number;
                            /** @description Who paused it. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            };
                        } | null;
                        definition: {
                            /** @description A once trigger sends once at its local date and minute to the recipients selected from the project's customers. The server pins their selection when saved. An event trigger starts a run for a customer each time events.track records this event's name for them while a version is live, unless their earlier run of this workflow is still going; names are compared exactly. */
                            trigger: {
                                /** @constant */
                                type: "event";
                                event: string;
                            } | {
                                /** @constant */
                                type: "once";
                                at: string;
                                timezone: string;
                                recipients: ({
                                    inAudience: string;
                                } | {
                                    customers: string[];
                                }) | {
                                    customerCount: number;
                                };
                            };
                            /** @description Each step's id is unique in the workflow. Without a graph, steps run in this order. With a graph, transitions determine the order. */
                            steps: ({
                                id: string;
                                /** @constant */
                                type: "delay";
                                /** @description How long to wait, in whole seconds: 3600 is an hour, 86400 a day. */
                                seconds: number;
                            } | {
                                id: string;
                                /** @constant */
                                type: "condition";
                                /** @description The name of a customer attribute, as customers.upsert saved it. */
                                attribute: string;
                                /** @enum {string} */
                                operator: "equals" | "not_equals" | "exists" | "not_exists";
                                /** @description With equals and not_equals only; compared with the attribute's value exactly, type included: "1" does not equal 1. */
                                value?: string | number | boolean;
                            } | {
                                id: string;
                                /** @constant */
                                type: "send_email";
                                /** @description A bare address, such as hello@yourdomain.example, at a verified sending domain of the workspace; no display name. */
                                from: string;
                                /** @description One line. Variables are filled in as in `body`; a value's line breaks, control characters, and bidirectional formatting characters become spaces, and the subject as filled in is cut at 998 characters. */
                                subject: string;
                                /** @description The plain-text part: HTML tags here reach the recipient as literal text, so put HTML in `html`. Output tags are filled in for the customer when the email is sent: {{ customer.KEY }} or {{ customer["KEY"] }} is an attribute, the brackets for a key that is not a plain name (letters, digits, _ and -); {{ customer.email }} and {{ customer.id }} are the customer's own, so attributes of those names cannot be read; {{ event.KEY }} or {{ event["KEY"] }} is a property of the event that started the run; and {{ "text" }} writes the quoted text, such as {{ "{{" }} for a literal {{. A variable may have | default: "…" for a value that is absent, null, false or empty; without one a missing value outputs nothing. A quoted string cannot hold a }. Any other tag with something in it, a {{ that is not closed by }}, Handlebars' {{{ }}}, or more than 200 tags, is a validation_error; an empty {{ }} and {% %} tags are sent as written. If the text or html as filled in is longer than 500,000 characters, the message is skipped (content_too_large). */
                                body: string;
                                /** @description Optional HTML part beside the text body (multipart/alternative). Without this part the email is text only, and no opens or clicks are tracked: the open pixel and tracked links go in it only. Variables are filled in as in `body`, and everything a tag outputs is HTML-escaped. A tag goes in text between tags, or in a quoted href of <a>, src of <img>, alt, title, aria-label, width, or height attribute; anywhere else, comments, <title>, <style> and other attributes included, it is a validation_error. So is any tag in an html that holds <svg>, <math>, <noscript>, <select>, <template>, or another element around which mail clients read markup differently, and one in a URL whose own text is a javascript:, vbscript: or data: URL or does not show its scheme, such as one with &eacute; before its first / or ?. A variable that makes such a URL outputs nothing. In a URL a value's spaces become %20 and nothing else is percent-encoded. A tracked link holds its whole URL, so add data-cl-no-track to an <a> whose href holds a secret, such as a sign-in or password-reset link. An html that is blank as filled in is left out. */
                                html?: string;
                                /** @description Optional: { opens: false } and/or { clicks: false } turns that tracking off for this step's messages. Only false is accepted; without it the step follows the workflow's and the project's tracking settings (workflows.setTracking, projects.setTracking). */
                                tracking?: {
                                    /** @constant */
                                    opens?: false;
                                    /** @constant */
                                    clicks?: false;
                                };
                            } | {
                                id: string;
                                /** @constant */
                                type: "exit";
                            } | {
                                id: string;
                                /** @constant */
                                type: "if_else";
                                /**
                                 * @description Whether all or any of the conditions must match.
                                 * @enum {string}
                                 */
                                match: "all" | "any";
                                conditions: {
                                    /** @constant */
                                    source: "attribute";
                                    /** @description The name of a customer attribute, as customers.upsert saved it. */
                                    attribute: string;
                                    /** @enum {string} */
                                    operator: "equals" | "not_equals" | "exists" | "not_exists";
                                    /** @description With equals and not_equals only; compared with the attribute's value exactly, type included: "1" does not equal 1. */
                                    value?: string | number | boolean;
                                }[];
                            })[];
                            /** @description Optional explicit graph. Continuing steps specify next; if_else specifies yes and no; exit has no transition. Null targets complete the run. The graph must be a tree rooted at entryStepId. */
                            graph?: {
                                /** @constant */
                                version: 1;
                                entryStepId: string;
                                transitions: {
                                    [key: string]: {
                                        next: string | null;
                                    } | {
                                        yes: string | null;
                                        no: string | null;
                                    };
                                };
                            };
                        };
                        /** @description Milliseconds since the Unix epoch. */
                        createdAt: number;
                        /** @description Milliseconds since the Unix epoch. */
                        updatedAt: number;
                        /** @description The live one-time occurrence and its pinned version. selected counts eligible customers found so far. */
                        schedule?: {
                            version: number;
                            /** @description Milliseconds since the Unix epoch. */
                            fireAt: number;
                            /** @enum {string} */
                            status: "scheduled" | "selecting" | "sending" | "completed" | "superseded" | "cancelled" | "missed_window" | "recipient_cap" | "failed";
                            selected: number;
                        };
                        /** @description The pending approval the latest version awaits before it goes live, as sendApprovals.get reports it; null when none is pending (never requested, decided, expired, or superseded). */
                        pendingApproval: {
                            id: string;
                            workflowId: string;
                            /** @description The workflow version the approval lets go live. */
                            version: number;
                            /** @description SHA-256 of the version's RFC 8785 canonical definition, which the approval binds. */
                            definitionHash: string;
                            /** @enum {string} */
                            reentryPolicy: "no-while-active";
                            /**
                             * @description expired: not decided within its lifetime; superseded: the workflow has a newer latest version. Only a pending approval can be decided, by an approver through their link.
                             * @enum {string}
                             */
                            status: "pending" | "approved" | "declined" | "cancelled" | "expired" | "superseded";
                            /** @description Milliseconds since the Unix epoch. */
                            requestedAt: number;
                            /** @description Milliseconds since the Unix epoch. */
                            expiresAt: number;
                            /** @description The ID of the approver who decided: their user ID, where the workspace's admins are the approvers; null while undecided. */
                            decidedBy: string | null;
                            decidedAt: number | null;
                        } | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "workflows.upsert": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @description A name for people, on one line. */
                    name: string;
                    definition: {
                        /** @description A once trigger sends once at its local date and minute to the recipients selected from the project's customers. The server pins their selection when saved. An event trigger starts a run for a customer each time events.track records this event's name for them while a version is live, unless their earlier run of this workflow is still going; names are compared exactly. */
                        trigger: {
                            /** @constant */
                            type: "event";
                            event: string;
                        } | {
                            /** @constant */
                            type: "once";
                            at: string;
                            timezone: string;
                            recipients: ({
                                inAudience: string;
                            } | {
                                customers: string[];
                            }) | {
                                customerCount: number;
                            };
                        };
                        /** @description Each step's id is unique in the workflow. Without a graph, steps run in this order. With a graph, transitions determine the order. */
                        steps: ({
                            id: string;
                            /** @constant */
                            type: "delay";
                            /** @description How long to wait, in whole seconds: 3600 is an hour, 86400 a day. */
                            seconds: number;
                        } | {
                            id: string;
                            /** @constant */
                            type: "condition";
                            /** @description The name of a customer attribute, as customers.upsert saved it. */
                            attribute: string;
                            /** @enum {string} */
                            operator: "equals" | "not_equals" | "exists" | "not_exists";
                            /** @description With equals and not_equals only; compared with the attribute's value exactly, type included: "1" does not equal 1. */
                            value?: string | number | boolean;
                        } | {
                            id: string;
                            /** @constant */
                            type: "send_email";
                            /** @description A bare address, such as hello@yourdomain.example, at a verified sending domain of the workspace; no display name. */
                            from: string;
                            /** @description One line. Variables are filled in as in `body`; a value's line breaks, control characters, and bidirectional formatting characters become spaces, and the subject as filled in is cut at 998 characters. */
                            subject: string;
                            /** @description The plain-text part: HTML tags here reach the recipient as literal text, so put HTML in `html`. Output tags are filled in for the customer when the email is sent: {{ customer.KEY }} or {{ customer["KEY"] }} is an attribute, the brackets for a key that is not a plain name (letters, digits, _ and -); {{ customer.email }} and {{ customer.id }} are the customer's own, so attributes of those names cannot be read; {{ event.KEY }} or {{ event["KEY"] }} is a property of the event that started the run; and {{ "text" }} writes the quoted text, such as {{ "{{" }} for a literal {{. A variable may have | default: "…" for a value that is absent, null, false or empty; without one a missing value outputs nothing. A quoted string cannot hold a }. Any other tag with something in it, a {{ that is not closed by }}, Handlebars' {{{ }}}, or more than 200 tags, is a validation_error; an empty {{ }} and {% %} tags are sent as written. If the text or html as filled in is longer than 500,000 characters, the message is skipped (content_too_large). */
                            body: string;
                            /** @description Optional HTML part beside the text body (multipart/alternative). Without this part the email is text only, and no opens or clicks are tracked: the open pixel and tracked links go in it only. Variables are filled in as in `body`, and everything a tag outputs is HTML-escaped. A tag goes in text between tags, or in a quoted href of <a>, src of <img>, alt, title, aria-label, width, or height attribute; anywhere else, comments, <title>, <style> and other attributes included, it is a validation_error. So is any tag in an html that holds <svg>, <math>, <noscript>, <select>, <template>, or another element around which mail clients read markup differently, and one in a URL whose own text is a javascript:, vbscript: or data: URL or does not show its scheme, such as one with &eacute; before its first / or ?. A variable that makes such a URL outputs nothing. In a URL a value's spaces become %20 and nothing else is percent-encoded. A tracked link holds its whole URL, so add data-cl-no-track to an <a> whose href holds a secret, such as a sign-in or password-reset link. An html that is blank as filled in is left out. */
                            html?: string;
                            /** @description Optional: { opens: false } and/or { clicks: false } turns that tracking off for this step's messages. Only false is accepted; without it the step follows the workflow's and the project's tracking settings (workflows.setTracking, projects.setTracking). */
                            tracking?: {
                                /** @constant */
                                opens?: false;
                                /** @constant */
                                clicks?: false;
                            };
                        } | {
                            id: string;
                            /** @constant */
                            type: "exit";
                        } | {
                            id: string;
                            /** @constant */
                            type: "if_else";
                            /**
                             * @description Whether all or any of the conditions must match.
                             * @enum {string}
                             */
                            match: "all" | "any";
                            conditions: {
                                /** @constant */
                                source: "attribute";
                                /** @description The name of a customer attribute, as customers.upsert saved it. */
                                attribute: string;
                                /** @enum {string} */
                                operator: "equals" | "not_equals" | "exists" | "not_exists";
                                /** @description With equals and not_equals only; compared with the attribute's value exactly, type included: "1" does not equal 1. */
                                value?: string | number | boolean;
                            }[];
                        })[];
                        /** @description Optional explicit graph. Continuing steps specify next; if_else specifies yes and no; exit has no transition. Null targets complete the run. The graph must be a tree rooted at entryStepId. */
                        graph?: {
                            /** @constant */
                            version: 1;
                            entryStepId: string;
                            transitions: {
                                [key: string]: {
                                    next: string | null;
                                } | {
                                    yes: string | null;
                                    no: string | null;
                                };
                            };
                        };
                    };
                    /** @description The latest version the caller based this save on (0 for a workflow it creates); omit it to save whatever the latest version is. */
                    expectedLatestVersion?: number;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        name: string;
                        /** @enum {string} */
                        status: "draft" | "active" | "stopped";
                        /** @description The last version saved, whose definition this is. */
                        latestVersion: number;
                        /** @description The version new runs start on; null until the workflow is first activated. */
                        liveVersion: number | null;
                        activationEpoch: number;
                        /** @enum {string} */
                        reentryPolicy: "no-while-active";
                        /** @description The workflow's own open and click tracking, changed by an admin with workflows.setTracking and applied at once, without a new version. It can only turn tracking off: true follows the project's settings (projects.getTracking), and a send step's tracking or a customer's trackingOptOut attribute can still turn it off for a message. */
                        tracking: {
                            /** @description false: open tracking is off for this workflow; true: it follows the project, so it is on only if the project's is. */
                            opens: boolean;
                            /** @description false: click tracking is off for this workflow; true: it follows the project, so it is on only if the project's is. */
                            clicks: boolean;
                        };
                        /** @description The pause of the workflow's sending, set by workflows.pause and cleared only by workflows.resume; null while not paused. While paused, its runs keep running and each message they reach waits as waiting:paused instead of being sent; a message still waiting 72 hours after it first waited is skipped as skipped:paused. sending.pause pauses every workflow's sending at once, whatever this says (sending.get). */
                        paused: {
                            /** @description When the workflow was paused. */
                            at: number;
                            /** @description Who paused it. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            };
                        } | null;
                        definition: {
                            /** @description A once trigger sends once at its local date and minute to the recipients selected from the project's customers. The server pins their selection when saved. An event trigger starts a run for a customer each time events.track records this event's name for them while a version is live, unless their earlier run of this workflow is still going; names are compared exactly. */
                            trigger: {
                                /** @constant */
                                type: "event";
                                event: string;
                            } | {
                                /** @constant */
                                type: "once";
                                at: string;
                                timezone: string;
                                recipients: ({
                                    inAudience: string;
                                } | {
                                    customers: string[];
                                }) | {
                                    customerCount: number;
                                };
                            };
                            /** @description Each step's id is unique in the workflow. Without a graph, steps run in this order. With a graph, transitions determine the order. */
                            steps: ({
                                id: string;
                                /** @constant */
                                type: "delay";
                                /** @description How long to wait, in whole seconds: 3600 is an hour, 86400 a day. */
                                seconds: number;
                            } | {
                                id: string;
                                /** @constant */
                                type: "condition";
                                /** @description The name of a customer attribute, as customers.upsert saved it. */
                                attribute: string;
                                /** @enum {string} */
                                operator: "equals" | "not_equals" | "exists" | "not_exists";
                                /** @description With equals and not_equals only; compared with the attribute's value exactly, type included: "1" does not equal 1. */
                                value?: string | number | boolean;
                            } | {
                                id: string;
                                /** @constant */
                                type: "send_email";
                                /** @description A bare address, such as hello@yourdomain.example, at a verified sending domain of the workspace; no display name. */
                                from: string;
                                /** @description One line. Variables are filled in as in `body`; a value's line breaks, control characters, and bidirectional formatting characters become spaces, and the subject as filled in is cut at 998 characters. */
                                subject: string;
                                /** @description The plain-text part: HTML tags here reach the recipient as literal text, so put HTML in `html`. Output tags are filled in for the customer when the email is sent: {{ customer.KEY }} or {{ customer["KEY"] }} is an attribute, the brackets for a key that is not a plain name (letters, digits, _ and -); {{ customer.email }} and {{ customer.id }} are the customer's own, so attributes of those names cannot be read; {{ event.KEY }} or {{ event["KEY"] }} is a property of the event that started the run; and {{ "text" }} writes the quoted text, such as {{ "{{" }} for a literal {{. A variable may have | default: "…" for a value that is absent, null, false or empty; without one a missing value outputs nothing. A quoted string cannot hold a }. Any other tag with something in it, a {{ that is not closed by }}, Handlebars' {{{ }}}, or more than 200 tags, is a validation_error; an empty {{ }} and {% %} tags are sent as written. If the text or html as filled in is longer than 500,000 characters, the message is skipped (content_too_large). */
                                body: string;
                                /** @description Optional HTML part beside the text body (multipart/alternative). Without this part the email is text only, and no opens or clicks are tracked: the open pixel and tracked links go in it only. Variables are filled in as in `body`, and everything a tag outputs is HTML-escaped. A tag goes in text between tags, or in a quoted href of <a>, src of <img>, alt, title, aria-label, width, or height attribute; anywhere else, comments, <title>, <style> and other attributes included, it is a validation_error. So is any tag in an html that holds <svg>, <math>, <noscript>, <select>, <template>, or another element around which mail clients read markup differently, and one in a URL whose own text is a javascript:, vbscript: or data: URL or does not show its scheme, such as one with &eacute; before its first / or ?. A variable that makes such a URL outputs nothing. In a URL a value's spaces become %20 and nothing else is percent-encoded. A tracked link holds its whole URL, so add data-cl-no-track to an <a> whose href holds a secret, such as a sign-in or password-reset link. An html that is blank as filled in is left out. */
                                html?: string;
                                /** @description Optional: { opens: false } and/or { clicks: false } turns that tracking off for this step's messages. Only false is accepted; without it the step follows the workflow's and the project's tracking settings (workflows.setTracking, projects.setTracking). */
                                tracking?: {
                                    /** @constant */
                                    opens?: false;
                                    /** @constant */
                                    clicks?: false;
                                };
                            } | {
                                id: string;
                                /** @constant */
                                type: "exit";
                            } | {
                                id: string;
                                /** @constant */
                                type: "if_else";
                                /**
                                 * @description Whether all or any of the conditions must match.
                                 * @enum {string}
                                 */
                                match: "all" | "any";
                                conditions: {
                                    /** @constant */
                                    source: "attribute";
                                    /** @description The name of a customer attribute, as customers.upsert saved it. */
                                    attribute: string;
                                    /** @enum {string} */
                                    operator: "equals" | "not_equals" | "exists" | "not_exists";
                                    /** @description With equals and not_equals only; compared with the attribute's value exactly, type included: "1" does not equal 1. */
                                    value?: string | number | boolean;
                                }[];
                            })[];
                            /** @description Optional explicit graph. Continuing steps specify next; if_else specifies yes and no; exit has no transition. Null targets complete the run. The graph must be a tree rooted at entryStepId. */
                            graph?: {
                                /** @constant */
                                version: 1;
                                entryStepId: string;
                                transitions: {
                                    [key: string]: {
                                        next: string | null;
                                    } | {
                                        yes: string | null;
                                        no: string | null;
                                    };
                                };
                            };
                        };
                        /** @description Milliseconds since the Unix epoch. */
                        createdAt: number;
                        /** @description Milliseconds since the Unix epoch. */
                        updatedAt: number;
                        /** @description Warnings on the saved definition's send steps, in step order. body_looks_like_html: the step has no html and its body has HTML tags, which the recipient sees as written; put the HTML in html and keep body as plain text. tracking_needs_html: the step has no html while it tracks opens or clicks, by the project's and the workflow's tracking settings as they are now and the step's own tracking, and nothing can be tracked without an html; add an html, or turn the step's tracking off for a deliberately plain-text email. template_syntax_sent_as_written: the step's subject, body, or html has a Liquid or Jinja tag such as {% if %}, which the recipient sees as written, since only output tags such as {{ customer.first_name }} are filled in; write the text every recipient should read. None refuses the save or the activation. */
                        warnings: {
                            stepId: string;
                            /** @enum {string} */
                            code: "body_looks_like_html" | "tracking_needs_html" | "template_syntax_sent_as_written";
                        }[];
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "workflows.activate": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": {
                    /** @description The token from a `confirmation_required` answer to the same call, to commit what it previewed. */
                    confirmation?: string;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /**
                         * @description confirmation_required: nothing changed; `preview` shows what would be sent and `confirmation` holds the token. done: the call ran, and `result` holds its result.
                         * @enum {string}
                         */
                        status: "confirmation_required" | "done";
                        /** @description With confirmation_required: who would be sent what. Show it to the user. */
                        preview?: {
                            /** @description The action the preview is of; its token confirms only that action. */
                            action: string;
                            workflow?: {
                                id: string;
                                name: string;
                                /** @description The version that would go live; for a resume, which changes no version, the live version. */
                                version: number;
                                /** @description The version live now; null if none. */
                                liveVersion: number | null;
                            };
                            recipients: {
                                /** @description Whether the counts are exact; an estimate can change before mail is sent. */
                                exact: boolean;
                                /** @description Milliseconds since the Unix epoch. */
                                scheduledAt?: number;
                                localTime?: string;
                                audience?: string;
                                timezone?: string;
                                triggerEvent?: string;
                                /** @description An estimate for an event-triggered workflow: the customers who had its trigger event in the last 30 days. */
                                customersWithTriggerEventLast30Days?: number;
                            };
                            /** @description Each send step's sender, subject, body, and html (when it has one) as written; show them as text, the html as its source, never rendered. */
                            sends: {
                                stepId: string;
                                from: string;
                                subject: string;
                                body: string;
                                html?: string;
                                /** @description The branch decisions, in order, that a run must take to reach this email. */
                                branchPath?: {
                                    stepId: string;
                                    /** @enum {string} */
                                    branch: "yes" | "no";
                                }[];
                                /** @description The warnings on this send step. body_looks_like_html: the step has no html and its body has HTML tags, which the recipient sees as written; put the HTML in html and keep body as plain text. tracking_needs_html: the step has no html while it tracks opens or clicks, by the project's and the workflow's tracking settings as they are now and the step's own tracking, and nothing can be tracked without an html; add an html, or turn the step's tracking off for a deliberately plain-text email. template_syntax_sent_as_written: the step's subject, body, or html has a Liquid or Jinja tag such as {% if %}, which the recipient sees as written, since only output tags such as {{ customer.first_name }} are filled in; write the text every recipient should read. None refuses the save or the activation. */
                                warnings: ("body_looks_like_html" | "tracking_needs_html" | "template_syntax_sent_as_written")[];
                            }[];
                            /** @description Whether the workspace requires send approval (off by default). True: the confirmed call creates a send approval that a person decides through a link before anything is sent. False: the confirmed call makes the version live at once. Always false for a resume, which needs no approval since the live version does not change. */
                            approvalRequired: boolean;
                            /** @description sender_not_verified: a send step's from domain is not a verified sending domain, so the confirmed call is refused until it is. body_looks_like_html, tracking_needs_html, and template_syntax_sent_as_written: at least one send step has that warning, named in its `sends` entry; they do not refuse the confirmed call. Only sender_not_verified refuses it; more codes may be added, so treat a code you do not know as one that does not refuse. */
                            warnings: ("sender_not_verified" | "body_looks_like_html" | "tracking_needs_html" | "template_syntax_sent_as_written")[];
                            /** @description For a resume: the held mail it releases. Each released message is checked again before it is sent, so one whose customer unsubscribed or whose sender is no longer verified is skipped; `sends` is empty. */
                            held?: {
                                /** @description The messages the pause holds, which the confirmed call releases to be sent. */
                                messages: number;
                            };
                        };
                        /** @description With confirmation_required: the token that confirms this preview. */
                        confirmation?: {
                            /** @description Pass it as `confirmation` in the same call, once. */
                            token: string;
                            /** @description Milliseconds since the Unix epoch. */
                            expiresAt: number;
                        };
                        /** @description With done: the action's result. */
                        result?: {
                            id: string;
                            name: string;
                            /** @enum {string} */
                            status: "draft" | "active" | "stopped";
                            /** @description The last version saved, whose definition this is. */
                            latestVersion: number;
                            /** @description The version new runs start on; null until the workflow is first activated. */
                            liveVersion: number | null;
                            activationEpoch: number;
                            /** @enum {string} */
                            reentryPolicy: "no-while-active";
                            /** @description The workflow's own open and click tracking, changed by an admin with workflows.setTracking and applied at once, without a new version. It can only turn tracking off: true follows the project's settings (projects.getTracking), and a send step's tracking or a customer's trackingOptOut attribute can still turn it off for a message. */
                            tracking: {
                                /** @description false: open tracking is off for this workflow; true: it follows the project, so it is on only if the project's is. */
                                opens: boolean;
                                /** @description false: click tracking is off for this workflow; true: it follows the project, so it is on only if the project's is. */
                                clicks: boolean;
                            };
                            /** @description The pause of the workflow's sending, set by workflows.pause and cleared only by workflows.resume; null while not paused. While paused, its runs keep running and each message they reach waits as waiting:paused instead of being sent; a message still waiting 72 hours after it first waited is skipped as skipped:paused. sending.pause pauses every workflow's sending at once, whatever this says (sending.get). */
                            paused: {
                                /** @description When the workflow was paused. */
                                at: number;
                                /** @description Who paused it. */
                                by: {
                                    /** @constant */
                                    kind: "project_key";
                                    /** @description The API key's ID. */
                                    id: string;
                                } | {
                                    /** @constant */
                                    kind: "user";
                                    /** @description The signed-in user's ID. */
                                    id: string;
                                } | {
                                    /** @constant */
                                    kind: "grant";
                                    /** @description The MCP connection's grant ID. */
                                    id: string;
                                    /** @description The user whose connection it is. */
                                    userId: string;
                                };
                            } | null;
                            definition: {
                                /** @description A once trigger sends once at its local date and minute to the recipients selected from the project's customers. The server pins their selection when saved. An event trigger starts a run for a customer each time events.track records this event's name for them while a version is live, unless their earlier run of this workflow is still going; names are compared exactly. */
                                trigger: {
                                    /** @constant */
                                    type: "event";
                                    event: string;
                                } | {
                                    /** @constant */
                                    type: "once";
                                    at: string;
                                    timezone: string;
                                    recipients: ({
                                        inAudience: string;
                                    } | {
                                        customers: string[];
                                    }) | {
                                        customerCount: number;
                                    };
                                };
                                /** @description Each step's id is unique in the workflow. Without a graph, steps run in this order. With a graph, transitions determine the order. */
                                steps: ({
                                    id: string;
                                    /** @constant */
                                    type: "delay";
                                    /** @description How long to wait, in whole seconds: 3600 is an hour, 86400 a day. */
                                    seconds: number;
                                } | {
                                    id: string;
                                    /** @constant */
                                    type: "condition";
                                    /** @description The name of a customer attribute, as customers.upsert saved it. */
                                    attribute: string;
                                    /** @enum {string} */
                                    operator: "equals" | "not_equals" | "exists" | "not_exists";
                                    /** @description With equals and not_equals only; compared with the attribute's value exactly, type included: "1" does not equal 1. */
                                    value?: string | number | boolean;
                                } | {
                                    id: string;
                                    /** @constant */
                                    type: "send_email";
                                    /** @description A bare address, such as hello@yourdomain.example, at a verified sending domain of the workspace; no display name. */
                                    from: string;
                                    /** @description One line. Variables are filled in as in `body`; a value's line breaks, control characters, and bidirectional formatting characters become spaces, and the subject as filled in is cut at 998 characters. */
                                    subject: string;
                                    /** @description The plain-text part: HTML tags here reach the recipient as literal text, so put HTML in `html`. Output tags are filled in for the customer when the email is sent: {{ customer.KEY }} or {{ customer["KEY"] }} is an attribute, the brackets for a key that is not a plain name (letters, digits, _ and -); {{ customer.email }} and {{ customer.id }} are the customer's own, so attributes of those names cannot be read; {{ event.KEY }} or {{ event["KEY"] }} is a property of the event that started the run; and {{ "text" }} writes the quoted text, such as {{ "{{" }} for a literal {{. A variable may have | default: "…" for a value that is absent, null, false or empty; without one a missing value outputs nothing. A quoted string cannot hold a }. Any other tag with something in it, a {{ that is not closed by }}, Handlebars' {{{ }}}, or more than 200 tags, is a validation_error; an empty {{ }} and {% %} tags are sent as written. If the text or html as filled in is longer than 500,000 characters, the message is skipped (content_too_large). */
                                    body: string;
                                    /** @description Optional HTML part beside the text body (multipart/alternative). Without this part the email is text only, and no opens or clicks are tracked: the open pixel and tracked links go in it only. Variables are filled in as in `body`, and everything a tag outputs is HTML-escaped. A tag goes in text between tags, or in a quoted href of <a>, src of <img>, alt, title, aria-label, width, or height attribute; anywhere else, comments, <title>, <style> and other attributes included, it is a validation_error. So is any tag in an html that holds <svg>, <math>, <noscript>, <select>, <template>, or another element around which mail clients read markup differently, and one in a URL whose own text is a javascript:, vbscript: or data: URL or does not show its scheme, such as one with &eacute; before its first / or ?. A variable that makes such a URL outputs nothing. In a URL a value's spaces become %20 and nothing else is percent-encoded. A tracked link holds its whole URL, so add data-cl-no-track to an <a> whose href holds a secret, such as a sign-in or password-reset link. An html that is blank as filled in is left out. */
                                    html?: string;
                                    /** @description Optional: { opens: false } and/or { clicks: false } turns that tracking off for this step's messages. Only false is accepted; without it the step follows the workflow's and the project's tracking settings (workflows.setTracking, projects.setTracking). */
                                    tracking?: {
                                        /** @constant */
                                        opens?: false;
                                        /** @constant */
                                        clicks?: false;
                                    };
                                } | {
                                    id: string;
                                    /** @constant */
                                    type: "exit";
                                } | {
                                    id: string;
                                    /** @constant */
                                    type: "if_else";
                                    /**
                                     * @description Whether all or any of the conditions must match.
                                     * @enum {string}
                                     */
                                    match: "all" | "any";
                                    conditions: {
                                        /** @constant */
                                        source: "attribute";
                                        /** @description The name of a customer attribute, as customers.upsert saved it. */
                                        attribute: string;
                                        /** @enum {string} */
                                        operator: "equals" | "not_equals" | "exists" | "not_exists";
                                        /** @description With equals and not_equals only; compared with the attribute's value exactly, type included: "1" does not equal 1. */
                                        value?: string | number | boolean;
                                    }[];
                                })[];
                                /** @description Optional explicit graph. Continuing steps specify next; if_else specifies yes and no; exit has no transition. Null targets complete the run. The graph must be a tree rooted at entryStepId. */
                                graph?: {
                                    /** @constant */
                                    version: 1;
                                    entryStepId: string;
                                    transitions: {
                                        [key: string]: {
                                            next: string | null;
                                        } | {
                                            yes: string | null;
                                            no: string | null;
                                        };
                                    };
                                };
                            };
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Milliseconds since the Unix epoch. */
                            updatedAt: number;
                            /** @description The pending approval the latest version awaits before it goes live; null when it went live without one. */
                            sendApproval: {
                                id: string;
                                workflowId: string;
                                /** @description The workflow version the approval lets go live. */
                                version: number;
                                /** @description SHA-256 of the version's RFC 8785 canonical definition, which the approval binds. */
                                definitionHash: string;
                                /** @enum {string} */
                                reentryPolicy: "no-while-active";
                                /**
                                 * @description expired: not decided within its lifetime; superseded: the workflow has a newer latest version. Only a pending approval can be decided, by an approver through their link.
                                 * @enum {string}
                                 */
                                status: "pending" | "approved" | "declined" | "cancelled" | "expired" | "superseded";
                                /** @description Milliseconds since the Unix epoch. */
                                requestedAt: number;
                                /** @description Milliseconds since the Unix epoch. */
                                expiresAt: number;
                                /** @description The ID of the approver who decided: their user ID, where the workspace's admins are the approvers; null while undecided. */
                                decidedBy: string | null;
                                decidedAt: number | null;
                            } | null;
                            /** @description Only with SEND_APPROVAL_DELIVERY=response (self-hosting and development), and only to a project API key: the approval link, instead of mailing it to the approvers. A signed-in session never gets it, since the dashboard never approves (ADR 0041). */
                            approvalLink?: string;
                        };
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description confirmation_invalid */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description sender_not_verified or no_approvers */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description rate_limited */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description approval_delivery_failed */
            502: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "workflows.cancelSchedule": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    version: number;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @constant */
                        status: "cancelled";
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "workflows.pause": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        name: string;
                        /** @enum {string} */
                        status: "draft" | "active" | "stopped";
                        /** @description The last version saved, whose definition this is. */
                        latestVersion: number;
                        /** @description The version new runs start on; null until the workflow is first activated. */
                        liveVersion: number | null;
                        activationEpoch: number;
                        /** @enum {string} */
                        reentryPolicy: "no-while-active";
                        /** @description The workflow's own open and click tracking, changed by an admin with workflows.setTracking and applied at once, without a new version. It can only turn tracking off: true follows the project's settings (projects.getTracking), and a send step's tracking or a customer's trackingOptOut attribute can still turn it off for a message. */
                        tracking: {
                            /** @description false: open tracking is off for this workflow; true: it follows the project, so it is on only if the project's is. */
                            opens: boolean;
                            /** @description false: click tracking is off for this workflow; true: it follows the project, so it is on only if the project's is. */
                            clicks: boolean;
                        };
                        /** @description The pause of the workflow's sending, set by workflows.pause and cleared only by workflows.resume; null while not paused. While paused, its runs keep running and each message they reach waits as waiting:paused instead of being sent; a message still waiting 72 hours after it first waited is skipped as skipped:paused. sending.pause pauses every workflow's sending at once, whatever this says (sending.get). */
                        paused: {
                            /** @description When the workflow was paused. */
                            at: number;
                            /** @description Who paused it. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            };
                        } | null;
                        definition: {
                            /** @description A once trigger sends once at its local date and minute to the recipients selected from the project's customers. The server pins their selection when saved. An event trigger starts a run for a customer each time events.track records this event's name for them while a version is live, unless their earlier run of this workflow is still going; names are compared exactly. */
                            trigger: {
                                /** @constant */
                                type: "event";
                                event: string;
                            } | {
                                /** @constant */
                                type: "once";
                                at: string;
                                timezone: string;
                                recipients: ({
                                    inAudience: string;
                                } | {
                                    customers: string[];
                                }) | {
                                    customerCount: number;
                                };
                            };
                            /** @description Each step's id is unique in the workflow. Without a graph, steps run in this order. With a graph, transitions determine the order. */
                            steps: ({
                                id: string;
                                /** @constant */
                                type: "delay";
                                /** @description How long to wait, in whole seconds: 3600 is an hour, 86400 a day. */
                                seconds: number;
                            } | {
                                id: string;
                                /** @constant */
                                type: "condition";
                                /** @description The name of a customer attribute, as customers.upsert saved it. */
                                attribute: string;
                                /** @enum {string} */
                                operator: "equals" | "not_equals" | "exists" | "not_exists";
                                /** @description With equals and not_equals only; compared with the attribute's value exactly, type included: "1" does not equal 1. */
                                value?: string | number | boolean;
                            } | {
                                id: string;
                                /** @constant */
                                type: "send_email";
                                /** @description A bare address, such as hello@yourdomain.example, at a verified sending domain of the workspace; no display name. */
                                from: string;
                                /** @description One line. Variables are filled in as in `body`; a value's line breaks, control characters, and bidirectional formatting characters become spaces, and the subject as filled in is cut at 998 characters. */
                                subject: string;
                                /** @description The plain-text part: HTML tags here reach the recipient as literal text, so put HTML in `html`. Output tags are filled in for the customer when the email is sent: {{ customer.KEY }} or {{ customer["KEY"] }} is an attribute, the brackets for a key that is not a plain name (letters, digits, _ and -); {{ customer.email }} and {{ customer.id }} are the customer's own, so attributes of those names cannot be read; {{ event.KEY }} or {{ event["KEY"] }} is a property of the event that started the run; and {{ "text" }} writes the quoted text, such as {{ "{{" }} for a literal {{. A variable may have | default: "…" for a value that is absent, null, false or empty; without one a missing value outputs nothing. A quoted string cannot hold a }. Any other tag with something in it, a {{ that is not closed by }}, Handlebars' {{{ }}}, or more than 200 tags, is a validation_error; an empty {{ }} and {% %} tags are sent as written. If the text or html as filled in is longer than 500,000 characters, the message is skipped (content_too_large). */
                                body: string;
                                /** @description Optional HTML part beside the text body (multipart/alternative). Without this part the email is text only, and no opens or clicks are tracked: the open pixel and tracked links go in it only. Variables are filled in as in `body`, and everything a tag outputs is HTML-escaped. A tag goes in text between tags, or in a quoted href of <a>, src of <img>, alt, title, aria-label, width, or height attribute; anywhere else, comments, <title>, <style> and other attributes included, it is a validation_error. So is any tag in an html that holds <svg>, <math>, <noscript>, <select>, <template>, or another element around which mail clients read markup differently, and one in a URL whose own text is a javascript:, vbscript: or data: URL or does not show its scheme, such as one with &eacute; before its first / or ?. A variable that makes such a URL outputs nothing. In a URL a value's spaces become %20 and nothing else is percent-encoded. A tracked link holds its whole URL, so add data-cl-no-track to an <a> whose href holds a secret, such as a sign-in or password-reset link. An html that is blank as filled in is left out. */
                                html?: string;
                                /** @description Optional: { opens: false } and/or { clicks: false } turns that tracking off for this step's messages. Only false is accepted; without it the step follows the workflow's and the project's tracking settings (workflows.setTracking, projects.setTracking). */
                                tracking?: {
                                    /** @constant */
                                    opens?: false;
                                    /** @constant */
                                    clicks?: false;
                                };
                            } | {
                                id: string;
                                /** @constant */
                                type: "exit";
                            } | {
                                id: string;
                                /** @constant */
                                type: "if_else";
                                /**
                                 * @description Whether all or any of the conditions must match.
                                 * @enum {string}
                                 */
                                match: "all" | "any";
                                conditions: {
                                    /** @constant */
                                    source: "attribute";
                                    /** @description The name of a customer attribute, as customers.upsert saved it. */
                                    attribute: string;
                                    /** @enum {string} */
                                    operator: "equals" | "not_equals" | "exists" | "not_exists";
                                    /** @description With equals and not_equals only; compared with the attribute's value exactly, type included: "1" does not equal 1. */
                                    value?: string | number | boolean;
                                }[];
                            })[];
                            /** @description Optional explicit graph. Continuing steps specify next; if_else specifies yes and no; exit has no transition. Null targets complete the run. The graph must be a tree rooted at entryStepId. */
                            graph?: {
                                /** @constant */
                                version: 1;
                                entryStepId: string;
                                transitions: {
                                    [key: string]: {
                                        next: string | null;
                                    } | {
                                        yes: string | null;
                                        no: string | null;
                                    };
                                };
                            };
                        };
                        /** @description Milliseconds since the Unix epoch. */
                        createdAt: number;
                        /** @description Milliseconds since the Unix epoch. */
                        updatedAt: number;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "workflows.resume": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": {
                    /** @description The token from a `confirmation_required` answer to the same call, to commit what it previewed. */
                    confirmation?: string;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /**
                         * @description confirmation_required: nothing changed; `preview` shows what would be sent and `confirmation` holds the token. done: the call ran, and `result` holds its result.
                         * @enum {string}
                         */
                        status: "confirmation_required" | "done";
                        /** @description With confirmation_required: who would be sent what. Show it to the user. */
                        preview?: {
                            /** @description The action the preview is of; its token confirms only that action. */
                            action: string;
                            workflow?: {
                                id: string;
                                name: string;
                                /** @description The version that would go live; for a resume, which changes no version, the live version. */
                                version: number;
                                /** @description The version live now; null if none. */
                                liveVersion: number | null;
                            };
                            recipients: {
                                /** @description Whether the counts are exact; an estimate can change before mail is sent. */
                                exact: boolean;
                                /** @description Milliseconds since the Unix epoch. */
                                scheduledAt?: number;
                                localTime?: string;
                                audience?: string;
                                timezone?: string;
                                triggerEvent?: string;
                                /** @description An estimate for an event-triggered workflow: the customers who had its trigger event in the last 30 days. */
                                customersWithTriggerEventLast30Days?: number;
                            };
                            /** @description Each send step's sender, subject, body, and html (when it has one) as written; show them as text, the html as its source, never rendered. */
                            sends: {
                                stepId: string;
                                from: string;
                                subject: string;
                                body: string;
                                html?: string;
                                /** @description The branch decisions, in order, that a run must take to reach this email. */
                                branchPath?: {
                                    stepId: string;
                                    /** @enum {string} */
                                    branch: "yes" | "no";
                                }[];
                                /** @description The warnings on this send step. body_looks_like_html: the step has no html and its body has HTML tags, which the recipient sees as written; put the HTML in html and keep body as plain text. tracking_needs_html: the step has no html while it tracks opens or clicks, by the project's and the workflow's tracking settings as they are now and the step's own tracking, and nothing can be tracked without an html; add an html, or turn the step's tracking off for a deliberately plain-text email. template_syntax_sent_as_written: the step's subject, body, or html has a Liquid or Jinja tag such as {% if %}, which the recipient sees as written, since only output tags such as {{ customer.first_name }} are filled in; write the text every recipient should read. None refuses the save or the activation. */
                                warnings: ("body_looks_like_html" | "tracking_needs_html" | "template_syntax_sent_as_written")[];
                            }[];
                            /** @description Whether the workspace requires send approval (off by default). True: the confirmed call creates a send approval that a person decides through a link before anything is sent. False: the confirmed call makes the version live at once. Always false for a resume, which needs no approval since the live version does not change. */
                            approvalRequired: boolean;
                            /** @description sender_not_verified: a send step's from domain is not a verified sending domain, so the confirmed call is refused until it is. body_looks_like_html, tracking_needs_html, and template_syntax_sent_as_written: at least one send step has that warning, named in its `sends` entry; they do not refuse the confirmed call. Only sender_not_verified refuses it; more codes may be added, so treat a code you do not know as one that does not refuse. */
                            warnings: ("sender_not_verified" | "body_looks_like_html" | "tracking_needs_html" | "template_syntax_sent_as_written")[];
                            /** @description For a resume: the held mail it releases. Each released message is checked again before it is sent, so one whose customer unsubscribed or whose sender is no longer verified is skipped; `sends` is empty. */
                            held?: {
                                /** @description The messages the pause holds, which the confirmed call releases to be sent. */
                                messages: number;
                            };
                        };
                        /** @description With confirmation_required: the token that confirms this preview. */
                        confirmation?: {
                            /** @description Pass it as `confirmation` in the same call, once. */
                            token: string;
                            /** @description Milliseconds since the Unix epoch. */
                            expiresAt: number;
                        };
                        /** @description With done: the action's result. */
                        result?: {
                            id: string;
                            name: string;
                            /** @enum {string} */
                            status: "draft" | "active" | "stopped";
                            /** @description The last version saved, whose definition this is. */
                            latestVersion: number;
                            /** @description The version new runs start on; null until the workflow is first activated. */
                            liveVersion: number | null;
                            activationEpoch: number;
                            /** @enum {string} */
                            reentryPolicy: "no-while-active";
                            /** @description The workflow's own open and click tracking, changed by an admin with workflows.setTracking and applied at once, without a new version. It can only turn tracking off: true follows the project's settings (projects.getTracking), and a send step's tracking or a customer's trackingOptOut attribute can still turn it off for a message. */
                            tracking: {
                                /** @description false: open tracking is off for this workflow; true: it follows the project, so it is on only if the project's is. */
                                opens: boolean;
                                /** @description false: click tracking is off for this workflow; true: it follows the project, so it is on only if the project's is. */
                                clicks: boolean;
                            };
                            /** @description The pause of the workflow's sending, set by workflows.pause and cleared only by workflows.resume; null while not paused. While paused, its runs keep running and each message they reach waits as waiting:paused instead of being sent; a message still waiting 72 hours after it first waited is skipped as skipped:paused. sending.pause pauses every workflow's sending at once, whatever this says (sending.get). */
                            paused: {
                                /** @description When the workflow was paused. */
                                at: number;
                                /** @description Who paused it. */
                                by: {
                                    /** @constant */
                                    kind: "project_key";
                                    /** @description The API key's ID. */
                                    id: string;
                                } | {
                                    /** @constant */
                                    kind: "user";
                                    /** @description The signed-in user's ID. */
                                    id: string;
                                } | {
                                    /** @constant */
                                    kind: "grant";
                                    /** @description The MCP connection's grant ID. */
                                    id: string;
                                    /** @description The user whose connection it is. */
                                    userId: string;
                                };
                            } | null;
                            definition: {
                                /** @description A once trigger sends once at its local date and minute to the recipients selected from the project's customers. The server pins their selection when saved. An event trigger starts a run for a customer each time events.track records this event's name for them while a version is live, unless their earlier run of this workflow is still going; names are compared exactly. */
                                trigger: {
                                    /** @constant */
                                    type: "event";
                                    event: string;
                                } | {
                                    /** @constant */
                                    type: "once";
                                    at: string;
                                    timezone: string;
                                    recipients: ({
                                        inAudience: string;
                                    } | {
                                        customers: string[];
                                    }) | {
                                        customerCount: number;
                                    };
                                };
                                /** @description Each step's id is unique in the workflow. Without a graph, steps run in this order. With a graph, transitions determine the order. */
                                steps: ({
                                    id: string;
                                    /** @constant */
                                    type: "delay";
                                    /** @description How long to wait, in whole seconds: 3600 is an hour, 86400 a day. */
                                    seconds: number;
                                } | {
                                    id: string;
                                    /** @constant */
                                    type: "condition";
                                    /** @description The name of a customer attribute, as customers.upsert saved it. */
                                    attribute: string;
                                    /** @enum {string} */
                                    operator: "equals" | "not_equals" | "exists" | "not_exists";
                                    /** @description With equals and not_equals only; compared with the attribute's value exactly, type included: "1" does not equal 1. */
                                    value?: string | number | boolean;
                                } | {
                                    id: string;
                                    /** @constant */
                                    type: "send_email";
                                    /** @description A bare address, such as hello@yourdomain.example, at a verified sending domain of the workspace; no display name. */
                                    from: string;
                                    /** @description One line. Variables are filled in as in `body`; a value's line breaks, control characters, and bidirectional formatting characters become spaces, and the subject as filled in is cut at 998 characters. */
                                    subject: string;
                                    /** @description The plain-text part: HTML tags here reach the recipient as literal text, so put HTML in `html`. Output tags are filled in for the customer when the email is sent: {{ customer.KEY }} or {{ customer["KEY"] }} is an attribute, the brackets for a key that is not a plain name (letters, digits, _ and -); {{ customer.email }} and {{ customer.id }} are the customer's own, so attributes of those names cannot be read; {{ event.KEY }} or {{ event["KEY"] }} is a property of the event that started the run; and {{ "text" }} writes the quoted text, such as {{ "{{" }} for a literal {{. A variable may have | default: "…" for a value that is absent, null, false or empty; without one a missing value outputs nothing. A quoted string cannot hold a }. Any other tag with something in it, a {{ that is not closed by }}, Handlebars' {{{ }}}, or more than 200 tags, is a validation_error; an empty {{ }} and {% %} tags are sent as written. If the text or html as filled in is longer than 500,000 characters, the message is skipped (content_too_large). */
                                    body: string;
                                    /** @description Optional HTML part beside the text body (multipart/alternative). Without this part the email is text only, and no opens or clicks are tracked: the open pixel and tracked links go in it only. Variables are filled in as in `body`, and everything a tag outputs is HTML-escaped. A tag goes in text between tags, or in a quoted href of <a>, src of <img>, alt, title, aria-label, width, or height attribute; anywhere else, comments, <title>, <style> and other attributes included, it is a validation_error. So is any tag in an html that holds <svg>, <math>, <noscript>, <select>, <template>, or another element around which mail clients read markup differently, and one in a URL whose own text is a javascript:, vbscript: or data: URL or does not show its scheme, such as one with &eacute; before its first / or ?. A variable that makes such a URL outputs nothing. In a URL a value's spaces become %20 and nothing else is percent-encoded. A tracked link holds its whole URL, so add data-cl-no-track to an <a> whose href holds a secret, such as a sign-in or password-reset link. An html that is blank as filled in is left out. */
                                    html?: string;
                                    /** @description Optional: { opens: false } and/or { clicks: false } turns that tracking off for this step's messages. Only false is accepted; without it the step follows the workflow's and the project's tracking settings (workflows.setTracking, projects.setTracking). */
                                    tracking?: {
                                        /** @constant */
                                        opens?: false;
                                        /** @constant */
                                        clicks?: false;
                                    };
                                } | {
                                    id: string;
                                    /** @constant */
                                    type: "exit";
                                } | {
                                    id: string;
                                    /** @constant */
                                    type: "if_else";
                                    /**
                                     * @description Whether all or any of the conditions must match.
                                     * @enum {string}
                                     */
                                    match: "all" | "any";
                                    conditions: {
                                        /** @constant */
                                        source: "attribute";
                                        /** @description The name of a customer attribute, as customers.upsert saved it. */
                                        attribute: string;
                                        /** @enum {string} */
                                        operator: "equals" | "not_equals" | "exists" | "not_exists";
                                        /** @description With equals and not_equals only; compared with the attribute's value exactly, type included: "1" does not equal 1. */
                                        value?: string | number | boolean;
                                    }[];
                                })[];
                                /** @description Optional explicit graph. Continuing steps specify next; if_else specifies yes and no; exit has no transition. Null targets complete the run. The graph must be a tree rooted at entryStepId. */
                                graph?: {
                                    /** @constant */
                                    version: 1;
                                    entryStepId: string;
                                    transitions: {
                                        [key: string]: {
                                            next: string | null;
                                        } | {
                                            yes: string | null;
                                            no: string | null;
                                        };
                                    };
                                };
                            };
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Milliseconds since the Unix epoch. */
                            updatedAt: number;
                        };
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description confirmation_invalid */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description rate_limited */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "workflows.list": {
        parameters: {
            query?: {
                limit?: number;
                order?: "updated" | "created";
                cursor?: string;
            };
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        workflows: {
                            id: string;
                            name: string;
                            /** @enum {string} */
                            status: "draft" | "active" | "stopped";
                            /** @description The last version saved, whose trigger this is. */
                            latestVersion: number;
                            /** @description The version new runs start on; null until the workflow is first activated. */
                            liveVersion: number | null;
                            activationEpoch: number;
                            /** @enum {string} */
                            reentryPolicy: "no-while-active";
                            /** @description The workflow's own open and click tracking, changed by an admin with workflows.setTracking and applied at once, without a new version. It can only turn tracking off: true follows the project's settings (projects.getTracking), and a send step's tracking or a customer's trackingOptOut attribute can still turn it off for a message. */
                            tracking: {
                                /** @description false: open tracking is off for this workflow; true: it follows the project, so it is on only if the project's is. */
                                opens: boolean;
                                /** @description false: click tracking is off for this workflow; true: it follows the project, so it is on only if the project's is. */
                                clicks: boolean;
                            };
                            /** @description The pause of the workflow's sending, set by workflows.pause and cleared only by workflows.resume; null while not paused. While paused, its runs keep running and each message they reach waits as waiting:paused instead of being sent; a message still waiting 72 hours after it first waited is skipped as skipped:paused. sending.pause pauses every workflow's sending at once, whatever this says (sending.get). */
                            paused: {
                                /** @description When the workflow was paused. */
                                at: number;
                                /** @description Who paused it. */
                                by: {
                                    /** @constant */
                                    kind: "project_key";
                                    /** @description The API key's ID. */
                                    id: string;
                                } | {
                                    /** @constant */
                                    kind: "user";
                                    /** @description The signed-in user's ID. */
                                    id: string;
                                } | {
                                    /** @constant */
                                    kind: "grant";
                                    /** @description The MCP connection's grant ID. */
                                    id: string;
                                    /** @description The user whose connection it is. */
                                    userId: string;
                                };
                            } | null;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Milliseconds since the Unix epoch. */
                            updatedAt: number;
                            /** @description The trigger of the latest version. */
                            trigger: {
                                /** @constant */
                                type: "event";
                                event: string;
                            } | {
                                /** @constant */
                                type: "once";
                                at: string;
                                timezone: string;
                                recipients: ({
                                    inAudience: string;
                                } | {
                                    customers: string[];
                                }) | {
                                    customerCount: number;
                                };
                            };
                            /** @description Whether the latest version has a send_email step. */
                            sendsEmail: boolean;
                            /** @description The live one-time occurrence and its pinned version. selected counts eligible customers found so far. */
                            schedule?: {
                                version: number;
                                /** @description Milliseconds since the Unix epoch. */
                                fireAt: number;
                                /** @enum {string} */
                                status: "scheduled" | "selecting" | "sending" | "completed" | "superseded" | "cancelled" | "missed_window" | "recipient_cap" | "failed";
                                selected: number;
                            };
                            /** @description The pending approval the latest version awaits before it goes live, as sendApprovals.get reports it; null when none is pending (never requested, decided, expired, or superseded). */
                            pendingApproval: {
                                id: string;
                                workflowId: string;
                                /** @description The workflow version the approval lets go live. */
                                version: number;
                                /** @description SHA-256 of the version's RFC 8785 canonical definition, which the approval binds. */
                                definitionHash: string;
                                /** @enum {string} */
                                reentryPolicy: "no-while-active";
                                /**
                                 * @description expired: not decided within its lifetime; superseded: the workflow has a newer latest version. Only a pending approval can be decided, by an approver through their link.
                                 * @enum {string}
                                 */
                                status: "pending" | "approved" | "declined" | "cancelled" | "expired" | "superseded";
                                /** @description Milliseconds since the Unix epoch. */
                                requestedAt: number;
                                /** @description Milliseconds since the Unix epoch. */
                                expiresAt: number;
                                /** @description The ID of the approver who decided: their user ID, where the workspace's admins are the approvers; null while undecided. */
                                decidedBy: string | null;
                                decidedAt: number | null;
                            } | null;
                        }[];
                        /** @description Pass it as `cursor` to read the next page; null on the last page. */
                        nextCursor?: string | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "workflows.listScheduleFailures": {
        parameters: {
            query?: {
                limit?: number;
                cursor?: string;
            };
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        failures: {
                            id: string;
                            workflowId: string;
                            name: string;
                            version: number;
                            fireAt: number;
                            /** @enum {string} */
                            status: "missed_window" | "recipient_cap" | "failed";
                        }[];
                        /** @description Pass it as `cursor` to read the next page; null on the last page. */
                        nextCursor: string | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "workflows.search": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    query: string;
                    /** @default 100 */
                    limit?: number;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        workflows: {
                            id: string;
                            name: string;
                        }[];
                        hasMore: boolean;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "workflows.setTracking": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @description false turns open tracking off for this workflow; true follows the project. */
                    opens: boolean;
                    /** @description false turns click tracking off for this workflow; true follows the project. */
                    clicks: boolean;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        workflowId: string;
                        /** @description The workflow's own open and click tracking, changed by an admin with workflows.setTracking and applied at once, without a new version. It can only turn tracking off: true follows the project's settings (projects.getTracking), and a send step's tracking or a customer's trackingOptOut attribute can still turn it off for a message. */
                        tracking: {
                            /** @description false: open tracking is off for this workflow; true: it follows the project, so it is on only if the project's is. */
                            opens: boolean;
                            /** @description false: click tracking is off for this workflow; true: it follows the project, so it is on only if the project's is. */
                            clicks: boolean;
                        };
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "workflows.listVersions": {
        parameters: {
            query?: {
                limit?: number;
            };
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        versions: {
                            workflowId: string;
                            version: number;
                            /** @description SHA-256 of the version's RFC 8785 canonical definition, which an approval binds. */
                            definitionHash: string;
                            /** @description Whether it has a send_email step. */
                            sendsEmail: boolean;
                            /** @description When the version was saved. */
                            createdAt: number;
                        }[];
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "workflows.getVersion": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
                version: number;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        workflowId: string;
                        version: number;
                        /** @description SHA-256 of the version's RFC 8785 canonical definition, which an approval binds. */
                        definitionHash: string;
                        /** @description Whether it has a send_email step. */
                        sendsEmail: boolean;
                        definition: {
                            /** @description A once trigger sends once at its local date and minute to the recipients selected from the project's customers. The server pins their selection when saved. An event trigger starts a run for a customer each time events.track records this event's name for them while a version is live, unless their earlier run of this workflow is still going; names are compared exactly. */
                            trigger: {
                                /** @constant */
                                type: "event";
                                event: string;
                            } | {
                                /** @constant */
                                type: "once";
                                at: string;
                                timezone: string;
                                recipients: ({
                                    inAudience: string;
                                } | {
                                    customers: string[];
                                }) | {
                                    customerCount: number;
                                };
                            };
                            /** @description Each step's id is unique in the workflow. Without a graph, steps run in this order. With a graph, transitions determine the order. */
                            steps: ({
                                id: string;
                                /** @constant */
                                type: "delay";
                                /** @description How long to wait, in whole seconds: 3600 is an hour, 86400 a day. */
                                seconds: number;
                            } | {
                                id: string;
                                /** @constant */
                                type: "condition";
                                /** @description The name of a customer attribute, as customers.upsert saved it. */
                                attribute: string;
                                /** @enum {string} */
                                operator: "equals" | "not_equals" | "exists" | "not_exists";
                                /** @description With equals and not_equals only; compared with the attribute's value exactly, type included: "1" does not equal 1. */
                                value?: string | number | boolean;
                            } | {
                                id: string;
                                /** @constant */
                                type: "send_email";
                                /** @description A bare address, such as hello@yourdomain.example, at a verified sending domain of the workspace; no display name. */
                                from: string;
                                /** @description One line. Variables are filled in as in `body`; a value's line breaks, control characters, and bidirectional formatting characters become spaces, and the subject as filled in is cut at 998 characters. */
                                subject: string;
                                /** @description The plain-text part: HTML tags here reach the recipient as literal text, so put HTML in `html`. Output tags are filled in for the customer when the email is sent: {{ customer.KEY }} or {{ customer["KEY"] }} is an attribute, the brackets for a key that is not a plain name (letters, digits, _ and -); {{ customer.email }} and {{ customer.id }} are the customer's own, so attributes of those names cannot be read; {{ event.KEY }} or {{ event["KEY"] }} is a property of the event that started the run; and {{ "text" }} writes the quoted text, such as {{ "{{" }} for a literal {{. A variable may have | default: "…" for a value that is absent, null, false or empty; without one a missing value outputs nothing. A quoted string cannot hold a }. Any other tag with something in it, a {{ that is not closed by }}, Handlebars' {{{ }}}, or more than 200 tags, is a validation_error; an empty {{ }} and {% %} tags are sent as written. If the text or html as filled in is longer than 500,000 characters, the message is skipped (content_too_large). */
                                body: string;
                                /** @description Optional HTML part beside the text body (multipart/alternative). Without this part the email is text only, and no opens or clicks are tracked: the open pixel and tracked links go in it only. Variables are filled in as in `body`, and everything a tag outputs is HTML-escaped. A tag goes in text between tags, or in a quoted href of <a>, src of <img>, alt, title, aria-label, width, or height attribute; anywhere else, comments, <title>, <style> and other attributes included, it is a validation_error. So is any tag in an html that holds <svg>, <math>, <noscript>, <select>, <template>, or another element around which mail clients read markup differently, and one in a URL whose own text is a javascript:, vbscript: or data: URL or does not show its scheme, such as one with &eacute; before its first / or ?. A variable that makes such a URL outputs nothing. In a URL a value's spaces become %20 and nothing else is percent-encoded. A tracked link holds its whole URL, so add data-cl-no-track to an <a> whose href holds a secret, such as a sign-in or password-reset link. An html that is blank as filled in is left out. */
                                html?: string;
                                /** @description Optional: { opens: false } and/or { clicks: false } turns that tracking off for this step's messages. Only false is accepted; without it the step follows the workflow's and the project's tracking settings (workflows.setTracking, projects.setTracking). */
                                tracking?: {
                                    /** @constant */
                                    opens?: false;
                                    /** @constant */
                                    clicks?: false;
                                };
                            } | {
                                id: string;
                                /** @constant */
                                type: "exit";
                            } | {
                                id: string;
                                /** @constant */
                                type: "if_else";
                                /**
                                 * @description Whether all or any of the conditions must match.
                                 * @enum {string}
                                 */
                                match: "all" | "any";
                                conditions: {
                                    /** @constant */
                                    source: "attribute";
                                    /** @description The name of a customer attribute, as customers.upsert saved it. */
                                    attribute: string;
                                    /** @enum {string} */
                                    operator: "equals" | "not_equals" | "exists" | "not_exists";
                                    /** @description With equals and not_equals only; compared with the attribute's value exactly, type included: "1" does not equal 1. */
                                    value?: string | number | boolean;
                                }[];
                            })[];
                            /** @description Optional explicit graph. Continuing steps specify next; if_else specifies yes and no; exit has no transition. Null targets complete the run. The graph must be a tree rooted at entryStepId. */
                            graph?: {
                                /** @constant */
                                version: 1;
                                entryStepId: string;
                                transitions: {
                                    [key: string]: {
                                        next: string | null;
                                    } | {
                                        yes: string | null;
                                        no: string | null;
                                    };
                                };
                            };
                        };
                        /** @description When the version was saved. */
                        createdAt: number;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "sendApprovals.get": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        workflowId: string;
                        /** @description The workflow version the approval lets go live. */
                        version: number;
                        /** @description SHA-256 of the version's RFC 8785 canonical definition, which the approval binds. */
                        definitionHash: string;
                        /** @enum {string} */
                        reentryPolicy: "no-while-active";
                        /**
                         * @description expired: not decided within its lifetime; superseded: the workflow has a newer latest version. Only a pending approval can be decided, by an approver through their link.
                         * @enum {string}
                         */
                        status: "pending" | "approved" | "declined" | "cancelled" | "expired" | "superseded";
                        /** @description Milliseconds since the Unix epoch. */
                        requestedAt: number;
                        /** @description Milliseconds since the Unix epoch. */
                        expiresAt: number;
                        /** @description The ID of the approver who decided: their user ID, where the workspace's admins are the approvers; null while undecided. */
                        decidedBy: string | null;
                        decidedAt: number | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "messages.list": {
        parameters: {
            query?: {
                customerId?: string;
                workflowId?: string;
                version?: number;
                stepId?: string;
                state?: "queued" | "waiting" | "sending" | "accepted" | "unknown" | "failed" | "skipped";
                reason?: "unavailable" | "rejected" | "unconfirmed" | "retries_exhausted" | "outcome_unknown" | "plan_limit" | "paused" | "customer_missing" | "no_address" | "unsubscribed" | "suppressed" | "workflow_stopped" | "sender_not_verified" | "content_too_large";
                engagement?: "sent" | "sent_delivered" | "sent_bounced" | "sent_complained" | "sent_human_opened" | "sent_human_clicked" | "bounced" | "complained" | "unsubscribed" | "clicked" | "human_clicked" | "opened" | "human_opened";
                from?: number;
                to?: number;
                limit?: number;
                cursor?: string;
            };
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        messages: {
                            id: string;
                            runId: string;
                            /** @description The customer's external ID. */
                            customerId: string;
                            /** @description Null for a message of no known workflow, whose run was gone when workflows were first recorded. */
                            workflowId: string | null;
                            /** @description The workflow version the message's run pinned; null with no known workflow. */
                            version: number | null;
                            stepId: string;
                            /** @enum {string} */
                            state: "queued" | "waiting" | "sending" | "accepted" | "unknown" | "failed" | "skipped";
                            /** @description Why the message is in its state; null for a state that needs no reason. queued or failed: unavailable (sending could not take it for now; queued is tried again automatically, at nextAttemptAt and until retryUntil, failed was refused for a day), rejected (failed: refused, not sent), retries_exhausted (failed: retried until no tries were left, not sent). unknown: unconfirmed (the attempt got no clear answer, so it may have been sent; it is never sent again). failed: outcome_unknown (it stayed unknown; it may have been sent, and is never sent again). waiting or skipped: plan_limit, paused. skipped: customer_missing, no_address, unsubscribed, suppressed, workflow_stopped, sender_not_verified, content_too_large. Treat another value as a reason this list does not describe yet. */
                            reason: ("unavailable" | "rejected" | "unconfirmed" | "retries_exhausted" | "outcome_unknown" | "plan_limit" | "paused" | "customer_missing" | "no_address" | "unsubscribed" | "suppressed" | "workflow_stopped" | "sender_not_verified" | "content_too_large") | null;
                            attemptId: string | null;
                            attemptCount: number;
                            /** @description A queued message that sending could not take: the earliest time it is tried again, automatically. It is past while that attempt is due, and stays past while nothing can send it, such as in a closed workspace. Null for any other message. */
                            nextAttemptAt: number | null;
                            /** @description A queued message that sending could not take: about when its last attempt starts if every attempt is refused the same way, each one starting when the wait after the one before ends (30 seconds, doubled each attempt, at most 1 hour). A refusal of that attempt fails it. Attempts start when they are picked up, so the end comes no earlier than about one wait before this time, and later when attempts are picked up late or sending is paused. For most refusals the last attempt is the first to start 24 hours or more after its first attempt, and its refusal fails it as unavailable; for a refusal that counts toward its limit of 8 attempts it is the last attempt that counts, and its refusal fails it as retries_exhausted. Null for any other message. */
                            retryUntil: number | null;
                            deliveryStatus: ("delayed" | "soft_bounced" | "delivered" | "content_rejected" | "bounced" | "complained") | null;
                            /** @description When each first happened to the message, by the time we applied it, and for the click and open facts by the time the tracker answered the request; null until it does. Each is written once and never moved, so a click or open the queue delivers late does not move the first one earlier. */
                            facts: {
                                /** @description The provider first accepted the message. */
                                acceptedAt: number | null;
                                /** @description The provider's Send event, billed or not; not the billing figure. */
                                sentAt: number | null;
                                deliveredAt: number | null;
                                delayedAt: number | null;
                                softBouncedAt: number | null;
                                /** @description A permanent bounce. */
                                bouncedAt: number | null;
                                complainedAt: number | null;
                                rejectedAt: number | null;
                                /** @description The message's own one-click link unsubscribed its customer. */
                                unsubscribedAt: number | null;
                                /** @description The first recorded click on one of its tracked links, a machine's included. */
                                firstClickAt: number | null;
                                /** @description The first recorded click on one of its tracked links that was not taken for a machine (a scanner, a prefetch, a burst). An estimate: the scanner list holds no user agents yet, so a link scanner that sends a browser's user agent counts as a person. */
                                firstHumanClickAt: number | null;
                                /** @description The first recorded open (its tracking image fetched), a machine's included. */
                                firstOpenAt: number | null;
                                /** @description The first recorded open not taken for a machine's (Apple's mail proxy, a scanner, a prefetch). An estimate: an open in Apple Mail with Protect Mail Activity or Hide IP Address on is taken for the proxy's, so Apple Mail readers are undercounted. */
                                firstHumanOpenAt: number | null;
                            };
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Milliseconds since the Unix epoch. */
                            updatedAt: number;
                        }[];
                        /** @description Pass it as `cursor` to read the next page; null on the last page. */
                        nextCursor: string | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "messages.get": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        runId: string;
                        /** @description The customer's external ID. */
                        customerId: string;
                        /** @description Null for a message of no known workflow, whose run was gone when workflows were first recorded. */
                        workflowId: string | null;
                        /** @description The workflow version the message's run pinned; null with no known workflow. */
                        version: number | null;
                        stepId: string;
                        /** @enum {string} */
                        state: "queued" | "waiting" | "sending" | "accepted" | "unknown" | "failed" | "skipped";
                        /** @description Why the message is in its state; null for a state that needs no reason. queued or failed: unavailable (sending could not take it for now; queued is tried again automatically, at nextAttemptAt and until retryUntil, failed was refused for a day), rejected (failed: refused, not sent), retries_exhausted (failed: retried until no tries were left, not sent). unknown: unconfirmed (the attempt got no clear answer, so it may have been sent; it is never sent again). failed: outcome_unknown (it stayed unknown; it may have been sent, and is never sent again). waiting or skipped: plan_limit, paused. skipped: customer_missing, no_address, unsubscribed, suppressed, workflow_stopped, sender_not_verified, content_too_large. Treat another value as a reason this list does not describe yet. */
                        reason: ("unavailable" | "rejected" | "unconfirmed" | "retries_exhausted" | "outcome_unknown" | "plan_limit" | "paused" | "customer_missing" | "no_address" | "unsubscribed" | "suppressed" | "workflow_stopped" | "sender_not_verified" | "content_too_large") | null;
                        attemptId: string | null;
                        attemptCount: number;
                        /** @description A queued message that sending could not take: the earliest time it is tried again, automatically. It is past while that attempt is due, and stays past while nothing can send it, such as in a closed workspace. Null for any other message. */
                        nextAttemptAt: number | null;
                        /** @description A queued message that sending could not take: about when its last attempt starts if every attempt is refused the same way, each one starting when the wait after the one before ends (30 seconds, doubled each attempt, at most 1 hour). A refusal of that attempt fails it. Attempts start when they are picked up, so the end comes no earlier than about one wait before this time, and later when attempts are picked up late or sending is paused. For most refusals the last attempt is the first to start 24 hours or more after its first attempt, and its refusal fails it as unavailable; for a refusal that counts toward its limit of 8 attempts it is the last attempt that counts, and its refusal fails it as retries_exhausted. Null for any other message. */
                        retryUntil: number | null;
                        deliveryStatus: ("delayed" | "soft_bounced" | "delivered" | "content_rejected" | "bounced" | "complained") | null;
                        /** @description When each first happened to the message, by the time we applied it, and for the click and open facts by the time the tracker answered the request; null until it does. Each is written once and never moved, so a click or open the queue delivers late does not move the first one earlier. */
                        facts: {
                            /** @description The provider first accepted the message. */
                            acceptedAt: number | null;
                            /** @description The provider's Send event, billed or not; not the billing figure. */
                            sentAt: number | null;
                            deliveredAt: number | null;
                            delayedAt: number | null;
                            softBouncedAt: number | null;
                            /** @description A permanent bounce. */
                            bouncedAt: number | null;
                            complainedAt: number | null;
                            rejectedAt: number | null;
                            /** @description The message's own one-click link unsubscribed its customer. */
                            unsubscribedAt: number | null;
                            /** @description The first recorded click on one of its tracked links, a machine's included. */
                            firstClickAt: number | null;
                            /** @description The first recorded click on one of its tracked links that was not taken for a machine (a scanner, a prefetch, a burst). An estimate: the scanner list holds no user agents yet, so a link scanner that sends a browser's user agent counts as a person. */
                            firstHumanClickAt: number | null;
                            /** @description The first recorded open (its tracking image fetched), a machine's included. */
                            firstOpenAt: number | null;
                            /** @description The first recorded open not taken for a machine's (Apple's mail proxy, a scanner, a prefetch). An estimate: an open in Apple Mail with Protect Mail Activity or Hide IP Address on is taken for the proxy's, so Apple Mail readers are undercounted. */
                            firstHumanOpenAt: number | null;
                        };
                        /** @description Milliseconds since the Unix epoch. */
                        createdAt: number;
                        /** @description Milliseconds since the Unix epoch. */
                        updatedAt: number;
                        runLog: {
                            stepId: string;
                            outcome: string;
                            at: number;
                        }[];
                        engagements: {
                            /** @description When the tracker answered the click or served the open's image. */
                            at: number;
                            /** @enum {string} */
                            kind: "click" | "open";
                            /** @description A click's link, by its index in the message's HTML part from 0; null for an open. */
                            linkIndex: number | null;
                            /**
                             * @description direct: a person, as far as we can tell; proxied: through a mail provider's proxy; machine: not a person.
                             * @enum {string}
                             */
                            class: "direct" | "proxied" | "machine";
                            /** @description Why it has its class: for machine, scanner, apple_mpp (opens only), decoy, prefetch, burst (clicks only), or bounced; for proxied, the proxy; null for direct. */
                            reason: string | null;
                        }[];
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "runs.list": {
        parameters: {
            query?: {
                workflowId?: string;
                customerId?: string;
                status?: "waiting" | "completed" | "exited" | "failed";
                limit?: number;
                cursor?: string;
            };
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        runs: {
                            /** @description The recorded event that started this run, or null for a scheduled run. */
                            eventId: string | null;
                            /** @description The run's ID. */
                            id: string;
                            /** @description The workflow the run is a pass through. */
                            workflowId: string;
                            /** @description The workflow version the run pinned; read its steps with workflows.getVersion. */
                            version: number;
                            /** @description The customer's external ID. */
                            customerId: string;
                            /**
                             * @description waiting: in the workflow now, at a delay (a quarantined run stays waiting; see quarantinedAt). completed, exited, or failed: the run has ended. A stored run is never active.
                             * @enum {string}
                             */
                            status: "active" | "waiting" | "completed" | "exited" | "failed";
                            /** @description Why the run exited or failed; null otherwise. Exited: condition_not_met (a condition step did not hold), exit_step (it reached an exit step), or workflow_stopped (its workflow stopped while it waited). Failed: version_missing (its pinned version was gone) or step_missing (its step was not in its version). Treat another value as an end this list does not describe yet. */
                            reason: string | null;
                            /** @description The step a waiting run waits at, or the step a finished run ended at, by its ID in the run's pinned version; read the step with workflows.getVersion. A run that failed with step_missing or version_missing names a step its version does not have, or a version that is gone. Null only for a run that ended at its first step before the step it ended at was recorded. */
                            currentStepId: string | null;
                            /** @description When a waiting run is next due: the end of its delay, or its retry after a wake failure. Null unless waiting, and null while quarantined. */
                            waitingUntil: number | null;
                            /** @description When a waiting run was quarantined after repeated failures to advance it: it is no longer waiting for its delay but stuck, and nothing advances it now. Null unless waiting. */
                            quarantinedAt: number | null;
                            /** @description When the run started, from its trigger: milliseconds since the Unix epoch. The list's order. */
                            startedAt: number;
                            /** @description The run's last change; a finished run's end. */
                            updatedAt: number;
                        }[];
                        /** @description Pass it as `cursor` to read the next page; null on the last page. */
                        nextCursor: string | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "metrics.get": {
        parameters: {
            query?: {
                from?: number;
                to?: number;
                timezone?: string;
                interval?: "none" | "day" | "week";
                groupBy?: "workflow" | "version" | "step";
                workflowId?: string;
                version?: number;
                stepId?: string;
            };
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @description The ledger's billable emails: Send events, minus reversals. */
                        billableEmails: number;
                        /** @description Every retained message with a delivery, sent or not. */
                        delivered: number;
                        /** @description Every retained message with a permanent bounce, sent or not. */
                        bounced: number;
                        /** @description Every retained message with a complaint, sent or not. */
                        complained: number;
                        /** @description The time zone the report's days and weeks are counted in. */
                        timezone: string;
                        /** @description The period's figures; null without from and to. */
                        report: {
                            /** @description Milliseconds since the Unix epoch. */
                            from: number;
                            /** @description Milliseconds since the Unix epoch. */
                            to: number;
                            /** @enum {string} */
                            interval: "none" | "day" | "week";
                            groupBy: ("workflow" | "version" | "step") | null;
                            total: {
                                /** @description Every message counted, in any state. */
                                messages: number;
                                /** @description Messages with a Send event from the provider, billed or not. Not the billing figure: that is billableEmails. */
                                sent: number;
                                /** @description Messages with a delivery, sent or not. */
                                delivered: number;
                                /** @description Messages with a permanent bounce, sent or not. */
                                bounced: number;
                                /** @description Messages with a complaint, sent or not. */
                                complained: number;
                                /** @description Sent messages with at least one link rewritten to the tracker: the denominator of the human click rate. */
                                clickTracked: number;
                                /** @description Of clickTracked, those with a recorded click, a machine's included. */
                                clicks: number;
                                /** @description Of clickTracked, those with a recorded click not taken for a machine's (a scanner, a prefetch, a burst). An estimate: the scanner list holds no user agents yet, so a link scanner that sends a browser's user agent counts as a person. */
                                humanClicks: number;
                                /** @description Sent messages that went out with the open pixel: the denominator of the human open rate. */
                                openTracked: number;
                                /** @description Of openTracked, those with a recorded open, a machine's included. */
                                opens: number;
                                /** @description Of openTracked, those with a recorded open not taken for a machine's (Apple's mail proxy, a scanner, a prefetch). An estimate: an open in Apple Mail with Protect Mail Activity or Hide IP Address on is taken for the proxy's, so Apple Mail readers are undercounted. */
                                humanOpens: number;
                                rates: {
                                    delivery: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                    bounce: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                    complaint: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                    /** @description humanClicks over clickTracked. */
                                    humanClick: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                    /** @description humanOpens over openTracked. An estimate that undercounts Apple Mail readers: see opens_unreliable. */
                                    humanOpen: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                    /** @description Of opens, the messages only a machine opened (opens minus humanOpens). Apple's mail proxy is usually most of it. */
                                    machineOpenShare: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                };
                                /** @description Each sent message's one outcome, the first that applies: problem (bounced, complained, or rejected), delivered_ok (delivered, with none of those), pending (nothing final yet). They add up to sent. */
                                deliveryOutcomes: {
                                    problem: number;
                                    delivered_ok: number;
                                    pending: number;
                                };
                                /** @description Skipped messages by reason, as a message's reason (messages.get) names it; a reason with none is left out. */
                                skipped: {
                                    [key: string]: number;
                                };
                                /** @description Failed messages by reason, as a message's reason (messages.get) names it, such as rejected or unavailable; a reason with none is left out. */
                                failed: {
                                    [key: string]: number;
                                };
                            };
                            /** @description Per day or week; none for interval none. */
                            intervals: {
                                /** @description Milliseconds since the Unix epoch. */
                                start: number;
                                /** @description Milliseconds since the Unix epoch. */
                                end: number;
                                /** @description The interval's first date in the report's time zone; a week's Monday. */
                                date: string;
                                /** @description The period starts after the interval does or ends before it does. */
                                partial: boolean;
                                /** @description Every message counted, in any state. */
                                messages: number;
                                /** @description Messages with a Send event from the provider, billed or not. Not the billing figure: that is billableEmails. */
                                sent: number;
                                /** @description Messages with a delivery, sent or not. */
                                delivered: number;
                                /** @description Messages with a permanent bounce, sent or not. */
                                bounced: number;
                                /** @description Messages with a complaint, sent or not. */
                                complained: number;
                                /** @description Sent messages with at least one link rewritten to the tracker: the denominator of the human click rate. */
                                clickTracked: number;
                                /** @description Of clickTracked, those with a recorded click, a machine's included. */
                                clicks: number;
                                /** @description Of clickTracked, those with a recorded click not taken for a machine's (a scanner, a prefetch, a burst). An estimate: the scanner list holds no user agents yet, so a link scanner that sends a browser's user agent counts as a person. */
                                humanClicks: number;
                                /** @description Sent messages that went out with the open pixel: the denominator of the human open rate. */
                                openTracked: number;
                                /** @description Of openTracked, those with a recorded open, a machine's included. */
                                opens: number;
                                /** @description Of openTracked, those with a recorded open not taken for a machine's (Apple's mail proxy, a scanner, a prefetch). An estimate: an open in Apple Mail with Protect Mail Activity or Hide IP Address on is taken for the proxy's, so Apple Mail readers are undercounted. */
                                humanOpens: number;
                                rates: {
                                    delivery: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                    bounce: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                    complaint: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                    /** @description humanClicks over clickTracked. */
                                    humanClick: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                    /** @description humanOpens over openTracked. An estimate that undercounts Apple Mail readers: see opens_unreliable. */
                                    humanOpen: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                    /** @description Of opens, the messages only a machine opened (opens minus humanOpens). Apple's mail proxy is usually most of it. */
                                    machineOpenShare: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                };
                                /** @description Each sent message's one outcome, the first that applies: problem (bounced, complained, or rejected), delivered_ok (delivered, with none of those), pending (nothing final yet). They add up to sent. */
                                deliveryOutcomes: {
                                    problem: number;
                                    delivered_ok: number;
                                    pending: number;
                                };
                                /** @description Skipped messages by reason, as a message's reason (messages.get) names it; a reason with none is left out. */
                                skipped: {
                                    [key: string]: number;
                                };
                                /** @description Failed messages by reason, as a message's reason (messages.get) names it, such as rejected or unavailable; a reason with none is left out. */
                                failed: {
                                    [key: string]: number;
                                };
                            }[];
                            /** @description Per group with messages in the period, every one of them; none without groupBy. Filter by workflowId to keep it short. */
                            groups: {
                                /** @description Every message counted, in any state. */
                                messages: number;
                                /** @description Messages with a Send event from the provider, billed or not. Not the billing figure: that is billableEmails. */
                                sent: number;
                                /** @description Messages with a delivery, sent or not. */
                                delivered: number;
                                /** @description Messages with a permanent bounce, sent or not. */
                                bounced: number;
                                /** @description Messages with a complaint, sent or not. */
                                complained: number;
                                /** @description Sent messages with at least one link rewritten to the tracker: the denominator of the human click rate. */
                                clickTracked: number;
                                /** @description Of clickTracked, those with a recorded click, a machine's included. */
                                clicks: number;
                                /** @description Of clickTracked, those with a recorded click not taken for a machine's (a scanner, a prefetch, a burst). An estimate: the scanner list holds no user agents yet, so a link scanner that sends a browser's user agent counts as a person. */
                                humanClicks: number;
                                /** @description Sent messages that went out with the open pixel: the denominator of the human open rate. */
                                openTracked: number;
                                /** @description Of openTracked, those with a recorded open, a machine's included. */
                                opens: number;
                                /** @description Of openTracked, those with a recorded open not taken for a machine's (Apple's mail proxy, a scanner, a prefetch). An estimate: an open in Apple Mail with Protect Mail Activity or Hide IP Address on is taken for the proxy's, so Apple Mail readers are undercounted. */
                                humanOpens: number;
                                rates: {
                                    delivery: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                    bounce: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                    complaint: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                    /** @description humanClicks over clickTracked. */
                                    humanClick: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                    /** @description humanOpens over openTracked. An estimate that undercounts Apple Mail readers: see opens_unreliable. */
                                    humanOpen: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                    /** @description Of opens, the messages only a machine opened (opens minus humanOpens). Apple's mail proxy is usually most of it. */
                                    machineOpenShare: {
                                        count: number;
                                        outOf: number;
                                        /** @description What `outOf` counts, such as `sent`. */
                                        of: string;
                                        /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                        value: number | null;
                                    };
                                };
                                /** @description Each sent message's one outcome, the first that applies: problem (bounced, complained, or rejected), delivered_ok (delivered, with none of those), pending (nothing final yet). They add up to sent. */
                                deliveryOutcomes: {
                                    problem: number;
                                    delivered_ok: number;
                                    pending: number;
                                };
                                /** @description Skipped messages by reason, as a message's reason (messages.get) names it; a reason with none is left out. */
                                skipped: {
                                    [key: string]: number;
                                };
                                /** @description Failed messages by reason, as a message's reason (messages.get) names it, such as rejected or unavailable; a reason with none is left out. */
                                failed: {
                                    [key: string]: number;
                                };
                                /** @description Null for messages of no known workflow, whose run was gone when workflows were first recorded. */
                                workflowId: string | null;
                                /** @description Set when grouped by version; null in the group of no known workflow. */
                                version: number | null;
                                /** @description Set when grouped by step. */
                                stepId: string | null;
                                intervals: {
                                    /** @description Milliseconds since the Unix epoch. */
                                    start: number;
                                    /** @description Milliseconds since the Unix epoch. */
                                    end: number;
                                    /** @description The interval's first date in the report's time zone; a week's Monday. */
                                    date: string;
                                    /** @description The period starts after the interval does or ends before it does. */
                                    partial: boolean;
                                    /** @description Every message counted, in any state. */
                                    messages: number;
                                    /** @description Messages with a Send event from the provider, billed or not. Not the billing figure: that is billableEmails. */
                                    sent: number;
                                    /** @description Messages with a delivery, sent or not. */
                                    delivered: number;
                                    /** @description Messages with a permanent bounce, sent or not. */
                                    bounced: number;
                                    /** @description Messages with a complaint, sent or not. */
                                    complained: number;
                                    /** @description Sent messages with at least one link rewritten to the tracker: the denominator of the human click rate. */
                                    clickTracked: number;
                                    /** @description Of clickTracked, those with a recorded click, a machine's included. */
                                    clicks: number;
                                    /** @description Of clickTracked, those with a recorded click not taken for a machine's (a scanner, a prefetch, a burst). An estimate: the scanner list holds no user agents yet, so a link scanner that sends a browser's user agent counts as a person. */
                                    humanClicks: number;
                                    /** @description Sent messages that went out with the open pixel: the denominator of the human open rate. */
                                    openTracked: number;
                                    /** @description Of openTracked, those with a recorded open, a machine's included. */
                                    opens: number;
                                    /** @description Of openTracked, those with a recorded open not taken for a machine's (Apple's mail proxy, a scanner, a prefetch). An estimate: an open in Apple Mail with Protect Mail Activity or Hide IP Address on is taken for the proxy's, so Apple Mail readers are undercounted. */
                                    humanOpens: number;
                                    rates: {
                                        delivery: {
                                            count: number;
                                            outOf: number;
                                            /** @description What `outOf` counts, such as `sent`. */
                                            of: string;
                                            /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                            value: number | null;
                                        };
                                        bounce: {
                                            count: number;
                                            outOf: number;
                                            /** @description What `outOf` counts, such as `sent`. */
                                            of: string;
                                            /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                            value: number | null;
                                        };
                                        complaint: {
                                            count: number;
                                            outOf: number;
                                            /** @description What `outOf` counts, such as `sent`. */
                                            of: string;
                                            /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                            value: number | null;
                                        };
                                        /** @description humanClicks over clickTracked. */
                                        humanClick: {
                                            count: number;
                                            outOf: number;
                                            /** @description What `outOf` counts, such as `sent`. */
                                            of: string;
                                            /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                            value: number | null;
                                        };
                                        /** @description humanOpens over openTracked. An estimate that undercounts Apple Mail readers: see opens_unreliable. */
                                        humanOpen: {
                                            count: number;
                                            outOf: number;
                                            /** @description What `outOf` counts, such as `sent`. */
                                            of: string;
                                            /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                            value: number | null;
                                        };
                                        /** @description Of opens, the messages only a machine opened (opens minus humanOpens). Apple's mail proxy is usually most of it. */
                                        machineOpenShare: {
                                            count: number;
                                            outOf: number;
                                            /** @description What `outOf` counts, such as `sent`. */
                                            of: string;
                                            /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                            value: number | null;
                                        };
                                    };
                                    /** @description Each sent message's one outcome, the first that applies: problem (bounced, complained, or rejected), delivered_ok (delivered, with none of those), pending (nothing final yet). They add up to sent. */
                                    deliveryOutcomes: {
                                        problem: number;
                                        delivered_ok: number;
                                        pending: number;
                                    };
                                    /** @description Skipped messages by reason, as a message's reason (messages.get) names it; a reason with none is left out. */
                                    skipped: {
                                        [key: string]: number;
                                    };
                                    /** @description Failed messages by reason, as a message's reason (messages.get) names it, such as rejected or unavailable; a reason with none is left out. */
                                    failed: {
                                        [key: string]: number;
                                    };
                                }[];
                            }[];
                            /** @description What to keep in mind reading the report: versions_not_concurrent, when grouped by version, because versions run at different times and a difference between them is not evidence that the change caused it; and opens_unreliable, always, because open figures are estimates: an open in Apple Mail with Protect Mail Activity or Hide IP Address on cannot be told apart from Apple's mail proxy, which fetches images whether or not the message is read, so it counts as a machine's and humanOpens undercounts Apple Mail readers; and a mail app that blocks images reports no open at all. */
                            caveats: string[];
                        } | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "metrics.workflow": {
        parameters: {
            query: {
                from: number;
                to: number;
            };
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        workflowId: string;
                        /** @description Milliseconds since the Unix epoch. */
                        from: number;
                        /** @description Milliseconds since the Unix epoch. */
                        to: number;
                        /**
                         * @description The period selects the runs that started in it, and those runs' messages.
                         * @constant
                         */
                        cohort: "runs_started";
                        /** @description Each version with a run started in the period, the earliest version first. */
                        versions: {
                            version: number;
                            /** @description When the version's earliest retained run started, inside the period or not; a rollback to the version does not move it. Read as when the version went live. */
                            firstRunAt: number;
                            /** @description Those runs, and how many of them are in each status now. */
                            runs: {
                                /** @description The version's runs started in the period. */
                                started: number;
                                active: number;
                                waiting: number;
                                completed: number;
                                exited: number;
                                failed: number;
                            };
                            /** @description Exited runs by reason, such as condition_not_met; a reason with none is left out. */
                            exitedBy: {
                                [key: string]: number;
                            };
                            /** @description Failed runs by reason; a reason with none is left out. */
                            failedBy: {
                                [key: string]: number;
                            };
                            /** @description Every step of the version, in its definition's order, reached or not. */
                            steps: {
                                stepId: string;
                                /** @enum {string} */
                                type: "delay" | "condition" | "send_email" | "exit" | "if_else";
                                /** @description The runs started in the period that reached the step: the step's denominator is the version's runs.started. */
                                reached: number;
                                /** @description Those runs waiting at the step now. */
                                waiting: number;
                                /** @description Those runs that exited at the step, by reason; a reason with none is left out. */
                                exitedBy: {
                                    [key: string]: number;
                                };
                                /** @description Those runs that failed at the step, by reason; a reason with none is left out. */
                                failedBy: {
                                    [key: string]: number;
                                };
                                /** @description A send step's figures of those runs' messages there, however late they were sent; absent for other steps. */
                                delivery?: {
                                    /** @description Every message counted, in any state. */
                                    messages: number;
                                    /** @description Messages with a Send event from the provider, billed or not. Not the billing figure: that is billableEmails. */
                                    sent: number;
                                    /** @description Messages with a delivery, sent or not. */
                                    delivered: number;
                                    /** @description Messages with a permanent bounce, sent or not. */
                                    bounced: number;
                                    /** @description Messages with a complaint, sent or not. */
                                    complained: number;
                                    /** @description Sent messages with at least one link rewritten to the tracker: the denominator of the human click rate. */
                                    clickTracked: number;
                                    /** @description Of clickTracked, those with a recorded click, a machine's included. */
                                    clicks: number;
                                    /** @description Of clickTracked, those with a recorded click not taken for a machine's (a scanner, a prefetch, a burst). An estimate: the scanner list holds no user agents yet, so a link scanner that sends a browser's user agent counts as a person. */
                                    humanClicks: number;
                                    /** @description Sent messages that went out with the open pixel: the denominator of the human open rate. */
                                    openTracked: number;
                                    /** @description Of openTracked, those with a recorded open, a machine's included. */
                                    opens: number;
                                    /** @description Of openTracked, those with a recorded open not taken for a machine's (Apple's mail proxy, a scanner, a prefetch). An estimate: an open in Apple Mail with Protect Mail Activity or Hide IP Address on is taken for the proxy's, so Apple Mail readers are undercounted. */
                                    humanOpens: number;
                                    rates: {
                                        delivery: {
                                            count: number;
                                            outOf: number;
                                            /** @description What `outOf` counts, such as `sent`. */
                                            of: string;
                                            /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                            value: number | null;
                                        };
                                        bounce: {
                                            count: number;
                                            outOf: number;
                                            /** @description What `outOf` counts, such as `sent`. */
                                            of: string;
                                            /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                            value: number | null;
                                        };
                                        complaint: {
                                            count: number;
                                            outOf: number;
                                            /** @description What `outOf` counts, such as `sent`. */
                                            of: string;
                                            /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                            value: number | null;
                                        };
                                        /** @description humanClicks over clickTracked. */
                                        humanClick: {
                                            count: number;
                                            outOf: number;
                                            /** @description What `outOf` counts, such as `sent`. */
                                            of: string;
                                            /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                            value: number | null;
                                        };
                                        /** @description humanOpens over openTracked. An estimate that undercounts Apple Mail readers: see opens_unreliable. */
                                        humanOpen: {
                                            count: number;
                                            outOf: number;
                                            /** @description What `outOf` counts, such as `sent`. */
                                            of: string;
                                            /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                            value: number | null;
                                        };
                                        /** @description Of opens, the messages only a machine opened (opens minus humanOpens). Apple's mail proxy is usually most of it. */
                                        machineOpenShare: {
                                            count: number;
                                            outOf: number;
                                            /** @description What `outOf` counts, such as `sent`. */
                                            of: string;
                                            /** @description `count / outOf`, from 0 to 1; null when `outOf` is 0. */
                                            value: number | null;
                                        };
                                    };
                                    /** @description Each sent message's one outcome, the first that applies: problem (bounced, complained, or rejected), delivered_ok (delivered, with none of those), pending (nothing final yet). They add up to sent. */
                                    deliveryOutcomes: {
                                        problem: number;
                                        delivered_ok: number;
                                        pending: number;
                                    };
                                    /** @description Skipped messages by reason, as a message's reason (messages.get) names it; a reason with none is left out. */
                                    skipped: {
                                        [key: string]: number;
                                    };
                                    /** @description Failed messages by reason, as a message's reason (messages.get) names it, such as rejected or unavailable; a reason with none is left out. */
                                    failed: {
                                        [key: string]: number;
                                    };
                                };
                            }[];
                        }[];
                        /** @description What to keep in mind reading the report: versions_not_concurrent, because versions run at different times and a difference between them is not evidence that the change caused it; and opens_unreliable, always, because open figures are estimates: an open in Apple Mail with Protect Mail Activity or Hide IP Address on cannot be told apart from Apple's mail proxy, which fetches images whether or not the message is read, so it counts as a machine's and humanOpens undercounts Apple Mail readers; and a mail app that blocks images reports no open at all. */
                        caveats: string[];
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "changes.list": {
        parameters: {
            query?: {
                limit?: number;
                cursor?: string;
            };
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        changes: ({
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "version_saved";
                            /** @description The workflow's ID. */
                            workflowId: string;
                            version: number;
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "approval_requested";
                            /** @description The workflow's ID. */
                            workflowId: string;
                            version: number;
                            /** @description The send approval's ID. */
                            sendApprovalId: string;
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "activated";
                            /** @description The workflow's ID. */
                            workflowId: string;
                            /** @description The version live before; null when none was. */
                            liveVersionBefore: number | null;
                            liveVersionAfter: number;
                            activationEpoch: number;
                            /** @description The approval that made it live; null when none did. */
                            sendApprovalId: string | null;
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "published";
                            /** @description The workflow's ID. */
                            workflowId: string;
                            /** @description The version live before; null when none was. */
                            liveVersionBefore: number | null;
                            liveVersionAfter: number;
                            activationEpoch: number;
                            /** @description The approval that made it live; null when none did. */
                            sendApprovalId: string | null;
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "approval_declined";
                            /** @description The workflow's ID. */
                            workflowId: string;
                            version: number;
                            /** @description The send approval's ID. */
                            sendApprovalId: string;
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "stopped";
                            /** @description The workflow's ID. */
                            workflowId: string;
                            activationEpoch: number;
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "paused";
                            /** @description The workflow; null for a pause or resume of all the project's sending. */
                            workflowId: string | null;
                            /** @description The workflow's activation epoch then; null with no workflow. */
                            activationEpoch: number | null;
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "resumed";
                            /** @description The workflow; null for a pause or resume of all the project's sending. */
                            workflowId: string | null;
                            /** @description The workflow's activation epoch then; null with no workflow. */
                            activationEpoch: number | null;
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "tracking_changed";
                            /** @description The workflow; null for the project's own settings. */
                            workflowId: string | null;
                            /** @description The settings after. */
                            tracking: {
                                opens: boolean;
                                clicks: boolean;
                            };
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "webhook_endpoint_updated";
                            /** @description The webhook endpoint's ID (whk_…). */
                            webhookEndpointId: string;
                            /** @description The names of the settings the change changed, never their values. */
                            fields: ("name" | "url" | "eventTypes" | "frequency" | "enabled")[];
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "webhook_endpoint_created";
                            /** @description The webhook endpoint's ID (whk_…). */
                            webhookEndpointId: string;
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "webhook_endpoint_deleted";
                            /** @description The webhook endpoint's ID (whk_…). */
                            webhookEndpointId: string;
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "webhook_endpoint_secret_rotated";
                            /** @description The webhook endpoint's ID (whk_…). */
                            webhookEndpointId: string;
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "api_key_created";
                            /** @description The API key's ID. */
                            apiKeyId: string;
                            /** @description The key's prefix (cl_sk_). */
                            prefix: string;
                            /** @description The key's last four characters. */
                            last4: string;
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "api_key_revoked";
                            /** @description The API key's ID. */
                            apiKeyId: string;
                            /** @description The key's prefix (cl_sk_). */
                            prefix: string;
                            /** @description The key's last four characters. */
                            last4: string;
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "member_added";
                            /** @description The member's user ID. */
                            userId: string;
                            /**
                             * @description The member's role after.
                             * @enum {string}
                             */
                            role: "member" | "admin";
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "member_role_changed";
                            /** @description The member's user ID. */
                            userId: string;
                            /**
                             * @description The member's role after.
                             * @enum {string}
                             */
                            role: "member" | "admin";
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "member_removed";
                            /** @description The removed member's user ID. */
                            userId: string;
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "send_approval_setting_changed";
                            /** @description Whether the workspace requires send approval after. */
                            required: boolean;
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "invitation_issued";
                            /** @description The invitation's ID (inv_…). */
                            invitationId: string;
                            /**
                             * @description The role the invitation offers.
                             * @enum {string}
                             */
                            role: "member" | "admin";
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "invitation_revoked";
                            /** @description The invitation's ID (inv_…). */
                            invitationId: string;
                        } | {
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Who made the change. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            } | {
                                /** @constant */
                                kind: "approver";
                                /** @description The approver who decided through their link: their user ID, where the workspace's admins are the approvers. */
                                id: string;
                            };
                            /** @constant */
                            kind: "invitation_accepted";
                            /** @description The invitation's ID (inv_…). */
                            invitationId: string;
                            /** @description The user who accepted it, now a member. */
                            userId: string;
                            /**
                             * @description The member's role after.
                             * @enum {string}
                             */
                            role: "member" | "admin";
                        })[];
                        /** @description Pass it as `cursor` to read the next page; null on the last page. */
                        nextCursor: string | null;
                        /**
                         * @description included: the page lists the workspace's key, member, invitation, and send approval changes; admin_only: it lists none of them, since only an admin reads them, so none listed does not mean none made.
                         * @enum {string}
                         */
                        workspaceChanges: "included" | "admin_only";
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "workspaces.list": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        workspaces: {
                            id: string;
                            name: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Whether a workflow version that sends email goes live only after a person approves it through a mailed link; off by default. */
                            sendApprovalRequired: boolean;
                            /**
                             * @description The caller's role in the workspace.
                             * @enum {string}
                             */
                            role: "member" | "admin";
                        }[];
                    };
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "workspaces.create": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name: string;
                    idempotencyKey?: string;
                    /** @description An organization the caller is an admin of, to create the workspace in; without it, the workspace gets a new organization. */
                    organizationId?: string;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        name: string;
                        /** @description Milliseconds since the Unix epoch. */
                        createdAt: number;
                        /** @description Whether a workflow version that sends email goes live only after a person approves it through a mailed link; off by default. */
                        sendApprovalRequired: boolean;
                        /**
                         * @description The caller's role in the workspace.
                         * @enum {string}
                         */
                        role: "member" | "admin";
                        /** @description The workspace's project, which a session names in the Customer-Lite-Project header. */
                        projectId: string;
                        /** @description The project's open and click tracking, both on until an admin changes them with projects.setTracking. A workflow's tracking (workflows.setTracking), a send step's tracking, or a customer's trackingOptOut attribute can turn it off for a message; text-only mail is never tracked. You are the controller of your recipients' data: where the law asks for their consent to tracking, obtaining it is yours. */
                        tracking: {
                            /** @description Whether the project's HTML mail carries an invisible image that records opens. */
                            opens: boolean;
                            /** @description Whether links in the project's HTML mail are rewritten to record clicks before they redirect. */
                            clicks: boolean;
                        };
                        /** @description The organization the workspace belongs to: the one the call named, or the new one it created. Null only on a replay for a workspace an older version created before it was linked to an organization. */
                        organizationId: string | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description workspace_limit_reached */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "workspaces.get": {
        parameters: {
            query?: never;
            header: {
                /** @description The workspace a signed-in user acts on, one the user is a member of. */
                "Customer-Lite-Workspace": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        name: string;
                        /** @description Milliseconds since the Unix epoch. */
                        createdAt: number;
                        /** @description Whether a workflow version that sends email goes live only after a person approves it through a mailed link; off by default. */
                        sendApprovalRequired: boolean;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "workspaces.setSendApproval": {
        parameters: {
            query?: never;
            header: {
                /** @description The workspace a signed-in user acts on, one the user is a member of. */
                "Customer-Lite-Workspace": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @description Whether sending versions need a person's approval. */
                    required: boolean;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        name: string;
                        /** @description Milliseconds since the Unix epoch. */
                        createdAt: number;
                        /** @description Whether a workflow version that sends email goes live only after a person approves it through a mailed link; off by default. */
                        sendApprovalRequired: boolean;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "credits.checkout": {
        parameters: {
            query?: never;
            header: {
                /** @description The organization a signed-in user acts on, one the user is an admin of. */
                "Customer-Lite-Organization": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": {
                    /**
                     * @description How many packs to buy, from 1 to 10; 1 when omitted.
                     * @default 1
                     */
                    packs?: number;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @description The hosted checkout, to open in a browser. */
                        url: string;
                        /** @description How many packs the checkout sells. */
                        packs: number;
                        /** @description The credits granted once it is paid. */
                        credits: number;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payment_processor_failed */
            502: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payments_unavailable */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "organizations.list": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        organizations: {
                            id: string;
                            name: string;
                            createdAt: number;
                            workspaces: {
                                id: string;
                                name: string;
                                /** @description Whether the workspace is closed, awaiting its purge. */
                                closed: boolean;
                            }[];
                        }[];
                    };
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "organizations.rename": {
        parameters: {
            query?: never;
            header: {
                /** @description The organization a signed-in user acts on, one the user is an admin of. */
                "Customer-Lite-Organization": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name: string;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        name: string;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "billing.get": {
        parameters: {
            query?: never;
            header: {
                /** @description The organization a signed-in user acts on, one the user is an admin of. */
                "Customer-Lite-Organization": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        organizationId: string;
                        /**
                         * @description Whether the organization has a subscription in force (`subscribed`), else a pending Checkout (`checkout_pending`), else neither (`none`), also after one ended.
                         * @enum {string}
                         */
                        standing: "none" | "checkout_pending" | "subscribed";
                        /** @description How many workspaces the organization has. */
                        workspaces: number;
                        /** @description The subscription Checkout started and not yet expired; null when none is. A Checkout of the same price answers this one again; one of another plan expires it first. */
                        pendingCheckout: {
                            expiresAt: number;
                            /** @description The plan it was started for; null when its price is not one on record. */
                            plan: {
                                emailsPerMonth: number;
                                /** @description The price per month, in cents. */
                                amountCents: number;
                                /** @constant */
                                currency: "usd";
                            } | null;
                        } | null;
                        /** @description The subscription in force, else the one that ended last; null when it never had one. */
                        subscription: {
                            /** @enum {string} */
                            status: "active" | "incomplete" | "payment_due" | "unpaid" | "paused" | "ended";
                            /** @description Its plan; null when its price is not one on record. */
                            plan: {
                                emailsPerMonth: number;
                                /** @description The price per month, in cents. */
                                amountCents: number;
                                /** @constant */
                                currency: "usd";
                            } | null;
                            renewsAt: number | null;
                            /** @description Whether it was cancelled to end at renewal. */
                            endsAtRenewal: boolean;
                            endedAt: number | null;
                            /** @description The plan change scheduled for the end of the period; null when none is. Cancelling the subscription in the customer portal drops it, and undoing that does not restore it. */
                            scheduledChange: {
                                plan: {
                                    emailsPerMonth: number;
                                    /** @description The price per month, in cents. */
                                    amountCents: number;
                                    /** @constant */
                                    currency: "usd";
                                } | null;
                                at: number;
                            } | null;
                            /** @description Whether one of its invoices awaits payment, an ordinary renewal's being charged included; false once it ended, when no payment changes it. */
                            awaitingPayment: boolean;
                            /** @description The latest renewal whose payment failed and which is still unpaid; null when none is, and once the subscription ended. */
                            failingRenewal: {
                                /** @description When sending from the allowance stops at the latest, or stopped; null when nothing is lent on it. */
                                lendingEndsAt: number | null;
                            } | null;
                            /** @description The invoices not yet paid, oldest period first. Once the subscription ended, paying one restores neither the subscription nor its emails: a new one starts with billing.checkout. */
                            unpaidInvoices: {
                                /**
                                 * @description What it bills: the first period, a renewal, or an upgrade; `other` when that cannot be told.
                                 * @enum {string}
                                 */
                                kind: "first" | "renewal" | "upgrade" | "other";
                                /**
                                 * @description `draft` before it is issued, such as a renewal's in the first hour of its period; `open` once it can be paid.
                                 * @enum {string}
                                 */
                                status: "draft" | "open";
                                /** @description Whether an attempt to pay it failed. One with none failed may be not issued yet, being charged, or held until the customer confirms the payment with the bank. */
                                paymentFailed: boolean;
                                /** @description When the period it bills starts, in milliseconds since the Unix epoch; null when it has none. */
                                periodStart: number | null;
                            }[];
                        } | null;
                        /** @description What the organization's send budget has left; null when it cannot be read. */
                        balance: {
                            /** @description The allowance period the budget holds: the current one, or the last until the next is pushed; null before the organization has one. */
                            allowance: {
                                /**
                                 * @description A subscription's allowance, or one the operator set.
                                 * @enum {string}
                                 */
                                source: "paid" | "operator";
                                /** @description Emails in the allowance period. */
                                emails: number;
                                /** @description Emails of the period not yet used or being sent; 0 once it ended. */
                                left: number;
                                /** @description When the period starts, in milliseconds since the Unix epoch. */
                                start: number;
                                /** @description When the period ends, in milliseconds since the Unix epoch. */
                                end: number;
                            } | null;
                            /** @description Emails left of the organization's unexpired credits. */
                            creditsLeft: number;
                        } | null;
                        /** @description The credit pack credits.checkout sells, whose price its checkout shows; null where credits.checkout would refuse this organization now: the installation sells none, the organization has no paid subscription in force where one is required, or it has no open workspace. */
                        creditPack: {
                            /** @description The credits in one pack. A credit lets any workspace of the organization send one email beyond its plan's allowance. */
                            credits: number;
                            /** @description The most packs one credits.checkout sells. */
                            maxPacks: number;
                            /** @description How many days after the payment the credits expire. */
                            expiryDays: number;
                        } | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payments_unavailable */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "billing.history": {
        parameters: {
            query?: never;
            header: {
                /** @description The organization a signed-in user acts on, one the user is an admin of. */
                "Customer-Lite-Organization": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        entries: {
                            /** @enum {string} */
                            action: "checkout_started" | "upgrade_confirmed" | "plan_change_scheduled" | "plan_change_cancelled" | "portal_opened";
                            /** @description When, in milliseconds since the Unix epoch. */
                            at: number;
                            /** @description The admin who took it; null once that user is deleted. */
                            by: {
                                userId: string;
                                email: string;
                            } | null;
                        }[];
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payments_unavailable */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "billing.plans": {
        parameters: {
            query?: never;
            header: {
                /** @description The organization a signed-in user acts on, one the user is an admin of. */
                "Customer-Lite-Organization": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        plans: {
                            emailsPerMonth: number;
                            /** @description The price per month, in cents. */
                            amountCents: number;
                            /** @constant */
                            currency: "usd";
                        }[];
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payment_processor_failed */
            502: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payments_unavailable */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "billing.checkout": {
        parameters: {
            query?: never;
            header: {
                /** @description The organization a signed-in user acts on, one the user is an admin of. */
                "Customer-Lite-Organization": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @description The plan's emails per month, as billing.plans lists it. */
                    emailsPerMonth: number;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @description The hosted Checkout, to open in a browser. */
                        url: string;
                        /** @description When the Checkout expires unpaid. */
                        expiresAt: number;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payment_processor_failed */
            502: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payments_unavailable */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "billing.previewUpgrade": {
        parameters: {
            query?: never;
            header: {
                /** @description The organization a signed-in user acts on, one the user is an admin of. */
                "Customer-Lite-Organization": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @description The plan's emails per month, as billing.plans lists it. */
                    emailsPerMonth: number;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @description What billing.confirmUpgrade confirms. */
                        quoteId: string;
                        plan: {
                            emailsPerMonth: number;
                            /** @description The price per month, in cents. */
                            amountCents: number;
                            /** @constant */
                            currency: "usd";
                        };
                        /** @description Charged at once when it is confirmed. */
                        amountDueCents: number;
                        /** @constant */
                        currency: "usd";
                        /** @description Emails added to the current allowance period once the charge is paid. */
                        emailsAdded: number;
                        /** @description The instant the upgrade is prorated from. */
                        effectiveAt: number;
                        /** @description When the quote can no longer be confirmed. */
                        expiresAt: number;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payment_processor_failed */
            502: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payments_unavailable */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "billing.confirmUpgrade": {
        parameters: {
            query?: never;
            header: {
                /** @description The organization a signed-in user acts on, one the user is an admin of. */
                "Customer-Lite-Organization": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @description The quote billing.previewUpgrade answered. */
                    quoteId: string;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @constant */
                        status: "submitted";
                        /** @enum {string} */
                        paymentStatus: "paid" | "pending";
                        paymentUrl: string | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payment_processor_failed */
            502: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payments_unavailable */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "billing.schedulePlanChange": {
        parameters: {
            query?: never;
            header: {
                /** @description The organization a signed-in user acts on, one the user is an admin of. */
                "Customer-Lite-Organization": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @description The plan's emails per month, as billing.plans lists it. */
                    emailsPerMonth: number;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        scheduledChange: {
                            plan: {
                                emailsPerMonth: number;
                                /** @description The price per month, in cents. */
                                amountCents: number;
                                /** @constant */
                                currency: "usd";
                            };
                            at: number;
                        };
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payment_processor_failed */
            502: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payments_unavailable */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "billing.cancelPlanChange": {
        parameters: {
            query?: never;
            header: {
                /** @description The organization a signed-in user acts on, one the user is an admin of. */
                "Customer-Lite-Organization": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @description Whether a scheduled change was cancelled. */
                        cancelled: boolean;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payment_processor_failed */
            502: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payments_unavailable */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "billing.portal": {
        parameters: {
            query?: never;
            header: {
                /** @description The organization a signed-in user acts on, one the user is an admin of. */
                "Customer-Lite-Organization": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @description The customer portal, to open in a browser. */
                        url: string;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payment_processor_failed */
            502: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description payments_unavailable */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "members.list": {
        parameters: {
            query?: never;
            header: {
                /** @description The workspace a signed-in user acts on, one the user is a member of. */
                "Customer-Lite-Workspace": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        members: {
                            userId: string;
                            /** @description The address the member signs in with. */
                            email: string;
                            /** @enum {string} */
                            role: "member" | "admin";
                            /** @description When the user became a member. */
                            createdAt: number;
                        }[];
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "members.add": {
        parameters: {
            query?: never;
            header: {
                /** @description The workspace a signed-in user acts on, one the user is a member of. */
                "Customer-Lite-Workspace": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** Format: email */
                    email: string;
                    /** @enum {string} */
                    role: "member" | "admin";
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        userId: string;
                        /** @description The address the member signs in with. */
                        email: string;
                        /** @enum {string} */
                        role: "member" | "admin";
                        /** @description When the user became a member. */
                        createdAt: number;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "members.setRole": {
        parameters: {
            query?: never;
            header: {
                /** @description The workspace a signed-in user acts on, one the user is a member of. */
                "Customer-Lite-Workspace": string;
            };
            path: {
                userId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @enum {string} */
                    role: "member" | "admin";
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        userId: string;
                        /** @description The address the member signs in with. */
                        email: string;
                        /** @enum {string} */
                        role: "member" | "admin";
                        /** @description When the user became a member. */
                        createdAt: number;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "members.remove": {
        parameters: {
            query?: never;
            header: {
                /** @description The workspace a signed-in user acts on, one the user is a member of. */
                "Customer-Lite-Workspace": string;
            };
            path: {
                userId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        userId: string;
                        /** @constant */
                        removed: true;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "invitations.list": {
        parameters: {
            query?: never;
            header: {
                /** @description The workspace a signed-in user acts on, one the user is a member of. */
                "Customer-Lite-Workspace": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        invitations: {
                            /** @description The invitation's ID (inv_…), which invitations.revoke takes; not its token. */
                            id: string;
                            /** @description The invited address. */
                            email: string;
                            /**
                             * @description The role the invitee gets on accepting.
                             * @enum {string}
                             */
                            role: "member" | "admin";
                            /** @description The user ID of the admin who issued it last; null once that user is deleted. */
                            invitedBy: string | null;
                            /** @description When it was last issued; inviting the address again moves it. */
                            issuedAt: number;
                            /** @description When its link stops working; invite the address again to send a new one. */
                            expiresAt: number;
                        }[];
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "invitations.create": {
        parameters: {
            query?: never;
            header: {
                /** @description The workspace a signed-in user acts on, one the user is a member of. */
                "Customer-Lite-Workspace": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /**
                     * Format: email
                     * @description The address to invite.
                     */
                    email: string;
                    /**
                     * @description The role the invitee gets on accepting.
                     * @enum {string}
                     */
                    role: "member" | "admin";
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        invitation: {
                            /** @description The invitation's ID (inv_…), which invitations.revoke takes; not its token. */
                            id: string;
                            /** @description The invited address. */
                            email: string;
                            /**
                             * @description The role the invitee gets on accepting.
                             * @enum {string}
                             */
                            role: "member" | "admin";
                            /** @description The user ID of the admin who issued it last; null once that user is deleted. */
                            invitedBy: string | null;
                            /** @description When it was last issued; inviting the address again moves it. */
                            issuedAt: number;
                            /** @description When its link stops working; invite the address again to send a new one. */
                            expiresAt: number;
                        };
                        /**
                         * @description email: the invitee was mailed the link. link: nothing was mailed (no system mail on this installation); pass the link on.
                         * @enum {string}
                         */
                        delivery: "email" | "link";
                        /** @description With delivery link only, the invitation's link, which works once and only for the invited address; null when mailed. */
                        link: string | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description rate_limited */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description invitation_delivery_failed */
            502: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "invitations.revoke": {
        parameters: {
            query?: never;
            header: {
                /** @description The workspace a signed-in user acts on, one the user is a member of. */
                "Customer-Lite-Workspace": string;
            };
            path: {
                invitationId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        invitationId: string;
                        /** @constant */
                        revoked: true;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "invitations.accept": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @description The token from the invitation's link (cl_inv_…). */
                    token: string;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        name: string;
                        /** @description Milliseconds since the Unix epoch. */
                        createdAt: number;
                        /** @description Whether a workflow version that sends email goes live only after a person approves it through a mailed link; off by default. */
                        sendApprovalRequired: boolean;
                        /**
                         * @description The caller's role in the workspace.
                         * @enum {string}
                         */
                        role: "member" | "admin";
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "projects.list": {
        parameters: {
            query?: never;
            header: {
                /** @description The workspace a signed-in user acts on, one the user is a member of. */
                "Customer-Lite-Workspace": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        projects: {
                            /** @description The project's ID, which a session names in the Customer-Lite-Project header. */
                            id: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description The project's open and click tracking, both on until an admin changes them with projects.setTracking. A workflow's tracking (workflows.setTracking), a send step's tracking, or a customer's trackingOptOut attribute can turn it off for a message; text-only mail is never tracked. You are the controller of your recipients' data: where the law asks for their consent to tracking, obtaining it is yours. */
                            tracking: {
                                /** @description Whether the project's HTML mail carries an invisible image that records opens. */
                                opens: boolean;
                                /** @description Whether links in the project's HTML mail are rewritten to record clicks before they redirect. */
                                clicks: boolean;
                            };
                        }[];
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "projects.create": {
        parameters: {
            query?: never;
            header: {
                /** @description The workspace a signed-in user acts on, one the user is a member of. */
                "Customer-Lite-Workspace": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": {
                    idempotencyKey?: string;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @description The project's ID, which a session names in the Customer-Lite-Project header. */
                        id: string;
                        /** @description Milliseconds since the Unix epoch. */
                        createdAt: number;
                        /** @description The project's open and click tracking, both on until an admin changes them with projects.setTracking. A workflow's tracking (workflows.setTracking), a send step's tracking, or a customer's trackingOptOut attribute can turn it off for a message; text-only mail is never tracked. You are the controller of your recipients' data: where the law asks for their consent to tracking, obtaining it is yours. */
                        tracking: {
                            /** @description Whether the project's HTML mail carries an invisible image that records opens. */
                            opens: boolean;
                            /** @description Whether links in the project's HTML mail are rewritten to record clicks before they redirect. */
                            clicks: boolean;
                        };
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "projects.getTracking": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        projectId: string;
                        /** @description The project's open and click tracking, both on until an admin changes them with projects.setTracking. A workflow's tracking (workflows.setTracking), a send step's tracking, or a customer's trackingOptOut attribute can turn it off for a message; text-only mail is never tracked. You are the controller of your recipients' data: where the law asks for their consent to tracking, obtaining it is yours. */
                        tracking: {
                            /** @description Whether the project's HTML mail carries an invisible image that records opens. */
                            opens: boolean;
                            /** @description Whether links in the project's HTML mail are rewritten to record clicks before they redirect. */
                            clicks: boolean;
                        };
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "projects.setTracking": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @description Record opens with an invisible image in HTML mail. */
                    opens: boolean;
                    /** @description Rewrite links in HTML mail to record clicks. */
                    clicks: boolean;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        projectId: string;
                        /** @description The project's open and click tracking, both on until an admin changes them with projects.setTracking. A workflow's tracking (workflows.setTracking), a send step's tracking, or a customer's trackingOptOut attribute can turn it off for a message; text-only mail is never tracked. You are the controller of your recipients' data: where the law asks for their consent to tracking, obtaining it is yours. */
                        tracking: {
                            /** @description Whether the project's HTML mail carries an invisible image that records opens. */
                            opens: boolean;
                            /** @description Whether links in the project's HTML mail are rewritten to record clicks before they redirect. */
                            clicks: boolean;
                        };
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "sending.get": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        projectId: string;
                        /** @description The pause of all the project's sending, set by sending.pause and cleared only by sending.resume; null while not paused. While paused, runs keep running and each message of every workflow waits as waiting:paused instead of being sent; a message still waiting 72 hours after it first waited is skipped as skipped:paused. A workflow paused by workflows.pause stays paused after sending.resume. */
                        paused: {
                            /** @description When the project's sending was paused. */
                            at: number;
                            /** @description Who paused it. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            };
                        } | null;
                        /** @description Whether the workspace requires a person to approve, through a mailed link, a workflow version that sends email before it goes live; off by default. */
                        sendApprovalRequired: boolean;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "sending.pause": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        projectId: string;
                        /** @description The pause of all the project's sending, set by sending.pause and cleared only by sending.resume; null while not paused. While paused, runs keep running and each message of every workflow waits as waiting:paused instead of being sent; a message still waiting 72 hours after it first waited is skipped as skipped:paused. A workflow paused by workflows.pause stays paused after sending.resume. */
                        paused: {
                            /** @description When the project's sending was paused. */
                            at: number;
                            /** @description Who paused it. */
                            by: {
                                /** @constant */
                                kind: "project_key";
                                /** @description The API key's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "user";
                                /** @description The signed-in user's ID. */
                                id: string;
                            } | {
                                /** @constant */
                                kind: "grant";
                                /** @description The MCP connection's grant ID. */
                                id: string;
                                /** @description The user whose connection it is. */
                                userId: string;
                            };
                        } | null;
                        /** @description Whether the workspace requires a person to approve, through a mailed link, a workflow version that sends email before it goes live; off by default. */
                        sendApprovalRequired: boolean;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "sending.resume": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": {
                    /** @description The token from a `confirmation_required` answer to the same call, to commit what it previewed. */
                    confirmation?: string;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /**
                         * @description confirmation_required: nothing changed; `preview` shows what would be sent and `confirmation` holds the token. done: the call ran, and `result` holds its result.
                         * @enum {string}
                         */
                        status: "confirmation_required" | "done";
                        /** @description With confirmation_required: who would be sent what. Show it to the user. */
                        preview?: {
                            /** @description The action the preview is of; its token confirms only that action. */
                            action: string;
                            workflow?: {
                                id: string;
                                name: string;
                                /** @description The version that would go live; for a resume, which changes no version, the live version. */
                                version: number;
                                /** @description The version live now; null if none. */
                                liveVersion: number | null;
                            };
                            recipients: {
                                /** @description Whether the counts are exact; an estimate can change before mail is sent. */
                                exact: boolean;
                                /** @description Milliseconds since the Unix epoch. */
                                scheduledAt?: number;
                                localTime?: string;
                                audience?: string;
                                timezone?: string;
                                triggerEvent?: string;
                                /** @description An estimate for an event-triggered workflow: the customers who had its trigger event in the last 30 days. */
                                customersWithTriggerEventLast30Days?: number;
                            };
                            /** @description Each send step's sender, subject, body, and html (when it has one) as written; show them as text, the html as its source, never rendered. */
                            sends: {
                                stepId: string;
                                from: string;
                                subject: string;
                                body: string;
                                html?: string;
                                /** @description The branch decisions, in order, that a run must take to reach this email. */
                                branchPath?: {
                                    stepId: string;
                                    /** @enum {string} */
                                    branch: "yes" | "no";
                                }[];
                                /** @description The warnings on this send step. body_looks_like_html: the step has no html and its body has HTML tags, which the recipient sees as written; put the HTML in html and keep body as plain text. tracking_needs_html: the step has no html while it tracks opens or clicks, by the project's and the workflow's tracking settings as they are now and the step's own tracking, and nothing can be tracked without an html; add an html, or turn the step's tracking off for a deliberately plain-text email. template_syntax_sent_as_written: the step's subject, body, or html has a Liquid or Jinja tag such as {% if %}, which the recipient sees as written, since only output tags such as {{ customer.first_name }} are filled in; write the text every recipient should read. None refuses the save or the activation. */
                                warnings: ("body_looks_like_html" | "tracking_needs_html" | "template_syntax_sent_as_written")[];
                            }[];
                            /** @description Whether the workspace requires send approval (off by default). True: the confirmed call creates a send approval that a person decides through a link before anything is sent. False: the confirmed call makes the version live at once. Always false for a resume, which needs no approval since the live version does not change. */
                            approvalRequired: boolean;
                            /** @description sender_not_verified: a send step's from domain is not a verified sending domain, so the confirmed call is refused until it is. body_looks_like_html, tracking_needs_html, and template_syntax_sent_as_written: at least one send step has that warning, named in its `sends` entry; they do not refuse the confirmed call. Only sender_not_verified refuses it; more codes may be added, so treat a code you do not know as one that does not refuse. */
                            warnings: ("sender_not_verified" | "body_looks_like_html" | "tracking_needs_html" | "template_syntax_sent_as_written")[];
                            /** @description For a resume: the held mail it releases. Each released message is checked again before it is sent, so one whose customer unsubscribed or whose sender is no longer verified is skipped; `sends` is empty. */
                            held?: {
                                /** @description The messages the pause holds, which the confirmed call releases to be sent. */
                                messages: number;
                            };
                        };
                        /** @description With confirmation_required: the token that confirms this preview. */
                        confirmation?: {
                            /** @description Pass it as `confirmation` in the same call, once. */
                            token: string;
                            /** @description Milliseconds since the Unix epoch. */
                            expiresAt: number;
                        };
                        /** @description With done: the action's result. */
                        result?: {
                            projectId: string;
                            /** @description The pause of all the project's sending, set by sending.pause and cleared only by sending.resume; null while not paused. While paused, runs keep running and each message of every workflow waits as waiting:paused instead of being sent; a message still waiting 72 hours after it first waited is skipped as skipped:paused. A workflow paused by workflows.pause stays paused after sending.resume. */
                            paused: {
                                /** @description When the project's sending was paused. */
                                at: number;
                                /** @description Who paused it. */
                                by: {
                                    /** @constant */
                                    kind: "project_key";
                                    /** @description The API key's ID. */
                                    id: string;
                                } | {
                                    /** @constant */
                                    kind: "user";
                                    /** @description The signed-in user's ID. */
                                    id: string;
                                } | {
                                    /** @constant */
                                    kind: "grant";
                                    /** @description The MCP connection's grant ID. */
                                    id: string;
                                    /** @description The user whose connection it is. */
                                    userId: string;
                                };
                            } | null;
                            /** @description Whether the workspace requires a person to approve, through a mailed link, a workflow version that sends email before it goes live; off by default. */
                            sendApprovalRequired: boolean;
                        };
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description confirmation_invalid */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description rate_limited */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "sendingDomains.list": {
        parameters: {
            query?: never;
            header?: {
                /** @description The workspace a signed-in user acts on, one the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Workspace"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        sendingDomains: {
                            /** @description The domain's ID (sdm_…), which get, verify, and remove take. */
                            id: string;
                            /** @description The domain as stored: lower case, without a trailing dot, IDNs as A-labels. */
                            domain: string;
                            /**
                             * @description pending_ownership: publish the ownership TXT record. provisioning: ownership is proven and the provider sets the domain up; its records follow within minutes. pending_dns: publish the DKIM and MAIL FROM records; it expires if the provider has not verified them by expiresAt, 72 hours after the claim. verified: mail may be sent from the domain. removing: being removed; it sends nothing. expired: not proven or verified in time; add it again to start over. failed: see failureReason; add it again to start over, except for domain_in_use, which the installation's operator settles.
                             * @enum {string}
                             */
                            status: "pending_ownership" | "provisioning" | "pending_dns" | "verified" | "removing" | "expired" | "failed";
                            /**
                             * @description runtime: added through sendingDomains.add and set up automatically; operator: set up by the installation's operator, who also removes it.
                             * @enum {string}
                             */
                            managedBy: "runtime" | "operator";
                            /** @description The bounce (MAIL FROM) domain, such as bounce.example.com, which needs its own MX and SPF records; null for an operator's domain. */
                            mailFromDomain: string | null;
                            /** @description Why a pending_ownership domain whose TXT record was found is not set up yet: no_plan (the organization needs a plan or credits first), sending_held (the operator holds this user's sending), or domain_limit (the workspace is at a limit on its domains: at the limit on domains not yet verified, one being verified makes room; at the limit on all its domains, only one being removed, expiring, or failing does). It is set up at the next check once that is resolved, unless its 72-hour window ends first and it expires; null otherwise. */
                            waitingReason: ("sending_held" | "no_plan" | "domain_limit") | null;
                            /** @description Why a domain failed: domain_in_use (another workspace holds it, or a parent domain of it), revoked (sending from it was revoked), or setup_failed (setting it up for sending failed; the installation's operator is told why). Null otherwise. Treat another value as a reason this list does not describe yet. */
                            failureReason: ("domain_in_use" | "revoked" | "setup_failed") | null;
                            /** @description While removing: removed (by a user), expired, failed, or revoked (by the provider); null otherwise. */
                            removalReason: ("removed" | "expired" | "failed" | "revoked") | null;
                            /** @description When the current step must be done by: proving ownership (72 hours from add) or the provider's verification (72 hours); null otherwise. */
                            expiresAt: number | null;
                            verifiedAt: number | null;
                            /** @description When our DNS check last looked at the records shown in records, whose states are from it. Null until the records shown have been checked: a domain claimed (provisioning) shows new records, checked first once the provider has set them up. Compare it with an earlier answer to tell whether a new check ran. Once every record is seen, the provider's own checks follow, and verifiedAt says when they succeeded. */
                            lastCheckedAt: number | null;
                            /** @description On a verified domain: since when our daily check finds one of its required records missing, changed, or proxied. Sending goes on; fix the records sendingDomains.get lists with their advice, and the next daily check clears it. Null otherwise. */
                            dnsWarningSince: number | null;
                        }[];
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "sendingDomains.add": {
        parameters: {
            query?: never;
            header: {
                /** @description The workspace a signed-in user acts on, one the user is a member of. */
                "Customer-Lite-Workspace": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @description The domain to send from, such as example.com; an address or a URL is reduced to its domain. */
                    domain: string;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @description The domain's ID (sdm_…), which get, verify, and remove take. */
                        id: string;
                        /** @description The domain as stored: lower case, without a trailing dot, IDNs as A-labels. */
                        domain: string;
                        /**
                         * @description pending_ownership: publish the ownership TXT record. provisioning: ownership is proven and the provider sets the domain up; its records follow within minutes. pending_dns: publish the DKIM and MAIL FROM records; it expires if the provider has not verified them by expiresAt, 72 hours after the claim. verified: mail may be sent from the domain. removing: being removed; it sends nothing. expired: not proven or verified in time; add it again to start over. failed: see failureReason; add it again to start over, except for domain_in_use, which the installation's operator settles.
                         * @enum {string}
                         */
                        status: "pending_ownership" | "provisioning" | "pending_dns" | "verified" | "removing" | "expired" | "failed";
                        /**
                         * @description runtime: added through sendingDomains.add and set up automatically; operator: set up by the installation's operator, who also removes it.
                         * @enum {string}
                         */
                        managedBy: "runtime" | "operator";
                        /** @description The bounce (MAIL FROM) domain, such as bounce.example.com, which needs its own MX and SPF records; null for an operator's domain. */
                        mailFromDomain: string | null;
                        /** @description Why a pending_ownership domain whose TXT record was found is not set up yet: no_plan (the organization needs a plan or credits first), sending_held (the operator holds this user's sending), or domain_limit (the workspace is at a limit on its domains: at the limit on domains not yet verified, one being verified makes room; at the limit on all its domains, only one being removed, expiring, or failing does). It is set up at the next check once that is resolved, unless its 72-hour window ends first and it expires; null otherwise. */
                        waitingReason: ("sending_held" | "no_plan" | "domain_limit") | null;
                        /** @description Why a domain failed: domain_in_use (another workspace holds it, or a parent domain of it), revoked (sending from it was revoked), or setup_failed (setting it up for sending failed; the installation's operator is told why). Null otherwise. Treat another value as a reason this list does not describe yet. */
                        failureReason: ("domain_in_use" | "revoked" | "setup_failed") | null;
                        /** @description While removing: removed (by a user), expired, failed, or revoked (by the provider); null otherwise. */
                        removalReason: ("removed" | "expired" | "failed" | "revoked") | null;
                        /** @description When the current step must be done by: proving ownership (72 hours from add) or the provider's verification (72 hours); null otherwise. */
                        expiresAt: number | null;
                        verifiedAt: number | null;
                        /** @description When our DNS check last looked at the records shown in records, whose states are from it. Null until the records shown have been checked: a domain claimed (provisioning) shows new records, checked first once the provider has set them up. Compare it with an earlier answer to tell whether a new check ran. Once every record is seen, the provider's own checks follow, and verifiedAt says when they succeeded. */
                        lastCheckedAt: number | null;
                        /** @description On a verified domain: since when our daily check finds one of its required records missing, changed, or proxied. Sending goes on; fix the records sendingDomains.get lists with their advice, and the next daily check clears it. Null otherwise. */
                        dnsWarningSince: number | null;
                        /** @description The DNS records to publish now, each with what our last check saw: the ownership TXT while pending_ownership, then the DKIM, MAIL FROM, and DMARC records. On Cloudflare, set every record to DNS only (grey cloud), never Proxied (orange cloud). */
                        records: {
                            /**
                             * @description ownership: the TXT that proves this workspace controls the domain's DNS; dkim: one of three CNAMEs that sign mail; mail_from_mx and mail_from_spf: the bounce domain's MX and SPF, which align SPF for DMARC; dmarc: a DMARC policy, recommended.
                             * @enum {string}
                             */
                            purpose: "ownership" | "dkim" | "mail_from_mx" | "mail_from_spf" | "dmarc";
                            /** @enum {string} */
                            type: "TXT" | "CNAME" | "MX";
                            /** @description The record's full name, such as bounce.example.com. */
                            name: string;
                            /** @description The name relative to the domain added, as most DNS hosts ask for it, such as bounce or abc._domainkey; @ for the domain itself. If the DNS host manages a parent of the domain (mail.example.com added, example.com managed), add the subdomain to it (bounce.mail, and mail for @), or use name. */
                            host: string;
                            /** @description What to publish: a TXT record's text (without quotes), a CNAME's target, or an MX record's mail server. */
                            value: string;
                            /** @description An MX record's priority; null for the others. */
                            priority: number | null;
                            /** @description Whether verification needs it; only DMARC is recommended rather than required. */
                            required: boolean;
                            /**
                             * @description present: published as shown. missing: not found. mismatch: something else is published at the name. proxied: the DNS host proxies the name (Cloudflare's orange cloud), which hides the record, so it never verifies: set it to DNS only (grey cloud). unchecked: not checked yet, or the check got no answer.
                             * @enum {string}
                             */
                            state: "present" | "missing" | "mismatch" | "proxied" | "unchecked";
                            /** @description What to do about the record in its state; null once it is published as shown. */
                            advice: string | null;
                        }[];
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description sending_domain_refused or domain_limit_reached */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description rate_limited */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description provisioning_unavailable */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "sendingDomains.get": {
        parameters: {
            query?: never;
            header?: {
                /** @description The workspace a signed-in user acts on, one the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Workspace"?: string;
            };
            path: {
                domainId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @description The domain's ID (sdm_…), which get, verify, and remove take. */
                        id: string;
                        /** @description The domain as stored: lower case, without a trailing dot, IDNs as A-labels. */
                        domain: string;
                        /**
                         * @description pending_ownership: publish the ownership TXT record. provisioning: ownership is proven and the provider sets the domain up; its records follow within minutes. pending_dns: publish the DKIM and MAIL FROM records; it expires if the provider has not verified them by expiresAt, 72 hours after the claim. verified: mail may be sent from the domain. removing: being removed; it sends nothing. expired: not proven or verified in time; add it again to start over. failed: see failureReason; add it again to start over, except for domain_in_use, which the installation's operator settles.
                         * @enum {string}
                         */
                        status: "pending_ownership" | "provisioning" | "pending_dns" | "verified" | "removing" | "expired" | "failed";
                        /**
                         * @description runtime: added through sendingDomains.add and set up automatically; operator: set up by the installation's operator, who also removes it.
                         * @enum {string}
                         */
                        managedBy: "runtime" | "operator";
                        /** @description The bounce (MAIL FROM) domain, such as bounce.example.com, which needs its own MX and SPF records; null for an operator's domain. */
                        mailFromDomain: string | null;
                        /** @description Why a pending_ownership domain whose TXT record was found is not set up yet: no_plan (the organization needs a plan or credits first), sending_held (the operator holds this user's sending), or domain_limit (the workspace is at a limit on its domains: at the limit on domains not yet verified, one being verified makes room; at the limit on all its domains, only one being removed, expiring, or failing does). It is set up at the next check once that is resolved, unless its 72-hour window ends first and it expires; null otherwise. */
                        waitingReason: ("sending_held" | "no_plan" | "domain_limit") | null;
                        /** @description Why a domain failed: domain_in_use (another workspace holds it, or a parent domain of it), revoked (sending from it was revoked), or setup_failed (setting it up for sending failed; the installation's operator is told why). Null otherwise. Treat another value as a reason this list does not describe yet. */
                        failureReason: ("domain_in_use" | "revoked" | "setup_failed") | null;
                        /** @description While removing: removed (by a user), expired, failed, or revoked (by the provider); null otherwise. */
                        removalReason: ("removed" | "expired" | "failed" | "revoked") | null;
                        /** @description When the current step must be done by: proving ownership (72 hours from add) or the provider's verification (72 hours); null otherwise. */
                        expiresAt: number | null;
                        verifiedAt: number | null;
                        /** @description When our DNS check last looked at the records shown in records, whose states are from it. Null until the records shown have been checked: a domain claimed (provisioning) shows new records, checked first once the provider has set them up. Compare it with an earlier answer to tell whether a new check ran. Once every record is seen, the provider's own checks follow, and verifiedAt says when they succeeded. */
                        lastCheckedAt: number | null;
                        /** @description On a verified domain: since when our daily check finds one of its required records missing, changed, or proxied. Sending goes on; fix the records sendingDomains.get lists with their advice, and the next daily check clears it. Null otherwise. */
                        dnsWarningSince: number | null;
                        /** @description The DNS records to publish now, each with what our last check saw: the ownership TXT while pending_ownership, then the DKIM, MAIL FROM, and DMARC records. On Cloudflare, set every record to DNS only (grey cloud), never Proxied (orange cloud). */
                        records: {
                            /**
                             * @description ownership: the TXT that proves this workspace controls the domain's DNS; dkim: one of three CNAMEs that sign mail; mail_from_mx and mail_from_spf: the bounce domain's MX and SPF, which align SPF for DMARC; dmarc: a DMARC policy, recommended.
                             * @enum {string}
                             */
                            purpose: "ownership" | "dkim" | "mail_from_mx" | "mail_from_spf" | "dmarc";
                            /** @enum {string} */
                            type: "TXT" | "CNAME" | "MX";
                            /** @description The record's full name, such as bounce.example.com. */
                            name: string;
                            /** @description The name relative to the domain added, as most DNS hosts ask for it, such as bounce or abc._domainkey; @ for the domain itself. If the DNS host manages a parent of the domain (mail.example.com added, example.com managed), add the subdomain to it (bounce.mail, and mail for @), or use name. */
                            host: string;
                            /** @description What to publish: a TXT record's text (without quotes), a CNAME's target, or an MX record's mail server. */
                            value: string;
                            /** @description An MX record's priority; null for the others. */
                            priority: number | null;
                            /** @description Whether verification needs it; only DMARC is recommended rather than required. */
                            required: boolean;
                            /**
                             * @description present: published as shown. missing: not found. mismatch: something else is published at the name. proxied: the DNS host proxies the name (Cloudflare's orange cloud), which hides the record, so it never verifies: set it to DNS only (grey cloud). unchecked: not checked yet, or the check got no answer.
                             * @enum {string}
                             */
                            state: "present" | "missing" | "mismatch" | "proxied" | "unchecked";
                            /** @description What to do about the record in its state; null once it is published as shown. */
                            advice: string | null;
                        }[];
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "sendingDomains.verify": {
        parameters: {
            query?: never;
            header: {
                /** @description The workspace a signed-in user acts on, one the user is a member of. */
                "Customer-Lite-Workspace": string;
            };
            path: {
                domainId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @description The domain's ID (sdm_…), which get, verify, and remove take. */
                        id: string;
                        /** @description The domain as stored: lower case, without a trailing dot, IDNs as A-labels. */
                        domain: string;
                        /**
                         * @description pending_ownership: publish the ownership TXT record. provisioning: ownership is proven and the provider sets the domain up; its records follow within minutes. pending_dns: publish the DKIM and MAIL FROM records; it expires if the provider has not verified them by expiresAt, 72 hours after the claim. verified: mail may be sent from the domain. removing: being removed; it sends nothing. expired: not proven or verified in time; add it again to start over. failed: see failureReason; add it again to start over, except for domain_in_use, which the installation's operator settles.
                         * @enum {string}
                         */
                        status: "pending_ownership" | "provisioning" | "pending_dns" | "verified" | "removing" | "expired" | "failed";
                        /**
                         * @description runtime: added through sendingDomains.add and set up automatically; operator: set up by the installation's operator, who also removes it.
                         * @enum {string}
                         */
                        managedBy: "runtime" | "operator";
                        /** @description The bounce (MAIL FROM) domain, such as bounce.example.com, which needs its own MX and SPF records; null for an operator's domain. */
                        mailFromDomain: string | null;
                        /** @description Why a pending_ownership domain whose TXT record was found is not set up yet: no_plan (the organization needs a plan or credits first), sending_held (the operator holds this user's sending), or domain_limit (the workspace is at a limit on its domains: at the limit on domains not yet verified, one being verified makes room; at the limit on all its domains, only one being removed, expiring, or failing does). It is set up at the next check once that is resolved, unless its 72-hour window ends first and it expires; null otherwise. */
                        waitingReason: ("sending_held" | "no_plan" | "domain_limit") | null;
                        /** @description Why a domain failed: domain_in_use (another workspace holds it, or a parent domain of it), revoked (sending from it was revoked), or setup_failed (setting it up for sending failed; the installation's operator is told why). Null otherwise. Treat another value as a reason this list does not describe yet. */
                        failureReason: ("domain_in_use" | "revoked" | "setup_failed") | null;
                        /** @description While removing: removed (by a user), expired, failed, or revoked (by the provider); null otherwise. */
                        removalReason: ("removed" | "expired" | "failed" | "revoked") | null;
                        /** @description When the current step must be done by: proving ownership (72 hours from add) or the provider's verification (72 hours); null otherwise. */
                        expiresAt: number | null;
                        verifiedAt: number | null;
                        /** @description When our DNS check last looked at the records shown in records, whose states are from it. Null until the records shown have been checked: a domain claimed (provisioning) shows new records, checked first once the provider has set them up. Compare it with an earlier answer to tell whether a new check ran. Once every record is seen, the provider's own checks follow, and verifiedAt says when they succeeded. */
                        lastCheckedAt: number | null;
                        /** @description On a verified domain: since when our daily check finds one of its required records missing, changed, or proxied. Sending goes on; fix the records sendingDomains.get lists with their advice, and the next daily check clears it. Null otherwise. */
                        dnsWarningSince: number | null;
                        /** @description The DNS records to publish now, each with what our last check saw: the ownership TXT while pending_ownership, then the DKIM, MAIL FROM, and DMARC records. On Cloudflare, set every record to DNS only (grey cloud), never Proxied (orange cloud). */
                        records: {
                            /**
                             * @description ownership: the TXT that proves this workspace controls the domain's DNS; dkim: one of three CNAMEs that sign mail; mail_from_mx and mail_from_spf: the bounce domain's MX and SPF, which align SPF for DMARC; dmarc: a DMARC policy, recommended.
                             * @enum {string}
                             */
                            purpose: "ownership" | "dkim" | "mail_from_mx" | "mail_from_spf" | "dmarc";
                            /** @enum {string} */
                            type: "TXT" | "CNAME" | "MX";
                            /** @description The record's full name, such as bounce.example.com. */
                            name: string;
                            /** @description The name relative to the domain added, as most DNS hosts ask for it, such as bounce or abc._domainkey; @ for the domain itself. If the DNS host manages a parent of the domain (mail.example.com added, example.com managed), add the subdomain to it (bounce.mail, and mail for @), or use name. */
                            host: string;
                            /** @description What to publish: a TXT record's text (without quotes), a CNAME's target, or an MX record's mail server. */
                            value: string;
                            /** @description An MX record's priority; null for the others. */
                            priority: number | null;
                            /** @description Whether verification needs it; only DMARC is recommended rather than required. */
                            required: boolean;
                            /**
                             * @description present: published as shown. missing: not found. mismatch: something else is published at the name. proxied: the DNS host proxies the name (Cloudflare's orange cloud), which hides the record, so it never verifies: set it to DNS only (grey cloud). unchecked: not checked yet, or the check got no answer.
                             * @enum {string}
                             */
                            state: "present" | "missing" | "mismatch" | "proxied" | "unchecked";
                            /** @description What to do about the record in its state; null once it is published as shown. */
                            advice: string | null;
                        }[];
                        /** @description What this call did about a new check. A record's state in records is what the last check saw, not the result of this call. */
                        check: {
                            /**
                             * @description queued: our DNS check of the records runs within seconds; the records and lastCheckedAt in this answer are still the previous check's, so read sendingDomains.get a few seconds later and look for a newer lastCheckedAt or a new status (a TXT record that is seen moves the domain to provisioning, where lastCheckedAt is null until its new records are checked). checked_recently: our DNS check looked at the records less than a minute ago (lastCheckedAt), so no new check was queued; the records are that check's result, and a call after nextAllowedAt queues one. on_schedule: there is no DNS check to bring forward, whenever the last check was: the domain is being set up at the provider (provisioning), every record was seen and the provider's own checks keep their schedule (pending_dns), it is verified and checked daily, or the installation's operator manages it. Treat another value as an outcome this list does not describe yet.
                             * @enum {string}
                             */
                            outcome: "queued" | "checked_recently" | "on_schedule";
                            /** @description With checked_recently: from when a call queues a new check. Null otherwise. */
                            nextAllowedAt: number | null;
                        };
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description provisioning_unavailable */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "sendingDomains.remove": {
        parameters: {
            query?: never;
            header: {
                /** @description The workspace a signed-in user acts on, one the user is a member of. */
                "Customer-Lite-Workspace": string;
            };
            path: {
                domainId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /**
                         * @description removing: it sends nothing more and is being deleted at the provider; sendingDomains.list shows it until that is done. deleted: it is gone.
                         * @enum {string}
                         */
                        outcome: "removing" | "deleted";
                        /** @description The domain while removing; null once deleted. */
                        sendingDomain: {
                            /** @description The domain's ID (sdm_…), which get, verify, and remove take. */
                            id: string;
                            /** @description The domain as stored: lower case, without a trailing dot, IDNs as A-labels. */
                            domain: string;
                            /**
                             * @description pending_ownership: publish the ownership TXT record. provisioning: ownership is proven and the provider sets the domain up; its records follow within minutes. pending_dns: publish the DKIM and MAIL FROM records; it expires if the provider has not verified them by expiresAt, 72 hours after the claim. verified: mail may be sent from the domain. removing: being removed; it sends nothing. expired: not proven or verified in time; add it again to start over. failed: see failureReason; add it again to start over, except for domain_in_use, which the installation's operator settles.
                             * @enum {string}
                             */
                            status: "pending_ownership" | "provisioning" | "pending_dns" | "verified" | "removing" | "expired" | "failed";
                            /**
                             * @description runtime: added through sendingDomains.add and set up automatically; operator: set up by the installation's operator, who also removes it.
                             * @enum {string}
                             */
                            managedBy: "runtime" | "operator";
                            /** @description The bounce (MAIL FROM) domain, such as bounce.example.com, which needs its own MX and SPF records; null for an operator's domain. */
                            mailFromDomain: string | null;
                            /** @description Why a pending_ownership domain whose TXT record was found is not set up yet: no_plan (the organization needs a plan or credits first), sending_held (the operator holds this user's sending), or domain_limit (the workspace is at a limit on its domains: at the limit on domains not yet verified, one being verified makes room; at the limit on all its domains, only one being removed, expiring, or failing does). It is set up at the next check once that is resolved, unless its 72-hour window ends first and it expires; null otherwise. */
                            waitingReason: ("sending_held" | "no_plan" | "domain_limit") | null;
                            /** @description Why a domain failed: domain_in_use (another workspace holds it, or a parent domain of it), revoked (sending from it was revoked), or setup_failed (setting it up for sending failed; the installation's operator is told why). Null otherwise. Treat another value as a reason this list does not describe yet. */
                            failureReason: ("domain_in_use" | "revoked" | "setup_failed") | null;
                            /** @description While removing: removed (by a user), expired, failed, or revoked (by the provider); null otherwise. */
                            removalReason: ("removed" | "expired" | "failed" | "revoked") | null;
                            /** @description When the current step must be done by: proving ownership (72 hours from add) or the provider's verification (72 hours); null otherwise. */
                            expiresAt: number | null;
                            verifiedAt: number | null;
                            /** @description When our DNS check last looked at the records shown in records, whose states are from it. Null until the records shown have been checked: a domain claimed (provisioning) shows new records, checked first once the provider has set them up. Compare it with an earlier answer to tell whether a new check ran. Once every record is seen, the provider's own checks follow, and verifiedAt says when they succeeded. */
                            lastCheckedAt: number | null;
                            /** @description On a verified domain: since when our daily check finds one of its required records missing, changed, or proxied. Sending goes on; fix the records sendingDomains.get lists with their advice, and the next daily check clears it. Null otherwise. */
                            dnsWarningSince: number | null;
                            /** @description The DNS records to publish now, each with what our last check saw: the ownership TXT while pending_ownership, then the DKIM, MAIL FROM, and DMARC records. On Cloudflare, set every record to DNS only (grey cloud), never Proxied (orange cloud). */
                            records: {
                                /**
                                 * @description ownership: the TXT that proves this workspace controls the domain's DNS; dkim: one of three CNAMEs that sign mail; mail_from_mx and mail_from_spf: the bounce domain's MX and SPF, which align SPF for DMARC; dmarc: a DMARC policy, recommended.
                                 * @enum {string}
                                 */
                                purpose: "ownership" | "dkim" | "mail_from_mx" | "mail_from_spf" | "dmarc";
                                /** @enum {string} */
                                type: "TXT" | "CNAME" | "MX";
                                /** @description The record's full name, such as bounce.example.com. */
                                name: string;
                                /** @description The name relative to the domain added, as most DNS hosts ask for it, such as bounce or abc._domainkey; @ for the domain itself. If the DNS host manages a parent of the domain (mail.example.com added, example.com managed), add the subdomain to it (bounce.mail, and mail for @), or use name. */
                                host: string;
                                /** @description What to publish: a TXT record's text (without quotes), a CNAME's target, or an MX record's mail server. */
                                value: string;
                                /** @description An MX record's priority; null for the others. */
                                priority: number | null;
                                /** @description Whether verification needs it; only DMARC is recommended rather than required. */
                                required: boolean;
                                /**
                                 * @description present: published as shown. missing: not found. mismatch: something else is published at the name. proxied: the DNS host proxies the name (Cloudflare's orange cloud), which hides the record, so it never verifies: set it to DNS only (grey cloud). unchecked: not checked yet, or the check got no answer.
                                 * @enum {string}
                                 */
                                state: "present" | "missing" | "mismatch" | "proxied" | "unchecked";
                                /** @description What to do about the record in its state; null once it is published as shown. */
                                advice: string | null;
                            }[];
                        } | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict or domain_in_use_by_sends */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description provisioning_unavailable */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "apiKeys.list": {
        parameters: {
            query?: never;
            header: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. */
                "Customer-Lite-Project": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        keys: {
                            /** @description The key's ID, which apiKeys.revoke takes; not the key. */
                            id: string;
                            /** @description The name given when the key was created; null without one. Written by a person. */
                            name: string | null;
                            /** @description The key's type prefix: cl_sk_ for a secret key. */
                            prefix: string;
                            /** @description The last four characters of the key. */
                            last4: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description The ID of the user who created it; null for a key made before users. */
                            createdBy: string | null;
                            /** @description When it was revoked; null while it authenticates. */
                            revokedAt: number | null;
                            /** @description When the key last authenticated a request, on REST or MCP. It is recorded at most once every 5 minutes, so the latest use may be up to that much later; null if it never has. Check it before revoking a key, to see whether something still uses it. */
                            lastUsedAt: number | null;
                        }[];
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "apiKeys.create": {
        parameters: {
            query?: never;
            header: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. */
                "Customer-Lite-Project": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": {
                    /** @description A name for people, 1 to 100 characters on one line, such as where the key is used. Control, format (invisible), and line or paragraph separator characters, and a key or secret (cl_…), are refused with validation_error; leading and trailing spaces are dropped. It cannot be changed later. Omit it, or send null, for a key without a name. */
                    name?: string | null;
                    /** @description A unique string for this create call, such as a UUID. Send the same one when retrying a call whose answer was lost, so the retry creates no second key. */
                    idempotencyKey?: string;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        key: {
                            /** @description The key's ID, which apiKeys.revoke takes; not the key. */
                            id: string;
                            /** @description The name given when the key was created; null without one. Written by a person. */
                            name: string | null;
                            /** @description The key's type prefix: cl_sk_ for a secret key. */
                            prefix: string;
                            /** @description The last four characters of the key. */
                            last4: string;
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description The ID of the user who created it; null for a key made before users. */
                            createdBy: string | null;
                            /** @description When it was revoked; null while it authenticates. */
                            revokedAt: number | null;
                            /** @description When the key last authenticated a request, on REST or MCP. It is recorded at most once every 5 minutes, so the latest use may be up to that much later; null if it never has. Check it before revoking a key, to see whether something still uses it. */
                            lastUsedAt: number | null;
                        };
                        /** @description The key itself (cl_sk_…), as a Bearer token. Shown in this response only. */
                        secret: string;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "apiKeys.revoke": {
        parameters: {
            query?: never;
            header: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. */
                "Customer-Lite-Project": string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @description The key's ID, which apiKeys.revoke takes; not the key. */
                        id: string;
                        /** @description The name given when the key was created; null without one. Written by a person. */
                        name: string | null;
                        /** @description The key's type prefix: cl_sk_ for a secret key. */
                        prefix: string;
                        /** @description The last four characters of the key. */
                        last4: string;
                        /** @description Milliseconds since the Unix epoch. */
                        createdAt: number;
                        /** @description The ID of the user who created it; null for a key made before users. */
                        createdBy: string | null;
                        /** @description When it was revoked; null while it authenticates. */
                        revokedAt: number | null;
                        /** @description When the key last authenticated a request, on REST or MCP. It is recorded at most once every 5 minutes, so the latest use may be up to that much later; null if it never has. Check it before revoking a key, to see whether something still uses it. */
                        lastUsedAt: number | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "webhookEndpoints.list": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        webhookEndpoints: {
                            /** @description The endpoint's ID (whk_…). */
                            id: string;
                            name: string;
                            /** @description Where batches are posted. */
                            url: string;
                            /** @description The message event types it takes. */
                            eventTypes: ("message.sent" | "message.delivered" | "message.delayed" | "message.soft_bounced" | "message.bounced" | "message.complained" | "message.content_rejected" | "message.opened" | "message.clicked" | "message.unsubscribed" | "message.failed")[];
                            /**
                             * @description every: every event; first: only the first event of each type per message.
                             * @enum {string}
                             */
                            frequency: "every" | "first";
                            /** @description A disabled endpoint is kept and sent nothing. */
                            enabled: boolean;
                            /** @description The signing secret, redacted: the secret itself is shown only when created or rotated. */
                            signing: {
                                /** @description The prefix, cl_whsec_. */
                                prefix: string;
                                /** @description The last four characters. */
                                last4: string;
                                /** @description The secrets rotations replaced that still sign beside it, the newest first: at most two, each for 24 hours from when it was replaced. */
                                earlier: {
                                    /** @description The prefix, cl_whsec_. */
                                    prefix: string;
                                    /** @description The last four characters. */
                                    last4: string;
                                    /** @description When it stops signing. */
                                    expiresAt: number;
                                }[];
                            };
                            /** @description The last batch that failed; null when none did, or once one succeeds after it. Failed batches are retried for about 28 hours, then given up. What an HTTP status or errorClass means: 2xx: the receiver accepted it. 3xx: the URL redirects, and redirects are not followed; ask the user for the URL it should be, and update url. 401 or 403: the receiver refused the request; ask the user to check that it verifies with this endpoint's signing secret (the last four characters are in signing) and needs no other credential. Rotating the secret does not fix this until the receiver deploys the new one: rotate only if the secret was lost or leaked. 404 or 405: the path is wrong, or does not take POST. 413: the receiver must accept bodies of 96,000 bytes. 429 or 5xx: the receiver was busy or failed; look at its logs. timeout: it did not answer within 10 seconds; answer 2xx first and process afterwards. network: the request failed on the network (DNS, TLS certificate, or connection), and may have reached the receiver; check that the host is public, its server or tunnel is up, and it serves a valid certificate. url_refused: the URL rules refuse the url now; update it. secret_unavailable: this installation cannot decrypt the signing secret; its operator must restore the encryption key, so tell the user. */
                            lastFailure: {
                                /** @description Milliseconds since the Unix epoch. */
                                at: number;
                                /** @description The receiver's HTTP status; null for an error. */
                                status: number | null;
                                /** @description What stopped the attempt; null when the receiver answered. */
                                errorClass: ("timeout" | "network" | "url_refused" | "secret_unavailable") | null;
                                /** @description Whether the batch was given up, its events unsent. */
                                givenUp: boolean;
                            } | null;
                            /** @description When a batch was last given up, or an event dropped unsent; null when never. A success does not clear it, so events lost in an outage still show: tell the user those events were not delivered. */
                            lastGivenUpAt: number | null;
                            /** @description When a batch of events last reached the endpoint (it answered 2xx). Recorded at most once every 5 minutes, so the latest delivery may be up to that much later; null if none has. A webhookEndpoints.test does not set it. */
                            lastDeliveredAt: number | null;
                            /**
                             * @description Whether the endpoint works, judged from its batches of message events (a word, unlike the HTTP status numbers in lastFailure and in webhookEndpoints.test's answer). failing: lastFailure is set, so a batch failed and none has succeeded since. Read lastFailure, call webhookEndpoints.test, and act on the HTTP status or errorClass it answers. Once the test answers 2xx the receiver works, but failing stays until the next batch is delivered: a retry of the failed batch (lastFailure.givenUp false), or the next new event. A disabled endpoint gets no batch. Never delete and recreate an endpoint to clear failing: that drops its pending batches and gives it a new secret. active: a batch reached it in the last 7 days and none has failed since. no_recent_events: none in that time, which is not a fault by itself; if events were expected, check enabled and eventTypes, and call webhookEndpoints.test. It does not say whether the endpoint is enabled: read enabled.
                             * @enum {string}
                             */
                            status: "active" | "no_recent_events" | "failing";
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Milliseconds since the Unix epoch. */
                            updatedAt: number;
                        }[];
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "webhookEndpoints.create": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @description A name for people, 1 to 100 characters. */
                    name: string;
                    /** @description An https: URL on the default port, with no user name or password, whose host is a domain name (not localhost or an IP address) other than this installation's own app, API, MCP, and tracking hosts. */
                    url: string;
                    /** @description The message event types to send, at least one. */
                    eventTypes?: ("message.sent" | "message.delivered" | "message.delayed" | "message.soft_bounced" | "message.bounced" | "message.complained" | "message.content_rejected" | "message.opened" | "message.clicked" | "message.unsubscribed" | "message.failed")[];
                    /**
                     * @description every: every event of the types; first: only the first event of each type per message (the first open, the first click). A change applies to events produced after it.
                     * @enum {string}
                     */
                    frequency?: "every" | "first";
                    /** @description false keeps the endpoint and sends it nothing. */
                    enabled?: boolean;
                    idempotencyKey?: string;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        endpoint: {
                            /** @description The endpoint's ID (whk_…). */
                            id: string;
                            name: string;
                            /** @description Where batches are posted. */
                            url: string;
                            /** @description The message event types it takes. */
                            eventTypes: ("message.sent" | "message.delivered" | "message.delayed" | "message.soft_bounced" | "message.bounced" | "message.complained" | "message.content_rejected" | "message.opened" | "message.clicked" | "message.unsubscribed" | "message.failed")[];
                            /**
                             * @description every: every event; first: only the first event of each type per message.
                             * @enum {string}
                             */
                            frequency: "every" | "first";
                            /** @description A disabled endpoint is kept and sent nothing. */
                            enabled: boolean;
                            /** @description The signing secret, redacted: the secret itself is shown only when created or rotated. */
                            signing: {
                                /** @description The prefix, cl_whsec_. */
                                prefix: string;
                                /** @description The last four characters. */
                                last4: string;
                                /** @description The secrets rotations replaced that still sign beside it, the newest first: at most two, each for 24 hours from when it was replaced. */
                                earlier: {
                                    /** @description The prefix, cl_whsec_. */
                                    prefix: string;
                                    /** @description The last four characters. */
                                    last4: string;
                                    /** @description When it stops signing. */
                                    expiresAt: number;
                                }[];
                            };
                            /** @description The last batch that failed; null when none did, or once one succeeds after it. Failed batches are retried for about 28 hours, then given up. What an HTTP status or errorClass means: 2xx: the receiver accepted it. 3xx: the URL redirects, and redirects are not followed; ask the user for the URL it should be, and update url. 401 or 403: the receiver refused the request; ask the user to check that it verifies with this endpoint's signing secret (the last four characters are in signing) and needs no other credential. Rotating the secret does not fix this until the receiver deploys the new one: rotate only if the secret was lost or leaked. 404 or 405: the path is wrong, or does not take POST. 413: the receiver must accept bodies of 96,000 bytes. 429 or 5xx: the receiver was busy or failed; look at its logs. timeout: it did not answer within 10 seconds; answer 2xx first and process afterwards. network: the request failed on the network (DNS, TLS certificate, or connection), and may have reached the receiver; check that the host is public, its server or tunnel is up, and it serves a valid certificate. url_refused: the URL rules refuse the url now; update it. secret_unavailable: this installation cannot decrypt the signing secret; its operator must restore the encryption key, so tell the user. */
                            lastFailure: {
                                /** @description Milliseconds since the Unix epoch. */
                                at: number;
                                /** @description The receiver's HTTP status; null for an error. */
                                status: number | null;
                                /** @description What stopped the attempt; null when the receiver answered. */
                                errorClass: ("timeout" | "network" | "url_refused" | "secret_unavailable") | null;
                                /** @description Whether the batch was given up, its events unsent. */
                                givenUp: boolean;
                            } | null;
                            /** @description When a batch was last given up, or an event dropped unsent; null when never. A success does not clear it, so events lost in an outage still show: tell the user those events were not delivered. */
                            lastGivenUpAt: number | null;
                            /** @description When a batch of events last reached the endpoint (it answered 2xx). Recorded at most once every 5 minutes, so the latest delivery may be up to that much later; null if none has. A webhookEndpoints.test does not set it. */
                            lastDeliveredAt: number | null;
                            /**
                             * @description Whether the endpoint works, judged from its batches of message events (a word, unlike the HTTP status numbers in lastFailure and in webhookEndpoints.test's answer). failing: lastFailure is set, so a batch failed and none has succeeded since. Read lastFailure, call webhookEndpoints.test, and act on the HTTP status or errorClass it answers. Once the test answers 2xx the receiver works, but failing stays until the next batch is delivered: a retry of the failed batch (lastFailure.givenUp false), or the next new event. A disabled endpoint gets no batch. Never delete and recreate an endpoint to clear failing: that drops its pending batches and gives it a new secret. active: a batch reached it in the last 7 days and none has failed since. no_recent_events: none in that time, which is not a fault by itself; if events were expected, check enabled and eventTypes, and call webhookEndpoints.test. It does not say whether the endpoint is enabled: read enabled.
                             * @enum {string}
                             */
                            status: "active" | "no_recent_events" | "failing";
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Milliseconds since the Unix epoch. */
                            updatedAt: number;
                        };
                        /** @description The signing secret (cl_whsec_…). Shown in this response only: give it to the user, and repeat it nowhere else. A Standard Webhooks library takes it without the leading cl_ (as whsec_…). */
                        secret: string;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description endpoint_limit_reached */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description webhooks_unavailable */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "webhookEndpoints.get": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @description The endpoint's ID (whk_…). */
                        id: string;
                        name: string;
                        /** @description Where batches are posted. */
                        url: string;
                        /** @description The message event types it takes. */
                        eventTypes: ("message.sent" | "message.delivered" | "message.delayed" | "message.soft_bounced" | "message.bounced" | "message.complained" | "message.content_rejected" | "message.opened" | "message.clicked" | "message.unsubscribed" | "message.failed")[];
                        /**
                         * @description every: every event; first: only the first event of each type per message.
                         * @enum {string}
                         */
                        frequency: "every" | "first";
                        /** @description A disabled endpoint is kept and sent nothing. */
                        enabled: boolean;
                        /** @description The signing secret, redacted: the secret itself is shown only when created or rotated. */
                        signing: {
                            /** @description The prefix, cl_whsec_. */
                            prefix: string;
                            /** @description The last four characters. */
                            last4: string;
                            /** @description The secrets rotations replaced that still sign beside it, the newest first: at most two, each for 24 hours from when it was replaced. */
                            earlier: {
                                /** @description The prefix, cl_whsec_. */
                                prefix: string;
                                /** @description The last four characters. */
                                last4: string;
                                /** @description When it stops signing. */
                                expiresAt: number;
                            }[];
                        };
                        /** @description The last batch that failed; null when none did, or once one succeeds after it. Failed batches are retried for about 28 hours, then given up. What an HTTP status or errorClass means: 2xx: the receiver accepted it. 3xx: the URL redirects, and redirects are not followed; ask the user for the URL it should be, and update url. 401 or 403: the receiver refused the request; ask the user to check that it verifies with this endpoint's signing secret (the last four characters are in signing) and needs no other credential. Rotating the secret does not fix this until the receiver deploys the new one: rotate only if the secret was lost or leaked. 404 or 405: the path is wrong, or does not take POST. 413: the receiver must accept bodies of 96,000 bytes. 429 or 5xx: the receiver was busy or failed; look at its logs. timeout: it did not answer within 10 seconds; answer 2xx first and process afterwards. network: the request failed on the network (DNS, TLS certificate, or connection), and may have reached the receiver; check that the host is public, its server or tunnel is up, and it serves a valid certificate. url_refused: the URL rules refuse the url now; update it. secret_unavailable: this installation cannot decrypt the signing secret; its operator must restore the encryption key, so tell the user. */
                        lastFailure: {
                            /** @description Milliseconds since the Unix epoch. */
                            at: number;
                            /** @description The receiver's HTTP status; null for an error. */
                            status: number | null;
                            /** @description What stopped the attempt; null when the receiver answered. */
                            errorClass: ("timeout" | "network" | "url_refused" | "secret_unavailable") | null;
                            /** @description Whether the batch was given up, its events unsent. */
                            givenUp: boolean;
                        } | null;
                        /** @description When a batch was last given up, or an event dropped unsent; null when never. A success does not clear it, so events lost in an outage still show: tell the user those events were not delivered. */
                        lastGivenUpAt: number | null;
                        /** @description When a batch of events last reached the endpoint (it answered 2xx). Recorded at most once every 5 minutes, so the latest delivery may be up to that much later; null if none has. A webhookEndpoints.test does not set it. */
                        lastDeliveredAt: number | null;
                        /**
                         * @description Whether the endpoint works, judged from its batches of message events (a word, unlike the HTTP status numbers in lastFailure and in webhookEndpoints.test's answer). failing: lastFailure is set, so a batch failed and none has succeeded since. Read lastFailure, call webhookEndpoints.test, and act on the HTTP status or errorClass it answers. Once the test answers 2xx the receiver works, but failing stays until the next batch is delivered: a retry of the failed batch (lastFailure.givenUp false), or the next new event. A disabled endpoint gets no batch. Never delete and recreate an endpoint to clear failing: that drops its pending batches and gives it a new secret. active: a batch reached it in the last 7 days and none has failed since. no_recent_events: none in that time, which is not a fault by itself; if events were expected, check enabled and eventTypes, and call webhookEndpoints.test. It does not say whether the endpoint is enabled: read enabled.
                         * @enum {string}
                         */
                        status: "active" | "no_recent_events" | "failing";
                        /** @description Milliseconds since the Unix epoch. */
                        createdAt: number;
                        /** @description Milliseconds since the Unix epoch. */
                        updatedAt: number;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "webhookEndpoints.update": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": {
                    /** @description A name for people, 1 to 100 characters. */
                    name?: string;
                    /** @description An https: URL on the default port, with no user name or password, whose host is a domain name (not localhost or an IP address) other than this installation's own app, API, MCP, and tracking hosts. */
                    url?: string;
                    /** @description The message event types to send, at least one. */
                    eventTypes?: ("message.sent" | "message.delivered" | "message.delayed" | "message.soft_bounced" | "message.bounced" | "message.complained" | "message.content_rejected" | "message.opened" | "message.clicked" | "message.unsubscribed" | "message.failed")[];
                    /**
                     * @description every: every event of the types; first: only the first event of each type per message (the first open, the first click). A change applies to events produced after it.
                     * @enum {string}
                     */
                    frequency?: "every" | "first";
                    /** @description false keeps the endpoint and sends it nothing. */
                    enabled?: boolean;
                };
            };
        };
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @description The endpoint's ID (whk_…). */
                        id: string;
                        name: string;
                        /** @description Where batches are posted. */
                        url: string;
                        /** @description The message event types it takes. */
                        eventTypes: ("message.sent" | "message.delivered" | "message.delayed" | "message.soft_bounced" | "message.bounced" | "message.complained" | "message.content_rejected" | "message.opened" | "message.clicked" | "message.unsubscribed" | "message.failed")[];
                        /**
                         * @description every: every event; first: only the first event of each type per message.
                         * @enum {string}
                         */
                        frequency: "every" | "first";
                        /** @description A disabled endpoint is kept and sent nothing. */
                        enabled: boolean;
                        /** @description The signing secret, redacted: the secret itself is shown only when created or rotated. */
                        signing: {
                            /** @description The prefix, cl_whsec_. */
                            prefix: string;
                            /** @description The last four characters. */
                            last4: string;
                            /** @description The secrets rotations replaced that still sign beside it, the newest first: at most two, each for 24 hours from when it was replaced. */
                            earlier: {
                                /** @description The prefix, cl_whsec_. */
                                prefix: string;
                                /** @description The last four characters. */
                                last4: string;
                                /** @description When it stops signing. */
                                expiresAt: number;
                            }[];
                        };
                        /** @description The last batch that failed; null when none did, or once one succeeds after it. Failed batches are retried for about 28 hours, then given up. What an HTTP status or errorClass means: 2xx: the receiver accepted it. 3xx: the URL redirects, and redirects are not followed; ask the user for the URL it should be, and update url. 401 or 403: the receiver refused the request; ask the user to check that it verifies with this endpoint's signing secret (the last four characters are in signing) and needs no other credential. Rotating the secret does not fix this until the receiver deploys the new one: rotate only if the secret was lost or leaked. 404 or 405: the path is wrong, or does not take POST. 413: the receiver must accept bodies of 96,000 bytes. 429 or 5xx: the receiver was busy or failed; look at its logs. timeout: it did not answer within 10 seconds; answer 2xx first and process afterwards. network: the request failed on the network (DNS, TLS certificate, or connection), and may have reached the receiver; check that the host is public, its server or tunnel is up, and it serves a valid certificate. url_refused: the URL rules refuse the url now; update it. secret_unavailable: this installation cannot decrypt the signing secret; its operator must restore the encryption key, so tell the user. */
                        lastFailure: {
                            /** @description Milliseconds since the Unix epoch. */
                            at: number;
                            /** @description The receiver's HTTP status; null for an error. */
                            status: number | null;
                            /** @description What stopped the attempt; null when the receiver answered. */
                            errorClass: ("timeout" | "network" | "url_refused" | "secret_unavailable") | null;
                            /** @description Whether the batch was given up, its events unsent. */
                            givenUp: boolean;
                        } | null;
                        /** @description When a batch was last given up, or an event dropped unsent; null when never. A success does not clear it, so events lost in an outage still show: tell the user those events were not delivered. */
                        lastGivenUpAt: number | null;
                        /** @description When a batch of events last reached the endpoint (it answered 2xx). Recorded at most once every 5 minutes, so the latest delivery may be up to that much later; null if none has. A webhookEndpoints.test does not set it. */
                        lastDeliveredAt: number | null;
                        /**
                         * @description Whether the endpoint works, judged from its batches of message events (a word, unlike the HTTP status numbers in lastFailure and in webhookEndpoints.test's answer). failing: lastFailure is set, so a batch failed and none has succeeded since. Read lastFailure, call webhookEndpoints.test, and act on the HTTP status or errorClass it answers. Once the test answers 2xx the receiver works, but failing stays until the next batch is delivered: a retry of the failed batch (lastFailure.givenUp false), or the next new event. A disabled endpoint gets no batch. Never delete and recreate an endpoint to clear failing: that drops its pending batches and gives it a new secret. active: a batch reached it in the last 7 days and none has failed since. no_recent_events: none in that time, which is not a fault by itself; if events were expected, check enabled and eventTypes, and call webhookEndpoints.test. It does not say whether the endpoint is enabled: read enabled.
                         * @enum {string}
                         */
                        status: "active" | "no_recent_events" | "failing";
                        /** @description Milliseconds since the Unix epoch. */
                        createdAt: number;
                        /** @description Milliseconds since the Unix epoch. */
                        updatedAt: number;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "webhookEndpoints.delete": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        /** @constant */
                        deleted: true;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "webhookEndpoints.rotateSecret": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        endpoint: {
                            /** @description The endpoint's ID (whk_…). */
                            id: string;
                            name: string;
                            /** @description Where batches are posted. */
                            url: string;
                            /** @description The message event types it takes. */
                            eventTypes: ("message.sent" | "message.delivered" | "message.delayed" | "message.soft_bounced" | "message.bounced" | "message.complained" | "message.content_rejected" | "message.opened" | "message.clicked" | "message.unsubscribed" | "message.failed")[];
                            /**
                             * @description every: every event; first: only the first event of each type per message.
                             * @enum {string}
                             */
                            frequency: "every" | "first";
                            /** @description A disabled endpoint is kept and sent nothing. */
                            enabled: boolean;
                            /** @description The signing secret, redacted: the secret itself is shown only when created or rotated. */
                            signing: {
                                /** @description The prefix, cl_whsec_. */
                                prefix: string;
                                /** @description The last four characters. */
                                last4: string;
                                /** @description The secrets rotations replaced that still sign beside it, the newest first: at most two, each for 24 hours from when it was replaced. */
                                earlier: {
                                    /** @description The prefix, cl_whsec_. */
                                    prefix: string;
                                    /** @description The last four characters. */
                                    last4: string;
                                    /** @description When it stops signing. */
                                    expiresAt: number;
                                }[];
                            };
                            /** @description The last batch that failed; null when none did, or once one succeeds after it. Failed batches are retried for about 28 hours, then given up. What an HTTP status or errorClass means: 2xx: the receiver accepted it. 3xx: the URL redirects, and redirects are not followed; ask the user for the URL it should be, and update url. 401 or 403: the receiver refused the request; ask the user to check that it verifies with this endpoint's signing secret (the last four characters are in signing) and needs no other credential. Rotating the secret does not fix this until the receiver deploys the new one: rotate only if the secret was lost or leaked. 404 or 405: the path is wrong, or does not take POST. 413: the receiver must accept bodies of 96,000 bytes. 429 or 5xx: the receiver was busy or failed; look at its logs. timeout: it did not answer within 10 seconds; answer 2xx first and process afterwards. network: the request failed on the network (DNS, TLS certificate, or connection), and may have reached the receiver; check that the host is public, its server or tunnel is up, and it serves a valid certificate. url_refused: the URL rules refuse the url now; update it. secret_unavailable: this installation cannot decrypt the signing secret; its operator must restore the encryption key, so tell the user. */
                            lastFailure: {
                                /** @description Milliseconds since the Unix epoch. */
                                at: number;
                                /** @description The receiver's HTTP status; null for an error. */
                                status: number | null;
                                /** @description What stopped the attempt; null when the receiver answered. */
                                errorClass: ("timeout" | "network" | "url_refused" | "secret_unavailable") | null;
                                /** @description Whether the batch was given up, its events unsent. */
                                givenUp: boolean;
                            } | null;
                            /** @description When a batch was last given up, or an event dropped unsent; null when never. A success does not clear it, so events lost in an outage still show: tell the user those events were not delivered. */
                            lastGivenUpAt: number | null;
                            /** @description When a batch of events last reached the endpoint (it answered 2xx). Recorded at most once every 5 minutes, so the latest delivery may be up to that much later; null if none has. A webhookEndpoints.test does not set it. */
                            lastDeliveredAt: number | null;
                            /**
                             * @description Whether the endpoint works, judged from its batches of message events (a word, unlike the HTTP status numbers in lastFailure and in webhookEndpoints.test's answer). failing: lastFailure is set, so a batch failed and none has succeeded since. Read lastFailure, call webhookEndpoints.test, and act on the HTTP status or errorClass it answers. Once the test answers 2xx the receiver works, but failing stays until the next batch is delivered: a retry of the failed batch (lastFailure.givenUp false), or the next new event. A disabled endpoint gets no batch. Never delete and recreate an endpoint to clear failing: that drops its pending batches and gives it a new secret. active: a batch reached it in the last 7 days and none has failed since. no_recent_events: none in that time, which is not a fault by itself; if events were expected, check enabled and eventTypes, and call webhookEndpoints.test. It does not say whether the endpoint is enabled: read enabled.
                             * @enum {string}
                             */
                            status: "active" | "no_recent_events" | "failing";
                            /** @description Milliseconds since the Unix epoch. */
                            createdAt: number;
                            /** @description Milliseconds since the Unix epoch. */
                            updatedAt: number;
                        };
                        /** @description The signing secret (cl_whsec_…). Shown in this response only: give it to the user, and repeat it nowhere else. A Standard Webhooks library takes it without the leading cl_ (as whsec_…). */
                        secret: string;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description webhooks_unavailable */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "webhookEndpoints.test": {
        parameters: {
            query?: never;
            header?: {
                /** @description The project a signed-in user acts on, one of a workspace the user is a member of. Required with a session; a project API key ignores it. */
                "Customer-Lite-Project"?: string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @description The test event's id (mev_…), as the receiver got it. */
                        eventId: string;
                        /** @description The receiver's HTTP status; 2xx is a success, anything else a failure whose meaning this action's description gives. Null when an error stopped it. */
                        status: number | null;
                        /** @description What stopped the request (timeout, network, url_refused, secret_unavailable; see this action's description for what to do); null when the receiver answered. */
                        errorClass: ("timeout" | "network" | "url_refused" | "secret_unavailable") | null;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description subscription_required */
            402: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description rate_limited */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description webhooks_unavailable */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "grants.list": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        grants: {
                            /** @description The grant's ID (grt_…), which grants.revoke takes; not a token. */
                            id: string;
                            /** @description The client's ID: for a CIMD client, the URL of its metadata document, whose host is who the client is. */
                            clientId: string;
                            /** @description The name the client's metadata gives itself, which the client asserts and may change: show it beside clientId's host, never instead of it. Null if it gives none. */
                            clientName: string | null;
                            workspaceId: string;
                            workspaceName: string;
                            /** @description The one project the grant acts on. */
                            projectId: string;
                            /** @description The API scopes the user gave it at consent. */
                            scopes: ("read" | "write" | "send" | "admin")[];
                            /** @description When the user consented. */
                            createdAt: number;
                            /** @description When it ends unless revoked first. */
                            expiresAt: number;
                            /** @description When the client last presented one of its live tokens to MCP, to five minutes; null if never. */
                            lastUsedAt: number | null;
                        }[];
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    "grants.revoke": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Success */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @description The revoked grant's ID. */
                        id: string;
                        /**
                         * @description Always true: the grant's tokens are refused from the next request on.
                         * @constant
                         */
                        revoked: true;
                    };
                };
            };
            /** @description validation_error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unauthorized */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description forbidden */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description not_found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description unsupported_media_type */
            415: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description internal_error (500): an unexpected failure, reported without its cause; or temporarily_unavailable (503, with Retry-After): the store stayed busy with concurrent writes, nothing was written, try again. A call that had already written when its store stayed busy answers internal_error. */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
}

/** Each operation's HTTP method, path template, and query parameters, by operationId. */
export const operationRoutes = {
  "audiences.create": { method: "POST", path: "/api/audiences", query: [] },
  "audiences.list": { method: "GET", path: "/api/audiences", query: ["limit","cursor"] },
  "audiences.get": { method: "GET", path: "/api/audiences/{id}", query: [] },
  "audiences.preview": { method: "POST", path: "/api/audiences/preview", query: [] },
  "customers.upsert": { method: "PUT", path: "/api/customers/{id}", query: [] },
  "customers.get": { method: "GET", path: "/api/customers/{id}", query: [] },
  "emails.preview": { method: "POST", path: "/api/emails/preview", query: [] },
  "customers.getByEmail": { method: "POST", path: "/api/customers/by-email", query: [] },
  "customers.list": { method: "GET", path: "/api/customers", query: ["limit","cursor"] },
  "customers.unsubscribe": { method: "POST", path: "/api/customers/{id}/unsubscribe", query: [] },
  "events.track": { method: "POST", path: "/api/events", query: [] },
  "events.list": { method: "GET", path: "/api/events", query: ["customerId","limit","cursor"] },
  "workflows.upsert": { method: "PUT", path: "/api/workflows/{id}", query: [] },
  "workflows.get": { method: "GET", path: "/api/workflows/{id}", query: [] },
  "workflows.activate": { method: "POST", path: "/api/workflows/{id}/activate", query: [] },
  "workflows.cancelSchedule": { method: "POST", path: "/api/workflows/{id}/cancel-schedule", query: [] },
  "workflows.pause": { method: "POST", path: "/api/workflows/{id}/pause", query: [] },
  "workflows.resume": { method: "POST", path: "/api/workflows/{id}/resume", query: [] },
  "workflows.list": { method: "GET", path: "/api/workflows", query: ["limit","order","cursor"] },
  "workflows.listScheduleFailures": { method: "GET", path: "/api/schedule-failures", query: ["limit","cursor"] },
  "workflows.search": { method: "POST", path: "/api/workflows/search", query: [] },
  "workflows.setTracking": { method: "PUT", path: "/api/workflows/{id}/tracking", query: [] },
  "workflows.listVersions": { method: "GET", path: "/api/workflows/{id}/versions", query: ["limit"] },
  "workflows.getVersion": { method: "GET", path: "/api/workflows/{id}/versions/{version}", query: [] },
  "sendApprovals.get": { method: "GET", path: "/api/send-approvals/{id}", query: [] },
  "messages.list": { method: "GET", path: "/api/messages", query: ["customerId","workflowId","version","stepId","state","reason","engagement","from","to","limit","cursor"] },
  "messages.get": { method: "GET", path: "/api/messages/{id}", query: [] },
  "runs.list": { method: "GET", path: "/api/runs", query: ["workflowId","customerId","status","limit","cursor"] },
  "metrics.get": { method: "GET", path: "/api/metrics", query: ["from","to","timezone","interval","groupBy","workflowId","version","stepId"] },
  "metrics.workflow": { method: "GET", path: "/api/workflows/{id}/metrics", query: ["from","to"] },
  "changes.list": { method: "GET", path: "/api/changes", query: ["limit","cursor"] },
  "workspaces.create": { method: "POST", path: "/api/workspaces", query: [] },
  "workspaces.list": { method: "GET", path: "/api/workspaces", query: [] },
  "workspaces.get": { method: "GET", path: "/api/workspace", query: [] },
  "workspaces.setSendApproval": { method: "PUT", path: "/api/workspace/send-approval", query: [] },
  "credits.checkout": { method: "POST", path: "/api/organization/credits/checkout", query: [] },
  "organizations.list": { method: "GET", path: "/api/organizations", query: [] },
  "organizations.rename": { method: "PUT", path: "/api/organization/name", query: [] },
  "billing.get": { method: "GET", path: "/api/organization/billing", query: [] },
  "billing.history": { method: "GET", path: "/api/organization/billing/history", query: [] },
  "billing.plans": { method: "GET", path: "/api/organization/billing/plans", query: [] },
  "billing.checkout": { method: "POST", path: "/api/organization/billing/checkout", query: [] },
  "billing.previewUpgrade": { method: "POST", path: "/api/organization/billing/upgrade/preview", query: [] },
  "billing.confirmUpgrade": { method: "POST", path: "/api/organization/billing/upgrade/confirm", query: [] },
  "billing.schedulePlanChange": { method: "POST", path: "/api/organization/billing/plan-change", query: [] },
  "billing.cancelPlanChange": { method: "POST", path: "/api/organization/billing/plan-change/cancel", query: [] },
  "billing.portal": { method: "POST", path: "/api/organization/billing/portal", query: [] },
  "members.list": { method: "GET", path: "/api/workspace/members", query: [] },
  "members.add": { method: "POST", path: "/api/workspace/members", query: [] },
  "members.setRole": { method: "PUT", path: "/api/workspace/members/{userId}/role", query: [] },
  "members.remove": { method: "POST", path: "/api/workspace/members/{userId}/remove", query: [] },
  "invitations.create": { method: "POST", path: "/api/workspace/invitations", query: [] },
  "invitations.list": { method: "GET", path: "/api/workspace/invitations", query: [] },
  "invitations.revoke": { method: "POST", path: "/api/workspace/invitations/{invitationId}/revoke", query: [] },
  "invitations.accept": { method: "POST", path: "/api/invitations/accept", query: [] },
  "projects.create": { method: "POST", path: "/api/workspace/projects", query: [] },
  "projects.list": { method: "GET", path: "/api/workspace/projects", query: [] },
  "projects.getTracking": { method: "GET", path: "/api/project/tracking", query: [] },
  "projects.setTracking": { method: "PUT", path: "/api/project/tracking", query: [] },
  "sending.get": { method: "GET", path: "/api/project/sending", query: [] },
  "sending.pause": { method: "POST", path: "/api/project/sending/pause", query: [] },
  "sending.resume": { method: "POST", path: "/api/project/sending/resume", query: [] },
  "sendingDomains.add": { method: "POST", path: "/api/sending-domains", query: [] },
  "sendingDomains.list": { method: "GET", path: "/api/sending-domains", query: [] },
  "sendingDomains.get": { method: "GET", path: "/api/sending-domains/{domainId}", query: [] },
  "sendingDomains.verify": { method: "POST", path: "/api/sending-domains/{domainId}/verify", query: [] },
  "sendingDomains.remove": { method: "POST", path: "/api/sending-domains/{domainId}/remove", query: [] },
  "apiKeys.create": { method: "POST", path: "/api/api-keys", query: [] },
  "apiKeys.list": { method: "GET", path: "/api/api-keys", query: [] },
  "apiKeys.revoke": { method: "POST", path: "/api/api-keys/{id}/revoke", query: [] },
  "webhookEndpoints.create": { method: "POST", path: "/api/webhook-endpoints", query: [] },
  "webhookEndpoints.list": { method: "GET", path: "/api/webhook-endpoints", query: [] },
  "webhookEndpoints.get": { method: "GET", path: "/api/webhook-endpoints/{id}", query: [] },
  "webhookEndpoints.update": { method: "PUT", path: "/api/webhook-endpoints/{id}", query: [] },
  "webhookEndpoints.delete": { method: "POST", path: "/api/webhook-endpoints/{id}/delete", query: [] },
  "webhookEndpoints.rotateSecret": { method: "POST", path: "/api/webhook-endpoints/{id}/rotate-secret", query: [] },
  "webhookEndpoints.test": { method: "POST", path: "/api/webhook-endpoints/{id}/test", query: [] },
  "grants.list": { method: "GET", path: "/api/grants", query: [] },
  "grants.revoke": { method: "POST", path: "/api/grants/{id}/revoke", query: [] },
} as const;
