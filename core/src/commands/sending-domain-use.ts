// SPDX-License-Identifier: AGPL-3.0-only
import type { ProjectCommand } from "../ports";
import { senderDomain } from "../sending-domains/normalize";

// What in a project still sends from a sending domain, which `sendingDomains.remove` refuses to
// cut off (ADR 0039's amendment of 2026-11-29 on the actions): an active workflow, not paused, whose live version
// has a send step from the domain, while the project's sending is not paused; and messages from it
// still to be sent. A user's pause shows the domain may stop: what it holds is skipped as
// `skipped:sender_not_verified` if it is released after the domain is gone.

/** The project's uses of the domain: the workflows that send from it, and its unsent messages. */
export interface SendingDomainUse {
  /** IDs of the active, unpaused workflows whose live version sends from the domain, by ID. */
  workflowIds: string[];
  /** Messages from the domain still to be sent: queued, sending, or waiting but not paused. */
  unsentMessages: number;
}

/** What of the project's store still sends from `domain`, in the normal form of `normalizeSendingDomain`. */
export const sendingDomainUse: ProjectCommand<{ domain: string }, SendingDomainUse> = async (
  tx,
  { domain },
) => {
  const workflowIds: string[] = [];
  if ((await tx.sendingPause.get()) === null) {
    for (const workflow of await tx.workflows.listActive()) {
      if (workflow.paused !== null || workflow.liveVersion === null) continue;
      const live = await tx.workflows.getVersion(workflow.id, workflow.liveVersion);
      const sends = live?.definition.steps.some(
        (step) => step.type === "send_email" && senderDomain(step.from) === domain,
      );
      if (sends === true) workflowIds.push(workflow.id);
    }
  }
  return { workflowIds, unsentMessages: await tx.messages.countUnsentFrom(domain) };
};
