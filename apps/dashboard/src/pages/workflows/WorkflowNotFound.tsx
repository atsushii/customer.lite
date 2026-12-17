// SPDX-License-Identifier: AGPL-3.0-only
import { Link } from "react-router";
import { NoProject } from "../../project/NoProject";
import { PageHeader } from "../../ui/layout";
import { EmptyState } from "../../ui/states";
import { AuthorText } from "../../workflows";

export function WorkflowNotFound({
  workflowId,
  noProject,
}: {
  workflowId: string;
  noProject: boolean;
}) {
  return (
    <>
      <PageHeader title="Workflow not found" />
      {noProject ? (
        <NoProject />
      ) : (
        <EmptyState title="No such workflow" action={<Link to="/workflows">All workflows</Link>}>
          This workspace&apos;s project has no workflow <AuthorText mono>{workflowId}</AuthorText>.
        </EmptyState>
      )}
    </>
  );
}
