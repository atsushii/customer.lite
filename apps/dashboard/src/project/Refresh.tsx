// SPDX-License-Identifier: AGPL-3.0-only
import { Button } from "../ui/Button";
import { formatTime } from "../ui/format";
import type { ProjectAnswer } from "./project-read";
import { readRefusal } from "./refusals";

/**
 * Above what a page read: Refresh, which reads it again, and when the answer on screen
 * arrived. Nothing reads again by itself. The time changes only with a new answer: a
 * refresh that fails keeps what was read, with its time, and says why under the line.
 * The button keeps the focus while it reads, and the line tells a screen reader that
 * the read started and that it ended.
 */
export function Refresh({
  answer,
  onRefresh,
  what,
  label,
}: {
  /** What was read and when: a project read's answer, or any read with the same two fields. */
  answer: Pick<ProjectAnswer<unknown>, "readAt" | "refresh">;
  /** Reads again what `answer` holds: the `refresh` of its `useProjectRead`. */
  onRefresh: () => void;
  /** What is read, as the page calls it, such as "events". */
  what: string;
  /**
   * The button's name, starting with its word, "Refresh", for a section that reads on its own
   * on a page with a Refresh of its own, such as "Refresh runs": one name, one button.
   */
  label?: string;
}) {
  const reading = answer.refresh.status === "loading";
  return (
    <div className="refresh">
      <Button
        // Not `disabled`: a disabled button would drop the focus while it reads.
        aria-disabled={reading}
        aria-label={label}
        onClick={() => {
          if (!reading) onRefresh();
        }}
      >
        Refresh
      </Button>
      <p className="muted numeric" role="status">
        {`Read at ${formatTime(answer.readAt)}${reading ? " · Reading again…" : ""}`}
      </p>
      {answer.refresh.status === "error" ? (
        <p className="form-error" role="alert">
          {`Could not refresh the ${what}. ${readRefusal(answer.refresh.code)}`}
        </p>
      ) : null}
    </div>
  );
}
