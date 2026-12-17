---
description: "How Customer.lite checks callers: project API keys for REST and MCP, dashboard sessions for signed-in users, and OAuth grants for MCP where enabled."
---

# Authentication

Customer.lite accepts **project API keys** for REST and MCP, **dashboard sessions** for signed-in users, and **OAuth grants** for MCP where OAuth is enabled. The [API reference](api/reference.md) says which each action takes, under "Caller".

## API keys

An API key belongs to one project and acts only on it. On the managed service it works only while the project's organization has a paid subscription; otherwise calls answer `subscription_required`. Send it as a Bearer token, on REST and on MCP alike:

```http
Authorization: Bearer cl_sk_...
```

- **Format.** A secret key starts with `cl_sk_`. The prefix lets secret scanners recognise a leaked key.
- **Shown once.** The key is stored hashed. Its plaintext is in the response that creates it and nowhere else; every later response shows only its prefix and last four characters.
- **Permissions.** A secret key can call every project action: customers, events, workflows, messages, and metrics, including `workflows.activate`. It cannot call the actions that manage workspaces, members, projects, or keys; those answer `forbidden` to a key.
- **Managing keys.** A workspace admin creates, lists, and revokes keys with `apiKeys.create`, `apiKeys.list`, and `apiKeys.revoke`, from a signed-in session. A key can be given a name when it is created, such as where it is used, and the list shows when each key was last used, to within five minutes. The dashboard does the same under **Connections → API keys** ([MCP setup](mcp-setup.md#connect-with-an-api-key)). A revoked key answers `unauthorized` from the next request on.
- **Revoking a key.** Every backend and assistant that sends the key gets `unauthorized` from the next request on, on REST and MCP alike. Check when the key was last used before you revoke it, and give its users a new key first.
- **Keeping it secret.** Keep keys in environment variables or a secret store, never in code you commit or in a page a browser loads. Revoke a key you suspect has leaked and create a new one.

For example, a signed-in admin creates a named key with `POST /api/api-keys` (the action needs a signed-in session: an MCP connection is refused with `forbidden`), the project in the `Customer-Lite-Project` header:

```json
{ "name": "Production server", "idempotencyKey": "6f1c2e0a-0d3b-4f7e-9a51-3c2b8f0e4d17" }
```

The answer holds the key's plaintext in `secret`, this once, beside the key as later answers show it:

```json
{
  "key": {
    "id": "key_0123456789abcdef0123456789abcdef",
    "name": "Production server",
    "prefix": "cl_sk_",
    "last4": "x9Qa",
    "createdAt": 1795500000000,
    "createdBy": "usr_ann",
    "revokedAt": null,
    "lastUsedAt": null
  },
  "secret": "cl_sk_…"
}
```

`name` is null for a key created without one, and cannot be changed later. `lastUsedAt` is null until the key authenticates a request; from then on `apiKeys.list` shows when it last did, recorded at most once every five minutes, so the latest use may be up to five minutes later.

Restricted keys, publishable keys for the browser, key expiry, and rotation are planned.

## Dashboard sessions

People sign in to the dashboard with a 6-digit code sent by email, valid for 5 minutes, or with Google where the installation has it set up. The session is a cookie that lasts 7 days, renewed while the dashboard is in use.

A session can call the REST API too, on `<app-origin>`, the dashboard's own origin (`<api-origin>` ignores cookies where it is a host of its own), and is the only credential for the actions that manage workspaces, members, projects, and API keys. It acts with the person's role in each workspace ([Workspaces and projects](concepts/workspaces-and-projects.md)), and names what it acts on in a header:

| Header | For |
| --- | --- |
| `Customer-Lite-Workspace: <workspace-id>` | Actions on a workspace: its members and projects. |
| `Customer-Lite-Project: <project-id>` | Actions on a project: customers, events, workflows, messages, and API keys. |

A session's writes must come from the dashboard's own origin, with a JSON body; others answer `forbidden` or `unsupported_media_type`. The MCP endpoint never accepts a session.

## MCP

Connect to `<mcp-url>` over Streamable HTTP. Use a project API key as a Bearer token, or sign in through OAuth where the deployment enables it. See [MCP setup](mcp-setup.md).

An OAuth grant is limited to one project. Tools check both the scopes you granted and your current workspace role. The grant works on MCP and can be revoked from **Connections → Connected assistants**. Requests without a valid credential receive HTTP 401 before a tool runs.
