// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useState } from "react";
import type { Workflow } from "../../project/project-client";
import { useProjectClient } from "../../project/project-read";
import { Button } from "../../ui/Button";
import { formatDateTime } from "../../ui/format";
import { useFocusAfterRender } from "../../ui/use-focus-after-render";
import { busyChangeRefusal, workspacesErrorCode } from "../../workspaces/workspaces-client";

export function ScheduleStatus({
  workflow,
  schedule,
  projectId,
  onRefresh,
}: {
  workflow: Workflow;
  schedule: NonNullable<Workflow["schedule"]>;
  projectId: string;
  onRefresh: () => void;
}) {
  const client = useProjectClient();
  const warningId = useId();
  const [state, setState] = useState<"idle" | "confirm" | "pending" | "cancelled">("idle");
  const [error, setError] = useState<string | null>(null);
  const { control, focusAfterRender } = useFocusAfterRender();
  const status = state === "cancelled" ? "cancelled" : schedule.status;
  const canCancel =
    workflow.status === "active" &&
    ["scheduled", "selecting", "sending", "completed"].includes(status);

  function keep() {
    focusAfterRender("trigger");
    setState("idle");
  }

  async function cancel() {
    setState("pending");
    try {
      await client.cancelSchedule(projectId, { id: workflow.id, version: schedule.version });
      focusAfterRender("status");
      setState("cancelled");
    } catch (cause) {
      focusAfterRender("error");
      setError(
        workspacesErrorCode(cause) === "conflict"
          ? "The schedule changed. Review its current status before trying again."
          : (busyChangeRefusal(cause) ??
              "Could not confirm cancellation. Check the schedule status before trying again."),
      );
      setState("idle");
    }
    onRefresh();
  }

  return (
    <div className="stack-tight">
      <p role="status" ref={control("status")} tabIndex={-1} className="version-note">
        {`Scheduled send · v${schedule.version} · ${formatDateTime(schedule.fireAt)}. `}
        {
          {
            scheduled: "Waiting for the scheduled time.",
            selecting: "Selecting eligible customers.",
            sending: "Starting the selected customers’ runs.",
            completed: `Selection complete. ${schedule.selected} eligible customers.`,
            cancelled: "Cancelled.",
            superseded: "Replaced by a newer schedule.",
            missed_window: "The scheduled time was missed. No email was sent.",
            recipient_cap: "The audience exceeded the recipient limit. No email was sent.",
            failed: "Schedule processing failed. Check runs before scheduling another send.",
          }[status]
        }
      </p>
      {error && (
        <p role="alert" tabIndex={-1} ref={control("error")}>
          {error}
        </p>
      )}
      {canCancel &&
        (state === "confirm" || state === "pending" ? (
          <div
            className="stack-tight"
            role="group"
            aria-describedby={warningId}
            aria-label={`Cancel remaining sends for version ${schedule.version}`}
            onKeyDown={(event) => {
              if (event.key === "Escape" && state === "confirm") {
                event.preventDefault();
                keep();
              }
            }}
          >
            <p id={warningId}>
              This will stop the workflow and cancel remaining sends for v{schedule.version}. Email
              already handed to the email provider is unaffected.
            </p>
            <div className="activation-actions">
              <Button ref={control("keep")} disabled={state === "pending"} onClick={keep}>
                Keep schedule
              </Button>
              <Button variant="danger" disabled={state === "pending"} onClick={() => void cancel()}>
                {state === "pending" ? "Cancelling…" : "Confirm cancellation"}
              </Button>
            </div>
          </div>
        ) : (
          <div className="activation-actions">
            <Button
              ref={control("trigger")}
              onClick={() => {
                setError(null);
                focusAfterRender("keep");
                setState("confirm");
              }}
            >
              Cancel remaining sends
            </Button>
          </div>
        ))}
    </div>
  );
}
