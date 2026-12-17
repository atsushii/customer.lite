// SPDX-License-Identifier: AGPL-3.0-only
import { Link } from "react-router";
import { LoadMore, usePagedList } from "../project/paged-list";
import type { Page, ScheduleFailure } from "../project/project-client";
import { useProjectClient } from "../project/project-read";
import { formatDateTime } from "../ui/format";
import { AuthorText } from "../workflows";
import { workflowVersionPath } from "./workflows/paths";

export function ScheduleFailures({
  projectId,
  first,
}: {
  projectId: string;
  first: Page<ScheduleFailure>;
}) {
  const client = useProjectClient();
  const list = usePagedList(first, (cursor) => client.listScheduleFailures(projectId, cursor));
  return (
    <div className="attention-panel">
      <ul className="ruled-list review-list" aria-label="Scheduled sends needing attention">
        {list.items.map((item) => (
          <li key={item.id} className="review-row">
            <span className="review-workflow">
              <Link
                className="workflow-name"
                to={workflowVersionPath(item.workflowId, item.version)}
              >
                <AuthorText>{item.name}</AuthorText>
              </Link>
              <span className="muted">
                v{item.version} · {formatDateTime(item.fireAt)}
              </span>
            </span>
            <span>
              {item.status === "recipient_cap"
                ? "Recipient limit exceeded. No email was sent."
                : item.status === "missed_window"
                  ? "The scheduled time was missed. No email was sent."
                  : "Schedule processing failed. Check the workflow’s runs."}
            </span>
          </li>
        ))}
      </ul>
      <LoadMore list={list} noun={["scheduled send", "scheduled sends"]} />
    </div>
  );
}
