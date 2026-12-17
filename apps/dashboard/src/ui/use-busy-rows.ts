// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useState } from "react";

/**
 * The rows of a table with a change in flight. Each keeps its controls disabled until its own
 * answer, whatever other rows' answers do.
 */
export function useBusyRows(): {
  isBusy: (row: string) => boolean;
  setBusy: (row: string, busy: boolean) => void;
} {
  const [rows, setRows] = useState<ReadonlySet<string>>(new Set());
  const setBusy = useCallback((row: string, busy: boolean) => {
    setRows((current) => {
      const next = new Set(current);
      if (busy) next.add(row);
      else next.delete(row);
      return next;
    });
  }, []);
  return { isBusy: (row) => rows.has(row), setBusy };
}
