// SPDX-License-Identifier: AGPL-3.0-only
import { LOCK_TIMEOUT_MS, WAKE_LEASE_MS } from "@customer-lite/adapter-postgres";
import {
  acceptanceFixture,
  describeAcceptance,
  grantFixture,
  notApplicableCases,
  sessionFixture,
} from "@customer-lite/testing-acceptance";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { nodeHarness, type NodeHarness } from "./acceptance-harness";
import { openInstallationDatabase, TestServer } from "./node-postgres";

// The acceptance suite on Node and Postgres (ADR 0079, decision 27): every check passes on this
// root, so it lists none as expected to fail.

const DAY_MS = 24 * 60 * 60 * 1000;

let server: TestServer | undefined;
const harness: NodeHarness = nodeHarness(async () => {
  server = await TestServer.open();
  return openInstallationDatabase(server);
});

beforeAll(() => harness.start(), 60_000);

afterEach(() => {
  harness.resetSettings();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await harness.close();
  await server?.close();
});

describe("an event on Node and Postgres", () => {
  it("ingested twice with one idempotency key answers duplicate with the first event's id", async () => {
    const { api, seedIsolationFixture } = acceptanceFixture(harness);
    const { p1 } = await seedIsolationFixture();
    const customer = await api(p1, "PUT", "/api/customers/ada", { email: "ada@example.test" });
    expect(customer.status).toBe(200);
    const event = { customerId: "ada", name: "signup", idempotencyKey: "signup-ada" };

    const first = await api(p1, "POST", "/api/events", event);
    expect(first).toMatchObject({ status: 200, body: { duplicate: false } });
    const again = await api(p1, "POST", "/api/events", event);
    expect(again).toMatchObject({
      status: 200,
      body: { eventId: first.body.eventId, duplicate: true },
    });
  });
});

// Sign-in and MCP OAuth on Postgres (decision 22, row A1): the isolation check signs in too, but
// waits for delivery first (N1).
describe("sign-in and MCP OAuth on Node and Postgres", () => {
  const sessions = sessionFixture(harness);
  const { grantFor } = grantFixture(harness, sessions);
  beforeEach(sessions.applySessionSettings);

  it("signs a user in with an emailed code, and the user's grant serves /mcp", async () => {
    const { mcp, seedIsolationFixture } = acceptanceFixture(harness);
    const { p1 } = await seedIsolationFixture();
    const user = await sessions.signInUser("node-admin");
    await sessions.addMembership(p1.workspaceId, user.userId, "admin");
    const grant = await grantFor(user, p1);
    expect((await mcp(grant, "tools/list")).status).toBe(200);
    expect((await sessions.asUser(user, "GET", "/api/grants")).status).toBe(200);
  });
});

describe("api over HTTP", () => {
  it("serves a request body from its socket, ignoring a forwarded header it was not told to trust", async () => {
    const { seedIsolationFixture } = acceptanceFixture(harness);
    const { p1 } = await seedIsolationFixture();
    const response = await fetch(`http://127.0.0.1:${harness.port()}/api/customers/grace`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${p1.apiKey}`,
        "content-type": "application/json",
        // The suite trusts cf-connecting-ip alone: these are a client's own.
        "x-forwarded-for": "198.51.100.9",
        "x-customer-lite-client-address": "198.51.100.9",
      },
      body: JSON.stringify({ email: "grace@example.test" }),
    });
    expect(response.status).toBe(200);
  });
});

// Obviously fake test keys, never real secrets.
const TRACKING_KEYS = JSON.stringify([
  { kid: "k1", secret: "test-only-fake-signing-key-one-0000000000" },
]);

describe("the tracker on Node", () => {
  it("redirects a sent link over HTTP on its own port, and the click is recorded once", async () => {
    const {
      api,
      activate,
      messagesOf,
      passTime,
      seedIsolationFixture,
      sentMailOf,
      waitForDelivery,
    } = acceptanceFixture(harness);
    harness.settings.override({
      TRACKING_ORIGIN: "https://track.test",
      TRACKING_SIGNING_KEYS: TRACKING_KEYS,
    });
    const { p1, p2 } = await seedIsolationFixture();
    const workflow = {
      name: "Welcome",
      definition: {
        trigger: { type: "event", event: "signup" },
        steps: [
          {
            id: "welcome",
            type: "send_email",
            from: "team@example.test",
            subject: "Welcome",
            body: "Hello",
            html: '<p>See <a href="https://shop.example.test/pricing">our pricing</a>.</p>',
          },
        ],
      },
    };
    expect((await api(p1, "PUT", "/api/workflows/welcome", workflow)).status).toBe(200);
    expect(await activate(p1, "welcome")).toMatchObject({ status: 200 });
    await api(p1, "PUT", "/api/customers/ada", { email: "ada@example.test" });
    await api(p1, "POST", "/api/events", { customerId: "ada", name: "signup" });
    await passTime(p1, DAY_MS);
    await waitForDelivery(p1, "ada");
    const [message] = await messagesOf(p1, "ada");
    const href = /href="(https:\/\/track\.test\/c\/[^"]+)"/.exec(
      sentMailOf(p1)[0]!.email.html!,
    )![1]!;

    // Followed twice, as a reader's double click: two redirects, one click.
    const link = `http://127.0.0.1:${harness.trackerPort()}${new URL(href).pathname}`;
    for (let i = 0; i < 2; i += 1) {
      const answer = await fetch(link, {
        redirect: "manual",
        headers: { "user-agent": "Mozilla/5.0 (Macintosh) Safari/605.1.15" },
      });
      expect(answer.status).toBe(302);
      expect(answer.headers.get("location")).toBe("https://shop.example.test/pricing");
    }
    await vi.waitFor(
      async () => {
        await harness.driver.finishStartedDeliveries();
        const got = await api(p1, "GET", `/api/messages/${message!.id}`);
        expect(got.body).toMatchObject({
          engagements: [{ kind: "click", linkIndex: 0, class: "direct" }],
        });
      },
      { timeout: 10_000, interval: 50 },
    );
    expect((await api(p2, "GET", `/api/messages/${message!.id}`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${harness.trackerPort()}/healthz`)).status).toBe(200);
  });
});

describe("delivery's retries on Node", () => {
  it("drops a deliveries job past its retries, and the message's queued deadline enqueues it again", async () => {
    const { api, messagesOf, passTime, seedIsolationFixture, setUpSignupFlow, waitForDelivery } =
      acceptanceFixture(harness);
    const { p1 } = await seedIsolationFixture();
    await setUpSignupFlow(p1, "cy");
    expect(
      (await api(p1, "POST", "/api/events", { customerId: "cy", name: "signup" })).status,
    ).toBe(200);
    vi.spyOn(console, "error").mockImplementation(() => {});
    // A provider setting the wiring refuses: each delivery job is retried a minute later.
    harness.settings.override({ EMAIL_PROVIDER: "not-a-provider" });
    await passTime(p1, DAY_MS + 1_000);
    const deliveryJobs = async () =>
      (
        await harness.adminQuery(
          "SELECT attempts::int AS attempts FROM runtime.jobs WHERE queue = 'deliveries'",
        )
      ).rows;
    // The first delivery and its three retries (`JOB_QUEUE_SETTINGS.deliveries`), then dropped.
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await harness.driver.finishStartedDeliveries();
      expect(await deliveryJobs()).toEqual(attempt < 4 ? [{ attempts: attempt }] : []);
      harness.clock.advance(61_000);
    }
    harness.resetSettings();
    expect(await messagesOf(p1, "cy")).toMatchObject([{ state: "queued" }]);

    // Unclaimed by its deadline (CLAIM_WINDOW_MS), the message's wake enqueues it again.
    await passTime(p1, 10 * 60_000);
    await waitForDelivery(p1, "cy");
  });
});

describe("a wake's sinks on Node", () => {
  it("give up on a locked queue, each send within the lock timeout, so the wake ends inside its lease", async () => {
    const { api, passTime, seedIsolationFixture, setUpSignupFlow, waitForDelivery } =
      acceptanceFixture(harness);
    const { p1 } = await seedIsolationFixture();
    await setUpSignupFlow(p1, "dee");
    expect(
      (await api(p1, "POST", "/api/events", { customerId: "dee", name: "signup" })).status,
    ).toBe(200);
    vi.spyOn(console, "error").mockImplementation(() => {});
    // The operator's session holds the lock, as a stuck transaction of theirs would.
    await harness.adminQuery("BEGIN");
    try {
      await harness.adminQuery("LOCK TABLE runtime.jobs IN EXCLUSIVE MODE");
      harness.clock.advance(DAY_MS + 1_000);
      const started = Date.now();
      await harness.driver.fireDueWake(p1.projectId);
      // Each of the wake's drains gives up after the lock timeout: the wake ends, and frees its
      // slot, before its lease would let another scheduler claim it.
      const took = Date.now() - started;
      expect(took).toBeGreaterThanOrEqual(LOCK_TIMEOUT_MS);
      expect(took).toBeLessThan(WAKE_LEASE_MS);
    } finally {
      await harness.adminQuery("COMMIT");
    }
    // The drain's retry wake sends it once the queue takes jobs again.
    await passTime(p1, 60 * 60_000);
    await waitForDelivery(p1, "dee");
  }, 120_000);
});

it("runs the sending-domain cases as their twins: Node has no provisioning runner yet (G1)", () => {
  expect(notApplicableCases(harness.capabilities)).toEqual([
    "sendingDomains.add",
    "sendingDomains.verify",
    "sendingDomains.remove",
  ]);
});

describeAcceptance(harness);
