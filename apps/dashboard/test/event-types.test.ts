// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { eventTypesInWords, MESSAGE_EVENT_TYPES } from "../src/webhooks/event-types";

describe("event types in words", () => {
  it("says all event types when every type is chosen", () => {
    expect(eventTypesInWords([...MESSAGE_EVENT_TYPES])).toBe("All event types");
  });

  it("names the chosen types, in the groups' order, when few are chosen", () => {
    expect(eventTypesInWords(["message.clicked", "message.bounced"])).toBe("Bounced, Clicked");
  });

  it("names the types left out when all but a few are chosen", () => {
    const allBut = (...out: string[]) => MESSAGE_EVENT_TYPES.filter((type) => !out.includes(type));
    expect(eventTypesInWords(allBut("message.soft_bounced"))).toBe("All except Soft bounced");
    expect(eventTypesInWords(allBut("message.opened", "message.clicked"))).toBe(
      "All except Opened, Clicked",
    );
  });
});
