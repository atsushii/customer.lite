---
description: "What a workflow is: an event or a scheduled one-time send that starts it, and steps that wait, check, send an email or stop, with versions and run history."
---

# Workflows

A workflow says what happens after a customer does something: wait, check, send an email, stop. Your AI assistant usually writes it for you with `workflows_upsert`; this page is what it writes.

## A definition

A workflow has an `id` (lowercase letters, digits, `_` and `-`, up to 64 characters), a `name`, and a `definition`: one trigger and 1 to 50 steps. By default they run in the order listed.

```json
{
  "trigger": { "type": "event", "event": "user.signed_up" },
  "steps": [
    { "id": "wait-3-days", "type": "delay", "seconds": 259200 },
    {
      "id": "no-project-yet",
      "type": "condition",
      "attribute": "hasProject",
      "operator": "not_equals",
      "value": true
    },
    {
      "id": "nudge",
      "type": "send_email",
      "from": "hello@yourdomain.example",
      "subject": "Need a hand creating your first project?",
      "body": "Most people get started in two minutes: https://yourapp.example/projects/new. Reply if anything is in the way.",
      "html": "<p>Most people get started in two minutes. <a href=\"https://yourapp.example/projects/new\">Create a project</a>, or reply if anything is in the way.</p>"
    }
  ]
}
```

## Trigger

`{ "type": "event", "event": "<name>" }` starts a run for a customer each time `events.track` records an event with that name for them ([Customers and events](customers-and-events.md#events)).

A customer has at most one active run of a workflow at a time: an event that arrives while the customer's earlier run is still going starts no second run.

To send once to a saved audience, choose **Once at a scheduled time** in the trigger editor. Set the local date, time, time zone and audience. REST and MCP accept the same trigger in `workflows.upsert`:

```json
{
  "type": "once",
  "at": "2027-01-15T09:00",
  "timezone": "Asia/Tokyo",
  "recipients": { "inAudience": "aud_example" }
}
```

Use the ID returned by `audiences.create`. Saving pins the audience rule to that workflow version. Activate the version to schedule delivery. The activation preview shows the schedule and intended audience. At execution the project scans customers created by the scheduled instant and evaluates their attributes as it reaches each customer. Once selection finishes, delivery starts in batches for every eligible customer. Each send checks subscription and suppression again and uses the same send budget as other workflow mail. When that budget is exhausted, remaining messages wait for available units within the normal 72-hour waiting window. **Overview → Needs attention** links to the scheduled version for missed or failed occurrences, including historical failures caused by the former recipient limit. REST and MCP expose the same history through `workflows.listScheduleFailures`.

The workflow detail shows the occurrence status. To cancel, use the cancellation control there or call `workflows.cancelSchedule` with the workflow ID and the `version` from the displayed `schedule`. The workflow stops, including delays and mail still waiting to send. Mail already handed to the provider follows its existing delivery outcome.

## Steps

Each step has an `id`, unique in the workflow, in the same format as the workflow's. Run state and the step log refer to it.

| Type | Fields | What it does |
| --- | --- | --- |
| `delay` | `seconds`: a whole number from 1 to 31,536,000 (365 days) | Waits, then continues. |
| `condition` | `attribute`, `operator`, and `value` | Reads the customer's attribute when the step runs. If the condition holds, the run continues; if not, it ends with `condition_not_met`. `operator` is `equals` or `not_equals` (with a `value`: a string, number, or boolean) or `exists` or `not_exists` (without one). |
| `if_else` | `match` (`all` or `any`) and a non-empty list of `conditions` | Uses the graph to choose Yes when the customer's current attributes match and No otherwise. |
| `send_email` | `from`, `subject` (up to 998 characters), `body` (up to 100,000 characters), and optionally `html` (up to 100,000 characters, not only white space) and `tracking` (`{ "opens": false }`, `{ "clicks": false }`, or both, which turns that tracking off for the step's messages; `true` is refused, so a step never tracks what its project turned off) | Sends one email to the customer's address, after the checks in [Sending](sending.md): `body` is its plain-text part, and `html`, when present, its HTML part beside it (`multipart/alternative`). Their [variables](#variables-in-email) are filled in for each customer; neither part is made from the other, so HTML tags in `body` reach the reader as literal text, and opens and clicks are tracked only in `html`. A whole definition is at most 1,000,000 bytes as JSON in UTF-8. |
| `exit` | none | Ends the run. |

In the dashboard, open a **Send email** step and choose **Plain text** or **HTML** to edit that part. Plain text is required. Switching formats preserves both bodies. **Preview** shows the draft with sample or customer data. **Tracking settings** lets you turn off open or click tracking for this step.

A run that reaches the end of its steps is complete.

A save answers with `warnings`, one per send step and problem, which never refuse it. The activation preview names them again ([Sending](sending.md)).

- `body_looks_like_html`: the step has no `html` and its `body` has HTML tags.
- `tracking_needs_html`: the step has no `html` while its tracking, by the project's and the workflow's settings at the time of the save and the step's own `tracking`, is on for opens or clicks. Give a deliberately plain-text step `"tracking": { "opens": false, "clicks": false }` to clear it.
- `template_syntax_sent_as_written`: the step's `subject`, `body`, or `html` has a Liquid or Jinja tag such as `{% if %}`, which is sent as written. Only the variables below are filled in.

Planned: conditions based on event history and email engagement, outbound webhook steps, a goal that ends the run once met, and test runs that skip delays.

## Variables in email

A send step's `subject`, `body`, and `html` can hold variables, written as Liquid output tags. Each is filled in for the customer just before the email is sent ([ADR 0072](../decisions/0072-template-variables-and-a-rendered-email-preview.md)):

```text
Hi {{ customer.first_name | default: "there" }}, your {{ event.plan }} plan is ready.
```

| Tag | Filled in with |
| --- | --- |
| `{{ customer.KEY }}` | The customer's attribute `KEY`, as it is when the email is sent. |
| `{{ customer["KEY"] }}` or `{{ customer['KEY'] }}` | The same, for a key that is not a plain name (letters, digits, `_` and `-`, not starting with a digit or ending with `-`), such as `customer["first name"]`. |
| `{{ customer.email }}`, `{{ customer.id }}` | The customer's address and ID. An attribute named `email` or `id` cannot be read in a template. |
| `{{ event.KEY }}`, `{{ event["KEY"] }}` | A property of the event that started the run. |
| `{{ "text" }}` | The quoted text as written. `{{ "{{" }}` writes a literal `{{`. |

- **`default`** is the only filter. `{{ customer.first_name | default: "there" }}` gives the quoted text when the value is absent, null, `false`, or empty.
- **A missing value** outputs nothing, and the email is still sent. Add a `default` wherever a gap would read badly. An `html` that is blank as filled in is left out, and the email is sent as text only. An event that is no longer stored gives no `event` values.
- **Values** are written as they are: a number as `12.5`, a boolean as `true` or `false`. Control characters but tabs, LF and CR are left out, and half of a surrogate pair becomes `�`.
- **Size.** A `body` or `html` may be at most 500,000 characters as filled in, HTML escapes included. For a customer whose values make it longer, the message is not sent: it is `skipped` with the reason `content_too_large`, before any attempt.
- **Escaping.** In `html`, everything a tag outputs is HTML-escaped (`&`, `<`, `>`, `"`, `'`), quoted text and defaults included, so a value adds no markup. Write markup outside the tags. A variable may make up a URL, such as a whole `href`; when the URL as filled in may be a `javascript:`, `vbscript:` or `data:` one, the tags in it output nothing. A URL is judged on its first 2,000 characters, so a value longer than that with no `:`, `/`, `?` or `#` in them is left out too. In a URL, a value's spaces become `%20`; nothing else is percent-encoded, so a value that holds `&` or `#` changes the rest of the URL: store such values encoded. A tracked link holds its whole URL, filled in, in its click token. Add `data-cl-no-track` to an `<a>` whose `href` holds a secret, such as a sign-in or password-reset link. In `body`, values are not escaped. In `subject`, a value's line breaks, other control characters, and bidirectional formatting characters become spaces, and the subject as filled in is cut at 998 characters.
- **What a save refuses.** A `{{ … }}` tag that is not one of the above, such as `{{ firstName }}`, `{{ user.name }}`, or `{{ name | upcase }}`, is a `validation_error` at that field, naming the tag and what to write instead. So is a `{{` that is not closed by `}}`, such as `{{ customer.first_name }`, and a field with more than 200 tags, Handlebars' `{{{ }}}` (or half of it: `{{{ customer.x }}` and `{{ customer.x }}}`), and a quoted string that holds a `}`. In `html`, a tag goes in text between tags, or in a quoted `href` of `<a>`, `src` of `<img>`, `alt`, `title`, `aria-label`, `width`, or `height` (`href="{{ event.url }}"`). One anywhere else is refused, because a value there could change the markup: another attribute (`style` and `class` included), an unquoted value, a comment (Outlook's conditional ones included), `<title>`, `<style>`, `<script>`, or markup that is not closed. No tag may be in an `html` that holds `<svg>`, `<math>`, `<noscript>`, `<select>`, `<template>`, `<frameset>`, `<textarea>`, `<iframe>`, `<xmp>`, `<noembed>`, `<noframes>` or `<plaintext>`, or an Outlook conditional comment with content that is not closed by its own `<![endif]-->`, contains an inner HTML comment or leaves a tag or a `<style>` open, holds one of these elements (but a closed `<noscript>`), or holds another condition (one that holds no content itself, such as `<!--[if !mso]><!-->` or `<![if !mso]>`, is taken): mail clients read the markup around them differently, so where a value would end up is not certain. A tag is also refused in a URL whose own text is a `javascript:`, `vbscript:` or `data:` URL, or does not show its scheme, such as `caf&eacute;/{{ customer.x }}`. A problem with the whole HTML field counts once. When listed, it shows a reason without naming an individual tag. Each field lists up to six distinct problems. If there are more, it lists the first five and a count of the rest. `{% %}` tags are not supported and are sent as written, with the warning above.
- **What is stored.** Messages keep the subject and body as written. `messages.get` and the dashboard show neither, and the filled-in email is neither stored nor logged. Approvals and the activation preview show the content as written, with its tags.


## If / Else branches

Use an `if_else` step and a `graph` when both outcomes can continue. Each condition uses `source: "attribute"` and the same fields and comparison operators as a `condition` step. Comparisons preserve the value's type. A missing attribute matches `not_exists` and fails both value comparisons.

```json
{
  "trigger": { "type": "event", "event": "trial.started" },
  "steps": [
    { "id": "finish", "type": "exit" },
    {
      "id": "has-project",
      "type": "if_else",
      "match": "all",
      "conditions": [{ "source": "attribute", "attribute": "hasProject", "operator": "equals", "value": true }]
    },
    { "id": "wait", "type": "delay", "seconds": 86400 }
  ],
  "graph": {
    "version": 1,
    "entryStepId": "has-project",
    "transitions": {
      "has-project": { "yes": "finish", "no": "wait" },
      "wait": { "next": null }
    }
  }
}
```

The graph starts at `entryStepId`. Supply `yes` and `no` targets for If / Else and a `next` target for each continuing step. A `null` target completes that path. An `exit` step has no transition. Every step must be reachable from the entry and have at most one parent. Cycles and joining branches are refused on save.

The saved array is sorted by step ID. The transitions determine how the run moves through it. Both paths count toward the workflow's step limit. If either path can send an email, the normal activation confirmation and workspace approval rules apply. Each run follows only the branch selected when it reaches that decision, even if an attribute changes during a later delay.

## Tracking

Each workflow has its own open and click tracking, `tracking: { "opens": true, "clicks": true }` until an admin changes it with `workflows.setTracking`; `workflows.get` shows it. `false` turns that tracking off for every message of the workflow, and `true` follows the project's settings, so a workflow never tracks what its project turned off ([Sending](sending.md#open-and-click-tracking)). It is a setting of the workflow, not part of a version: a change applies at once, to messages sent from then on, including those already queued, makes no new version, and needs no approval. A send step's own `tracking`, which is part of the version, can still turn tracking off for that step.

## Versions

Every save of a changed definition is a new, numbered version. Saving the same definition again changes nothing.

- **Saving never changes what runs.** `latestVersion` is the last version saved; `liveVersion` is the one new runs start on. A new workflow is a `draft` with no live version.
- **Activating makes the latest version live.** `workflows.activate` publishes the latest version; a draft becomes `active`. For a version that sends email, activation needs a confirmation first, and a human approval too in a workspace that turns send approval on ([Sending](sending.md)).
- **A save can require the version it was based on.** With `expectedLatestVersion` (0 for a new workflow), a save that would create a new version is refused with `conflict` if another save came first, and the error's `latestVersion` says which version to read; a rename alone does not use the guard, and a save that changes nothing is never refused.
- **Started runs keep their version.** A run is pinned to the version it started on, so publishing a new version never changes an email that a run already waiting would send.

## Reading what happened

`messages.list` lists the project's messages, newest first, or one customer's, workflow's, or step's, and `messages.get` returns one with its `runLog`: one line per step of its run with the outcome, such as `started`, a skip and its reason, or the run's end. That log is how you, or your assistant, answer "why did this customer not get the email?". Use [runs.list](../api/reference.md#runslist) to find runs by workflow or customer, including those that exit or wait before creating a message; [Troubleshooting](../troubleshooting.md) lists what to check.
