// SPDX-License-Identifier: AGPL-3.0-only
// Reading components.css in tests: the declarations of a rule, by one selector of its list.

function withoutComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** The bodies of every block opened by `prelude`, such as `@media (…)`, matched by their braces. */
function atRuleBlocks(css: string, prelude: string): string[] {
  const blocks: string[] = [];
  const opening = `${prelude} {`;
  let at = css.indexOf(opening);
  while (at !== -1) {
    let depth = 1;
    let end = at + opening.length;
    while (depth > 0 && end < css.length) {
      if (css[end] === "{") depth++;
      else if (css[end] === "}") depth--;
      end++;
    }
    blocks.push(css.slice(at + opening.length, end - 1));
    at = css.indexOf(opening, end);
  }
  return blocks;
}

function declarationsIn(scope: string, selector: string): string {
  return [...scope.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors!.split(",").some((one) => one.trim() === selector))
    .map(([, , body]) => body!.trim())
    .join("\n");
}

/**
 * The declarations of every rule whose selector list has `selector`, joined: at the top level, or
 * inside the `@media` blocks of `media` when given. Rules inside `@media` and `@container`
 * blocks are not top level.
 */
export function declarationsOf(css: string, selector: string, media?: string): string {
  const plain = withoutComments(css);
  const scope =
    media === undefined
      ? plain.replace(/@(?:media|container)[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "")
      : atRuleBlocks(plain, `@media ${media}`).join("\n");
  return declarationsIn(scope, selector);
}

/** The declarations of every rule whose selector list has `selector`, inside `@container <query>`. */
export function containerDeclarationsOf(css: string, selector: string, query: string): string {
  return declarationsIn(
    atRuleBlocks(withoutComments(css), `@container ${query}`).join("\n"),
    selector,
  );
}

/** The touch query of components.css: narrow screens and coarse pointers. */
export const TOUCH = "(max-width: 48rem), (pointer: coarse)";
