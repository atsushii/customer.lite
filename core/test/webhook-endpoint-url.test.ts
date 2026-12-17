// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { readWebhookUrl } from "../src/index";

// The one rule for a webhook endpoint's URL (ADR 0059): create and update call it, and so will
// every delivery attempt, so an update can never set a URL that create refuses.

const OWN_HOSTS = [
  "app.example.test",
  "api.example.test",
  "mcp.example.test",
  "track.example.test",
];

const reasonOf = (url: string) => {
  const read = readWebhookUrl(url, OWN_HOSTS);
  return read.ok ? null : read.reason;
};

describe("readWebhookUrl", () => {
  it("takes an https URL on the default port, in the form the URL parser writes", () => {
    expect(readWebhookUrl("HTTPS://Hooks.Example.com:443/in?x=1", OWN_HOSTS)).toEqual({
      ok: true,
      url: "https://hooks.example.com/in?x=1",
    });
    expect(readWebhookUrl("https://hooks.example.com", OWN_HOSTS)).toEqual({
      ok: true,
      url: "https://hooks.example.com/",
    });
  });

  it.each([
    ["http://hooks.example.com/in", "not_https"],
    ["ftp://hooks.example.com/in", "not_https"],
    ["/relative", "not_https"],
    ["https://hooks.example.com:8443/in", "port"],
    ["https://user:pass@hooks.example.com/in", "not_plain"],
    ["https://@hooks.example.com/in", "not_plain"],
    ["https://hooks.example.com/a b", "not_plain"],
    ["https://hooks.example.com\\@evil.test/", "not_plain"],
    ["https://localhost/in", "localhost"],
    ["https://LOCALHOST./in", "localhost"],
    ["https://box.localhost/in", "localhost"],
    // Past the one trailing dot that names the same host, an empty label names none.
    ["https://localhost../in", "not_plain"],
    ["https://127.0.0.1../in", "not_plain"],
    ["https://api.example.test../in", "not_plain"],
    ["https://a..b.example.com/in", "not_plain"],
    ["https://127.0.0.1/in", "ip_literal"],
    ["https://10.0.0.1/in", "ip_literal"],
    // The parser reads these as IPv4 addresses, so they are refused as one.
    ["https://2130706433/in", "ip_literal"],
    ["https://0x7f.1/in", "ip_literal"],
    ["https://[::1]/in", "ip_literal"],
    ["https://[fd00::1]/in", "ip_literal"],
    ["https://app.example.test/in", "own_host"],
    ["https://API.example.test./in", "own_host"],
    ["https://track.example.test/in", "own_host"],
    [`https://hooks.example.com/${"a".repeat(2000)}`, "too_long"],
  ])("refuses %s (%s)", (url, reason) => {
    expect(reasonOf(url)).toBe(reason);
  });

  it("takes a developer's own receiver beside or under an own host, or on workers.dev (ADR 0059)", () => {
    expect(reasonOf("https://notapp.example.test/in")).toBeNull();
    expect(reasonOf("https://hooks.app.example.test/in")).toBeNull();
    expect(reasonOf("https://receiver.example.test/in")).toBeNull();
    expect(reasonOf("https://app.example.test.hooks.example.com/in")).toBeNull();
    expect(reasonOf("https://workers.dev/in")).toBeNull();
    expect(reasonOf("https://my-receiver.someone.workers.dev/in")).toBeNull();
  });

  it("names the reason in a message for the url field", () => {
    const read = readWebhookUrl("http://hooks.example.com", OWN_HOSTS);
    expect(read).toMatchObject({ ok: false, message: expect.stringContaining("https") });
  });
});
