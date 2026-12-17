// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import { PROJECT_HEADER } from "../auth";
import { confirmationRefused, defineApiAction } from "./define";
import { principalOf } from "./principal";
import { sendingViewSchema, toSendingView } from "./views";

// The `sending.*` actions (ADR 0044): the user's pause of all sending of the project the
// PROJECT_HEADER header selects, its resume, and its state. Pausing is the safe direction, so any
// member who may edit may pause; resuming releases held mail, so it needs `admin` and is confirmed
// (ADR 0050).

export const sendingGet = defineApiAction({
  kind: "api",
  name: "sending.get",
  description:
    `Get the sending of the project the ${PROJECT_HEADER} header selects: whether all its sending ` +
    "is paused (sending.pause), since when and by whom, and whether its workspace requires a " +
    "person to approve a version that sends email before it goes live. A single workflow's pause " +
    "is on the workflow (workflows.get). More fields will be added, such as why the operator or " +
    "the provider holds the project's mail.",
  method: "GET",
  path: "/api/project/sending",
  principal: "any",
  target: "project",
  role: "member",
  scope: "read",
  annotations: { readOnly: true, idempotent: true, destructive: false },
  errors: ["unauthorized", "forbidden", "not_found"],
  input: z.object({}),
  output: sendingViewSchema,
  handler: async ({ scope, deps }) =>
    toSendingView(
      scope.projectId,
      await deps.executor.execute(scope, "getSending", {}),
      await deps.controlStore.sendApprovalRequired(scope.workspaceId),
    ),
});

export const sendingPause = defineApiAction({
  kind: "api",
  name: "sending.pause",
  description:
    `Pause all sending of the project the ${PROJECT_HEADER} header selects at once, every ` +
    "workflow's, without losing anything: triggers still start runs and runs still advance through " +
    "delays and conditions, but each message they reach waits as waiting:paused instead of being " +
    "sent. Only sending.resume ends this pause, and a workflow paused with workflows.pause stays " +
    "paused after it. A message still waiting 72 hours after it first waited is skipped as " +
    "skipped:paused, and resuming and pausing again does not restart that time. Mail already handed " +
    "to the provider is not called back. Pausing a paused project changes nothing. Any member may " +
    "pause, so stop the mail first when something looks wrong, and resume once it is fixed. A " +
    "call that fails may still have paused: call sending.get, or call it again.",
  method: "POST",
  path: "/api/project/sending/pause",
  principal: "any",
  target: "project",
  role: "member",
  scope: "write",
  annotations: { readOnly: false, idempotent: true, destructive: false },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.strictObject({}),
  output: sendingViewSchema,
  handler: async ({ scope, deps, caller }) =>
    toSendingView(
      scope.projectId,
      await deps.executor.execute(scope, "pauseSending", { by: principalOf(caller) }),
      await deps.controlStore.sendApprovalRequired(scope.workspaceId),
    ),
});

export const sendingResume = defineApiAction({
  kind: "api",
  name: "sending.resume",
  description:
    `Resume all sending of the project the ${PROJECT_HEADER} header selects. When the pause holds ` +
    "messages (waiting:paused) that it would release, the call first returns a preview with their " +
    "count in `held` and a confirmation token, and acts only when called again with it: show the " +
    "count to the user and wait for their answer. If more mail was held meanwhile, the call answers " +
    "confirmation_invalid with a fresh preview and token. The confirmed call releases them to be " +
    "sent in batches, workflow by workflow and each one's oldest first; each is checked again before it is sent, so one whose customer " +
    "unsubscribed, whose address is suppressed, or whose sender is no longer verified is skipped, " +
    "and one already waiting 72 hours is skipped as skipped:paused. A pause before every batch is " +
    "released stops the rest. The messages of a workflow paused with workflows.pause are neither " +
    "counted nor released: they wait for that workflow's resume. With nothing to release it resumes " +
    "at once. Resuming needs no send approval, since no live version changes. Resuming a project " +
    "that is not paused changes nothing.",
  method: "POST",
  path: "/api/project/sending/resume",
  principal: "any",
  target: "project",
  role: "admin",
  scope: "admin",
  // Destructive (ADR 0044): it releases held mail, so clients that honour it ask the user first.
  annotations: { readOnly: false, idempotent: true, destructive: true },
  errors: ["validation_error", "unauthorized", "forbidden", "not_found"],
  input: z.strictObject({}),
  startsSends: {
    preview: ({ scope, deps }) => deps.executor.execute(scope, "previewSendingResume", {}),
    // No reference, so nothing is replayed: a retry of a confirmed resume finds the project not
    // paused and answers it as it is, and one paused again since refuses the used token.
    resultReference: () => null,
    replay: () => {
      throw new Error("sending.resume records no result reference to replay");
    },
  },
  output: sendingViewSchema,
  handler: async ({ scope, deps, caller, confirmation }) => {
    const result = await deps.executor.execute(scope, "resumeSending", {
      confirmation,
      by: principalOf(caller),
    });
    if (result.status === "confirmation_invalid") throw confirmationRefused();
    return toSendingView(
      scope.projectId,
      result.sending,
      await deps.controlStore.sendApprovalRequired(scope.workspaceId),
    );
  },
});

export const sendingActions = [sendingGet, sendingPause, sendingResume];
