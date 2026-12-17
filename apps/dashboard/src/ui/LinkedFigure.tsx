// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { Link } from "react-router";

/**
 * A figure linked, whole, to where it is counted (DESIGN.md, "From a figure to its messages"):
 * underlined, in the colour of the figures beside it. `what` comes first in the link's name, for
 * a screen reader, and says what the link opens: "List the bounced messages:", "Delivery:".
 */
export function LinkedFigure({
  to,
  what,
  children,
}: {
  to: string;
  what: string;
  children: ReactNode;
}) {
  return (
    <Link className="figure-link" to={to}>
      {/* The space is in the hidden words, not after them, where the link would underline it. */}
      <span className="visually-hidden">{`${what} `}</span>
      {children}
    </Link>
  );
}
