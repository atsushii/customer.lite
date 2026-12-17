// SPDX-License-Identifier: AGPL-3.0-only
import { formatCount } from "../ui/format";
import { shareOf, type Share } from "./share";

/**
 * A share as the dashboard shows it: the count, then its denominator and percentage, muted. With
 * `words`, the count says what it counts ("484 sent").
 */
export function ShareValue({
  share,
  strong = false,
  words,
}: {
  share: Share;
  strong?: boolean;
  words?: string;
}) {
  const count = formatCount(share.count) + (words === undefined ? "" : ` ${words}`);
  return (
    <span>
      {strong ? (
        <strong className="numeric">{count}</strong>
      ) : (
        <span className="numeric">{count}</span>
      )}{" "}
      <span className="muted numeric">{shareOf(share)}</span>
    </span>
  );
}
