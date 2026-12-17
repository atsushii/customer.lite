---
description: "Set up MCP email automation: connect your AI assistant to Customer.lite so it can create workflows that send email, inspect runs, and read delivery metrics."
---

# Set up MCP email automation

Set up MCP email automation by connecting your AI assistant to Customer.lite, so it can create workflows that send email, inspect runs, and read delivery metrics. The server uses Streamable HTTP. Its endpoint is `<mcp-url>`. For self-hosting, use the MCP endpoint of your own deployment.

## Choose how to connect

| Method | When to use it |
| --- | --- |
| OAuth | Sign in through your browser when your deployment enables MCP OAuth and the client supports it. No project API key is needed for MCP. |
| Project API key | Use a Bearer header when OAuth is off or when your client uses key-based authentication. A workspace admin creates the key. |

Your application uses a project API key for REST calls such as recording a signup. That is separate from the assistant's MCP connection.

On the managed service, both methods work only while the project's organization has a paid subscription. Without one, approving a connection and creating a key are refused, and calls answer `subscription_required` ([Errors and limits](errors-and-limits.md)). Disconnecting and revoking keys still work. Self-hosted deployments have no such requirement.

## Connect with OAuth

Use this method when MCP OAuth is enabled on your deployment. On the managed service, Claude Code is the client it is tested with, and you approve the connection for a project whose organization has a paid subscription.

### Claude Code

Add the server in your terminal:

```sh
claude mcp add --transport http customer-lite <mcp-url>
```

Open Claude Code, run `/mcp`, select `customer-lite`, and authenticate.

### Codex CLI

The managed service has not verified Codex CLI with OAuth. If signing in fails, [connect with an API key](#connect-with-an-api-key).

Add the server in your terminal:

```sh
codex mcp add customer-lite --url <mcp-url>
```

Complete the browser sign-in if Codex starts it. If you still need to sign in, run:

```sh
codex mcp login customer-lite
```

Open a new Codex session after setup and run `/mcp` to see the connection. See the [Codex MCP guide](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) for CLI details.

### Approve the connection

In the browser, sign in to Customer.lite, select the project, review the permissions, and approve. Start with read access for the connection check below. The assistant can act within the granted scopes and your current workspace role. See [Authentication](authentication.md#mcp).

## Connect with an API key

In the dashboard, go to **Connections → API keys** and select **Create API key**. Copy the key when it is shown.

### Claude Code with an API key

In Bash or Zsh, read the key without echoing it to the terminal:

```sh
read -rs CUSTOMER_LITE_API_KEY
claude mcp add --transport http customer-lite <mcp-url> \
  --header "Authorization: Bearer $CUSTOMER_LITE_API_KEY"
unset CUSTOMER_LITE_API_KEY
```

Paste the key at the first command and press Enter. Claude Code saves the configured header locally. Keep the default local scope and avoid sharing a configuration file containing the key.

### Codex CLI with an API key

Tell Codex which environment variable contains the key:

```sh
codex mcp add customer-lite --url <mcp-url> \
  --bearer-token-env-var CUSTOMER_LITE_API_KEY
```

In Bash or Zsh, read and export the key before starting Codex from the same shell:

```sh
read -rs CUSTOMER_LITE_API_KEY
export CUSTOMER_LITE_API_KEY
codex
```

Paste the key at the first command and press Enter. Codex saves the variable name in its configuration. Make the key available in the environment each time you start Codex.

For another client that supports custom headers, use the same endpoint and set `Authorization` to `Bearer` followed by a space and the key.

## Check the connection

In Claude Code or the Codex terminal UI, run `/mcp` and check that `customer-lite` is connected. Try a read-only prompt:

> Using Customer.lite, show this project's delivery metrics.

This calls `metrics_get`. If the connection fails, check the endpoint and whether your deployment has enabled your chosen authentication method. A 401 can also mean the key or grant has expired or been revoked. If you connect but a tool returns `forbidden`, check its [required permissions](api/reference.md).

## Disconnect

For OAuth, revoke the grant in **Connections → Connected assistants**. For an API key, revoke it in **Connections → API keys**. If the same key serves another integration, migrate that integration first. To remove the local configuration, run `claude mcp remove customer-lite` in Claude Code or `codex mcp remove customer-lite` for Codex CLI.

Continue to the [Quickstart](quickstart.md) to build and test a workflow.
