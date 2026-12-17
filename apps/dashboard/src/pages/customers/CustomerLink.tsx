// SPDX-License-Identifier: AGPL-3.0-only
import { Link } from "react-router";
import { AuthorId } from "../../workflows";

/** A customer's external ID, in mono as an ID on its own, linked to their page. */
export function CustomerLink({ id }: { id: string }) {
  return (
    <Link to={`/customers/${encodeURIComponent(id)}`}>
      <AuthorId>{id}</AuthorId>
    </Link>
  );
}
