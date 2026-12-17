// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  claimLimitReached,
  DEFAULT_SENDING_DOMAIN_LIMITS,
  sendingDomainAddRefusal,
  type SendingDomainLimits,
} from "../src/sending-domains/limits";

// The limits on a workspace's sending domains (ADR 0039): 10 claim-holding
// domains, 3 of them not yet verified, and 10 adds a day, unless configured.

const limits: SendingDomainLimits = DEFAULT_SENDING_DOMAIN_LIMITS;
const none = { claimHolding: 0, unverified: 0, addsToday: 0 };

describe("sending domain limits", () => {
  it("default to ADR 0039's values", () => {
    expect(DEFAULT_SENDING_DOMAIN_LIMITS).toEqual({
      maxClaimHolding: 10,
      maxUnverified: 3,
      maxAddsPerDay: 10,
    });
  });

  it("let a workspace add up to the last claim and the last unverified claim", () => {
    expect(sendingDomainAddRefusal(none, limits)).toBeNull();
    expect(
      sendingDomainAddRefusal({ claimHolding: 9, unverified: 2, addsToday: 9 }, limits),
    ).toBeNull();
  });

  it("refuse an add once the workspace holds as many claims as allowed", () => {
    expect(sendingDomainAddRefusal({ ...none, claimHolding: 10 }, limits)).toBe(
      "domain_limit_reached",
    );
  });

  it("refuse an add once as many claims as allowed are not yet verified", () => {
    expect(sendingDomainAddRefusal({ claimHolding: 3, unverified: 3, addsToday: 0 }, limits)).toBe(
      "domain_limit_reached",
    );
  });

  it("rate-limit the add after the day's adds, and answer the domain limit first", () => {
    expect(sendingDomainAddRefusal({ ...none, addsToday: 10 }, limits)).toBe("rate_limited");
    expect(
      sendingDomainAddRefusal({ claimHolding: 10, unverified: 0, addsToday: 10 }, limits),
    ).toBe("domain_limit_reached");
  });

  it("take their values from configuration", () => {
    const configured = { maxClaimHolding: 2, maxUnverified: 1, maxAddsPerDay: 1 };
    expect(sendingDomainAddRefusal({ ...none, claimHolding: 2 }, configured)).toBe(
      "domain_limit_reached",
    );
    expect(
      sendingDomainAddRefusal({ claimHolding: 1, unverified: 1, addsToday: 0 }, configured),
    ).toBe("domain_limit_reached");
    expect(sendingDomainAddRefusal({ ...none, addsToday: 1 }, configured)).toBe("rate_limited");
  });

  it("let a proven domain take a claim only while the claim limits allow one more", () => {
    expect(claimLimitReached({ claimHolding: 9, unverified: 2 }, limits)).toBe(false);
    expect(claimLimitReached({ claimHolding: 10, unverified: 0 }, limits)).toBe(true);
    expect(claimLimitReached({ claimHolding: 5, unverified: 3 }, limits)).toBe(true);
  });
});
