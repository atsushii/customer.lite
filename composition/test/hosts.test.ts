// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { hostRoutingOf, type HostRouting } from "../src/hosts";

// The host classification of ADR 0053, path by path; host-routing.test.ts
// (apps/workers) checks what the fetch handler does with each answer.

const split = { app: "https://app.test", api: "https://api.test", mcp: "https://mcp.test" };

const routing = (url: string, origins = split) => hostRoutingOf(origins, new URL(url));

describe("hostRoutingOf", () => {
  it.each<[string, HostRouting]>([
    // The app's host: everything but MCP's paths and the API host's own.
    ["https://app.test/", "app"],
    ["https://app.test/inbox", "app"],
    ["https://app.test/api", "app"],
    ["https://app.test/api/metrics", "app"],
    ["https://app.test/api/auth", "app"],
    ["https://app.test/api/auth/get-session", "app"],
    ["https://app.test/.well-known/oauth-authorization-server/api/auth", "app"],
    ["https://app.test/mcp/", "app"],
    ["https://app.test/mcp", "not_found"],
    ["https://app.test/.well-known/oauth-protected-resource/mcp", "not_found"],
    ["https://app.test/in", "not_found"],
    ["https://app.test/in/source", "not_found"],
    ["https://app.test/provider-events", "not_found"],
    ["https://app.test/provider-events/ses", "not_found"],
    ["https://app.test/payment-events", "not_found"],
    ["https://app.test/payment-events/stripe", "not_found"],
    ["https://app.test/operator/workspaces", "not_found"],
    // The API's host: /api/* but sign-in, and its own paths.
    ["https://api.test/api", "service"],
    ["https://api.test/api/openapi.json", "service"],
    ["https://api.test/api/authx", "service"],
    ["https://api.test/in/source", "service"],
    ["https://api.test/provider-events/ses", "service"],
    ["https://api.test/payment-events/stripe", "service"],
    ["https://api.test/operator/workspaces", "service"],
    ["https://api.test/api/auth", "not_found"],
    ["https://api.test/api/auth/get-session", "not_found"],
    ["https://api.test/inbox", "not_found"],
    ["https://api.test/mcp", "not_found"],
    ["https://api.test/", "not_found"],
    // MCP's host: /mcp and its metadata.
    ["https://mcp.test/mcp", "service"],
    ["https://mcp.test/.well-known/oauth-protected-resource/mcp", "service"],
    ["https://mcp.test/mcp/", "not_found"],
    ["https://mcp.test/api/metrics", "not_found"],
    ["https://mcp.test/", "not_found"],
    // Any other host, or a served host on another port.
    ["https://elsewhere.test/", "not_found"],
    ["https://app.test:8443/", "not_found"],
  ])("%s → %s", (url, expected) => {
    expect(routing(url)).toBe(expected);
  });

  it("routes every host as the app's on a single origin", () => {
    const one = { app: "https://app.test", api: "https://app.test", mcp: "https://app.test" };
    for (const url of ["https://app.test/mcp", "https://elsewhere.test/in/x"]) {
      expect(routing(url, one), url).toBe("app");
    }
  });

  it("gives a host the roles of every origin on it", () => {
    const shared = { ...split, mcp: split.api };
    expect(routing("https://api.test/mcp", shared)).toBe("service");
    expect(routing("https://api.test/api/metrics", shared)).toBe("service");
    const withApp = { ...split, mcp: split.app };
    expect(routing("https://app.test/mcp", withApp)).toBe("app");
  });
});
