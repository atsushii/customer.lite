---
description: "Connect Claude Code to Customer.lite over MCP, then have it create a customer and a workflow, take the workflow live after a preview, and show what it sent."
---

# Quickstart

Connect Claude Code to Customer.lite over MCP, then let it create a customer and a workflow, take the workflow live after it shows you a preview, and show you what it sent. About ten minutes.

## Before you start

- A browser, to sign in to the dashboard.
- [Claude Code](https://docs.claude.com/en/docs/claude-code/overview), or another MCP client that speaks Streamable HTTP and can send a header.
- A domain you can add DNS records to, to send from. A workspace admin adds it in the dashboard, or your installation's operator sets it up ([Sending](concepts/sending.md#verified-sending-domains)). You can do the setup and draft steps without one.

The commands below use three placeholders:

| Placeholder | What it is | For example |
| --- | --- | --- |
| `<app-origin>` | The origin of the app you sign in to: the dashboard, sign-in, and approval and unsubscribe pages | `https://app.example.com` |
| `<api-origin>` | The origin of the REST API, whose paths start with `/api` (except sign-in), and of the endpoints that receive provider events | `https://api.example.com` |
| `<mcp-url>` | The URL of the MCP endpoint | `https://mcp.example.com/mcp` |

On a self-hosted installation, `<app-origin>` is your installation's `APP_ORIGIN`, and the other two are on the same origin by default: see [Self-hosting](self-hosting.md#what-runs-where).

## 1. Sign in and create a workspace

Open `<app-origin>` in a browser and sign in with an email code or Google. Create a workspace when the dashboard asks for one. You become its `admin`. On the managed service you subscribe to a plan before the dashboard opens.

<a id="3-connect-claude-code"></a>

## 2. Connect Claude Code

Follow [MCP setup](mcp-setup.md) to connect Claude Code and verify access to your project. If you connect with OAuth, grant write access to create a workflow and the permissions listed for [activation](api/reference.md#workflowsactivate) to make it live.

## 3. Ask for a workflow

Ask Claude Code in plain language. For example:

> Using customer-lite, add a customer `user_123` with the email `ada@example.com` and the attribute `plan: "trial"`. Then create a workflow `welcome` that starts on the event `user.signed_up`, waits a minute, checks that `plan` is still `trial`, and sends a short welcome email, in HTML and plain text, from `hello@yourdomain.example`.

Claude Code calls `customers_upsert` and `workflows_upsert`. The workflow is saved as a draft: nothing runs, and nothing is sent. The definition it saves looks like this, with the email's plain text in `body` and its HTML, where opens and clicks are tracked, in `html`. Variables such as `{{ customer.first_name }}` are filled in for each customer when the email is sent ([Variables in email](concepts/workflows.md#variables-in-email)).

```json
{
  "trigger": { "type": "event", "event": "user.signed_up" },
  "steps": [
    { "id": "wait", "type": "delay", "seconds": 60 },
    {
      "id": "still-trial",
      "type": "condition",
      "attribute": "plan",
      "operator": "equals",
      "value": "trial"
    },
    {
      "id": "welcome",
      "type": "send_email",
      "from": "hello@yourdomain.example",
      "subject": "Welcome aboard",
      "body": "Thanks for signing up. Reply to this email if you get stuck.",
      "html": "<p>Thanks for signing up. Reply to this email if you get stuck.</p>"
    }
  ]
}
```

## 4. Go live, after a preview

Ask Claude Code to activate the workflow. The first `workflows_activate` call changes nothing. It answers `confirmation_required` with a preview of who would be sent what, and a token. Claude Code shows you the preview; only if you agree does it call again with the token, and the workflow is live from that call.

If you want a person to approve every new or changed version that sends email, an admin turns on send approval on the dashboard's Sending safety page. The confirmed call then returns a pending send approval instead, and each approver (the workspace's admins, unless a self-hosted installation sets it differently) gets an approval link by email that the assistant never sees. Once one of them approves, the workflow is live. See [Sending](concepts/sending.md#send-approval).

A common refusal here changes nothing: `sender_not_verified` means a `from` domain is not a verified sending domain of the workspace yet. With send approval on, `no_approvers` means the workspace has nobody to approve. A workspace admin adds the domain, or your installation's operator sets it up; the approvers are the workspace's admins. See [Sending](concepts/sending.md).

## 5. Send an event and watch it run

When a user signs up, your application records the event over REST. In **Connections → API keys**, create a project API key for your application and set it as `CUSTOMER_LITE_API_KEY` in its environment:

```sh
curl -X POST <api-origin>/api/events \
  -H "Authorization: Bearer $CUSTOMER_LITE_API_KEY" \
  -H "content-type: application/json" \
  -d '{
    "customerId": "user_123",
    "name": "user.signed_up",
    "idempotencyKey": "signup-user_123"
  }'
```

The live workflow starts a run for `user_123`, which waits a minute before it sends. Then ask Claude Code what happened: it reads the result with `messages_list` and `messages_get`, which show each message's state, its delivery result, and the step log that explains why a message was or was not sent.

## Next

- [Workflows](concepts/workflows.md): every step type and how versions work.
- [Sending](concepts/sending.md): approval, confirmation, unsubscribe, and message states.
- [API reference](api/reference.md): every tool's input, output, and errors.
