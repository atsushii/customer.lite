// SPDX-License-Identifier: AGPL-3.0-only
import { Link, type To } from "react-router";
import type { SendApproval } from "../../project/project-client";
import { formatDateTime } from "../../ui/format";
import { pendingApprovalPath } from "./paths";

/**
 * A workflow's pending approval where workflows are listed: the amber tag, which links to the
 * approval on the workflow's page, and when the approval expires. The dashboard shows an
 * approval and never approves (ADR 0033, 0041).
 */
export function PendingApprovalTag({
  workflowId,
  approval,
}: {
  workflowId: string;
  approval: SendApproval;
}) {
  return (
    <>
      <PendingApprovalLink workflowId={workflowId} approval={approval} />
      <span className="muted numeric">until {formatDateTime(approval.expiresAt)}</span>
    </>
  );
}

/**
 * The amber tag alone. On the workflow's own page, `to` keeps the page's period and `replace`
 * adds no entry when the page is already on the approval's tab.
 */
export function PendingApprovalLink({
  workflowId,
  approval,
  to = pendingApprovalPath(workflowId),
  replace = false,
}: {
  workflowId: string;
  approval: SendApproval;
  to?: To;
  replace?: boolean;
}) {
  return (
    <Link className="waiting" to={to} replace={replace}>
      v{approval.version} awaiting approval
    </Link>
  );
}
