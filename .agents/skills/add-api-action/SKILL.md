---
name: add-api-action
description: (Draft until first real use.) Add or change an API action (customers, events, workflows, templates, sources, destinations, and so on) so that REST, MCP, OpenAPI, and docs stay identical. Use whenever a change adds, renames, removes, or changes the inputs, validation, errors, or behaviour of any API operation or MCP tool.
---

# Add or change an API action

Every action exists on four surfaces with identical inputs, validation, and errors: REST, MCP, OpenAPI, and the docs ([ADR 0005](../../../docs/decisions/0005-api-and-mcp-parity.md)). Change all four in the same pull request. Actions are declared once in the registry ([ADR 0019](../../../docs/decisions/0019-action-registry.md)).

## Before you start

1. Read "MCP and API parity", "Tenant model", and "Authentication and access" in `docs/architecture.md`.
2. Find the action definitions in `core/actions/registry.ts`. The REST routes and OpenAPI document (`surfaces/http`), the MCP tools (`surfaces/mcp`), and the docs (`docs/api/reference.md`, `docs/llms.txt`) are generated from them ([ADR 0031](../../../docs/decisions/0031-mcp-surface.md)); the typed client (`surfaces/api-client`) is generated from the OpenAPI document.
3. Decide the kind: `api` for anything a user, the dashboard, or an AI assistant calls (parity required); `endpoint` only for HTTP-only endpoints with their own verification (inbound webhook, SES event receiver, unsubscribe, click redirect), which may not use API-key, OAuth, or session auth.

## Define the action

Decide and write down:

- **Name** `resource.verb` in camelCase, for example `customers.upsert`. The MCP tool name is derived from it (`customers_upsert`); a registry test enforces the form.
- **Input schema** with validation rules and limits. One schema serves REST, MCP, and OpenAPI. Give each refinement a `path`, so a validation issue names the invalid field. Make the input strict (`z.strictObject`) when an unknown field could look like a way to set state the action does not let the caller set, such as a workflow's status, live version, or approval (`workflows.upsert`, `workflows.activate`); the caller then gets `validation_error` instead of a silently dropped field. Make it strict, with an `unknownFieldHint` that says where such data goes, when a dropped field could look stored, such as a customer's `firstName` outside `attributes` (`customers.upsert`, `events.track`).
- **Output schema**: a zod schema of the success result, built from the views in `core/actions/views.ts`. `invokeApiAction` parses every result with it and drops undeclared fields. Describe structure only, never input limits or refinements, so tightening input validation cannot break reads. Published output schemas are open (no `additionalProperties: false`), so adding a field is not a breaking change; removing or renaming one is.
- **Errors**: stable error codes and HTTP statuses. MCP returns the same codes.
- **Required scope and role**: the MCP grant scope (`read`, `write`, `send`, or `admin`), which restricted keys (`cl_rk_`) and publishable keys (`cl_pk_`) may call it, and the minimum workspace role (`member` or `admin`, [ADR 0041](../../../docs/decisions/0041-users-memberships-and-the-user-principal.md)). The effective permission is scope ∩ role ([ADR 0026](../../../docs/decisions/0026-api-keys-roles-and-mcp-scopes.md)).
- **MCP annotation**: read-only, idempotent, or destructive. Mark actions that can start sends (email or outbound webhooks) destructive, and enforce confirmation server-side: such an action declares `startsSends`, so it returns a preview and a token and acts only on the confirming call ([ADR 0050](../../../docs/decisions/0050-preview-then-confirm-for-sending-actions.md)); where the workspace requires send approval, a sending workflow version goes live only through a send approval decided by a person through their link ([ADR 0033](../../../docs/decisions/0033-send-approval-by-a-human.md), [ADR 0044](../../../docs/decisions/0044-optional-send-approval-with-pause-and-rollback.md)), and no `api` action may run the decide command.
- **Idempotency**: how a retried call behaves. Accept an idempotency key for any action that creates records or causes side effects.
- **Usage metering and plan limits**: whether the action counts toward emails or events, and its plan-limit error ([ADR 0013](../../../docs/decisions/0013-workspace-budget-and-plan-limits.md)).

## Checklist

- [ ] The handler receives the `ProjectScope` minted by `core/auth` from the key, grant, or session, and calls `ProjectExecutor`; it never takes a project ID from input.
- [ ] Every surface runs the action through `invokeApiAction` (scope check, then validation, then handler) and never calls `action.handler` directly.
- [ ] REST route, MCP tool, OpenAPI entry, and docs page exist and match.
- [ ] Secrets (API keys, signing secrets, provider credentials) are returned in plaintext only in the response of the action that creates them (creation or rotation) and are redacted everywhere else: other responses, MCP results, logs, and step logs show only the prefix and last four characters ([ADR 0026](../../../docs/decisions/0026-api-keys-roles-and-mcp-scopes.md)).
- [ ] Tests cover validation errors, wrong-scope keys, insufficient roles, cross-project access within and across workspaces using the isolation fixture (must not reveal whether the record exists; proposed: not found), and a retried call.
- [ ] The action has a case in `apiCases` in `testing/acceptance/src/isolation.ts`; it runs on REST and MCP, and a coverage test fails without it.
- [ ] The parity test (`testing/acceptance/src/parity.ts`) passes.
- [ ] `pnpm docs:generate` has regenerated `docs/api/reference.md`, `docs/llms.txt`, and `surfaces/api-client/src/generated/openapi.ts`; `pnpm test` fails while they are stale.
- [ ] Run the `check-tenant-safety` skill on the diff.
