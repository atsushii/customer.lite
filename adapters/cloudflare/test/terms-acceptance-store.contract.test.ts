// SPDX-License-Identifier: AGPL-3.0-only
import { describeTermsAcceptanceStore } from "@customer-lite/testing-contracts";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createD1TermsAcceptanceStore } from "../src/index";

async function seedUser(): Promise<string> {
  const id = `usr_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await env.CONTROL_DB.prepare(
    `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
     VALUES (?, '', ?, 1, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`,
  )
    .bind(id, `${id}@example.test`)
    .run();
  return id;
}

describeTermsAcceptanceStore("D1", () => ({
  acceptances: createD1TermsAcceptanceStore(env.CONTROL_DB),
  seedUser,
}));

describe("the D1 terms acceptances", () => {
  it("go with their user", async () => {
    const acceptances = createD1TermsAcceptanceStore(env.CONTROL_DB);
    const userId = await seedUser();
    await acceptances.record({
      userId,
      version: "2026-12-01",
      acceptedAt: 1,
      signInMethod: "google",
    });
    await env.CONTROL_DB.prepare("DELETE FROM users WHERE id = ?").bind(userId).run();
    const left = await env.CONTROL_DB.prepare(
      "SELECT COUNT(*) AS n FROM terms_acceptances WHERE user_id = ?",
    )
      .bind(userId)
      .first<{ n: number }>();
    expect(left?.n).toBe(0);
  });
});
