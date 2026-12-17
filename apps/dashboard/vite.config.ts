// SPDX-License-Identifier: AGPL-3.0-only
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { EMAIL_FRAME_PATH } from "./src/ui/email-frame-path";

/**
 * `vite` development serves public/email-frame.html at the path the Worker serves it at, which
 * would otherwise fall back to the dashboard's page. Its policy is the Worker's alone.
 */
const emailFrameInDevelopment: Plugin = {
  name: "email-frame-in-development",
  configureServer(server) {
    server.middlewares.use((request, _response, next) => {
      if (request.url === EMAIL_FRAME_PATH) request.url = `${EMAIL_FRAME_PATH}.html`;
      next();
    });
  },
};

// The dashboard's build. Its output, dist/, is served by the `api` Worker as
// static assets (apps/workers/wrangler.jsonc, ADR 0028), which also sets the
// Content-Security-Policy. The build must therefore emit no inline script or style.
export default defineConfig({
  plugins: [react(), emailFrameInDevelopment],
  build: {
    // Vite would inline small assets as data: URLs, which the CSP refuses.
    assetsInlineLimit: 0,
  },
});
