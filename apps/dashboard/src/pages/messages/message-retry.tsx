// SPDX-License-Identifier: AGPL-3.0-only
import type { Message } from "../../project/project-client";
import { formatDateTime } from "../../ui/format";

/**
 * Under the verdict of a message waiting on a retry: that it is tried again by itself, from when,
 * and until about when, as the server computed them. Nothing for any other message.
 */
export function MessageRetryNote({ message }: { message: Message }) {
  const { nextAttemptAt, retryUntil } = message;
  // `== null`: a server from before these fields answers neither, and formatting undefined would show now.
  if (nextAttemptAt == null || retryUntil == null) return null;
  return (
    <p className="muted">
      {`Tried again automatically. Next attempt: ${formatDateTime(nextAttemptAt)} or later. Retried until about ${formatDateTime(retryUntil)}.`}
    </p>
  );
}
