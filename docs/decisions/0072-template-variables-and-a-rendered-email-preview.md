# 0072. Send steps fill in customer and event variables, and the editor previews the email as one customer would get it

- Status: Proposed. The maintainer asked for the preview with filled-in `{{attribute}}` variables, HTML and plain-text bodies, and a choice of a real or a sample customer on 2026-11-30.
- Date: 2026-11-30
- Amends: [ADR 0055](0055-links-rewritten-for-click-tracking.md) (numbering with templates: no tag adds or removes an anchor, so a version's indexes hold in every filled-in copy); [ADR 0054](0054-html-body-on-the-send-step.md) (the content is no longer sent as written; the warning for template syntax narrows; the rendered preview that ADR left to a later ADR); [ADR 0011](0011-run-scheduling-and-delivery.md) and [ADR 0034](0034-ses-adapter-and-event-ingestion.md) (the skip reason `content_too_large`); [ADR 0062](0062-sender-protection-and-auto-pause.md) (its check in `claimSend` comes after step 3 and before the holds)
- Built: the template language, rendering at send time, and the read-only `emails.preview` action. The dashboard preview follows in its own pull request.

## Context

- A send step's `subject`, text `body` and optional `html` are sent exactly as written ([ADR 0054](0054-html-body-on-the-send-step.md)). Templates with variable substitution are in the MVP scope ([ADR 0015](0015-mvp-scope.md)) but were not built, so a save warns of `{{name}}` with `template_syntax_sent_as_written`. [ADR 0069](0069-workflow-if-else-branches.md) asks that a template proposal settle the syntax, fallbacks, HTML escaping, and rendering before preview and delivery.
- The maintainer asked on 2026-11-30 for a preview in the workflow editor that shows the email as the recipient would get it. It should handle HTML and plain text, show the subject and sender, and fill in every `{{attribute}}` from a chosen customer: a real customer of the project, or a made-up sample. Missing values must be easy to see. Customer.io's editor is the reference: a sample-data panel, the source, and a rendered preview with its problems.
- A customer's attributes are flat: string, number, boolean or null values under keys of 1 to 128 characters of any kind. An event's properties have the same shape. A run records the ID of the event that started it (`RunRecord.eventId`). The project store can list a customer's events but cannot read one by ID.
- `claimSend` already reads the customer as it is at send time, for the recheck before every send ([ADR 0011](0011-run-scheduling-and-delivery.md)). It takes the subject and text from the message row and the HTML from the run's pinned version. Delivery adds the open pixel and rewrites links after the claim ([ADR 0046](0046-open-tracking-and-machine-open-classification.md), [ADR 0055](0055-links-rewritten-for-click-tracking.md)).
- Under the dashboard's Content-Security-Policy (`default-src 'none'; style-src 'self'; img-src 'self'`), the dashboard never renders author HTML: it shows it as source text. An `about:srcdoc`, `blob:` or `data:` frame inherits its parent's policy, so email HTML in such a frame would lose its inline styles and remote images.
- AI assistants write Liquid and Handlebars-style `{{ customer.first_name }}` most often (ADR 0054's amendment of 2026-11-24). Customer.io uses Liquid.

## Decision

### The template language: a small subset of Liquid output tags

- **Only output tags.** `{{ expression }}` in a send step's `subject`, `body` or `html` is replaced by a value. Whitespace inside the braces is optional. Everything outside a tag is sent as written.
- **Expressions.** These are the expressions a tag can hold:
  - `customer.KEY` is the customer's attribute `KEY`.
  - `customer["KEY"]` (or `'KEY'`) does the same for a key that is not a plain name. A plain name is letters, digits, `_` and `-`, and neither starts with a digit nor ends with `-` (so Liquid's white space control, `-}}`, is never read as part of a key).
  - `customer.email` is the customer's address and `customer.id` the customer's external ID. An attribute named `email` or `id` cannot be read in a template.
  - `event.KEY` and `event["KEY"]` are the properties of the event that started the run.
  - A quoted string `"…"` is output as written. `{{ "{{" }}` is how to write a literal `{{`.
- **One filter, `default`.** `{{ customer.first_name | default: "there" }}` gives a quoted string when the value is absent, null, `false` or `""`, as Liquid's `default` does. No other filter exists, and there is no `raw` filter.
- **Values.** A string is output as it is. Quoted strings and `default` texts are output as written in `subject` and `body`, and HTML-escaped in `html` like any value, so a value never adds markup, and never an anchor for some recipients only that would renumber the links click reports find in the version's HTML ([ADR 0055](0055-links-rewritten-for-click-tracking.md)). Markup belongs in the HTML outside tags. A number is output as JavaScript writes it (`String(n)`), and a boolean as `true` or `false`. An absent or null value with no `default` outputs nothing. No tag outputs a lone surrogate (it becomes U+FFFD) or a control character but tab, LF and CR (it is left out; in the subject it becomes a space), which a mail provider may refuse. Rendering is a pure function of the content and the data, so the same inputs always give the same email.
- **Escaping by part.**
  - In `html`, every value is HTML-escaped (`&`, `<`, `>`, `"`, `'`), so customer data never becomes markup, and a value inside an attribute such as `href="…"` cannot leave it.
  - In `html`, a save takes a tag only where an escaped value changes no markup: in text between tags, and in a quoted `href` of `<a>`, `src` of `<img>`, `alt`, `title`, `aria-label`, `width`, or `height`. Anywhere else (a tag's or attribute's name, an unquoted value, any other attribute, a comment, a raw-text element such as `<style>` or `<title>`, foreign content, markup the reader cannot read to its end) escaping is not enough. The value `href` in `<a {{ customer.x }}>`, or an empty one in `<a title={{ customer.x }} href="…">`, adds or removes a link for that customer and renumbers the ones after it. A value in `style`, `<style>` or `srcdoc` is CSS or a document, and Outlook reads its conditional comments as markup. The list is short so that it can only grow. The same reader finds the links, so every filled-in copy has the version's links in the version's order.
  - A save refuses every tag of an `html` whose placement the reader cannot prove, rather than follow more of HTML's tree construction: one that holds `<svg>`, `<math>`, `<select>`, `<frameset>`, `<template>`, `<noscript>`, `<plaintext>`, `<textarea>`, `<xmp>`, `<iframe>`, `<noembed>` or `<noframes>`, wherever it is, or an Outlook conditional comment whose markup may not end in it: one not closed by its own `<![endif]-->`, one with another condition in it, one that leaves a tag, a `<`, a comment or a raw-text element open, or one that holds such an element (a closed `<noscript>` may be there, as mail templates put Outlook's settings in one). One that holds no content itself and starts content for other clients (`<!--[if !mso]><!-->`, `<!--[if !mso]> -->`, `<![if !mso]>`) is taken. Outlook is not run in tests, so the rule is strict rather than exact: a comment that merely starts with `[if` is refused too. Whether a `<style>` in or after one of these switches the tokenizer depends on the tree, on whether scripts run, or on the mail client. The reader builds no tree, so a tag it takes for text could be in a style sheet, a script, or an attribute name. The first such element in the source is always read for what it is, since nothing before it can be misread. Such an `html` without tags is sent as before. Rendering leaves the tags of one as written, as the save refuses exactly what rendering leaves.
  - In such an `href` or `src`, the author's own text, without the tags, must not be a `javascript:`, `vbscript:` or `data:` URL, or one whose scheme hides behind a character reference the reader does not decode exactly; a save refuses it. At send time the value, escaped and filled in, is judged the same way on its first 2,000 characters, and when it may be such a URL, or is longer with no `:`, `/`, `?` or `#` in them once what a URL parser drops is dropped, its tags output nothing and report `empty`. Other schemes stay: an app's own links use them.
  - In such an `href` or `src`, a value's spaces are written as `%20`, as a URL parser reads them, and white space around the whole URL is dropped, so a link with a value such as `Ann Lee` is read without doubt and tracked like any other. Nothing else is percent-encoded.
  - In `body` (text), values are not escaped.
  - In `subject`, line breaks and other control characters become spaces, and the subject as filled in is cut at 998 characters, so a value can never add a header.
- **No tags.** Liquid or Jinja tags (`{% if %}`, `{% for %}`) are not supported. They are sent as written and still draw `template_syntax_sent_as_written`, which now means only that.
- **A save refuses a tag it cannot fill in.** An output tag is a `{{`, then anything up to the next `}}` with no brace outside a quoted string, and something other than white space in it. This is ADR 0054's detector, except that a quoted string may hold `{`, so `{{ "{{" }}` is one tag; a quoted string cannot hold `}`, which needs no escape outside a tag. A scan that meets a brace outside a quoted string goes on from there, so the scan, and the whole render, is linear in the length of the text. When one is not a valid expression (`{{ firstName }}`, `{{ custmer.name }}`, `{{ user.name }}`, `{{ name | upcase }}`), `workflows.upsert` answers `validation_error` at that field, with the tag and the reason. A literal `{{` still has the quoted-string form. Each part may have at most 200 output tags, which bounds the work of filling it in (each value is at most 10,000 characters). Rendering a part fills in its first 200 tags only and leaves the rest as written. A `{{` that no `}}` closes (`{{ customer.first_name }`, or no close at all) is refused too, so a mistyped tag is not sent to every recipient as written; a part reports only its first. A valid tag with a `{` just before it, or a `}` just after it that closes no `{` written before, is refused too (Handlebars' `{{{ customer.first_name }}}` and each half of it), since the brace would reach every recipient; `{"n":{{ event.n }}}` and `{ {{ customer.x }} }` are text around a tag. A field reports each distinct problem once; past six, the first five and how many more there are. A problem shows a tag's hidden and reordering characters, and every space but the plain one, as code points. An empty `{{ }}` is text.

### Rendering at send time

- `claimSend` fills in the subject, text and HTML once the message has passed every check whose outcome is a final skip, before the pause and the budget are read and before the attempt starts. It uses the customer it has just rechecked and the run's trigger event, which it reads by ID from the project store (`events.get`, a new port method on every target). Delivery then tracks the HTML as filled in, so a link built from a variable is tracked like any other, by the rules of [ADR 0055](0055-links-rewritten-for-click-tracking.md): an `href` of more than 20,000 characters as the HTML writes it is `url_too_long` (or `not_http`) unread, so a long one costs no more, and a link's text is judged on its first 4,000 characters, where a start that shows nothing but brackets and quotes counts as a URL. Reports and webhook payloads still name a link by its index and URL in the version's HTML (ADR 0055): since no tag adds markup, the indexes match. A link whose `href` holds a variable is named by the version's text, with each tag percent-encoded, so its origin and path still read; a link whose origin is a variable has no URL in them. Its tracking rules (such as `url_holds_address`) apply to the filled-in URL.
- **A filled-in part is bounded, and the outcome is declared.** A text or HTML part may be at most 500,000 characters as filled in, escapes included: five times the longest part as written. A part is given up as soon as it is longer, and each value is copied only when it is written, so nothing near the size of all the values is ever held. A message with a longer one is `skipped` with the reason `content_too_large`, in the transaction that would have claimed it: a final state with no attempt, no unit of the budget and no deadline, shown with its reason wherever messages are (`messages.get`, `messages.list`, the dashboard; a skip has no webhook event). The run goes on, as after any skip. A subject is cut instead, as above.
  - Without the bound, 200 tags and one 10,000-character value of `"` exhausted a 128 MB heap (a Workers isolate's memory): while judging an `href`, which rolled the claim back and was enqueued again without end, or while tracking right after the claim, which leaves the outcome unknown. So the bound is checked before the claim commits, and what reads a URL or a link's text after it reads a bounded start. The tests run the reviewed inputs in a Node worker with a 128 MB heap, half of it taken, and the claim on every executor, workerd included; workerd's own memory limit is not part of a test.
  - A `failed` state was not chosen: it means a provider attempt, and there is none. Cutting a part was not chosen: half an HTML document, or a text that stops mid-sentence, is not what the author approved.
- An event that is no longer in the store gives no values: `event.*` outputs nothing, or its `default`. So does an event of another customer, which a run never points to; `claimSend` checks it rather than trust the run.
- A missing value does not stop a send. The email goes out with nothing, or its `default`, in that place, as in Liquid. The author adds a `default` where it matters; once it is built, the preview shows each such place.
- The filled-in content is never stored and never logged ([ADR 0032](0032-no-personal-data-or-secrets-in-logs.md)). The message row keeps the subject and text as written, never one customer's copy; message views show neither.
- The definition hash and stored versions are unchanged. Approvers and the activation preview see the content as written, with its tags ([ADR 0033](0033-send-approval-by-a-human.md), [ADR 0050](0050-preview-then-confirm-for-sending-actions.md)).

### A preview action: `emails.preview`

- `emails.preview` (REST `POST /api/emails/preview`, MCP, OpenAPI and the docs alike, [ADR 0005](0005-api-and-mcp-parity.md)) renders a send step's content with the renderer that sending uses. Its scope is `read` and its role `member`.
- **Input.**
  - `content`: `{ subject, body, html? }`, as the editor holds it, saved or not.
  - `includeLocations` (optional): request source ranges for editing the submitted content.
  - Exactly one of two data sources:
    - `customerId`, a customer of the project, with an optional `eventId` of one of that customer's events;
    - `sample: { email?, attributes?, event? }`, made-up data in the same shapes as `customers.upsert`'s attributes and `events.track`'s properties.
- **Output.**
  - When requested, variables and individual tag problems include their occurrences as `{ part, start, end }` in the submitted field. Offsets count UTF-16 code units and the end is exclusive. A diagnostic applying to a whole field or summarizing omitted problems has no individual location.
  - `subject`, `text` and `html` (or null) as the customer would get them.
  - `variables`: each distinct expression with the parts it appears in and how it was filled: `filled`, `default` (the fallback was used), or `empty` (it output nothing). An expression is named in one spelling (`customer.first_name`, `customer["first name"]`), and when its places differ, it takes the least filled, so one empty place shows.
  - `problems`: tags that a save would refuse, each with its part and reason. These are rendered as written. They are not a `validation_error`, so a draft with a typo still previews.
- **Tenant safety.** The customer is read in the caller's project. An `eventId` that belongs to another customer, or that is not in the store, is `not_found`, as an unknown `customerId` is.
- **No side effects.** It sends nothing, meters nothing, reserves no budget, writes no row, and adds no tracking (the pixel and tracked links are added only by delivery). It logs no content.

### The rendered preview in the dashboard

- The send step's panel gets a Preview beside its fields. It shows:
  - From, To and Subject, as filled in;
  - the HTML part, the plain-text part, or both;
  - the variables and their states, with problems by part, or "No problems";
  - a sample-data selector: search a real customer by email or ID, or edit a sample customer's email, attributes and event properties;
  - a desktop and mobile width toggle.
- **The HTML is rendered only in a sandboxed frame.**
  - The dashboard's own policy does not change, except for `frame-src 'self'`.
  - The frame page is a static dashboard file served with its own policy: `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src https: data:; frame-src 'none'; form-action 'none'; base-uri 'none'`.
  - The dashboard embeds it with `sandbox="allow-scripts"`, so it has an opaque origin and cannot reach the dashboard's cookies, storage or DOM.
  - Its script takes the filled-in HTML from its parent by `postMessage`, checking that the message comes from the parent window. It shows the HTML in an inner `iframe` with `sandbox=""` and `srcdoc`.
  - The inner document inherits the frame page's policy and runs no script, submits no form, opens no window, and navigates nowhere.
  - Inline styles apply and `https:` images load, as in a mail app that shows images. Fonts, style sheets and other remote loads do not.
- The plain-text part is shown as text (`textContent`), as today.

## Consequences

- Workflow mail can be personal: `Hi {{ customer.first_name | default: "there" }}`. A text that shows a literal `{{` writes `{{ "{{" }}`.
- `workflows.upsert` refuses some content it accepted before. This is a breaking change for definitions with `{{…}}` that is not a valid expression. No customer data predates it (the clean slate of 2026-11-29). A version saved before this change is not checked again; its tags that are not valid expressions are sent as written.
- `template_syntax_sent_as_written` narrows to `{% %}` tags. Every send-step description that says "no variables are filled in" changes, and so do the generated API reference, `llms.txt` and the typed client.
- `ProjectTx.events` gets `get(id)`, implemented and covered by the contract suite on every target ([ADR 0009](0009-ports-and-contract-tests.md)).
- A missing value sends an email with a gap, as Mailchimp does. The `default` filter is the defence now, and the preview once it is built; this change is merged before it.
- Failing the send instead, as Customer.io and Loops do (public docs, 2026-11-30), was not chosen for now. Every customer without the attribute would then get nothing. A later ADR can add it as a per-step option.
- Not chosen:
  - Full Liquid. Its loops and conditions make output unbounded and harder to reason about, and the condition step and If / Else already branch.
  - Handlebars or Mustache. They are less common in email tools than Liquid.
  - Rendering at message creation. It would store personal content on the message row and use attributes older than the recheck's.
  - A text part generated from the HTML. ADR 0054 keeps both written by the author.
  - Loosening the dashboard's policy for an `srcdoc` frame. That would weaken every dashboard page to show one panel.
- Click tracking numbers a version's links on its HTML with each tag read as percent-encoded text (`withTagsAsText`; with a space on each side outside a URL, so link text that holds a tag does not read as a URL), the tags and attributes every filled-in copy has, so a click's index finds the same link in every copy, also when a quoted string in a tag looks like markup (`{{ "<!--" }}`).
- Known limits, accepted for now:
  - A subject or text body that is only variables can be filled in as empty, and the email is sent with it empty. Whether the provider accepts an empty subject or text is not checked; if it refuses one, the message fails after its attempt, as any refused send does. An `html` that is only white space as filled in is left out, so the text part shows and nothing is tracked; one with markup around nothing (`<p></p>`) is sent.
  - In markup a browser repairs, whether a value is empty can decide the repair: text before a `<style>` that opens the document (a browser puts it in the head or the body), or inside an unclosed `<a>`, changes the page tree. The source's tags, its links, and their order stay the same.
  - A click's `url` in webhooks is judged on the version's HTML, where a tag is text. A link a rule leaves out there but not as filled in (an address in a `default` inside its `href`) has no URL.
  - An html tag in an Outlook conditional comment, `style`, or any attribute not listed above is refused; write a fixed value there.
  - A value in a URL is HTML-escaped and its spaces are `%20`, but it is not otherwise percent-encoded, and there is no filter to encode it: a value that holds `&`, `#` or `+` changes the query. Store such values encoded.
  - A tracked link built from a variable carries the filled-in URL in its signed, unencrypted click token, as any tracked URL does; `url_holds_address` still leaves out a URL with an address.
  - Filling in and checking a part costs time in proportion to it, at most 500,000 characters, inside the claim's transaction.
  - A long value in a text part counts like any other, so a template that fills a 10,000-character value in more than about 50 times is skipped for customers with such values and sent to the others.
  - A tag in a URL’s authority can change its destination. This includes a tag before the host (`https://{{ customer.p }}.e.example/`), immediately after it (`https://e.example{{ customer.p }}`), or in the port (`https://e.example:{{ customer.port }}/`). Write the host and any port as fixed text, followed by `/`.
  - Link 101 and later of a message are not tracked, counted on the filled-in copy; reports count the version's, so when a rule decides otherwise for one copy, a late link's `url` may be missing.
  - An attribute key that holds both `"` and `'`, or a `}`, can be stored but no tag can name it.
  - What a template writes itself (a NUL or a lone surrogate in the author's own text) is sent as written; only what tags output is cleaned. So is text that only looks like a tag: `{ customer.x }}`, or braces written as character references.
  - Rolling a deployment back to one before this change sends stored tags as written.
  - Send approval ([ADR 0033](0033-send-approval-by-a-human.md)) binds the template, not the values: a variable in an `href` can point the link elsewhere after approval. A signed redirect to a URL a value chose goes through the shared tracking host, whose abuse by a tenant's own links [ADR 0039](0039-runtime-sending-domain-provisioning.md) lists as open; `url_holds_address` still keeps addresses out.
- Open:
  - An unsubscribe-link variable in the body (`{{ unsubscribe_url }}`; the headers are built, [ADR 0036](0036-one-click-unsubscribe-links.md)).
  - Reusable template objects.
  - Conditions inside content.
  - A preheader field.
