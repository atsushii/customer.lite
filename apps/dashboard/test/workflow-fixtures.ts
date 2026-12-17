// SPDX-License-Identifier: AGPL-3.0-only
import type { FakeWorkflow } from "../src/project/fake-project-client";
import type { Workflow } from "../src/project/project-client";
import { stubWorkspaces } from "./render";

export const PROJECT = { id: "prj_1", createdAt: 0 };
export const DAY = 86_400_000;
export const T0 = Date.UTC(2026, 10, 1);

/** A definition triggered by `event` that waits a day and sends `subject`. */
export function definition(event: string, subject: string): Workflow["definition"] {
  return {
    trigger: { type: "event", event },
    steps: [
      { id: "wait", type: "delay", seconds: 86_400 },
      { id: "send", type: "send_email", from: "hello@example.test", subject, body: "Hi." },
    ],
  };
}

/** A pending approval of the latest version, requested on day 3 and expiring on day 4. */
export const PENDING = { requestedAt: T0 + 3 * DAY, expiresAt: T0 + 4 * DAY };

/** `welcome`: live on v2 of 3, so its latest version is not live. */
export const WELCOME: FakeWorkflow = {
  id: "wf_welcome",
  name: "Welcome series",
  status: "active",
  liveVersion: 2,
  versions: [
    { createdAt: T0, definition: definition("signup.completed", "Welcome v1") },
    { createdAt: T0 + DAY, definition: definition("signup.completed", "Welcome v2") },
    { createdAt: T0 + 2 * DAY, definition: definition("signup.completed", "Welcome v3") },
  ],
};

/** A draft never activated. */
export const TRIAL: FakeWorkflow = {
  id: "wf_trial",
  name: "Trial ending",
  status: "draft",
  liveVersion: null,
  versions: [{ createdAt: T0 + 5 * DAY, definition: definition("trial.ending", "Trial ends") }],
};

/** Workspace actions where TEST_WORKSPACE has PROJECT. */
export function withProject() {
  return stubWorkspaces({ listProjects: () => Promise.resolve([PROJECT]) });
}
