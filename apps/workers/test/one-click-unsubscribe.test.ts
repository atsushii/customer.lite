// SPDX-License-Identifier: AGPL-3.0-only
import { SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  api,
  DAY_MS,
  messagesOf,
  passTime,
  seedIsolationFixture,
  setUpSignupFlow,
  waitForDelivery,
} from "./fixture";
import { sentEmails } from "./worker";

// One-click unsubscribe (RFC 8058, ADR 0024, ADR 0036) through the Worker: the
// mail the fake provider was asked to send carries both headers, a GET of the
// link only shows a page, and a POST unsubscribes the customer in its own
// project, once.

afterEach(() => {
  vi.restoreAllMocks();
});

async function deliveredLink(projectId: string, customerId: string) {
  const sent = sentEmails.filter(
    (s) => s.tags.projectId === projectId && s.email.to === `${customerId}@example.test`,
  );
  expect(sent).toHaveLength(1);
  const { email, context } = sent[0]!;
  expect(context.stream).toBe("marketing");
  expect(email.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
  const match = /^<(https:\/\/api\.test\/u\/[^>]+)>$/.exec(
    email.headers?.["List-Unsubscribe"] ?? "",
  );
  expect(match).not.toBeNull();
  return new URL(match![1]!);
}

function oneClickPost(url: URL | string) {
  return SELF.fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "List-Unsubscribe=One-Click",
  });
}

describe("one-click unsubscribe through the Worker", () => {
  it("puts both headers on marketing mail, and a POST to the link unsubscribes once", async () => {
    const { p1, p2 } = await seedIsolationFixture();
    await setUpSignupFlow(p1, "ada");
    await setUpSignupFlow(p2, "ada");
    expect(
      (await api(p1, "POST", "/api/events", { customerId: "ada", name: "signup" })).status,
    ).toBe(200);
    await passTime(p1, DAY_MS);
    await waitForDelivery(p1, "ada");

    const url = await deliveredLink(p1.projectId, "ada");
    const [, , projectId, messageId, token] = url.pathname.split("/");
    // The link holds IDs and the token only: no address or other personal data.
    // Exact shape, not a search for the customer's ID, which random IDs can contain.
    expect(url.pathname).toBe(`/u/${projectId}/${messageId}/${token}`);
    expect(projectId).toBe(p1.projectId);
    expect(messageId).toMatch(/^msg_[0-9a-f]{32}$/);
    expect(token).toMatch(/^cl_unsub_[A-Za-z0-9_-]{43}$/);
    expect(url.search).toBe("");
    expect(url.hash).toBe("");

    const log = vi.spyOn(console, "error");

    // A GET shows a page and never unsubscribes, because link scanners follow GET links.
    const page = await SELF.fetch(url);
    expect((await api(p1, "GET", "/api/customers/ada")).body.unsubscribed).toBe(false);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toMatch(/^text\/html/);
    // The link's path holds the token: the page is never cached, framed, sniffed, or referred from.
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    expect(page.headers.get("content-security-policy")).toBe(
      "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    // The page's only form posts back to the link itself: no action attribute, so the token goes nowhere else.
    const forms = [...(await page.text()).matchAll(/<form\b[^>]*>/g)].map((m) => m[0]);
    expect(forms).toEqual(['<form method="post">']);

    // A token of project 1 cannot unsubscribe in project 2, and a tampered token is refused,
    // both with the answer an unknown link gets.
    const unknown = await oneClickPost(`https://api.test/u/${p1.projectId}/msg_unknown/${token}`);
    expect(unknown.status).toBe(404);
    const unknownBody = await unknown.json();
    const last = token!.at(-1) === "A" ? "B" : "A";
    for (const forged of [
      `https://api.test/u/${p2.projectId}/${messageId}/${token}`,
      `https://api.test/u/${p1.projectId}/${messageId}/${token!.slice(0, -1)}${last}`,
    ]) {
      const refused = await oneClickPost(forged);
      expect(refused.status).toBe(404);
      expect(await refused.json()).toEqual(unknownBody);
    }
    expect((await api(p1, "GET", "/api/customers/ada")).body.unsubscribed).toBe(false);
    expect((await api(p2, "GET", "/api/customers/ada")).body.unsubscribed).toBe(false);

    const unsubscribed = await oneClickPost(url);
    expect(unsubscribed.status).toBe(200);
    expect(await unsubscribed.json()).toEqual({ unsubscribed: true });
    const customer = (await api(p1, "GET", "/api/customers/ada")).body;
    expect(customer.unsubscribed).toBe(true);
    expect((await api(p2, "GET", "/api/customers/ada")).body.unsubscribed).toBe(false);

    // A repeated POST changes nothing.
    await passTime(p1, 60_000);
    expect((await oneClickPost(url)).status).toBe(200);
    expect((await api(p1, "GET", "/api/customers/ada")).body).toEqual(customer);

    // The customer's next marketing mail is skipped by the pre-send recheck.
    expect(
      (await api(p1, "POST", "/api/events", { customerId: "ada", name: "signup" })).status,
    ).toBe(200);
    await passTime(p1, DAY_MS);
    const messages = await messagesOf(p1, "ada");
    expect(messages.map((m) => `${m.state as string}:${m.reason as string | null}`).sort()).toEqual(
      ["accepted:null", "skipped:unsubscribed"],
    );

    // Nothing logged the token.
    for (const call of log.mock.calls) expect(call.join(" ")).not.toContain(token!);
  });
});
