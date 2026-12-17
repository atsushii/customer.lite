---
description: "Customer.lite stores your customers and their events and runs workflows that send them email, which your AI assistant can build and operate over MCP."
---

# Documentation

Customer.lite stores your customers and their events, and runs workflows that send them email. You can edit workflows in the dashboard or operate them from your own AI assistant: every API action is also an MCP tool, so an assistant such as Claude Code can create workflows, check who would get what, and read back what was sent. A person stays in charge of sending: the call that makes a workflow that sends email live shows a preview first and goes ahead only when confirmed, and a workspace can also require a human approval of each sending version.

> [!NOTE]
> These pages describe what runs today. Features that are planned but not built are marked as planned; nothing here describes them as available.

## Start here

- [Quickstart](quickstart.md): connect Claude Code over MCP and run your first workflow.
- [MCP setup](mcp-setup.md): connect an assistant, verify access, and disconnect.
- [Authentication](authentication.md): API keys, dashboard sessions, and MCP OAuth grants.

## Concepts

- [Workspaces and projects](concepts/workspaces-and-projects.md): where your data lives, and who can act on it.
- [Customers and events](concepts/customers-and-events.md): the records your application sends and how to build [saved audiences](concepts/customers-and-events.md#saved-audiences) from them.
- [Workflows](concepts/workflows.md): event triggers, one-time sends to a saved audience, steps, versions, and runs.
- [Sending](concepts/sending.md): send confirmation, optional send approval, unsubscribe and suppression, and message states.
- [Webhooks](concepts/webhooks.md): message events sent to your own endpoints, and how to receive them.

## Reference

- [API reference](api/reference.md): every action as a REST endpoint and an MCP tool, generated from the code.
- [Errors and limits](errors-and-limits.md): error codes, and the limits a request can hit.
- [Troubleshooting](troubleshooting.md): why a customer did or did not get an email.
- [llms.txt](llms.txt): an index of the API, and of the self-hosting guides, for AI assistants.

## Run it yourself

- [Self-hosting](self-hosting.md): run Customer.lite on your own Cloudflare account.
- [Self-hosting with Docker and Postgres](self-hosting-docker.md): run it as a Docker image on Postgres.

## Project

- [Architecture](architecture.md): how Customer.lite is built, and why. The decisions behind it are recorded as ADRs in the source repository, under [docs/decisions](decisions/README.md).
