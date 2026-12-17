// SPDX-License-Identifier: AGPL-3.0-only
import type { CallerPrincipalRef } from "../records";
import type { ActingCaller } from "./define";

/** Who an admitted caller is, as a change records them (ADR 0057): by ID, never by key or address. */
export function principalOf(caller: ActingCaller): CallerPrincipalRef {
  switch (caller.credential) {
    case "api_key":
      return { kind: "project_key", id: caller.keyId };
    case "session":
      return { kind: "user", id: caller.userId };
    case "oauth_grant":
      return { kind: "grant", id: caller.grantId, userId: caller.userId };
  }
}
