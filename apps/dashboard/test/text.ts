// SPDX-License-Identifier: AGPL-3.0-only
/**
 * An element's text with each run of white space as one space, as it reads: a link's hidden words
 * and its value can each carry the space between them.
 */
export function shownText(element: Element): string {
  return element.textContent!.replace(/\s+/g, " ");
}
