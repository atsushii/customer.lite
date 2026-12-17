// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  clickedLinkUrls,
  linkOrigins,
  renderEmail,
  templateProblems,
  withTagsAsText,
  type TemplateData,
} from "../src/index";
import { findAnchors } from "../src/tracking/html-links";

// A value changes no markup of a send step's html (ADR 0072): every recipient's copy has the
// links the version has, in the same order, which click reports rely on (ADR 0055).

const data = (x: string): TemplateData => ({
  customer: { id: "c", email: null, attributes: { x } },
  event: null,
});
const fill = (html: string, x: string) => {
  const rendered = renderEmail({ subject: "s", body: "b", html }, data(x));
  if ("oversized" in rendered) throw new Error("expected an email");
  return rendered;
};
const LINK = '<a href="https://c.example/">C</a>';

const REFUSED = [
  `<{{ customer.x }} href="https://b.example/">B</a>${LINK}`,
  `<a{{ customer.x }} href="https://b.example/">B</a>${LINK}`,
  `</{{ customer.x }}>${LINK}`,
  `<a {{ customer.x }}>A</a>${LINK}`,
  `<a hre{{ customer.x }}="https://b.example/">B</a>${LINK}`,
  `<a title={{ customer.x }} href="https://b.example/">B</a>${LINK}`,
  `<a href={{ customer.x }}>A</a>${LINK}`,
  `<!{{ customer.x }}>${LINK}`,
  `<!-{{ customer.x }}${LINK}-->`,
  `<!-- {{ customer.x }}>${LINK}-->`,
  `<!-- {{ customer.x }}->${LINK}-->`,
  `<!-- {{ customer.x }}!>${LINK}-->`,
  `<!--{{ customer.x }}-->${LINK}`,
  `<style></sty{{ customer.x }}>${LINK}</style>`,
  `<a title="{{ customer.x }}`,
  `<a title=a{{customer.x}}b href="https://b.example/">B</a>${LINK}`,
  `<!-- {{ customer.x }} -->${LINK}`,
  `<!--[if mso]><v:roundrect href="{{ customer.x }}">A</v:roundrect><![endif]-->${LINK}`,
  `<!--[if mso]><a {{ customer.x }} class=b>A</a><![endif]-->${LINK}`,
  `<!--[if mso]><a href={{ customer.x }} class=b>A</a><![endif]-->${LINK}`,
  `<!--[if mso]>{{ customer.x }}<![endif]-->${LINK}`,
  `<style>p { color: {{ customer.x }}; }</style>${LINK}`,
  `<style><{{ customer.x }}</style>${LINK}`,
  `<script><!-{{ customer.x }}</script>${LINK}`,
  `<iframe-x srcdoc="{{ customer.x }}"></iframe-x>${LINK}`,
  `<area href="{{ customer.x }}">${LINK}`,
  `<link href="{{ customer.x }}">${LINK}`,
  `<input src="{{ customer.x }}">${LINK}`,
  `<img href="{{ customer.x }}">${LINK}`,
  `<a src="{{ customer.x }}">A</a>${LINK}`,
  `<p class="{{ customer.x }}">A</p>${LINK}`,
  `<p id="{{ customer.x }}">A</p>${LINK}`,
  `<p onclick="{{ customer.x }}">A</p>${LINK}`,
  `<p style="color: {{ customer.x }}">A</p>${LINK}`,
  `<object data="{{ customer.x }}"></object>${LINK}`,
  `<img srcset="{{ customer.x }}">${LINK}`,
  `<base href="{{ customer.x }}">${LINK}`,
  `<script src="{{ customer.x }}"></script>${LINK}`,
  `<form action="{{ customer.x }}">${LINK}</form>`,
  `<meta http-equiv="refresh" content="{{ customer.x }}">${LINK}`,
  `</p title="{{ customer.x }}">${LINK}`,
  `<input value="{{ customer.x }}">${LINK}`,
  `<head><title>Hi {{ customer.x }}</title></head>${LINK}`,
];
/** Elements whose content, or whether a tag after them is markup, depends on the tree around them. */
const UNPROVABLE: [element: string, html: string][] = [
  ["svg", `<svg><title><style></svg>{{ customer.x }}</style>`],
  ["svg", `<svg><desc><script></svg>{{ customer.x }}</script>`],
  ["svg", `<svg><p><style></svg><img alt="</style><a {{ customer.x }} y=">A</a>`],
  ["svg", `<svg><foreignObject><style></svg>{{ customer.x }}</style>`],
  ["math", `<math><mtext><style></math>{{ customer.x }}</style>`],
  ["svg", `<svg><p><![CDATA[><style>]]></svg>{{ customer.x }}</style>`],
  ["svg", `<svg><p><script></svg>{{ customer.x }}</script>`],
  ["svg", `<svg></sv{{ customer.x }}>${LINK}</svg>`],
  ["svg", `<svg><text>{{ customer.x }}</text></svg>${LINK}`],
  ["svg", `<svg><desc><div></svg></div></desc><style><a {{ customer.x }}>k</a></style>${LINK}`],
  // Whatever its tags, one is enough: a self-closing one, upper case, or after the tag.
  ["svg", `<p>{{ customer.x }}</p><SVG/>${LINK}`],
  ["math", `<p>{{ customer.x }}</p><math>`],
  ["noscript", `<noscript><p title="</noscript><img src=x onerror={{ customer.x }}>">`],
  ["noscript", `<noscript>{{ customer.x }}</noscript>${LINK}`],
  // Its start tag is ignored in a <select>, and in a <template> after a <col>, and what it holds is markup.
  ["select", `<select><style></select><a title="</style>{{ customer.x }}">A</a>`],
  ["template", `<template><col><style></template><a title="</style>{{ customer.x }}">A</a>`],
  ["frameset", `<frameset><style></frameset><a title="</style>{{ customer.x }}">A</a>`],
  ["textarea", `<textarea></textare{{ customer.x }}></textarea>${LINK}`],
  ["plaintext", `<plaintext>{{ customer.x }}`],
  ["xmp", `<xmp>{{ customer.x }}</xmp>${LINK}`],
  ["iframe", `<iframe srcdoc="{{ customer.x }}"></iframe>${LINK}`],
  ["noembed", `<noembed>{{ customer.x }}</noembed>${LINK}`],
  ["noframes", `<noframes>{{ customer.x }}</noframes>${LINK}`],
];
const VALUES = [
  "",
  "a",
  "f",
  "le",
  "g",
  "-",
  "--",
  "href",
  "x/href",
  "!--",
  "a href='x'",
  "<a href>",
  '"><a href>',
];

describe("where a tag may be in html", () => {
  it.each(REFUSED)("refuses %j, where a value could change the markup", (html) => {
    expect(templateProblems(html, "html")).toEqual([
      {
        tag: expect.stringMatching(/^{{ ?customer\.x ?}}$/),
        reason: expect.stringContaining("goes in text between tags"),
      },
    ]);
    expect(templateProblems(html, "body")).toEqual([]);
    for (const x of VALUES) expect(fill(html, x).html).toBe(html);
  });

  it.each([
    `<p>Hi {{ customer.x }}</p>${LINK}`,
    `<a class="c" href="https://b.example/{{ customer.x }}">B {{ customer.x }}</a>${LINK}`,
    `<A TITLE='{{ customer.x }}' HREF='https://b.example/'>B</A>${LINK}`,
    `<img src="{{ customer.x }}" alt="{{ customer.x }}" width="{{ customer.x }}">${LINK}`,
    `<td height="{{ customer.x }}" aria-label="{{ customer.x }}">A</td>${LINK}`,
    `<!--[if !mso]><!--><p>{{ customer.x }}</p><!--<![endif]-->${LINK}`,
    `1 < 2 {{ customer.x }} > 0 ${LINK}`,
  ])("takes %j, which has the same links whatever the value", (html) => {
    expect(templateProblems(html, "html")).toEqual([]);
    /** What a value may not change: the links, what they hold but for the value, in order. */
    const links = (filled: string) =>
      findAnchors(filled).map(({ attributes }) => [...attributes].join(" "));
    const version = links(withTagsAsText(html));
    for (const x of VALUES) expect(links(fill(html, x).html!)).toEqual(version);
  });
});

describe("html whose markup no reader can prove", () => {
  it.each(UNPROVABLE)("holds no tag beside a <%s>: %j", (element, html) => {
    expect(templateProblems(html, "html")).toEqual([
      // It is the html that cannot hold tags, so no tag is named.
      {
        tag: null,
        reason: expect.stringContaining(`this HTML holds <${element}>`),
      },
    ]);
    for (const x of VALUES) expect(fill(html, x).html).toBe(html);
  });

  it.each(UNPROVABLE)("may hold a <%s> when it holds no tag: %j", (_, html) => {
    const written = html.replaceAll("{{ customer.x }}", "x");
    expect(templateProblems(written, "html")).toEqual([]);
    expect(fill(written, "v").html).toBe(written);
  });

  it("reports it once, however many tags there are", () => {
    expect(templateProblems(`<p>{{ customer.x }} {{ customer.y }}</p><svg/>`, "html")).toHaveLength(
      1,
    );
  });

  it.each(["svg", "select", "template", "textarea"])(
    "says to remove even a closed <%s> from an Outlook-only comment",
    (element) => {
      const html = `<!--[if mso]><${element}></${element}><![endif]--><p>{{ customer.x }}</p>`;
      const problems = templateProblems(html, "html");
      expect(problems).toEqual([
        {
          tag: null,
          reason: expect.stringMatching(
            new RegExp(`remove[^.]*unsupported elements[^.]*<${element}>`, "i"),
          ),
        },
      ]);
      expect(fill(html, "hello").problems).toEqual([{ part: "html", ...problems[0] }]);
    },
  );

  it("explains how to repair a nested HTML comment in Outlook-only content", () => {
    const body = "<!--[if mso]><!-- section --><p>Hello</p><![endif]--><p>{{ customer.x }}</p>";
    expect(templateProblems(body, "html")).toEqual([
      { tag: null, reason: expect.stringMatching(/remove inner HTML comments/i) },
    ]);
    const repaired = body.replace("<!-- section -->", "");
    expect(templateProblems(repaired, "html")).toEqual([]);
    expect(fill(repaired, "hello").html).toContain("<p>hello</p>");
  });

  it("names the missing closing marker of an Outlook-only comment", () => {
    const body = "<!--[if mso]><p>Hello</p>--><p>{{ customer.x }}</p>";
    expect(templateProblems(body, "html")).toEqual([
      { tag: null, reason: expect.stringMatching(/end the comment with <!\[endif\]-->/i) },
    ]);
    const closed = body.replace("</p>-->", "</p><![endif]-->");
    expect(templateProblems(closed, "html")).toEqual([]);
    expect(fill(closed, "hello").html).toContain("<p>hello</p>");
  });

  // Outlook reads a conditional comment's content as markup, and the rest after it.
  it.each([
    `<!--[if mso]><style><![endif]-->{{ customer.x }}`,
    `<!--[if mso]><a title="<![endif]-->{{ customer.x }}`,
    `<!--[if mso]><script><![endif]--><p>{{ customer.x }}</p>`,
    `<!--[if gte mso 9]><textarea><![endif]-->{{ customer.x }}`,
    `<!--[IF MSO]><style><![endif]-->{{ customer.x }}`,
    `<p>A</p><!--[if mso]><style><![endif]-->{{ customer.x }}`,
    `<!--[if mso]><svg><style></svg><![endif]-->{{ customer.x }}`,
    `<!--[if mso]><svg><title><style></svg>x<![endif]-->{{ customer.x }}`,
    `<!--[if mso]><noscript><![endif]-->{{ customer.x }}`,
    `<!--[if mso]><select><![endif]-->{{ customer.x }}`,
    `<!--[if mso]><template><![endif]-->{{ customer.x }}`,
    `<!--[if mso]><table <![endif]-->{{ customer.x }}`,
    `<!--[if mso]><a href=<![endif]-->{{ customer.x }}`,
    `<!--[if mso]><!<![endif]-->{{ customer.x }}`,
    `<!--${" ".repeat(45)}[if mso]><style><![endif]-->{{ customer.x }}`,
    `<!-- x <!--[if mso]><style><![endif]-->{{ customer.x }}`,
    `<!--[if mso]><p>-->{{ customer.x }}`,
    `<!--[if mso]>a <<![endif]-->{{ customer.x }}`,
    `<!--[if mso]></<![endif]-->{{ customer.x }}`,
    `<!--[if mso]><![if gte mso 12]>x<![endif]><![endif]-->{{ customer.x }}`,
    `<!--[if mso]></noscript><noscript><![endif]-->{{ customer.x }}`,
    `<!--[ if mso]><style><![endif]-->{{ customer.x }}`,
  ])("holds no tag beside a conditional comment that leaves markup open: %j", (html) => {
    expect(templateProblems(html, "html")).toEqual([
      {
        tag: null,
        reason: expect.stringMatching(
          /conditional comment <!.*\[ ?if.* finish every tag and quoted value/i,
        ),
      },
    ]);
    for (const x of VALUES) expect(fill(html, x).html).toBe(html);
  });

  it.each([
    `<!--[if mso]><table><tr><td><![endif]--><p>{{ customer.x }}</p><!--[if mso]></td></tr></table><![endif]-->`,
    `<!--[if mso]><noscript><xml><o:PixelsPerInch>96</o:PixelsPerInch></xml></noscript><![endif]--><p>{{ customer.x }}</p>`,
    `<!--[if mso]><style>p { color: red }</style><![endif]--><p>{{ customer.x }}</p>`,
    `<!--[if !mso]><!--><p>{{ customer.x }}</p><!--<![endif]-->`,
    `<!--[if !mso]><!---->{{ customer.x }}<!--<![endif]-->`,
    `<!--[if !mso]><!-- --><p>{{ customer.x }}</p><!--<![endif]-->`,
    `<!--[if gte mso 9]> <xml></xml> <![endif] --><p>{{ customer.x }}</p>`,
    `<!--[if !mso]>--><p>{{ customer.x }}</p><!--<![endif]-->`,
    `<!--[if !mso]> --><p>{{ customer.x }}</p><!-- <![endif]-->`,
    `<!--[if !mso]>\n<!-- --><p>{{ customer.x }}</p><!--<![endif]-->`,
    `<![if !mso]><p>{{ customer.x }}</p><![endif]>`,
    `<![if !supportLists]>x<![endif]>{{ customer.x }}`,
    `<!-- a comment, if any --><p>{{ customer.x }}</p>`,
    `<!-- Show this block [if the trial ended] -->{{ customer.x }}`,
    `<!DOCTYPE html><!-- BEGIN [if-logged-in] -->{{ customer.x }}`,
    `<style>p { color: red }</style><script type="application/ld+json">{}</script><p>{{ customer.x }}</p>`,
  ])("takes what mail templates hold: %j", (html) => {
    expect(templateProblems(html, "html")).toEqual([]);
    expect(fill(html, "Ann").html).toBe(html.replace("{{ customer.x }}", "Ann"));
  });
});

it("names the <title> element where it refuses it, apart from the title attribute", () => {
  const [problem] = templateProblems("<title>{{ customer.x }}</title>", "html");
  expect(problem!.reason).toContain("<title>,");
  expect(problem!.reason).toContain("or height attribute");
});

it.each(['{{ event.url | default: "https://x.example/" }}', '{{ customer["a b"] }}'])(
  "takes a tag with double quotes in a double-quoted attribute: %s",
  (tag) => {
    const html = `<a href="${tag}">A</a>${LINK}`;
    expect(templateProblems(html, "html")).toEqual([]);
    expect(findAnchors(withTagsAsText(html))).toHaveLength(2);
    expect(findAnchors(fill(html, "v").html!)).toHaveLength(2);
  },
);

it.each(["&quot;there&quot;", "&#x27;there&#x27;", "\u201cthere\u201d"])(
  "says which quotes a default takes when it has %s",
  (written) => {
    const [problem] = templateProblems(`<p>{{ customer.x | default: ${written} }}</p>`, "html");
    expect(problem!.reason).toContain("plain quotes");
    expect(problem!.reason).toContain("&quot;");
  },
);

it.each([
  "{{customer.name}}",
  "({{event.title}})",
  "{{ customer.name }}",
  "https://s.example/{{ customer.x }}",
  "s.example/{{customer.x}}",
  "www.{{ customer.x }}",
  "https://{{customer.x}}",
])("reports the URL of a link whose whole text is %s", (text) => {
  const origins = linkOrigins({
    trackingOrigin: "https://t.example",
    appOrigin: "https://app.example",
  });
  const html = `<a href="https://s.example/p">${text}</a>`;
  expect(clickedLinkUrls(html, origins).get(0)).toBe("https://s.example/p");
});

it.each(["{{ customer.x }}", " \n{{ customer.x }}\n"])(
  "has no html part when %j is blank as filled in, as a step without one",
  (html) => {
    expect(fill(html, "").html).toBeNull();
    expect(fill(html, "a").html).toContain("a");
  },
);

describe("a URL a variable makes", () => {
  const SCRIPT = [
    "javascript:alert(1)",
    " JavaScript:alert(1)",
    "java\tscript:alert(1)",
    `java${"\n".repeat(120)}script:alert(1)`,
    `d${"\t".repeat(120)}ata:text/html,x`,
    `${" ".repeat(120)}javascript:alert(1)`,
    "\u0001javascript:alert(1)",
    "vbscript:x",
    "data:text/html,x",
  ];
  it.each(SCRIPT)("outputs nothing for %j, and says the variable is empty", (x) => {
    for (const [open, close] of [
      ["<a href=", ">A</a>"],
      ["<A class=b HREF=", ">A</A>"],
      ["<img src=", ">"],
    ]) {
      const { html, variables, problems } = fill(`${open}"{{ customer.x }}"${close}`, x);
      expect(html).toBe(`${open}""${close}`);
      expect(variables).toEqual([{ expression: "customer.x", parts: ["html"], state: "empty" }]);
      expect(problems).toEqual([]);
    }
  });

  it("outputs nothing for a default that makes a script URL", () => {
    const html = fill(
      `<a href="{{ customer.none | default: 'javascript:alert(1)' }}">A</a>`,
      "",
    ).html;
    expect(html).toBe('<a href="">A</a>');
  });

  it("judges a URL past any padding a mail client would drop, and not at all when it cannot see its scheme", () => {
    const padded = (pad: string) =>
      fill('<a href="{{ customer.x }}">A</a>', `${pad}javascript:alert(1)`).html;
    for (const pad of [" ", "\n", "\t", "\u0001"]) {
      expect(padded(pad.repeat(5_000))).toBe('<a href="">A</a>');
    }
    const several = "<a href=\"{{ customer.x }}{{ customer.x }}{{ 'javascript:alert(1)' }}\">A</a>";
    expect(fill(several, "\n".repeat(5_000)).html).toBe('<a href="">A</a>');
    expect(
      fill('<a href="{{ customer.x }}">A</a>', `https://s.example/${"p".repeat(9_000)}`).html,
    ).toContain("p".repeat(9_000));
    // Nothing that ends a scheme in the part that is judged.
    expect(fill('<a href="{{ customer.x }}">A</a>', "p".repeat(9_000)).html).toBe(
      '<a href="">A</a>',
    );
    expect(fill('<a href="{{ customer.x }}">A</a>', "p".repeat(1_000)).html).toContain("ppp");
  });

  it("writes a value's spaces as %20, and drops those a URL parser drops, so its link is tracked", () => {
    const href = (url: string, x: string) => fill(`<a href="${url}">A</a>`, x).html;
    expect(href("https://s.example/p?n={{ customer.x }}", "Ann Lee")).toBe(
      '<a href="https://s.example/p?n=Ann%20Lee">A</a>',
    );
    expect(href("{{ customer.x }}", " https://s.example/a b ")).toBe(
      '<a href="https://s.example/a%20b">A</a>',
    );
    expect(href("https://s.example/?a={{ customer.x }}&b=1", " Ann ")).toBe(
      '<a href="https://s.example/?a=%20Ann%20&b=1">A</a>',
    );
    const two = fill(
      '<a href="{{ customer.none }}{{ customer.x }}{{ customer.none }}">A</a>',
      " /p ",
    );
    expect(two.html).toBe('<a href="/p">A</a>');
    expect(href("{{ customer.x }}", "\u00a0/p")).toBe('<a href="\u00a0/p">A</a>');
    expect(fill('<a href="/" title="{{ customer.x }}">{{ customer.x }}</a>', "Ann Lee").html).toBe(
      '<a href="/" title="Ann Lee">Ann Lee</a>',
    );
  });

  it("judges the whole URL as filled in, the author's character references and several tags included", () => {
    const href = (url: string, x: string) => fill(`<a href="${url}">A</a>`, x).html;
    expect(href("java{{ customer.x }}", "script:alert(1)")).toBe('<a href="java">A</a>');
    expect(href("{{ customer.x }}:alert(1)", "javascript")).toBe('<a href=":alert(1)">A</a>');
    expect(href("java{{ customer.x }}", "\u0000script:alert(1)")).toBe('<a href="java">A</a>');
    expect(href("{{ 'javascript' }}:{{ customer.x }}", "1")).toBe('<a href=":">A</a>');
    expect(href("&#106;ava{{ customer.x }}", "script:alert(1)")).toBe('<a href="&#106;ava">A</a>');
    expect(href("{{ customer.x }}&amp;b", "javascript:x")).toBe('<a href="&amp;b">A</a>');
    expect(href("&{{ customer.x }}", "Tab;javascript:alert(1)")).toBe('<a href="&">A</a>');
    // A value's own `&` is escaped, so it starts no reference.
    expect(href("{{ customer.x }}", "&Tab;javascript:x")).toBe(
      '<a href="&amp;Tab;javascript:x">A</a>',
    );
  });

  it.each([
    "javascript:alert({{ customer.x }})",
    "data:image/png;base64,{{ customer.x }}",
    "{{ customer.x }}javascript:alert(1)",
    "java{{ customer.x }}script:alert(1)",
    " java&#115;cript:{{ customer.x }}",
    "&#{{ customer.x }}",
    "&#x{{ customer.x }}",
    "&Tab;{{ customer.x }}",
    "&NewLine;{{ customer.x }}",
    "&#9;{{ customer.x }}",
    "&#9{{ customer.x }}",
    "{{ customer.x }}&colon;alert(1)",
    "{{ customer.x }}&#58;alert(1)//&copy;",
  ])("refuses the href %j, whose own text may be a script URL", (url) => {
    const html = `<a href="${url}">A</a>`;
    const problems = templateProblems(html, "html");
    expect(problems).toEqual([
      { tag: "{{ customer.x }}", reason: expect.stringContaining("start it with https://") },
    ]);
    for (const x of ["javascript", "Tab;javascript:alert(1)", "106;avascript:alert(1)"]) {
      expect(fill(html, x).html).toBe(html);
    }
  });

  it.each([
    "https://b.example/?a=b#javascript:",
    "mailto:a@example.test",
    "myapp://open",
    "/p",
    "javascript.html",
    "?next=javascript:x",
    "",
  ])("keeps %j", (x) => {
    expect(fill('<a href="{{ customer.x }}">A</a>', x).html).toBe(`<a href="${x}">A</a>`);
  });

  it("keeps a URL whose references come after its start, and text that is not a URL", () => {
    expect(fill('<a href="https://b.example/?a={{ customer.x }}&copy;">A</a>', "1").html).toBe(
      '<a href="https://b.example/?a=1&copy;">A</a>',
    );
    expect(fill('<a href="{{ customer.x }}&utm=1">A</a>', "/p?a=1").html).toBe(
      '<a href="/p?a=1&utm=1">A</a>',
    );
    for (const html of ["<p>{{ customer.x }}</p>", '<p title="{{ customer.x }}">']) {
      expect(fill(html, "javascript:x").html).toContain("javascript:x");
    }
  });

  it("names a clicked link by its origin and path as the version writes them", () => {
    const rules = linkOrigins({ trackingOrigin: null, appOrigin: "https://app.example.test" });
    const urls = clickedLinkUrls(
      '<a href="https://s.example.test/p?q={{ customer.x }}">A</a>' +
        '<a href="{{ customer.x }}">B</a>' +
        '<a href="https://{{ customer.x }}/p">C</a>' +
        `<a href="https://s.example.test/{{ customer['\ud800'] }}/p">D</a>` +
        '<a href="https://s.example.test/last">E</a>',
      rules,
    );
    expect([...urls]).toEqual([
      [0, "https://s.example.test/p"],
      [3, expect.stringMatching(/^https:\/\/s\.example\.test\/%7B%7B%20customer.*%7D%7D\/p$/)],
      [4, "https://s.example.test/last"],
    ]);
  });
});
