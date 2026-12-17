// SPDX-License-Identifier: AGPL-3.0-only
import js from "@eslint/js";
import tseslint from "typescript-eslint";

// The determinism ban (ADR 0018): core reads time and randomness only through
// the Clock and IdGenerator ports. Computed access (`Date["now"]()`) is caught too.
const determinismBan = [
  {
    selector:
      "CallExpression[callee.object.name='Date'][callee.property.name='now'], CallExpression[callee.object.name='Date'][callee.property.value='now']",
    message: "Core must not read the time directly; use the Clock port.",
  },
  {
    selector:
      "NewExpression[callee.name='Date'][arguments.length=0], CallExpression[callee.name='Date']",
    message: "Core must not read the time directly; use the Clock port.",
  },
  {
    selector:
      "CallExpression[callee.object.name='Math'][callee.property.name='random'], CallExpression[callee.object.name='Math'][callee.property.value='random']",
    message: "Core must not use randomness directly; use the IdGenerator port.",
  },
  {
    selector: "MemberExpression[object.name='crypto']",
    message:
      "Core must not use platform crypto; use a port (IdGenerator, Signer) or @noble/hashes.",
  },
  {
    selector: "MemberExpression[object.name='globalThis']",
    message: "Core must not reach platform globals through globalThis; use a port.",
  },
];

// Only core/auth mints a ProjectScope (ADR 0018); a cast elsewhere would forge one.
const scopeCastBan = [
  {
    selector:
      "TSAsExpression > TSTypeReference.typeAnnotation[typeName.name='ProjectScope'], TSTypeAssertion > TSTypeReference.typeAnnotation[typeName.name='ProjectScope']",
    message: "Only core/auth creates a ProjectScope; do not cast to it.",
  },
];

// Only core/messages writes message rows, so every state change goes through
// the transition table of the send state machine (ADR 0011). A fence, not a
// proof: it matches the literal `….messages.put(…)` and `….messages.insertIfAbsent(…)`
// calls only, not aliased or destructured repositories.
const messageWriteBan = [
  {
    selector:
      "CallExpression[callee.object.property.name='messages'][callee.property.name=/^(put|insertIfAbsent)$/]",
    message:
      "Write messages through core/messages/transitions (transitionMessage, updateMessage, insertMessage).",
  },
];

// Tenant isolation on Postgres (ADR 0079, decision 7): `app.project_id` is set per
// transaction, by `set_config(…, true)` with a bound parameter. A `SET` would be built
// from a string, and some project IDs come from URL paths; `set_config(…, false)` would
// outlive the transaction on a pooled connection. Template literals are read with each
// substitution as `${}`, so a bound `false` after one is caught too.
const projectSettingPatterns = [
  /\bSET\s+(?:SESSION\s+|LOCAL\s+)?app\./i,
  /\bset_config\s*\([^;]*?,\s*false\s*\)/i,
];
const projectSettingRule = {
  meta: {
    type: "problem",
    messages: {
      perTransaction:
        "Set app.* with set_config(name, $1, true) inside the transaction, never with SET or for the session (ADR 0079).",
    },
    schema: [],
  },
  create(context) {
    const check = (node, text) => {
      if (projectSettingPatterns.some((pattern) => pattern.test(text))) {
        context.report({ node, messageId: "perTransaction" });
      }
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateLiteral(node) {
        check(node, node.quasis.map((quasi) => quasi.value.raw).join("${}"));
      },
    };
  },
};

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/dist-stg/**",
      "**/node_modules/**",
      "**/.wrangler/**",
      "**/.astro/**",
      "**/.test-build/**",
      "docs/**",
      ".agents/**",
      ".claude/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  // Server logs carry no secrets or personal data (ADR 0032): code logs only
  // through core's logError or logWarning, which redact. Tests may use console freely.
  {
    ignores: ["core/src/log.ts", "**/test/**", "**/*.test.ts"],
    rules: {
      "no-console": "error",
      "no-restricted-properties": [
        "error",
        {
          object: "globalThis",
          property: "console",
          message: "Log through logError or logWarning.",
        },
      ],
    },
  },
  {
    files: ["**/*.cjs"],
    languageOptions: {
      sourceType: "commonjs",
      globals: { module: "writable", require: "readonly" },
    },
  },
  // Maintainer scripts run under Node on a maintainer's machine, not on a server:
  // they report to the terminal, which ADR 0032's logging rule does not cover.
  {
    files: ["scripts/**/*.mjs", "cloud/site/tour/*.mjs"],
    languageOptions: {
      globals: {
        URL: "readonly",
        console: "readonly",
        fetch: "readonly",
        process: "readonly",
        // Read inside page.evaluate callbacks, which run in the browser.
        window: "readonly",
        document: "readonly",
      },
    },
    rules: { "no-console": "off" },
  },
  {
    // Classic scripts the dashboard's page loads unbundled, such as public/theme.js.
    files: ["apps/dashboard/public/**/*.js", "apps/workers/test/dashboard-assets/**/*.js"],
    languageOptions: {
      sourceType: "script",
      globals: { document: "readonly", localStorage: "readonly", window: "readonly" },
    },
  },
  {
    files: ["**/*.ts"],
    rules: { "no-restricted-syntax": ["error", ...scopeCastBan] },
  },
  {
    files: ["adapters/postgres/**/*.ts", "adapters/sql/**/*.ts"],
    plugins: {
      "customer-lite": { rules: { "project-setting-per-transaction": projectSettingRule } },
    },
    rules: { "customer-lite/project-setting-per-transaction": "error" },
  },
  {
    files: ["core/src/**/*.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...determinismBan, ...scopeCastBan, ...messageWriteBan],
    },
  },
  {
    files: ["core/src/auth/**/*.ts"],
    rules: { "no-restricted-syntax": ["error", ...determinismBan, ...messageWriteBan] },
  },
  {
    files: ["core/src/messages/**/*.ts"],
    rules: { "no-restricted-syntax": ["error", ...determinismBan, ...scopeCastBan] },
  },
);
