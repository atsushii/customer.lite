// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiWithoutDatabase } from "./without-database";

afterEach(() => vi.restoreAllMocks());

// Sign-in on Node reads the control plane on Postgres (ADR 0079, decision 22); the acceptance suite
// signs in through it. When the database cannot be reached, a sign-in route answers a server error
// that names nothing of it.
describe("sign-in on Node without its database", () => {
  it("answers a session read with a server error that carries no detail", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const env = Object.freeze({
      APP_ORIGIN: "https://app.example.test",
      BETTER_AUTH_SECRET: "test-better-auth-secret-0123456789abcdef",
    });
    const response = await apiWithoutDatabase(() => env)(
      new Request("https://app.example.test/api/auth/get-session", {
        headers: { cookie: "__Secure-better-auth.session_token=abc.def" },
      }),
      "203.0.113.7",
    );
    const body = await response.text();
    expect({ status: response.status, body }).toMatchInlineSnapshot(`
      {
        "body": "{"error":{"code":"internal_error","message":"internal error"}}",
        "status": 500,
      }
    `);
    expect(logged.mock.calls.flat().join(" ")).not.toContain("abc.def");
  });
});
