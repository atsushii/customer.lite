// SPDX-License-Identifier: AGPL-3.0-only
import type { ChangeStamp } from "../ports";
import { ActionError, type ApiActionDeps } from "./define";

/** The ID and time of the workspace change an admin write records if it changes a row (ADR 0057). */
export const changeStamp = (deps: ApiActionDeps, createdAt: number): ChangeStamp => ({
  id: deps.ids.next("chg"),
  createdAt,
});

/** The caller stopped being an admin after the request was admitted; the write checks again. */
export const noLongerAdmin = () => new ActionError("forbidden", "this action needs the admin role");
