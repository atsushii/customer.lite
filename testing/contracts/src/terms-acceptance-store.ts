// SPDX-License-Identifier: AGPL-3.0-only
import type { TermsAcceptance, TermsAcceptanceStore } from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// The TermsAcceptanceStore contract (ADR 0071): one row per user and version of the Terms they
// accepted, with the time and the sign-in's method. A second acceptance of the same version keeps
// and answers the first; another version is a row of its own.

export interface TermsAcceptanceStoreHarness {
  acceptances: TermsAcceptanceStore;
  /** Inserts a new user into the control plane and returns its ID. */
  seedUser(): Promise<string>;
}

export function describeTermsAcceptanceStore(
  name: string,
  harness: () => TermsAcceptanceStoreHarness,
): void {
  describe(`TermsAcceptanceStore contract: ${name}`, () => {
    const acceptance = (
      userId: string,
      change: Partial<TermsAcceptance> = {},
    ): TermsAcceptance => ({
      userId,
      version: "2026-12-01",
      acceptedAt: 1_000,
      signInMethod: "email_code",
      ...change,
    });

    it("records an acceptance with its time and method, and answers it", async () => {
      const h = harness();
      const recorded = acceptance(await h.seedUser(), { signInMethod: "google" });
      expect(await h.acceptances.record(recorded)).toEqual(recorded);
    });

    it("keeps an unknown method as none", async () => {
      const h = harness();
      const recorded = acceptance(await h.seedUser(), { signInMethod: null });
      expect(await h.acceptances.record(recorded)).toEqual(recorded);
    });

    it("keeps and answers the first acceptance of a version accepted again", async () => {
      const h = harness();
      const userId = await h.seedUser();
      const first = acceptance(userId, { acceptedAt: 1_000, signInMethod: "email_code" });
      await h.acceptances.record(first);
      const again = await h.acceptances.record(
        acceptance(userId, { acceptedAt: 2_000, signInMethod: "google" }),
      );
      expect(again).toEqual(first);
    });

    it("records another version of the same user as an acceptance of its own", async () => {
      const h = harness();
      const userId = await h.seedUser();
      await h.acceptances.record(acceptance(userId, { version: "2026-01-01", acceptedAt: 1_000 }));
      const later = acceptance(userId, { version: "2026-12-01", acceptedAt: 2_000 });
      expect(await h.acceptances.record(later)).toEqual(later);
    });

    it("keeps each user's acceptances apart", async () => {
      const h = harness();
      const [ann, bob] = [await h.seedUser(), await h.seedUser()];
      await h.acceptances.record(acceptance(ann, { acceptedAt: 1_000 }));
      const bobs = acceptance(bob, { acceptedAt: 2_000, signInMethod: "google" });
      expect(await h.acceptances.record(bobs)).toEqual(bobs);
    });
  });
}
