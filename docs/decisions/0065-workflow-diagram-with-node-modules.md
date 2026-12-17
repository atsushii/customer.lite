# 0065. Workflows are drawn as a diagram, by self-contained node modules over the same definition

- Status: Proposed
- Date: 2026-11-26
- Amends: [ADR 0018](0018-module-boundaries-and-enforcement.md) (dependency rules inside `apps/dashboard`)

## Context

The dashboard draws a workflow's definition as one vertical chain of nodes with the selected node's panel beside it (`apps/dashboard/src/workflows/`, DESIGN.md "Workflow steps"), and DESIGN.md says "It is not a free canvas". On 2026-11-26 the maintainer asked for workflows to be built and edited as a diagram, like n8n or Customer.io journeys ("workflowのUIはn8nとかみたいに、ダイアグラム的な感じでやっぱり設定したいな"), and for each node type to be designed and built with careful attention to its dependencies ("それぞれのパーツ(node)は依存関係気をつけて設計、実装してほしい").

Facts at `ca469197`:

- A definition is a trigger and 1 to 50 steps run in order (`core/src/engine/definition.ts`). A condition does not branch: met, the run goes on; not met, it exits. An `exit` step ends the run. So a workflow is a single column with side exits today, and a tree from one trigger once conditions branch.
- The user's AI assistant authors workflows through `workflows.upsert` over REST and MCP ([ADR 0005](0005-api-and-mcp-parity.md)); the dashboard is an API client of the same action ([ADR 0018](0018-module-boundaries-and-enforcement.md), [ADR 0028](0028-frontend-and-hosting.md)).
- Every step type's view and editor was in one file, `steps.tsx`, and its tables (labels, fields, how to read a step, how to make a new one) in `definition.ts`. Each view switched on `step.type`. Nothing kept one step type's code from reaching into another's.
- The dashboard's CSP is `script-src 'self'; style-src 'self'`. Its npm imports are limited to React, React DOM and React Router (`dashboard-ui-libraries-only`).
- The diagram libraries considered, read 2026-11-26: `@xyflow/react` (React Flow 12, MIT) with dagre (MIT) for layout, about 70 kB minified and gzipped together plus a style sheet; with elkjs (EPL-2.0) instead of dagre, several hundred kB more. Both draw general graphs with free positions.

## Decision

### The diagram is a view and editor over the same definition

- The diagram draws the versioned workflow definition as it is: the trigger at the top, each step below in run order, edges between them, and a visible fork where the run can go two ways (a condition's "Met" and "Not met"). It stores nothing of its own: no positions, no layout, no new field. Every edit is a new definition saved with `workflows.upsert`, as today, so REST and MCP parity is unchanged.
- The layout is computed from the definition by a pure function, top-down as a tree. There is no free positioning.
- Selecting a node opens its panel at the side; a "+" on an edge adds a step there.
- The list view (today's chain) stays as the text alternative, one toggle away. View mode shows the diagram first and keeps a viewer's choice in `localStorage`; the editor stays the chain until the diagram can add, move and remove steps.

### Node types are self-contained modules

- Each step type is a module in `apps/dashboard/src/workflows/nodes/<type>/` that meets one contract, `nodes/contract.ts`: its label, its one line about what it does, its fields, how to read a step of it and make a new one, its one line on its node, its words in a list, its split if it decides (the two ways on), and its panel content in view and edit mode. The trigger and the fallback for a step the dashboard cannot read are modules too.
- A node module depends only on its own directory, the contract, `workflows/definition.ts` (whose step types are the API client's, generated from core's `workflowStepSchema`), the shared building blocks (`fields.tsx`, `AuthorText.tsx`, `InLive.tsx`), `src/ui/`, and React. Never on another node type, the registry, a view, the diagram's renderer, or another npm package.
- `nodes/registry.tsx` is the one list of node types, typed to have one for every step type of the API, and the only file that imports a node module. A step type added in core fails the dashboard's typecheck until its module is registered. Adding a step type to the dashboard is a new module and one line in the registry, with no edit to another node type or to a view.
- Views reach node types only through the registry, and draw a step through `workflows/step-views.tsx`, which picks its node type. The registry's lookups and the step views take the node types as a parameter, defaulting to the registry, so a test can register one more type and see it drawn; the chain and the editor use the registry itself. A question a view asks of every step, such as whether it sends email, is a field of the contract (`sends`), not a test of its type.
- "In short" is the exception that names step types: it tells a version's run in sentences about its conditions, exit and sends, so it reads those as core defines them (`StepOf<"condition">`) and borrows the condition's words through the registry. The registry also re-exports the few node components a page shows on their own, such as the send step's panel on the go-live panel (`GoLivePanel`), so that page too reaches them only through the registry.
- Edits go through pure operations on the definition, and a node's panel changes only its own step through `onChange`.

### Layers point one way

The definition, then the node contract and node modules, then the registry; separately the graph model and layout (pure: definition to nodes and edges, then positions), then the renderer (the canvas), then the views that compose them. Nothing points back.

### The renderer is ours, behind one directory

The diagram is drawn by our own code: a pure tree layout and a CSS grid of nodes with decorative edges, zoomed with CSS and panned by scrolling. No diagram library is added now, because a tree from one trigger needs no graph engine, the nodes stay an ordered list of buttons in run order (keyboard and screen readers work as today), and it costs no bundle size, CSP exception or new license. Only `workflows/canvas/` draws. If joins (a DAG) or free positioning are ever needed, a library such as React Flow replaces that directory alone, in its own change that adds it to `dashboard-ui-libraries-only` and a rule that only `canvas/` imports it.

### Enforcement

`.dependency-cruiser.cjs` gains `workflow-node-self-contained`, `workflow-nodes-through-registry` and `workflow-node-contract-below-nodes`, and `apps/dashboard/test/workflow-node-boundaries.test.ts` shows that a node module importing another node type, the registry, a view or an npm package fails them, as does a view that imports a node module. That test runs dependency-cruiser under Node, so `node-modules-only-in-node-packages` lists it with the other Node-side tooling. With the diagram come `workflow-graph-pure` (`graph/` imports only itself, the definition and the node contract: no React, node type, registry, canvas or view) and `workflow-canvas-knows-no-nodes` (`canvas/` imports only itself, `graph/`, `src/ui/` and React: no node type, registry, definition or view), with cases in the same test.

## Consequences

- DESIGN.md's "not a free canvas" becomes "a diagram laid out from the definition, not freely positioned". The chain stays as the List view.
- The `add-workflow-step` skill gains a step: add the node module and register it.
- Branching conditions, where both ways on continue with steps, remain a core change to the definition (steps run in order today, [ADR 0015](0015-mvp-scope.md)) and need their own ADR. The graph model and layout are trees from the start, so the diagram draws them without a renderer change.
- Open: whether the diagram becomes the only editor once it can add, move and remove steps, or the list stays as an editor too.
