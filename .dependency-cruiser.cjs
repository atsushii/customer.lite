// SPDX-License-Identifier: AGPL-3.0-only
// The executable form of the module rules in ADR 0018 and the check-dependencies
// skill. Changing a rule needs a new ADR and the change to this file in the same PR.

/** Workspace packages and the directories they live in. */
const layers = {
  core: "core",
  sql: "adapters/sql",
  webcrypto: "adapters/webcrypto",
  cloudflare: "adapters/cloudflare",
  nodeSqlite: "adapters/node-sqlite",
  // The container target's Postgres adapters (ADR 0079).
  postgres: "adapters/postgres",
  emailFake: "adapters/email-fake",
  emailSes: "adapters/email-ses",
  // DNS checks of sending domains (ADR 0039).
  dns: "adapters/dns",
  // Sign-in and sessions (ADR 0040).
  authBetterAuth: "adapters/auth-better-auth",
  // Outbound HTTP on Node (ADR 0079 decision 20).
  nodeHttp: "adapters/node-http",
  // System mail over SMTP on the container target (ADR 0079).
  smtp: "adapters/smtp",
  http: "surfaces/http",
  mcp: "surfaces/mcp",
  apiClient: "surfaces/api-client",
  contracts: "testing/contracts",
  acceptance: "testing/acceptance",
  workers: "apps/workers",
  // The container composition root (ADR 0079).
  node: "apps/node",
  dashboard: "apps/dashboard",
  // The platform-neutral half of both composition roots (ADR 0079, decision 1).
  composition: "composition",
};

/** Production code of each package may import only these packages besides itself. */
const allowed = {
  core: [],
  sql: ["core"],
  cloudflare: ["core", "sql", "webcrypto"],
  nodeSqlite: ["core", "sql", "webcrypto"],
  postgres: ["core", "sql", "webcrypto"],
  webcrypto: ["core"],
  emailFake: ["core", "webcrypto"],
  emailSes: ["core", "webcrypto"],
  dns: ["core"],
  nodeHttp: ["core"],
  authBetterAuth: ["core", "webcrypto"],
  smtp: ["core"],
  http: ["core"],
  mcp: ["core"],
  // Generated code (ADR 0018) and the hand-written auth module (ADR 0040, ADR 0028 amendment):
  // src depends on nothing. Its generation test builds the OpenAPI document with core and
  // surfaces/http as dev dependencies.
  apiClient: [],
  contracts: ["core"],
  // The acceptance suite (ADR 0079, decision 27) drives a root through the harness the root
  // implements, so the same tests run on every root.
  acceptance: ["core", "apiClient"],
  // What both roots share (ADR 0079, decision 1): core, the surfaces, and the adapters that run on
  // both targets; never a platform adapter, which the roots build and hand over.
  composition: [
    "core",
    "webcrypto",
    "emailFake",
    "emailSes",
    "dns",
    "authBetterAuth",
    "http",
    "mcp",
  ],
  // node-sqlite is the test and development executor; the Workers app runs on Durable Objects.
  // The roots import the shared code, not the surfaces (ADR 0079, decision 2): the request side,
  // the tracker, and the provisioning runner's provider and DNS check are composition's.
  workers: ["core", "composition", "sql", "webcrypto", "cloudflare"],
  // The container root (ADR 0079, decision 2): composition and the adapters of its platform.
  node: ["core", "composition", "sql", "webcrypto", "postgres", "nodeHttp", "smtp"],
  // The dashboard is a pure API client (ADR 0018, ADR 0028).
  dashboard: ["apiClient"],
};

const layerRules = Object.entries(allowed).map(([from, to]) => {
  const permitted = [from, ...to].map((l) => layers[l]);
  return {
    name: `layer-${from}`,
    comment: `${layers[from]} may import only: ${permitted.join(", ")}`,
    severity: "error",
    from: { path: `^${layers[from]}/src/` },
    to: {
      path: `^(${Object.values(layers).join("|")})/`,
      pathNot: `^(${permitted.join("|")})/`,
    },
  };
});

module.exports = {
  forbidden: [
    ...layerRules,
    {
      name: "roots-import-composition-entry-points",
      comment:
        "A root imports composition by its entry points only (ADR 0079, decision 2): the request side, the queue consumers, the scheduled tasks, the tracker, and the provisioning runner it builds on its wiring are composition's, so no root wires a route, a consumer, a task, or a provider of its own.",
      severity: "error",
      from: { path: "^apps/[^/]+/src/" },
      to: {
        path: "^composition/src/",
        // The files of composition/package.json's `exports`; keep the two in step.
        pathNot: "^composition/src/(index|settings|tracker)\\.ts$",
      },
    },
    {
      name: "core-npm-allowlist",
      comment:
        "Core depends only on these npm packages (ADR 0030); anything else needs an ADR and this list.",
      severity: "error",
      from: { path: "^core/src/" },
      to: { path: "node_modules/", pathNot: "node_modules/(zod|@noble/hashes)/" },
    },
    {
      name: "composition-npm-allowlist",
      comment:
        "composition depends on no npm package of its own (ADR 0079, decision 1): a platform's library (pg, the AWS SDK, an SMTP client) belongs to a root or a platform adapter; one composition needs joins this list in its own change.",
      severity: "error",
      from: { path: "^composition/src/" },
      to: { path: "node_modules/" },
    },
    {
      name: "better-auth-only-in-its-adapter",
      comment: "Only adapters/auth-better-auth imports Better Auth (ADR 0040).",
      severity: "error",
      from: { pathNot: "^adapters/auth-better-auth/" },
      to: { path: "node_modules/(better-auth|@better-auth/)" },
    },
    {
      name: "acceptance-npm-allowlist",
      comment:
        "testing/acceptance depends on no npm package but vitest (ADR 0079, decision 27); a root's platform reaches it only through the harness.",
      severity: "error",
      from: { path: "^testing/acceptance/src/" },
      to: { path: "node_modules/", pathNot: "node_modules/(vitest|@vitest/)" },
    },
    {
      name: "api-client-no-npm",
      comment:
        "surfaces/api-client is generated code and a fetch wrapper (ADR 0018); it has no runtime dependencies.",
      severity: "error",
      from: { path: "^surfaces/api-client/src/" },
      to: { path: "node_modules/" },
    },
    {
      name: "dashboard-ui-libraries-only",
      comment:
        "apps/dashboard imports only surfaces/api-client and UI libraries (ADR 0018); a new UI library joins this list in its own change. The @fontsource font files are imported from CSS (ui/tokens.css), which dependency-cruiser does not read, so this rule cannot enforce them; apps/dashboard/test/dependencies.test.ts limits the package's dependencies to this allowance plus the fonts.",
      severity: "error",
      from: { path: "^apps/dashboard/src/" },
      to: { path: "node_modules/", pathNot: "node_modules/(react|react-dom|react-router)/" },
    },
    {
      name: "workflow-node-self-contained",
      comment:
        "A workflow node type in apps/dashboard/src/workflows/nodes/<type>/ depends only on itself, the node contract, the definition, the shared building blocks and src/ui (ADR 0065): never on another node type, the registry, a view, or an npm package other than React, so a node type is added or changed alone.",
      severity: "error",
      from: { path: "^apps/dashboard/src/workflows/nodes/([^/]+)/" },
      to: {
        pathNot: [
          "^apps/dashboard/src/workflows/nodes/$1/",
          "^apps/dashboard/src/workflows/nodes/contract\\.ts$",
          "^apps/dashboard/src/workflows/(definition\\.ts|fields\\.tsx|AuthorText\\.tsx|InLive\\.tsx)$",
          "^apps/dashboard/src/ui/",
          "node_modules/(react|@types/react)/",
        ],
      },
    },
    {
      name: "workflow-nodes-through-registry",
      comment:
        "Only apps/dashboard/src/workflows/nodes/registry.tsx imports a workflow node type (ADR 0065): views reach node types through the registry, so none names one and a node type is added or changed alone.",
      severity: "error",
      from: {
        path: "^apps/dashboard/src/",
        // The registry, and each node type within itself (where workflow-node-self-contained applies).
        pathNot: "^apps/dashboard/src/workflows/nodes/(registry\\.tsx$|[^/]+/)",
      },
      to: { path: "^apps/dashboard/src/workflows/nodes/[^/]+/" },
    },
    {
      name: "workflow-node-contract-below-nodes",
      comment:
        "The workflow definition, the node contract and the shared building blocks sit below the node types (ADR 0065): they import no node type, registry or view of apps/dashboard/src/workflows.",
      severity: "error",
      from: {
        path: "^apps/dashboard/src/workflows/(definition\\.ts|fields\\.tsx|AuthorText\\.tsx|InLive\\.tsx|nodes/contract\\.ts)$",
      },
      to: {
        path: "^apps/dashboard/src/workflows/",
        pathNot:
          "^apps/dashboard/src/workflows/(definition\\.ts|fields\\.tsx|AuthorText\\.tsx|InLive\\.tsx|nodes/contract\\.ts)$",
      },
    },
    {
      name: "workflow-graph-pure",
      comment:
        "The diagram's graph and layout in apps/dashboard/src/workflows/graph/ are pure functions of the definition (ADR 0065): they import only each other, the definition and the node contract, never React, a node type, the registry, the canvas or a view.",
      severity: "error",
      from: { path: "^apps/dashboard/src/workflows/graph/" },
      to: {
        pathNot: [
          "^apps/dashboard/src/workflows/graph/",
          "^apps/dashboard/src/workflows/(definition\\.ts|nodes/contract\\.ts)$",
        ],
      },
    },
    {
      name: "workflow-canvas-knows-no-nodes",
      comment:
        "The diagram's canvas in apps/dashboard/src/workflows/canvas/ draws a laid-out graph with nodes it is handed (ADR 0065): it imports only itself, the graph, src/ui and React, never a node type, the registry, the definition or a view, so a renderer library could replace it alone.",
      severity: "error",
      from: { path: "^apps/dashboard/src/workflows/canvas/" },
      to: {
        pathNot: [
          "^apps/dashboard/src/workflows/(canvas|graph)/",
          "^apps/dashboard/src/ui/",
          "node_modules/(react|@types/react)/",
        ],
      },
    },
    {
      name: "adapter-tests-stay-below-surfaces",
      comment:
        "Tests of adapters may also import testing/contracts and other adapters, never surfaces or apps.",
      severity: "error",
      from: { path: "^adapters/[^/]+/test/" },
      to: { path: "^(surfaces|apps)/" },
    },
    {
      name: "no-public-to-cloud",
      comment: "Public code never imports cloud/ (ADR 0002).",
      severity: "error",
      from: { pathNot: "^cloud/" },
      to: { path: "^cloud/" },
    },
    {
      name: "cloudflare-modules-only-in-cloudflare-packages",
      comment:
        "The tests of adapters/auth-better-auth run on workerd and D1, as ADR 0040's spike did (and on Postgres in Node, ADR 0079 decision 22); its src imports none.",
      severity: "error",
      from: {
        pathNot: ["^adapters/cloudflare/", "^apps/workers/", "^adapters/auth-better-auth/test/"],
      },
      to: { path: "^cloudflare:" },
    },
    {
      name: "node-modules-only-in-node-packages",
      comment:
        "node:* only in adapters/node-sqlite, adapters/postgres, adapters/smtp, adapters/node-http, apps/node (ADR 0079) (and later adapters/aws), never in composition (ADR 0079), and in Node-side tooling; " +
        "and node:async_hooks in the one auth-adapter module ADR 0051 places it in, which Workers serve with nodejs_als.",
      severity: "error",
      from: {
        path: "^(core|composition|adapters|surfaces|testing|apps)/",
        pathNot: [
          "^adapters/node-sqlite/",
          "^adapters/node-http/",
          "^adapters/postgres/",
          "^adapters/smtp/",
          "^apps/node/",
          "/vitest\\.config\\.ts$",
          "^adapters/auth-better-auth/src/consent-grant\\.ts$",
          // Node-side tooling: runs scripts/update-private-relay-ranges.mjs under Node.
          "^core/test/private-relay-script\\.test\\.ts$",
          // Node-side tooling: runs scripts/update-public-suffix-list.mjs under Node.
          "^core/test/public-suffix-script\\.test\\.ts$",
          // Node-side tooling: runs scripts/update-disposable-email-domains.mjs under Node.
          "^core/test/disposable-email-script\\.test\\.ts$",
          // Node-side tooling: runs scripts/check-license-headers.mjs under Node.
          "^core/test/license-headers-script\\.test\\.ts$",
          // Node-side tooling: runs scripts/check-public-tree.sh on a fixture repository.
          "^core/test/public-tree-script\\.test\\.ts$",
          // Node-side tooling: runs dependency-cruiser on composition's rules (ADR 0079).
          "^composition/test/boundaries\\.test\\.ts$",
          // Node-side tooling: runs dependency-cruiser on the workflow node rules (ADR 0065).
          "^apps/dashboard/test/workflow-node-boundaries\\.test\\.ts$",
        ],
      },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "consent-grant-only-async-hooks",
      comment: "The auth adapter's one Node import is AsyncLocalStorage (ADR 0051).",
      severity: "error",
      from: { path: "^adapters/auth-better-auth/src/consent-grant\\.ts$" },
      to: { dependencyTypes: ["core"], pathNot: "^async_hooks$" },
    },
    {
      name: "scope-minting-only-in-core-auth",
      comment:
        "Only core/auth mints a ProjectScope, WorkspaceScope, or ActorScope (ADR 0018, ADR 0041).",
      severity: "error",
      from: { pathNot: ["^core/src/auth/", "^core/src/testing\\.ts$"] },
      to: { path: "^core/src/auth/mint\\.ts$" },
    },
    {
      name: "core-testing-only-from-tests",
      comment:
        "@customer-lite/core/testing is for tests, testing/contracts, and testing/acceptance only.",
      severity: "error",
      from: { path: "/src/", pathNot: "^testing/(contracts|acceptance)/src/" },
      to: { path: "^core/src/testing\\.ts$" },
    },
    {
      name: "ses-testing-only-from-tests",
      comment: "@customer-lite/adapter-email-ses/testing (fixtures) is for tests only.",
      severity: "error",
      from: { path: "/src/", pathNot: "^adapters/email-ses/src/testing" },
      to: { path: "^adapters/email-ses/src/testing(\\.ts$|/)" },
    },
    {
      name: "no-unresolvable",
      comment:
        "Every import resolves: an undeclared workspace dependency fails here as well as in pnpm.",
      severity: "error",
      from: {},
      to: { couldNotResolve: true, pathNot: "^cloudflare:" },
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "no-orphans",
      severity: "error",
      from: {
        orphan: true,
        pathNot: [
          "\\.d\\.ts$",
          "(^|/)vitest\\.config\\.ts$",
          "(^|/)vite\\.config\\.ts$",
          "(^|/)test/[^/]+\\.test\\.tsx?$",
          "(^|/)test/(worker|apply-migrations|setup)\\.ts$",
          // The Node image's command line (ADR 0079, decision 17).
          "^apps/node/src/cli\\.ts$",
          // Files the Worker serves as they are, standing in for the dashboard build.
          "^apps/workers/test/dashboard-assets/[^/]+\\.js$",
        ],
      },
      to: {},
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    // Only the workspace's own build output: excluding every dist/ would hide npm packages from the rules.
    exclude: { path: ["^(?!node_modules/).*/dist(-stg)?/", "/\\.wrangler/"] },
    tsPreCompilationDeps: true,
    combinedDependencies: true,
    preserveSymlinks: false,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "types", "default"],
      mainFields: ["module", "main", "types"],
    },
    reporterOptions: { text: { highlightFocused: true } },
  },
};
