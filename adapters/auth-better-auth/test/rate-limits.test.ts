// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import { call, codeFrom, db, freshEmail, freshIp, harness } from "./harness";

afterEach(() => vi.useRealTimers());

const requestCode = (h: ReturnType<typeof harness>, email: string, ip: string) =>
  call(h, "/api/auth/email-otp/send-verification-otp", { body: { email, type: "sign-in" }, ip });

const signIn = (h: ReturnType<typeof harness>, email: string, ip: string) =>
  call(h, "/api/auth/sign-in/email-otp", { body: { email, otp: "000000" }, ip });

async function storedRows(): Promise<string> {
  return JSON.stringify((await db().prepare("SELECT * FROM auth_rate_limits").all()).results);
}

describe("per IP", () => {
  it("allows 3 code requests a minute and stores no IP address", async () => {
    const h = harness();
    const ip = "203.0.113.250";
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await requestCode(h, freshEmail(), ip)).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
    expect(await storedRows()).not.toContain("203.0.113");
  });

  it("lets exactly 3 of 8 concurrent requests from one IP through", async () => {
    const h = harness();
    const responses = await Promise.all(
      Array.from({ length: 8 }, () => requestCode(h, freshEmail(), "203.0.113.251")),
    );
    expect(responses.filter((r) => r.status === 200)).toHaveLength(3);
  });

  it("opens again in the next window", async () => {
    const h = harness();
    const ip = "203.0.113.252";
    for (let i = 0; i < 3; i++) await requestCode(h, freshEmail(), ip);
    expect((await requestCode(h, freshEmail(), ip)).status).toBe(429);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 61_000);
    expect((await requestCode(h, freshEmail(), ip)).status).toBe(200);
  });
});

describe("per email, across IPs", () => {
  it("allows 5 code requests per 15 minutes and stores no address", async () => {
    const h = harness();
    const email = freshEmail();
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await requestCode(h, email, freshIp())).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect(h.mails).toHaveLength(5);
    expect(await storedRows()).not.toContain(email);
  });

  it("allows 5 code sign-ins per 15 minutes", async () => {
    const h = harness();
    const email = freshEmail();
    await requestCode(h, email, freshIp());
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await signIn(h, email, freshIp())).status);
    expect(statuses.slice(0, 5).every((s) => s !== 429)).toBe(true);
    expect(statuses[5]).toBe(429);
  });

  it("caps code requests at 10 a day", async () => {
    const h = harness();
    const email = freshEmail();
    vi.useFakeTimers({ toFake: ["Date"] });
    const statuses = [];
    for (let i = 0; i < 11; i++) {
      // Each in its own 15-minute window, so only the daily cap can refuse.
      vi.setSystemTime(Date.now() + 16 * 60 * 1000);
      statuses.push((await requestCode(h, email, freshIp())).status);
    }
    expect(statuses).toEqual([...Array<number>(10).fill(200), 429]);
  });

  it("caps code sign-ins at 15 a day", async () => {
    const h = harness();
    const email = freshEmail();
    vi.useFakeTimers({ toFake: ["Date"] });
    const statuses = [];
    for (let i = 0; i < 16; i++) {
      vi.setSystemTime(Date.now() + 16 * 60 * 1000);
      statuses.push((await signIn(h, email, freshIp())).status);
    }
    expect(statuses.slice(0, 15).every((s) => s !== 429)).toBe(true);
    expect(statuses[15]).toBe(429);
  });

  it("does not stop the right code of another address", async () => {
    const h = harness();
    const busy = freshEmail();
    for (let i = 0; i < 6; i++) await requestCode(h, busy, freshIp());
    const other = freshEmail();
    expect((await requestCode(h, other, freshIp())).status).toBe(200);
    const otp = codeFrom(h.mails.at(-1)!);
    const r = await call(h, "/api/auth/sign-in/email-otp", { body: { email: other, otp } });
    expect(r.status).toBe(200);
  });
});

describe("a 429", () => {
  const retryAfter = (response: Response) => Number(response.headers.get("retry-after"));

  it("per IP says in Retry-After how many seconds are left of the minute", async () => {
    const h = harness();
    const ip = "203.0.113.253";
    for (let i = 0; i < 3; i++) await requestCode(h, freshEmail(), ip);
    const refused = await requestCode(h, freshEmail(), ip);
    expect(refused.status).toBe(429);
    expect(retryAfter(refused)).toBeGreaterThanOrEqual(1);
    expect(retryAfter(refused)).toBeLessThanOrEqual(60);
  });

  it("per email says in Retry-After how many seconds are left of the window", async () => {
    const h = harness();
    const email = freshEmail();
    for (let i = 0; i < 5; i++) await requestCode(h, email, freshIp());
    const refused = await requestCode(h, email, freshIp());
    expect(refused.status).toBe(429);
    expect(retryAfter(refused)).toBeGreaterThan(60);
    expect(retryAfter(refused)).toBeLessThanOrEqual(15 * 60);
  });
});
