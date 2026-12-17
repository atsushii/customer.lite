// SPDX-License-Identifier: AGPL-3.0-only
import react from "@vitejs/plugin-react";
import { defineProject } from "vitest/config";

export default defineProject({
  plugins: [react()],
  test: {
    name: "apps-dashboard",
    include: ["test/**/*.test.{ts,tsx}"],
    environment: "jsdom",
    // Vitest empties stylesheets unless told to keep them; test/tokens.test.ts reads these.
    css: { include: [/\/src\/ui\/[^/]+\.css/] },
    setupFiles: ["./test/setup.ts"],
    // Room for test/setup.ts's 5 s findBy* wait inside one case: the larger pages' cases take up
    // to 2 s with one other check running beside this one.
    testTimeout: 15_000,
  },
});
