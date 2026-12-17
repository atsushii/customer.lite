// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, use, type ReactNode } from "react";

const InLabelledValues = createContext(false);

/**
 * A place that holds only values and whose label says what they are: the cells of a table,
 * under their column headers, and the value of a summary item, under its label. `AuthorText`
 * reads it.
 */
export function LabelledValues({ children }: { children: ReactNode }) {
  return <InLabelledValues value={true}>{children}</InLabelledValues>;
}

export function useInLabelledValues(): boolean {
  return use(InLabelledValues);
}
