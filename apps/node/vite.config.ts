// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from "vite";

// The image's build of the Node root (ADR 0079, decision 24): `pnpm build` bundles the
// workspace's TypeScript into dist/, beside the third-party packages `pnpm deploy` installs,
// which stay external. dist/ sits where src/ does, so the dashboard's build is found at the same
// relative path in the repository and in the image (`DASHBOARD_BUILD_DIRECTORY`).
export default defineConfig({
  build: {
    ssr: true,
    target: "node24",
    outDir: "dist",
    emptyOutDir: true,
    minify: false,
    rollupOptions: {
      input: { cli: "src/cli.ts", healthcheck: "src/healthcheck-cli.ts" },
      // Every package but the workspace's own, and Node's built-ins, is imported at run time,
      // except undici: adapters/node-http needs another version than the one the flat install
      // keeps (scripts/check-image-dependencies.mjs).
      external: (id) =>
        /^(node:|[a-z@])/.test(id) &&
        !id.startsWith("@customer-lite/") &&
        !/^undici(\/|$)/.test(id),
      output: { format: "es", entryFileNames: "[name].js" },
    },
  },
  ssr: { noExternal: ["undici"] },
});
