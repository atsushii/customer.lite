// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  findTrackableLinks,
  linkOrigins,
  MAX_TEMPLATE_TAGS,
  MAX_TEMPLATE_PROBLEMS,
  renderEmail as render,
  templateProblems,
  type TemplateContent,
  type TemplateData,
} from "../src/index";

const trackingOrigins = linkOrigins({
  trackingOrigin: "https://t.example",
  appOrigin: "https://app.example",
});

// The template language of send steps (ADR 0072): Liquid output tags only, with customer and
// event variables, quoted strings, and one filter, `default`.

const ada: TemplateData = {
  customer: {
    id: "cus_ada",
    email: "ada@example.test",
    attributes: { first_name: "Ada", "first name": "A.", plan: "pro", visits: 3, vip: false },
  },
  event: { item: "Book", price: 12.5 },
};

const renderEmail = (content: TemplateContent, data: TemplateData) => {
  const rendered = render(content, data);
  if ("oversized" in rendered) throw new Error("expected an email");
  return rendered;
};
const text = (body: string, data: TemplateData = ada) =>
  renderEmail({ subject: "s", body }, data).text;

describe("renderEmail", () => {
  it("fills in customer attributes, the address, the ID, and event properties", () => {
    expect(
      text(
        "{{customer.first_name}} {{ customer.email }} {{ customer.id }} {{ event.item }} {{ event.price }} {{ customer.visits }} {{ customer.vip }}",
      ),
    ).toBe("Ada ada@example.test cus_ada Book 12.5 3 false");
  });

  it("reads a key that is not a plain name with brackets, in either quote", () => {
    expect(
      text(`{{ customer["first name"] }} {{ customer['first name'] }} {{ customer[ "plan" ] }}`),
    ).toBe("A. A. pro");
  });

  it("reserves customer.email and customer.id over attributes of those names", () => {
    const data: TemplateData = {
      customer: {
        id: "cus_1",
        email: "real@example.test",
        attributes: { email: "attr@example.test", id: "attr" },
      },
      event: null,
    };
    expect(text(`{{ customer.email }} {{ customer["id"] }}`, data)).toBe("real@example.test cus_1");
  });

  it("outputs nothing for an absent or null value, and the default for an absent, null, false or empty one", () => {
    const data: TemplateData = {
      customer: { id: "c", email: null, attributes: { none: null, no: false, blank: "", zero: 0 } },
      event: null,
    };
    expect(
      text(
        "[{{ customer.missing }}][{{ customer.none }}][{{ event.x }}][{{ customer.email }}]",
        data,
      ),
    ).toBe("[][][][]");
    expect(
      text(
        '{{ customer.missing | default: "a" }} {{ customer.none|default:"b" }} {{ customer.no | default: "c" }} {{ customer.blank | default: \'d\' }} {{ customer.zero | default: "e" }}',
        data,
      ),
    ).toBe("a b c d 0");
  });

  it("never reads inherited properties as attributes", () => {
    expect(
      text("[{{ customer.constructor }}][{{ customer.__proto__ }}][{{ event.toString }}]"),
    ).toBe("[][][]");
  });

  it("outputs a quoted string as written, which is how to write a literal {{", () => {
    expect(text(`{{ "{{" }} customer.first_name }}`)).toBe("{{ customer.first_name }}");
  });

  it("sends text outside tags, empty tags, unclosed tags, and {% %} tags as written", () => {
    const source = "a {b} {{ }} {% if x %}y{% endif %} {{ unclosed";
    expect(renderEmail({ subject: "s", body: source }, ada).problems).toEqual([
      { part: "body", tag: "{{ unclosed", reason: expect.stringContaining("not closed") },
    ]);
    expect(text(source)).toBe(source);
  });

  it("escapes values in the html part only", () => {
    const data: TemplateData = {
      customer: { id: "c", email: null, attributes: { name: `<b>"Tom" & 'Jerry'</b>` } },
      event: null,
    };
    const rendered = renderEmail(
      {
        subject: "{{ customer.name }}",
        body: "{{ customer.name }}",
        html: '<a href="https://x.example/?n={{ customer.name }}">{{ customer.name }}</a>',
      },
      data,
    );
    expect(rendered.text).toBe(`<b>"Tom" & 'Jerry'</b>`);
    expect(rendered.subject).toBe(`<b>"Tom" & 'Jerry'</b>`);
    const escaped = "&lt;b&gt;&quot;Tom&quot; &amp; &#39;Jerry&#39;&lt;/b&gt;";
    const inUrl = escaped.replaceAll(" ", "%20");
    expect(rendered.html).toBe(`<a href="https://x.example/?n=${inUrl}">${escaped}</a>`);
  });

  // A tag never adds markup to the html, so it never adds an anchor for some recipients only and
  // renumbers the links that click reports find in the version's HTML (ADR 0055).
  it("escapes quoted strings and defaults in the html too, and leaves them as written elsewhere", () => {
    const content = {
      subject: '{{ "<a>" }}',
      body: `{{ customer.none | default: "<a href='x'>" }}`,
      html: `{{ "<a href='x'>" }} {{ customer.none | default: "<a href='y'>" }}`,
    };
    const rendered = renderEmail(content, ada);
    expect(rendered.subject).toBe("<a>");
    expect(rendered.text).toBe("<a href='x'>");
    expect(rendered.html).toBe("&lt;a href=&#39;x&#39;&gt; &lt;a href=&#39;y&#39;&gt;");
  });

  it("keeps the subject on one line: control and line-break characters in a value become spaces", () => {
    const data: TemplateData = {
      customer: {
        id: "c",
        email: null,
        attributes: { name: "x\r\nBcc: victim@example.test\n\u0000\u2028\u202e\u0085y" },
      },
      event: null,
    };
    const { subject } = renderEmail({ subject: "Hi {{ customer.name }}", body: "b" }, data);
    expect(subject).toBe("Hi x  Bcc: victim@example.test     y");
    expect(subject).not.toMatch(/[\r\n]/);
  });

  it("cuts the subject as filled in at 998 characters, never inside a surrogate pair", () => {
    const long = (value: string) =>
      renderEmail(
        { subject: "{{ customer.v }}", body: "b" },
        { customer: { id: "c", email: null, attributes: { v: value } }, event: null },
      ).subject;
    expect(long("a".repeat(10_000))).toBe("a".repeat(998));
    expect(long(`${"a".repeat(997)}😀`)).toBe("a".repeat(997));
  });

  it("gives no html when the content has none", () => {
    expect(renderEmail({ subject: "s", body: "b" }, ada).html).toBeNull();
  });

  it("outputs no character a mail provider may refuse: lone surrogates, NUL, ESC", () => {
    const v = "Ada \ud83d\u0000\u001b[1m \udc00\u007f\u0085\v\f😀\tx\r\ny";
    const rendered = renderEmail(
      { subject: "{{ customer.v }}", body: "{{ customer.v }}", html: "<p>{{ customer.v }}</p>" },
      { customer: { id: "c", email: null, attributes: { v } }, event: null },
    );
    expect(rendered.text).toBe("Ada \ufffd[1m \ufffd😀\tx\r\ny");
    expect(rendered.html).toBe("<p>Ada \ufffd[1m \ufffd😀\tx\r\ny</p>");
    expect(rendered.subject).toBe("Ada \ufffd  [1m \ufffd    😀 x  y");
    const literal = renderEmail({ subject: "s", body: '{{ "a\u0000\ud800" }}' }, ada);
    expect(literal.text).toBe("a\ufffd");
  });

  it("is a pure function of the content and the data", () => {
    const content = {
      subject: "Hi {{ customer.first_name }}",
      body: '{{ event.item | default: "x" }} {{ customer.nope }}',
      html: "<p>{{ customer.plan }}</p>",
    };
    const first = renderEmail(content, ada);
    expect(renderEmail(content, structuredClone(ada))).toEqual(first);
    expect(renderEmail(structuredClone(content), ada)).toEqual(first);
  });

  it("reports each distinct variable with its parts and how it was filled", () => {
    const rendered = renderEmail(
      {
        subject: "Hi {{ customer.first_name }} {{ customer.nope }}",
        body: '{{ customer["first_name"] }} {{ customer.nope | default: "x" }} {{ event.gone | default: "y" }} {{ "lit" }}',
        html: "{{ customer.first_name }} {{ customer['a b'] }}",
      },
      ada,
    );
    expect(rendered.variables).toEqual([
      { expression: "customer.first_name", parts: ["subject", "body", "html"], state: "filled" },
      // Empty in the subject, defaulted in the body: the worst state shows, so the gap is seen.
      { expression: "customer.nope", parts: ["subject", "body"], state: "empty" },
      { expression: "event.gone", parts: ["body"], state: "default" },
      { expression: 'customer["a b"]', parts: ["html"], state: "empty" },
    ]);
    expect(rendered.problems).toEqual([]);
  });

  it("renders a tag it cannot fill in as written, and reports it with its part and reason", () => {
    const rendered = renderEmail(
      {
        subject: "Hi {{ firstName }}",
        body: "{{ customer.name | upcase }}",
        html: "{{ user.name }}",
      },
      ada,
    );
    expect(rendered.subject).toBe("Hi {{ firstName }}");
    expect(rendered.text).toBe("{{ customer.name | upcase }}");
    expect(rendered.html).toBe("{{ user.name }}");
    expect(rendered.problems).toEqual([
      {
        part: "subject",
        tag: "{{ firstName }}",
        reason: expect.stringContaining("customer.firstName"),
      },
      {
        part: "body",
        tag: "{{ customer.name | upcase }}",
        reason: expect.stringContaining("default"),
      },
      { part: "html", tag: "{{ user.name }}", reason: expect.stringContaining("customer.") },
    ]);
    expect(rendered.variables).toEqual([]);
  });

  it("fills in at most 200 tags of a part and leaves the rest as written", () => {
    const body = "{{ customer.plan }}".repeat(MAX_TEMPLATE_TAGS + 2);
    const rendered = renderEmail({ subject: "s", body }, ada);
    expect(rendered.text).toBe("pro".repeat(MAX_TEMPLATE_TAGS) + "{{ customer.plan }}".repeat(2));
    expect(rendered.problems).toEqual([
      { part: "body", tag: "{{ customer.plan }}", reason: expect.stringContaining("200") },
    ]);
  });

  it("stays linear on adversarial input", () => {
    const parts = [
      "{{ ".repeat(30_000),
      '{{ "'.repeat(30_000),
      "{{ '{{ \"".repeat(15_000),
      "{{ a".repeat(30_000),
    ];
    const started = performance.now();
    for (const body of parts) renderEmail({ subject: "s", body }, ada);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe("templateProblems", () => {
  it.each([
    "Hi {{ customer.first_name }}",
    '{{ customer.first_name | default: "there" }}',
    "{{customer['first name']}}",
    "{{ event.plan-name }}",
    '{{ "{{" }}',
    "{{ customer.email }} {{ customer.id }}",
    "no tags {b} {{ }} {% if x %}",
    // A tag among literal braces that are not Handlebars' triple ones.
    '{"n":{{ event.n }}}',
    '{"a":{"n":{{ event.n }}}}',
    "{ {{ customer.x }} }",
    `{{ customer.${"a".repeat(128)} }}`,
    "{{ event.url | default: \"a 'quoted' b\" }}",
  ])("accepts %j", (source) => {
    expect(templateProblems(source, "body")).toEqual([]);
  });

  it.each([
    ["{{ firstName }}", "customer.firstName or event.firstName"],
    ["{{ custmer.name }}", "customer. or event."],
    ["{{ user.name }}", "customer. or event."],
    ["{{ name | upcase }}", "customer.name"],
    ["{{ customer.name | upcase }}", "default"],
    ["{{ customer.name | default }}", "quoted string"],
    ["{{ customer.name | default: 0 }}", "quoted string"],
    ['{{ "a" | default: "b" }}', "variable"],
    ["{{ customer }}", "key"],
    ["{{ customer.a.b }}", "flat"],
    ["{{ customer.2fa }}", 'customer["2fa"]'],
    ['{{ customer["a }}', "closed"],
    ['{{ customer[""] }}', "128"],
    [`{{ customer.${"a".repeat(129)} }}`, "128"],
    // A mistyped close is refused, not sent to every recipient as written.
    ["Hi {{ customer.first_name }, welcome", "not closed"],
    ["Hi {{ customer.first_name", "not closed"],
    ['{{ customer["a}b"] }}', "cannot hold a }"],
    ['{{ customer["a}}b"] }}', "cannot"],
    ["{{#if plan}}", "valid"],
    ["{{{raw}}}", "raw"],
    // Handlebars' triple braces would send the outer braces to every recipient.
    ["{{{ customer.first_name }}}", "{{{"],
    ["{{{ customer.x }}", "{{{"],
    ["{{ customer.x }}}", "{{{"],
    ["{a} {{ customer.x }}}", "{{{"],
    ["{{ customer.first name }}", "not a valid expression"],
    ['{{ customer.x | default: "a" | upcase }}', "not a valid expression"],
    ['{{ customer["a"x }}', "not a valid expression"],
    // Liquid's white space control, which would read a key with a hyphen at its end.
    ["{{ customer.first_name-}}", 'customer["first_name-"]'],
    ["{{- customer.first_name }}", "not a valid expression"],
  ])("refuses %j, saying %j", (source, hint) => {
    const problems = templateProblems(source, "body");
    expect(problems).toHaveLength(1);
    expect(problems[0]!.reason).toContain(hint);
  });

  it.each<[string, [string, string][]]>([
    [
      "{{{ customer.x }}} and {{ oops",
      [
        ["{{{ customer.x }}}", "{{{"],
        ["{{ oops", "not closed"],
      ],
    ],
    ["{{ a } {{ customer.x }} {{ b }", [["{{ a }", "not closed"]]],
    [
      "{{ a } {{ b }}",
      [
        ["{{ a }", "not closed"],
        ["{{ b }}", "customer.b"],
      ],
    ],
  ])("reports every bad tag of %j, and only the first that is not closed", (source, expected) => {
    expect(templateProblems(source, "body")).toEqual(
      expected.map(([tag, hint]) => ({ tag, reason: expect.stringContaining(hint) })),
    );
    expect(renderEmail({ subject: "s", body: source }, ada).text).toBe(
      source.includes(" {{ customer.x }} ") ? "{{ a }  {{ b }" : source,
    );
  });

  it("shows only the start of a long tag and of a long name in it", () => {
    for (const source of [
      `{{ ${"a".repeat(50_000)} }}`,
      `{{ ${"a".repeat(50_000)}.b }}`,
      `{{ customer.2${"a".repeat(50_000)} }}`,
      `{{ customer.a | ${"b".repeat(50_000)} }}`,
      `{{ ${"a".repeat(50_000)}`,
      `{{ "${"😀".repeat(50_000)}" x }}`,
    ]) {
      const [problem, ...others] = templateProblems(source, "body");
      expect(others).toEqual([]);
      expect(problem!.tag!.length).toBeLessThan(100);
      expect(problem!.reason.length).toBeLessThan(400);
      expect(problem!.tag!.isWellFormed()).toBe(true);
    }
  });

  it("shows no character of a tag that could hide or reorder the text around it", () => {
    const hidden = "\u202e\u2066\u200b\u200e\u00ad\ufeff\u061c\u0007\u2028\u{e0041}";
    for (const source of [
      `{{ ${hidden} }}`,
      `{{ customer.2${hidden} }}`,
      `{{ customer.x | x${hidden} }}`,
      `{{ ${hidden}`,
    ]) {
      const [problem] = templateProblems(source, "body");
      const said = `${problem!.tag} ${problem!.reason}`;
      expect(said).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    }
    expect(templateProblems("{{ \u202eabc }}", "body")[0]!.tag).toBe("{{ ⟨U+202E⟩abc }}");
    // A pasted non-breaking space would show as a tag that looks right.
    expect(templateProblems("{{\u00a0customer.x }}", "body")[0]!.tag).toBe(
      "{{⟨U+00A0⟩customer.x }}",
    );
    expect(templateProblems("{{ a\u3164\u2800 }}", "body")[0]!.tag).toBe("{{ a⟨U+3164⟩⟨U+2800⟩ }}");
    expect(templateProblems("{{ \ud800 }}", "body")[0]!.tag).toBe("{{ ⟨U+D800⟩ }}");
  });

  it("reports a repeated problem once, and at most a few, saying how many more there are", () => {
    expect(templateProblems("{{ a }} {{ a }} {{ a }}", "body")).toHaveLength(1);
    const many = Array.from({ length: 40 }, (_, i) => `{{ a${i} }}`).join(" ");
    const problems = templateProblems(many, "body");
    expect(problems).toHaveLength(MAX_TEMPLATE_PROBLEMS + 1);
    expect(problems.at(-1)).toEqual({
      tag: null,
      reason: `${40 - MAX_TEMPLATE_PROBLEMS} more problems in this field`,
    });
    // The last one is shown rather than counted.
    const one = Array.from({ length: MAX_TEMPLATE_PROBLEMS + 1 }, (_, i) => `{{ a${i} }}`).join("");
    expect(templateProblems(one, "body").at(-1)!.tag).toBe(`{{ a${MAX_TEMPLATE_PROBLEMS} }}`);
    // Repeats of a problem already shown are not counted as more.
    expect(templateProblems(`${one}{{ a0 }}{{ a1 }}`, "body")).toHaveLength(
      MAX_TEMPLATE_PROBLEMS + 1,
    );
    // The reviewer's 20,000 tags, in one field.
    expect(templateProblems("{{ a }}{{ b }}".repeat(7_000), "body").length).toBeLessThanOrEqual(
      MAX_TEMPLATE_PROBLEMS + 1,
    );
  });

  it("refuses a part with more than 200 tags once", () => {
    expect(templateProblems("{{ customer.a }}".repeat(MAX_TEMPLATE_TAGS), "body")).toEqual([]);
    expect(templateProblems("{{ customer.a }}".repeat(MAX_TEMPLATE_TAGS + 5), "body")).toEqual([
      { tag: "{{ customer.a }}", reason: expect.stringContaining("200") },
    ]);
  });
});

describe("tags in html", () => {
  // Click reports and webhooks number a step's links in its version's HTML (ADR 0055); the
  // filled-in HTML must number them the same for every recipient.
  it("numbers the version's links as every filled-in copy numbers them", () => {
    const html =
      '{{ "<!--" }}<a href="https://b.example/">B</a>{{ "-->" }}' +
      '<a href="https://c.example/">C</a>{{ customer.none | default: "<a href=\'https://d.example/\'>" }}';
    const rendered = renderEmail({ subject: "s", body: "b", html }, ada).html!;
    const indexes = (h: string) =>
      findTrackableLinks(h, trackingOrigins).links.map((l) => [l.index, l.url]);
    expect(indexes(rendered)).toEqual([
      [0, "https://b.example/"],
      [1, "https://c.example/"],
    ]);
    expect(indexes(html)).toEqual(indexes(rendered));
  });
});

describe("source locations requested by the preview editor", () => {
  const preview = (body: string, html?: string) => {
    const result = render({ subject: "", body, html }, ada, { includeLocations: true });
    if ("oversized" in result) throw new Error("Unexpected oversized fixture");
    return result;
  };

  it("points to whole malformed tokens before truncating or displaying hidden characters", () => {
    const long = "{{ " + "long".repeat(30) + " }}";
    const hidden = "{{ invalid\u200bname }}";
    const triple = "{{{ event.x }}}";
    const unclosed = "{{ missing";
    const body = ["🌱", long, hidden, triple, long, unclosed].join("\r\n");
    expect(
      preview(body).problems.map(({ locations }) =>
        locations?.map(({ start, end }) => body.slice(start, end)),
      ),
    ).toEqual([[long, long], [hidden], [triple], [unclosed]]);
  });

  it("keeps whole-field and overflow diagnostics at field scope", () => {
    const body = Array.from({ length: 7 }, (_, i) => "{{ bad" + i + " }}").join(" ");
    const result = preview(body, "<select></select>{{ event.x }}");
    expect(result.problems.filter(({ tag }) => tag === null)).toHaveLength(2);
    for (const problem of result.problems.filter(({ tag }) => tag === null)) {
      expect(problem).not.toHaveProperty("locations");
    }
  });

  it("omits all locations for ordinary rendering", () => {
    const result = render({ subject: "{{ customer.name }}", body: "{{ invalid }}" }, ada);
    if ("oversized" in result) throw new Error("Unexpected oversized fixture");
    expect(result.variables[0]).not.toHaveProperty("locations");
    expect(result.problems[0]).not.toHaveProperty("locations");
  });
});
