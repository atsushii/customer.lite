// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { MAX_FILLED_CHARACTERS, renderEmail, type TemplateData } from "../src/index";

// What one template and one customer's values may cost (ADR 0072): a filled-in part is bounded
// before the claim commits, so neither rendering nor tracking a message can exhaust an isolate.

const data = (x: string): TemplateData => ({
  customer: { id: "c", email: null, attributes: { x } },
  event: null,
});
const TAG = "{{customer.x}}";
const LIMIT = 10_000;

describe("the bound of a filled-in part", () => {
  it.each(["body", "html"] as const)("takes a %s of exactly the bound, and no more", (part) => {
    // 49 values and the text beside them fill the part to the last character.
    const fill = (written: number) =>
      renderEmail(
        { subject: "s", body: "b", [part]: TAG.repeat(49) + "w".repeat(written) },
        data("v".repeat(LIMIT)),
      );
    const rest = MAX_FILLED_CHARACTERS - 49 * LIMIT;
    const filled = fill(rest);
    if ("oversized" in filled) throw new Error("expected an email");
    expect(filled[part === "body" ? "text" : "html"]).toHaveLength(MAX_FILLED_CHARACTERS);
    expect(fill(rest + 1)).toEqual({ oversized: part });
  });

  it("counts what escaping adds to the html, and only there", () => {
    const content = { subject: "s", body: TAG.repeat(10), html: TAG.repeat(10) };
    expect(renderEmail(content, data('"'.repeat(LIMIT)))).toEqual({ oversized: "html" });
    expect(renderEmail({ ...content, html: undefined }, data('"'.repeat(LIMIT)))).toMatchObject({
      text: '"'.repeat(10 * LIMIT),
    });
  });

  it.each(["&", "<", ">", '"', "'"])("counts each %s as long as its escape", (c) => {
    const escaped = { "&": 5, "<": 4, ">": 4, '"': 6, "'": 5 }[c]!;
    const fill = (written: number) =>
      renderEmail(
        { subject: "s", body: "b", html: TAG + "w".repeat(written) },
        data(c.repeat(LIMIT)),
      );
    const rest = MAX_FILLED_CHARACTERS - LIMIT * escaped;
    expect(fill(rest)).toMatchObject({ html: expect.any(String) });
    expect(fill(rest + 1)).toEqual({ oversized: "html" });
  });

  it("counts a URL's spaces as %20, and nothing for what a URL's tags may not output", () => {
    const href = (url: string, x: string) =>
      renderEmail({ subject: "s", body: "b", html: `<a href="${url}">A</a>` }, data(x));
    expect(href(`/?${TAG.repeat(15)}&`, " ".repeat(LIMIT))).toMatchObject({
      html: expect.any(String),
    });
    expect(href(`/?${TAG.repeat(17)}&`, " ".repeat(LIMIT))).toEqual({ oversized: "html" });
    expect(href(TAG.repeat(200), `javascript:${"x".repeat(LIMIT - 11)}`)).toMatchObject({
      html: '<a href="">A</a>',
    });
  });

  it("takes any content a save takes when its values are short, and cuts the subject rather than refuse", () => {
    const written = "w".repeat(100_000 - 200 * TAG.length);
    expect(
      renderEmail(
        {
          subject: TAG.repeat(60),
          body: written + TAG.repeat(200),
          html: written + TAG.repeat(200),
        },
        data("v".repeat(1_000)),
      ),
    ).toMatchObject({ subject: "v".repeat(998) });
    // A subject as long as its values can make it is cut, never refused or left blank.
    expect(
      renderEmail({ subject: TAG.repeat(70), body: "b" }, data("v".repeat(LIMIT))),
    ).toMatchObject({ subject: "v".repeat(998) });
  });
});
