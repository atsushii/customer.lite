// SPDX-License-Identifier: AGPL-3.0-only
import { Link } from "react-router";
import { EmptyState } from "../ui/states";

/** What a page that reads the project shows while the workspace has none: an admin creates it on API keys. */
export function NoProject() {
  return (
    <EmptyState title="No project yet">
      This workspace has no project yet. It holds the workspace&apos;s workflows and customers, and
      an admin creates it on <Link to="/settings/api-keys">API keys</Link>.
    </EmptyState>
  );
}
