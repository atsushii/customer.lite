// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { canTransition, MESSAGE_STATES } from "../src/messages/states";
import { nextReservationState, settlementOfTransition } from "../src/messages/reservations";
import type { ReservationSettlement, ReservationState } from "../src/ports";

// The rules of a send attempt's reservation (ADR 0013, ADR 0063), as tables.

describe("settlementOfTransition", () => {
  it("releases the reservation of exactly the moves that end an attempt unsent", () => {
    const releasing: string[] = [];
    for (const from of MESSAGE_STATES) {
      for (const to of MESSAGE_STATES) {
        if (from === to || !canTransition(from, to)) continue;
        const settlement = settlementOfTransition(from, to);
        if (settlement !== null) releasing.push(`${from}->${to}:${settlement}`);
      }
    }
    expect(releasing.sort()).toEqual([
      "sending->failed:release",
      "sending->queued:release",
      "unknown->failed:release",
    ]);
  });
});

describe("nextReservationState", () => {
  const states: ReservationState[] = ["held", "consumed", "released", "returned"];
  const settlements: ReservationSettlement[] = ["release", "consume", "return"];

  it("settles a held reservation once, and gives back a consumed one only by a return", () => {
    const table = Object.fromEntries(
      states.flatMap((state) =>
        settlements.map((settlement) => [
          `${state}+${settlement}`,
          nextReservationState(state, settlement),
        ]),
      ),
    );
    expect(table).toEqual({
      "held+release": { state: "released", reserved: -1, consumed: 0 },
      "held+consume": { state: "consumed", reserved: 0, consumed: 1 },
      "held+return": { state: "released", reserved: -1, consumed: 0 },
      "consumed+release": null,
      "consumed+consume": null,
      "consumed+return": { state: "returned", reserved: -1, consumed: -1 },
      "released+release": null,
      "released+consume": null,
      "released+return": null,
      "returned+release": null,
      "returned+consume": null,
      "returned+return": null,
    });
  });
});
