// SPDX-License-Identifier: AGPL-3.0-only
import { Link } from "react-router";
import { PageHeader } from "../ui/layout";
import { EmptyState } from "../ui/states";

export function NotFound() {
  return (
    <>
      <PageHeader title="Page not found" />
      <EmptyState title="There is no page at this address." action={<Link to="/">Overview</Link>} />
    </>
  );
}
