# 0058. A customer is looked up by email without regard to case, and the newest created one answers

- Status: Accepted (decided by the maintainer on 2026-11-24, with the name `customers.getByEmail`, a POST with the address in the body, matching without regard to case, and the newest created customer answering when several share the address)
- Date: 2026-11-23

## Context

A person in the dashboard, or an AI assistant, often knows a customer by email address rather than by the external ID the user's app gave them. Until now only `customers.get` (exact ID) and `customers.list` (newest first, no filter) read customers, and [ADR 0056](0056-list-pagination-by-keyset-newest-first.md) leaves exact lookups to `get` actions.

Facts about customer emails as of 2026-11-23:

- `customers.upsert` stores the email as written, after the API's email rule (`z.email()`, ASCII only, at most 320 characters). It does not lower-case it.
- Emails are not unique: two customers of a project may have the same address, and an upsert may change a customer's address.
- Core already has one normal form for comparing addresses, `normalizeEmail` (trimmed, lower case), used by sign-in, allowlists, approvers, and `members.add`.
- An email is personal data. It must not reach server logs or error messages ([ADR 0032](0032-no-personal-data-or-secrets-in-logs.md)), and URLs are recorded by more systems than request bodies (platform request logs, proxies, browser history).

## Decision

- A new API action, `customers.getByEmail`, takes `{ email }` with the same email rule as `customers.upsert` and answers the customer as `customers.get` does, with the same errors: `not_found` (`customer not found`) when no customer of the project has the address. Neither the refusal nor a validation issue quotes the address.
- Addresses are compared in `normalizeEmail`'s form: `Ada@Example.com` finds a customer stored as `ada@example.com`, and the reverse. The stored email is not changed.
- When several customers of the project have the address, the newest created answers (ties by ID, descending), the order of `customers.list`. The others stay reachable through `customers.list` or by ID.
- It is `POST /api/customers/by-email` with the address in the JSON body, a read-only, idempotent action with scope `read` and role `member`, so the address never appears in a URL.
- The project store indexes `(project_id, lower(email), created_at, id)` (migration 21). Stored emails are ASCII under the email rule, so SQLite's ASCII `lower()` gives `normalizeEmail`'s form and the lookup reads one row through the index.

## Alternatives considered

- **`GET /api/customers/by-email?email=…`.** A read is usually a GET, but the address would then sit in URLs, which request logs, proxies, and browser history keep outside the project store's deletion and retention. A read-only POST keeps it in the body; the MCP annotations still mark the action read-only and idempotent.
- **An `email` filter on `customers.list`.** It would answer every customer with the address, but ADR 0056 keeps exact lookups with the `get` actions, and the dashboard and assistants mostly need "open this person". The new index has ADR 0056's list-index shape, so the filter can be added later without another index.
- **Exact match as stored.** Simpler, but `Ada@Example.com` and `ada@example.com` are the same mailbox in practice, people type addresses in any case, and core already compares addresses in `normalizeEmail`'s form for sign-in, allowlists, approvers, and `members.add`.
- **A stored normal-form column.** It would make the comparison independent of SQLite's `lower()`, but it needs a backfill and a second column kept in step on every upsert. The expression index needs neither while stored addresses are ASCII, which a contract test pins.
- **Answering every match, or flagging that others share the address.** One answer keeps the action's output the customer view that `customers.get` returns, and the newest created is the one `customers.list` shows first. A caller that must know about others reads `customers.list`; a flag can be added to the output later without breaking clients.

## Consequences

- Looking up an address never answers a customer of another project: the lookup runs in the scope's project store, like every project read.
- The lookup answers whether an address belongs to a customer, so it must stay closed to publishable keys (`cl_pk_`) when they come ([ADR 0026](0026-api-keys-roles-and-mcp-scopes.md)): a key shipped in a browser could otherwise test addresses one by one. Today only secret keys, sessions, and grants call API actions.
- A caller who needs every customer with an address cannot get them in one call. If that need appears, a list action filtered by email can be added beside this one.
- If the email rule ever admits non-ASCII addresses, `lower()` and `normalizeEmail` differ on them, and the index expression or a stored normal form must change with it.
- Migration 21 builds the index over every customer of a project in one migration transaction, as migration 12 did. A very large project store could exceed a request's limits on the first request after deploy, and the migration would roll back and retry. Its time on a project at the plan's customer cap has not been measured; that measurement, or splitting the migration, is due before a store that large exists.
- The SQL adapter already stores and checks suppressed addresses in lower case, so a suppression matches an address in any case, as this lookup does. That rule lives only in the adapter: the port does not state it, it does not trim, and no contract test pins it. Stating it at the port in `normalizeEmail`'s form and pinning it with a contract test is a follow-up ([Open items](../architecture.md#open-items)), because the pre-send suppression recheck is a core invariant ([ADR 0007](0007-core-invariants.md)).
