// SPDX-License-Identifier: AGPL-3.0-only
import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Imported across apps on purpose: the dashboard may not import the Worker, so it keeps a copy.
import * as DASHBOARD_TERMS_META from "../../dashboard/src/terms/sign-up-terms-meta";
import { TERMS_META_NAMES } from "@customer-lite/composition";
import { ConfigurationError } from "../src/index";
import { codeSignIn, applySessionEnv, asUser, newEmail, signInUser } from "./session";
import { callAction, seedIsolationFixture } from "./fixture";
import { termsRequirement } from "./worker";

// The Terms of Service at sign-up on the Worker (ADR 0071): with Terms configured, the dashboard's
// pages name them for the sign-in page's box, a sign-in creates a user only with the version the
// box was ticked for, and the acceptance is recorded with the time and the sign-in method. No
// session, grant, or action is refused for the Terms: there is no screen after sign-in. Without
// Terms configured, the default, nothing is asked or recorded.

const ORIGIN = "https://api.test";

const TERMS = {
  version: "2026-12-01",
  termsUrl: "https://site.example.test/terms",
  privacyUrl: "https://site.example.test/privacy",
};

const page = async () =>
  (
    await SELF.fetch(`${ORIGIN}/sign-in`, {
      headers: { accept: "text/html", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
    })
  ).text();

const acceptancesOf = async (userId: string) =>
  (
    await env.CONTROL_DB.prepare(
      "SELECT version, accepted_at, sign_in_method FROM terms_acceptances WHERE user_id = ?",
    )
      .bind(userId)
      .all<{ version: string; accepted_at: number; sign_in_method: string | null }>()
  ).results;

beforeEach(() => applySessionEnv());
afterEach(() => vi.restoreAllMocks());

describe("the Terms in the dashboard's page", () => {
  it("are the dashboard's own names", () => {
    expect({
      version: DASHBOARD_TERMS_META.TERMS_VERSION_META_NAME,
      termsUrl: DASHBOARD_TERMS_META.TERMS_URL_META_NAME,
      privacyUrl: DASHBOARD_TERMS_META.PRIVACY_URL_META_NAME,
    }).toEqual(TERMS_META_NAMES);
  });

  it("are named, the version and both pages, where the installation asks for them", async () => {
    termsRequirement.current = TERMS;
    const html = await page();
    expect(html).toContain(`<meta name="${TERMS_META_NAMES.version}" content="${TERMS.version}">`);
    expect(html).toContain(
      `<meta name="${TERMS_META_NAMES.termsUrl}" content="${TERMS.termsUrl}">`,
    );
    expect(html).toContain(
      `<meta name="${TERMS_META_NAMES.privacyUrl}" content="${TERMS.privacyUrl}">`,
    );
  });

  it("are not named where it asks for none, or while a setting is refused", async () => {
    expect(await page()).not.toContain(TERMS_META_NAMES.version);
    termsRequirement.current = new ConfigurationError("TERMS_VERSION", "is not set");
    expect(await page()).not.toContain(TERMS_META_NAMES.version);
  });
});

describe("with Terms configured", () => {
  beforeEach(() => {
    termsRequirement.current = TERMS;
  });

  it("signs up a user whose sign-in carries the version, and records the acceptance", async () => {
    const ann = await signInUser("ann", undefined, { acceptedTermsVersion: TERMS.version });
    expect(await acceptancesOf(ann.userId)).toEqual([
      { version: TERMS.version, accepted_at: expect.any(Number), sign_in_method: "email_code" },
    ]);
    // No screen after sign-in: the user's session calls any action at once.
    expect((await asUser(ann, "GET", "/api/workspaces")).status).toBe(200);
  });

  it("signs up no user whose sign-in carries no version", async () => {
    const email = newEmail("bob");
    const { response } = await codeSignIn(email);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "TERMS_NOT_ACCEPTED" });
    const user = await env.CONTROL_DB.prepare("SELECT id FROM users WHERE email = ?")
      .bind(email)
      .first();
    expect(user).toBeNull();
  });

  it("refuses nothing to a user from before the Terms, who has no acceptance", async () => {
    termsRequirement.current = null;
    const cy = await signInUser("cy");
    termsRequirement.current = TERMS;
    const again = await signInUser("cy", cy.email);
    expect((await asUser(again, "GET", "/api/workspaces")).status).toBe(200);
    expect(await acceptancesOf(cy.userId)).toEqual([]);
  });

  it("refuses sign-in and sessions while a setting is refused, as a wrong sign-in setting does, but no key", async () => {
    const { p1 } = await seedIsolationFixture();
    const dan = await signInUser("dan", undefined, { acceptedTermsVersion: TERMS.version });
    termsRequirement.current = new ConfigurationError("TERMS_VERSION", "is not set");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const sent = await SELF.fetch(`${ORIGIN}/api/auth/email-otp/send-verification-otp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "cf-connecting-ip": "203.0.113.9",
      },
      body: JSON.stringify({ email: newEmail("eve"), type: "sign-in" }),
    });
    expect(sent.status).toBe(500);
    expect((await asUser(dan, "GET", "/api/workspaces")).status).toBe(401);
    expect(await callAction("rest", p1, "customers.list")).toMatchObject({ ok: true });
    const logged = log.mock.calls.map((call) => String(call[0])).join("\n");
    expect(logged).toContain("TERMS_VERSION");
  });
});

describe("without Terms configured", () => {
  it("signs up a user whose sign-in carries none, and records nothing", async () => {
    const fay = await signInUser("fay");
    expect(await acceptancesOf(fay.userId)).toEqual([]);
    expect((await asUser(fay, "GET", "/api/workspaces")).status).toBe(200);
    // The Terms' actions are gone with the screen they served.
    expect((await asUser(fay, "GET", "/api/terms")).status).toBe(404);
  });
});
