// SPDX-License-Identifier: AGPL-3.0-only
import { unrestrictedApiAccess } from "@customer-lite/core";
import { getMigrations } from "better-auth/db/migration";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBetterAuth } from "../src/better-auth";
import {
  call,
  cookieHeader,
  DAY,
  db,
  freshEmail,
  freshIp,
  harness,
  requestCode,
  newHarnessState,
  SINGLE_ORIGIN,
  signInOptions,
  signInWithCode,
} from "./harness";
import { controlPlane } from "./control-plane";

// The auth schema, the daily cleanup, and how long a session lasts: one file, so
// the pool imports Better Auth once for all three. The cleanup runs
// before the session tests, whose renewed sessions outlive its fake clock.

afterEach(() => vi.useRealTimers());

// Better Auth's getMigrations finds every table and column it needs in the control plane's
// schema, on D1 and on Postgres (ADR 0079, decision 22). That the schema is exactly what it
// generates is checked per database: d1/auth-schema.test.ts and postgres/auth-schema.test.ts.

// With MCP OAuth on, so the migrations hold the authorization server's tables too (ADR 0051).
const options = () =>
  createBetterAuth({
    ...signInOptions(newHarnessState()),
    mcpOAuth: {
      control: controlPlane().controlStore(),
      network: fetch,
      apiAccess: unrestrictedApiAccess,
      ...SINGLE_ORIGIN,
    },
  }).options;

describe("the auth schema", () => {
  it("leaves Better Auth nothing to create or add once the migrations ran", async () => {
    const { toBeCreated, toBeAdded } = await getMigrations(options());
    expect({ toBeCreated, toBeAdded }).toEqual({ toBeCreated: [], toBeAdded: [] });
  });
});

const count = async (table: string) =>
  (await db().prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

describe("the daily cleanup", () => {
  it("deletes expired sessions, verifications, and rate-limit rows, and keeps live ones", async () => {
    const h = harness();
    await h.signIn.deleteExpiredRows();
    await signInWithCode(h, freshEmail());
    await requestCode(h, freshEmail());
    const live = { sessions: await count("sessions"), verifications: await count("verifications") };
    expect(live.sessions).toBeGreaterThan(0);
    expect(live.verifications).toBeGreaterThan(0);
    expect(await count("auth_rate_limits")).toBeGreaterThan(0);

    await h.signIn.deleteExpiredRows();
    expect(await count("sessions")).toBe(live.sessions);
    expect(await count("verifications")).toBe(live.verifications);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 8 * DAY);
    // A row of today, which must stay.
    await call(h, "/api/auth/get-session", { ip: freshIp() });
    await h.signIn.deleteExpiredRows();
    expect(await count("sessions")).toBe(0);
    expect(await count("verifications")).toBe(0);
    const { results } = await db().prepare("SELECT expires_at FROM auth_rate_limits").all<{
      expires_at: number;
    }>();
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r) => r.expires_at >= Date.now())).toBe(true);
  });
});

// Sessions last 7 days and roll, but only the auth routes extend them (ADR 0040):
// SessionVerifier, which every `api` action will use, never does, because an `api`
// response cannot carry the renewed cookie.

/** A model browser: one cookie, dropped once its own Max-Age has passed. */
class Browser {
  private value = "";
  private expiresAt = 0;

  store(response: Response): boolean {
    const set = response.headers.getSetCookie().find((c) => c.startsWith("__Host-cl_session="));
    if (set === undefined) return false;
    const maxAge = /;\s*max-age=(\d+)/i.exec(set);
    this.value = set.split(";")[0]!;
    this.expiresAt = maxAge ? Date.now() + Number(maxAge[1]) * 1000 : Infinity;
    return true;
  }

  get cookie(): string {
    return Date.now() >= this.expiresAt ? "" : this.value;
  }
}

describe("a session", () => {
  it("stays signed in on day 8 when the dashboard reads the session daily and calls api actions", async () => {
    const h = harness();
    const browser = new Browser();
    expect(browser.store(await signInWithCode(h, freshEmail()))).toBe(true);
    vi.useFakeTimers({ toFake: ["Date"] });
    let renewals = 0;
    for (let day = 1; day <= 8; day++) {
      vi.setSystemTime(Date.now() + DAY);
      // The dashboard's session read on load: the only request that extends the session.
      const read = await call(h, "/api/auth/get-session", { cookie: browser.cookie });
      expect(read.status).toBe(200);
      expect(await read.json(), `day ${day}`).not.toBeNull();
      const renewed = read.headers.getSetCookie().find((c) => c.startsWith("__Host-cl_session="));
      if (renewed !== undefined) {
        expect(renewed).toMatch(/;\s*Max-Age=604800(;|$)/i);
        browser.store(read);
        renewals++;
      }
      // An `api` action authenticates through SessionVerifier, which never extends.
      expect(await h.signIn.sessionVerifier.verify(browser.cookie), `day ${day}`).not.toBeNull();
    }
    expect(renewals).toBeGreaterThan(0);
  });

  it("lapses 7 days after sign-in when only api actions use it", async () => {
    const h = harness();
    vi.useFakeTimers({ toFake: ["Date"] });
    const signedInAt = Date.now();
    const cookie = cookieHeader(await signInWithCode(h, freshEmail()));
    const verifiedAt = (time: number) => {
      vi.setSystemTime(time);
      return h.signIn.sessionVerifier.verify(cookie);
    };
    for (let day = 1; day <= 6; day++) {
      expect(await verifiedAt(signedInAt + day * DAY), `day ${day}`).not.toBeNull();
    }
    expect(await verifiedAt(signedInAt + 7 * DAY - 1000)).not.toBeNull();
    expect(await verifiedAt(signedInAt + 7 * DAY + 1000)).toBeNull();
  });
});
