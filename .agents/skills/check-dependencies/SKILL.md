---
name: check-dependencies
description: Check and fix module dependency rules (core, composition, adapters, surfaces, apps, cloud) before opening a pull request. Use when a change adds or moves a package, module, or import; adds or changes a port or adapter; uses a platform API (cloudflare:*, node:*, AWS SDK, fetch, crypto, time, randomness); or touches a composition root (apps/workers, apps/node, apps/dashboard, cloud/) or composition.
---

# Check module dependencies

The rules come from [ADR 0018](../../../docs/decisions/0018-module-boundaries-and-enforcement.md) and [ADR 0009](../../../docs/decisions/0009-ports-and-contract-tests.md). `.dependency-cruiser.cjs` is their executable form once code exists; this table and that file must agree.

## Rules

| Package | May import |
| --- | --- |
| `core` | nothing outside core |
| `adapters/sql` | `core` |
| `adapters/cloudflare`, `adapters/node-sqlite`, `adapters/postgres` | `core`, `adapters/sql`, `adapters/webcrypto` |
| other `adapters/*` (`aws`, `webcrypto`, `email-ses`, `email-fake`, `auth-better-auth`) | `core`, `adapters/webcrypto` |
| `adapters/dns` | `core` |
| `adapters/node-http` | `core`; `node:*` allowed (ADR 0079) |
| `adapters/smtp` | `core`; `node:*` allowed (ADR 0079) |
| `surfaces/http`, `surfaces/mcp` | `core` |
| `surfaces/api-client` | generated code and a `fetch` wrapper, plus a hand-written auth module (ADR 0040); no runtime dependencies (`api-client-no-npm`) |
| `testing/contracts` | `core` |
| `testing/acceptance` | `core` (`@customer-lite/core/testing` included), `surfaces/api-client`, and no npm package but vitest (`acceptance-npm-allowlist`); a root's platform reaches it only through the harness the root implements (ADR 0079, decision 27) |
| `composition` | `core`, `surfaces/http`, `surfaces/mcp`, and the adapters that run on both targets (`webcrypto`, `email-fake`, `email-ses`, `dns`, `auth-better-auth`); no platform adapter, no npm package of its own (`composition-npm-allowlist`), no `cloudflare:*`, no `node:*` (ADR 0079, decision 1) |
| tests of `adapters/*` and `apps/*` | also `testing/contracts`, and for `apps/*` `testing/acceptance`, as dev dependencies |
| `apps/workers`, `apps/node` | `core`, `composition`, and their platform adapters, with `adapters/sql` and `adapters/webcrypto`; never a surface or the other target-neutral adapters (`email-fake`, `email-ses`, `dns`, `auth-better-auth`), whose wiring is `composition`'s, and `composition` only by its entry points (`roots-import-composition-entry-points`), so a root wires no route, queue consumer, scheduled task, tracker, or provisioning provider of its own (ADR 0079, decision 2) |
| `apps/dashboard` | `surfaces/api-client` and UI libraries only |
| `cloud/` (private) | public packages' exports |

Also:

- Public code never imports `cloud/`.
- `composition` is the platform-neutral half of both roots: it parses settings and takes the adapters the root builds from them; it never builds a platform adapter (ADR 0079, decision 1).
- `cloudflare:*` and Workers types only in `adapters/cloudflare` and `apps/workers`, and in the tests of `adapters/auth-better-auth`, which run on workerd and D1 (ADR 0040 amendment); its `src` imports none.
- `node:*` and the AWS SDK only in `adapters/node-sqlite`, `adapters/postgres`, `adapters/aws`, and `apps/node`, and `node:*` also in `adapters/smtp` and `adapters/node-http` (ADR 0079). Adapters that run on both targets use only `fetch` and WebCrypto; `adapters/auth-better-auth` and its dependency Better Auth also use `AsyncLocalStorage` from `node:async_hooks`, which both targets provide; the package's only `node:*` import is in `src/consent-grant.ts` (ADR 0040, ADR 0018 amendment for ADR 0051).
- In `apps/dashboard`, a workflow node type in `src/workflows/nodes/<type>/` imports only its own directory, `nodes/contract.ts`, `workflows/definition.ts`, the shared building blocks (`fields.tsx`, `AuthorText.tsx`, `InLive.tsx`), `src/ui/` and React (`workflow-node-self-contained`); only `nodes/registry.tsx` imports a node type, and views draw steps through it and `step-views.tsx` (`workflow-nodes-through-registry`); the definition, the contract and the building blocks import no node type, registry or view (`workflow-node-contract-below-nodes`) (ADR 0065). Another node's code goes in the contract or a building block, never in an import between node types. The diagram's `workflows/graph/` imports only itself, the definition and the contract (`workflow-graph-pure`), and `workflows/canvas/` only itself, `graph/`, `src/ui/` and React (`workflow-canvas-knows-no-nodes`), so a diagram library would replace `canvas/` alone.
- Only `core/auth` mints a `ProjectScope`.
- Core never calls `Date.now`, argument-less `new Date()`, `Math.random`, or `crypto.randomUUID`; it uses `Clock` and `IdGenerator`.
- No deep imports: use each package's `exports`.
- No cycles.

## Fix a violation by adding a port, not by changing the rule

When core needs something platform-specific (storage, a timer, a queue, HTTP, time, secrets):

1. Define or extend a port in `core` with a platform-neutral contract.
2. Write or extend the contract suite in `testing/contracts` first.
3. Implement the port in every adapter listed for it in the port table of ADR 0009 (for example `adapters/cloudflare`, `adapters/node-sqlite`, and `adapters/postgres` for `ProjectExecutor`; `adapters/email-ses` and `adapters/email-fake` for `EmailProvider`).
4. Wire the adapter in the composition roots (`apps/workers`, `apps/node`).

A port change requires updating every adapter in the contract matrix, and running the contract suite against each, in the same pull request. Do not leave an adapter behind with a TODO.

When `apps/dashboard` needs data, add an `api` action ([`add-api-action`](../add-api-action/SKILL.md)) and regenerate `surfaces/api-client`; never import core or an adapter.

Changing a rule itself needs a new ADR and the matching `.dependency-cruiser.cjs` change in the same pull request.

## Commands

Run these and record the output in the pull request:

```sh
pnpm depcruise      # dependency-cruiser rule check
pnpm typecheck      # tsc -b project references (core fails on platform globals), plus test code
pnpm lint           # ESLint, including the determinism ban in core
pnpm test:contracts # port contract suites on every adapter
```

If a script name differs, use the one in the root `package.json` and update this skill.
