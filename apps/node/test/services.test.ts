// SPDX-License-Identifier: AGPL-3.0-only
import { EventEmitter } from "node:events";
import { JOB_LEASE_MS } from "@customer-lite/adapter-postgres";
import { ManualClock } from "@customer-lite/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boundedConsumer, startDelivery } from "../src/delivery";
import { exitOnShutdownSignals } from "../src/main";
import { pollEvery } from "../src/polling";
import { startScheduler } from "../src/scheduler";
import { SERVICES_OF } from "../src/services";

// The `delivery` and `scheduler` services' loops and shutdown (ADR 0079, decisions 11, 13, and
// 17), over stand-ins for P9's runner and P10's scheduler, which their own tests run on Postgres.

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A promise and the function that settles it. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

const DAY_MS = 24 * 60 * 60 * 1000;

describe("the scheduler service", () => {
  function schedulerStandIn() {
    const polls = { count: 0 };
    let running: Promise<void> = Promise.resolve();
    return {
      polls,
      startWake(wake: Promise<void>) {
        running = wake;
      },
      scheduler: {
        poll: async () => {
          polls.count += 1;
          return 0;
        },
        idle: () => running,
      },
    };
  }

  it("runs the daily cleanup at its first poll, then once each UTC day", async () => {
    const clock = new ManualClock(Date.parse("2026-12-01T23:59:00Z"));
    const standIn = schedulerStandIn();
    let cleanups = 0;
    const service = startScheduler({
      scheduler: standIn.scheduler,
      clock,
      cleanUp: async () => void (cleanups += 1),
      intervalMs: 1,
    });
    await vi.waitFor(() => expect(standIn.polls.count).toBeGreaterThan(3));
    expect(cleanups).toBe(1);
    clock.advance(60_000);
    const polled = standIn.polls.count;
    await vi.waitFor(() => expect(standIn.polls.count).toBeGreaterThan(polled + 3));
    expect(cleanups).toBe(2);
    clock.advance(DAY_MS - 1);
    const again = standIn.polls.count;
    await vi.waitFor(() => expect(standIn.polls.count).toBeGreaterThan(again + 3));
    expect(cleanups).toBe(2);
    await service.stop();
  });

  it("stops polling, then waits for the wakes in flight", async () => {
    const standIn = schedulerStandIn();
    const wake = gate();
    standIn.startWake(wake.opened);
    const service = startScheduler({
      scheduler: standIn.scheduler,
      clock: new ManualClock(0),
      cleanUp: async () => {},
      intervalMs: 1,
    });
    await vi.waitFor(() => expect(standIn.polls.count).toBeGreaterThan(0));
    let stopped = false;
    const stopping = service.stop().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const polls = standIn.polls.count;
    expect(stopped).toBe(false);
    wake.open();
    await stopping;
    expect(standIn.polls.count).toBe(polls);
  });
});

describe("the delivery service", () => {
  it("polls each queue on its own, so a batch in flight holds back no other queue", async () => {
    const batch = gate();
    const claimed: string[] = [];
    const service = startDelivery({
      runner: {
        runBatch: async (queue) => {
          claimed.push(queue);
          if (queue === "webhooks") await batch.opened;
          return 0;
        },
      },
      intervalMs: 1,
    });
    await vi.waitFor(() =>
      expect(claimed.filter((queue) => queue === "deliveries").length).toBeGreaterThan(3),
    );
    expect(claimed.filter((queue) => queue === "webhooks")).toEqual(["webhooks"]);
    batch.open();
    await service.stop();
  });

  it("stops claiming, then lets the batch in flight finish", async () => {
    const batch = gate();
    let claims = 0;
    let finished = false;
    const service = startDelivery({
      runner: {
        runBatch: async (queue) => {
          claims += 1;
          if (queue !== "deliveries") return 0;
          await batch.opened;
          finished = true;
          return 1;
        },
      },
      intervalMs: 1,
    });
    await vi.waitFor(() => expect(claims).toBeGreaterThan(2));
    let stopped = false;
    const stopping = service.stop().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stopped).toBe(false);
    const claimsWhenStopping = claims;
    batch.open();
    await stopping;
    expect(finished).toBe(true);
    expect(claims).toBe(claimsWhenStopping);
  });

  it("drains until a round claims nothing, waiting for the loops' batches", async () => {
    let due = 5;
    const service = startDelivery({
      runner: {
        runBatch: async (queue) => {
          if (queue !== "deliveries" || due === 0) return 0;
          due -= 1;
          return 1;
        },
      },
      intervalMs: 60_000,
    });
    await service.drain();
    expect(due).toBe(0);
    await service.stop();
  });

  it("bounds a consumer's run, hiding what it left unsettled until the lease would have ended", async () => {
    vi.useFakeTimers();
    const told: Record<string, unknown> = {};
    const message = (id: string) => ({
      body: id,
      attempts: 1,
      ack: () => void (told[id] ??= "ack"),
      retry: (options?: { delaySeconds?: number }) => void (told[id] ??= options),
    });
    const consume = boundedConsumer(async (messages) => {
      messages[0]!.ack();
      await new Promise<void>(() => {});
    }, 1_000);
    const outcome = consume([message("settled"), message("unsettled")]).then(
      () => "resolved",
      (error: Error) => error.message,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await outcome).toMatch(/outlasted its limit of 1000 ms/);
    expect(told).toEqual({
      settled: "ack",
      unsettled: { delaySeconds: (JOB_LEASE_MS - 1_000) / 1_000 },
    });
  });
});

describe("a shutdown signal", () => {
  function processStandIn() {
    const events = new EventEmitter();
    const exits: number[] = [];
    return {
      exits,
      emit: (signal: string) => events.emit(signal),
      proc: {
        once: (signal: "SIGTERM" | "SIGINT", listener: () => void) => events.once(signal, listener),
        exit: (code: number) => void exits.push(code),
      },
    };
  }

  it("lets the services finish what is in flight, then exits", async () => {
    const stand = processStandIn();
    const work = gate();
    exitOnShutdownSignals(stand.proc, () => work.opened, 25_000);
    stand.emit("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(stand.exits).toEqual([]);
    work.open();
    await vi.waitFor(() => expect(stand.exits).toEqual([0]));
  });

  it("exits after the grace period when the work in flight does not finish", async () => {
    vi.useFakeTimers();
    const stand = processStandIn();
    exitOnShutdownSignals(stand.proc, () => new Promise<void>(() => {}), 25_000);
    stand.emit("SIGTERM");
    await vi.advanceTimersByTimeAsync(24_999);
    expect(stand.exits).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(stand.exits).toEqual([0]);
  });
});

describe("a polling loop", () => {
  it("backs off after each failed poll, so an outage does not flood the log", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    let polls = 0;
    const loop = pollEvery(10, "polling", async () => {
      polls += 1;
      throw new Error("the database is down");
    });
    // Polls at 0, 10, 30, and 70 ms: each wait twice the last.
    await vi.advanceTimersByTimeAsync(100);
    expect(polls).toBe(4);
    const stopping = loop.stop();
    await vi.advanceTimersByTimeAsync(0);
    await stopping;
  });
});

describe("the commands' services", () => {
  it("runs the tracker alone, and with every other service in all (decision 17)", () => {
    expect(SERVICES_OF.tracker).toEqual(["tracker"]);
    expect([...SERVICES_OF.all!].sort()).toEqual(["api", "delivery", "scheduler", "tracker"]);
  });
});
