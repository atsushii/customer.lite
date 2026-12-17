// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  findTrackableLinks,
  linkOrigins,
  linkTracking,
  listUnsubscribeHeaders,
  oneClickUnsubscribeUrl,
  rewriteTrackedLinks,
  trackingKeyRing,
  verifyClickToken,
  type LinkSkipReason,
  TrackingSettingError,
} from "../src/index";
import { renderEmail, type RenderedEmail } from "../src/templates/render";
import { linkTextIsUrl, MAX_TRACKED_LINKS } from "../src/tracking/rewrite";

// Link rewriting (ADR 0020): `<a href>` links of the HTML part become
// `/c/<token>` links on the tracking origin. A link is rewritten only when it is
// read without doubt; anything else is left exactly as the author wrote it.

const keys = trackingKeyRing([{ kid: "k1", secret: "test-only-fake-signing-key-one-0000000000" }]);
const APP = "https://app.example.test";
const TRACK = "https://links.example.test";
const tracking = linkTracking({
  keys,
  trackingOrigin: TRACK,
  appOrigin: APP,
  otherServedOrigins: [],
});
const message = { projectId: "prj_1", messageId: "msg_abc" };
const rules = linkOrigins({ trackingOrigin: TRACK, appOrigin: APP });

function rewrite(html: string) {
  return rewriteTrackedLinks({ text: "plain", html }, tracking, message);
}

/** The `/c/<token>` links of `html`, verified, in document order. */
function trackedIn(html: string) {
  return [...html.matchAll(/https:\/\/links\.example\.test\/c\/([A-Za-z0-9_.-]+)/g)].map((m) =>
    verifyClickToken(keys, m[1]!),
  );
}

function reasons(html: string): LinkSkipReason[] {
  return findTrackableLinks(html, rules).skipped.map((s) => s.reason);
}

describe("rewriting links", () => {
  it("replaces the href of each link with a signed /c link to that URL, numbered in document order", () => {
    const out = rewrite(
      '<p><a href="https://shop.example.test/a">First</a> and <a class="b" href="https://shop.example.test/b?x=1">Second</a></p>',
    );
    expect(out.links).toEqual([
      { index: 0, url: "https://shop.example.test/a" },
      { index: 1, url: "https://shop.example.test/b?x=1" },
    ]);
    expect(trackedIn(out.email.html!)).toEqual([
      {
        projectId: "prj_1",
        messageId: "msg_abc",
        linkIndex: 0,
        url: "https://shop.example.test/a",
      },
      {
        projectId: "prj_1",
        messageId: "msg_abc",
        linkIndex: 1,
        url: "https://shop.example.test/b?x=1",
      },
    ]);
    expect(out.email.html).toMatch(
      /^<p><a href="https:\/\/links\.example\.test\/c\/[^"]+">First<\/a> and <a class="b" href="https:\/\/links\.example\.test\/c\/[^"]+">Second<\/a><\/p>$/,
    );
  });

  it("changes nothing but the href values", () => {
    const html =
      "<!doctype html><html><body style='margin:0'>\n<a\n  title=\"a > b\" href='https://shop.example.test/a'\n>Shop</a><br/>&copy; text</body></html>";
    const out = rewrite(html).email.html!;
    expect(
      out.replace(/"https:\/\/links\.example\.test\/c\/[^"]+"/, "'https://shop.example.test/a'"),
    ).toBe(html);
  });

  it.each([
    [
      '<a href="https://shop.example.test/a?x=1&amp;y=2">Shop</a>',
      "https://shop.example.test/a?x=1&y=2",
    ],
    [
      '<a href="https://shop.example.test/a?x=1&y=2">Shop</a>',
      "https://shop.example.test/a?x=1&y=2",
    ],
    [
      '<a href="https://shop.example.test/a?x=&#49;&#x32;">Shop</a>',
      "https://shop.example.test/a?x=12",
    ],
    ["<a href='https://shop.example.test/a'>Shop</a>", "https://shop.example.test/a"],
    ["<a href=https://shop.example.test/a>Shop</a>", "https://shop.example.test/a"],
    ['<A HREF = "https://shop.example.test/a" >Shop</A>', "https://shop.example.test/a"],
    ['<a href="  https://shop.example.test/a ">Shop</a>', "https://shop.example.test/a"],
    ['<a href="HTTPS://Shop.Example.test">Shop</a>', "https://shop.example.test/"],
    ['<a href="https://shop.example.test/é">Shop</a>', "https://shop.example.test/%C3%A9"],
    ['<a\thref="https://shop.example.test/a"/>', "https://shop.example.test/a"],
    [
      '<a href="https://shop.example.test/?utm_source=x&utm_medium=email">Shop</a>',
      "https://shop.example.test/?utm_source=x&utm_medium=email",
    ],
    [
      '<a href="https://shop.example.test/?a=1&page-id=2&a.b=3&x%20=4">Shop</a>',
      "https://shop.example.test/?a=1&page-id=2&a.b=3&x%20=4",
    ],
    [
      '<a href="https://shop.example.test/?a=1&notx_y">Shop</a>',
      "https://shop.example.test/?a=1&notx_y",
    ],
  ])("reads %s as the URL a mail client would open", (html, url) => {
    const out = rewrite(html);
    expect(out.links).toEqual([{ index: 0, url }]);
    expect(trackedIn(out.email.html!)[0]?.url).toBe(url);
  });

  it("writes the new href double-quoted, whatever quoting the author used", () => {
    expect(rewrite("<a href=https://shop.example.test/a>Shop</a>").email.html).toMatch(
      /^<a href="https:\/\/links\.example\.test\/c\/[A-Za-z0-9_.-]+">Shop<\/a>$/,
    );
  });

  it("uses the first href of a tag, as HTML parsers do", () => {
    const out = rewrite(
      '<a href="https://shop.example.test/a" href="https://evil.example.test/">x</a>',
    );
    expect(out.links).toEqual([{ index: 0, url: "https://shop.example.test/a" }]);
    expect(out.email.html).toContain('href="https://evil.example.test/"');
  });

  it("numbers a link by its position among all links with an href, so leaving one out never renumbers the rest", () => {
    const html = (second: string) =>
      `<a href="https://shop.example.test/a">A</a><a href="mailto:x@example.test">m</a>` +
      `<a href="https://shop.example.test/b"${second}>B</a><a href="https://shop.example.test/c">C</a>`;
    expect(rewrite(html("")).links.map((l) => l.index)).toEqual([0, 2, 3]);
    const optedOut = rewrite(html(" data-cl-no-track"));
    expect(optedOut.links).toEqual([
      { index: 0, url: "https://shop.example.test/a" },
      { index: 3, url: "https://shop.example.test/c" },
    ]);
    expect(optedOut.skipped).toEqual([
      { reason: "not_http", index: 1, url: null },
      { reason: "opted_out", index: 2, url: "https://shop.example.test/b" },
    ]);
    expect(trackedIn(optedOut.email.html!).map((t) => t?.linkIndex)).toEqual([0, 3]);
  });

  it("gives a link the same number whether or not its href reads as a URL, so a template tag that renders to one never shifts the links after it", () => {
    const html = (first: string) =>
      `<a href="${first}">A</a><a href>B</a><a name="x">C</a><a href="https://shop.example.test/b">D</a>`;
    expect(rewrite(html("{{ url }}")).links).toEqual([
      { index: 2, url: "https://shop.example.test/b" },
    ]);
    expect(rewrite(html("https://shop.example.test/a")).links).toEqual([
      { index: 0, url: "https://shop.example.test/a" },
      { index: 2, url: "https://shop.example.test/b" },
    ]);
  });

  it("lists the links without a tracking origin, so reports can number them while tracking is off", () => {
    const listed = findTrackableLinks(
      '<a href="https://links.example.test/c/abc">A</a><a href="https://shop.example.test/b">B</a>',
      linkOrigins({ appOrigin: APP, trackingOrigin: null }),
    );
    expect(listed.links).toEqual([
      { index: 0, url: "https://links.example.test/c/abc" },
      { index: 1, url: "https://shop.example.test/b" },
    ]);
  });

  it("returns an email without an HTML part unchanged, and tracks nothing", () => {
    const email = { text: "See https://shop.example.test/a" };
    const out = rewriteTrackedLinks(email, tracking, message);
    expect(out.email).toEqual(email);
    expect(out.links).toEqual([]);
  });

  it("is deterministic: the same message gets the same links", () => {
    const html = '<a href="https://shop.example.test/a">Shop</a>';
    expect(rewrite(html).email.html).toBe(rewrite(html).email.html);
  });
});

describe("rule: only the HTML part is rewritten", () => {
  it("leaves the text part byte for byte, links included", () => {
    const text = 'Shop: https://shop.example.test/a\n<a href="https://shop.example.test/b">b</a>';
    const out = rewriteTrackedLinks(
      { text, html: '<a href="https://shop.example.test/a">Shop</a>' },
      tracking,
      message,
    );
    expect(out.email.text).toBe(text);
  });
});

describe("rule: unsubscribe links are never rewritten", () => {
  const unsubscribe = oneClickUnsubscribeUrl(APP, "prj_1", "msg_abc", "cl_unsub_fake");

  it("leaves the List-Unsubscribe headers exactly as they are", () => {
    const headers = listUnsubscribeHeaders(unsubscribe);
    const out = rewriteTrackedLinks(
      { text: "t", html: '<a href="https://shop.example.test/a">Shop</a>', headers },
      tracking,
      message,
    );
    expect(out.email.headers).toBe(headers);
    expect(out.email.headers).toEqual({
      "List-Unsubscribe": `<${unsubscribe}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });

  it("leaves an unsubscribe link in the body as it is", () => {
    const html = `<a href="${unsubscribe}">Unsubscribe</a>`;
    const out = rewrite(html);
    expect(out.email.html).toBe(html);
    expect(out.links).toEqual([]);
    expect(reasons(html)).toEqual(["unsubscribe_link"]);
  });

  it.each([
    "https://app.example.test/u/prj_1/msg_abc/tok",
    "https://APP.example.test/u/prj_1/msg_abc/tok",
    "https://app.example.test:443/u/x",
    "https://app.example.test/u/",
    "https://app.example.test/u",
    "https://app.example.test//u/x",
    "https://app.example.test/./u/x",
    "https://app.example.test/a/../u/x",
    "https://app.example.test/%75/x",
    "https://app.example.test/U/x",
    "http://app.example.test/u/x",
    "https://app.example.test:8443/u/x",
    "https://app.example.test./u/x",
  ])("leaves %s, any spelling of a link under /u/ on the app's host, as it is", (href) => {
    const html = `<a href="${href}">Unsubscribe</a>`;
    expect(rewrite(html).email.html).toBe(html);
  });

  it("still tracks other links of the app's origin", () => {
    expect(rewrite('<a href="https://app.example.test/upgrade">Upgrade</a>').links).toHaveLength(1);
    expect(rewrite('<a href="https://shop.example.test/u/x">Shop</a>').links).toHaveLength(1);
  });
});

describe("rule: a link whose visible text is itself a URL is not rewritten", () => {
  it.each([
    "https://shop.example.test/a",
    "http://shop.example.test",
    "shop.example.test",
    "shop.example.test/pricing",
    "www.shop.example.test",
    "  https://shop.example.test/a  ",
    "<b>https://shop.</b>example.test/a",
    "https://shop.example.test/a?x=1&amp;y=2",
    "shop&#46;example&#x2e;test",
    "https://shop.exam\u200bple.test",
    "shop.exam\u200bple.test",
    "www\u200b.shop.example.test",
    "shop\u00ad.example.test",
    "HTTPS://SHOP.EXAMPLE.TEST",
    "\u4f8b\u3048.jp",
    "b\u00fccher.example",
    "shop.example.test.",
    "(shop.example.test)",
    "&lt;https://shop.example.test/a&gt;",
    "shop.example.test/pricing,",
    // Names that read as domains are left too: the rule errs toward not tracking.
    "Node.js",
    "README.md",
  ])("leaves a link with the text %j", (text) => {
    const html = `<a href="https://shop.example.test/a">${text}</a>`;
    expect(rewrite(html).email.html).toBe(html);
    expect(reasons(html)).toEqual(["link_text_is_url"]);
  });

  it.each([
    "Shop",
    "Read more.",
    "See our pricing",
    "v2.0",
    "",
    "e.g. this",
    "9.99",
    "<img src='x.png'>",
    "Read about it on shop.example.test today",
  ])("rewrites a link with the text %j", (text) => {
    expect(rewrite(`<a href="https://shop.example.test/a">${text}</a>`).links).toHaveLength(1);
  });

  it("is the named predicate linkTextIsUrl", () => {
    expect(linkTextIsUrl("shop.example.test/pricing")).toBe(true);
    expect(linkTextIsUrl("Our pricing")).toBe(false);
  });
});

describe("links that are never rewritten", () => {
  it.each<[string, LinkSkipReason]>([
    ['<a href="mailto:someone@example.test">x</a>', "not_http"],
    ['<a href="tel:+15550100">x</a>', "not_http"],
    ['<a href="#top">x</a>', "not_http"],
    ['<a href="/relative">x</a>', "not_http"],
    ['<a href="//shop.example.test/a">x</a>', "not_http"],
    ['<a href="javascript:alert(1)">x</a>', "not_http"],
    ['<a href="java&#115;cript:alert(1)">x</a>', "not_http"],
    ['<a href="data:text/html,x">x</a>', "not_http"],
    ['<a href="ftp://shop.example.test/">x</a>', "not_http"],
    ['<a href="">x</a>', "not_http"],
    ["<a href>x</a>", "not_http"],
    ['<a href="{{ url }}">x</a>', "not_http"],
    ['<a href="https://shop.example.test/a" data-cl-no-track>x</a>', "opted_out"],
    ['<a DATA-CL-NO-TRACK="" href="https://shop.example.test/a">x</a>', "opted_out"],
    ['<a href="https://links.example.test/c/abc">x</a>', "already_tracked"],
    ['<a href="https://user:pw@shop.example.test/">x</a>', "ambiguous_href"],
    ['<a href="https://@shop.example.test/">x</a>', "ambiguous_href"],
    ['<a href="https://shop.example.test\\@evil.example.test/">x</a>', "ambiguous_href"],
    ['<a href="https://shop.example.test/a\nb">x</a>', "ambiguous_href"],
    ['<a href="https://shop.exa&Tab;mple.test/">x</a>', "ambiguous_href"],
    ['<a href="https://shop.example.test/?a=1&copy;2">x</a>', "ambiguous_href"],
    ['<a href="https://shop.example.test/?a=1&copy">x</a>', "ambiguous_href"],
    ['<a href="https://shop.example.test/?a=1&copy_x=2">x</a>', "ambiguous_href"],
    ['<a href="https://shop.example.test/?a=1&amp_x=2">x</a>', "ambiguous_href"],
    ['<a href="https://shop.example.test/?a=1&not.x">x</a>', "ambiguous_href"],
    ['<a href="https://shop.example.test/?a=1&#0;">x</a>', "ambiguous_href"],
    ['<a href="https://shop.example.test/?a=&#xD800;">x</a>', "ambiguous_href"],
    ['<a href="https://">x</a>', "ambiguous_href"],
    ['<a href="https://shop.example.test&quot;x/">x</a>', "ambiguous_href"],
    ["<a href='https://shop.example.test\"onclick=x/'>x</a>", "ambiguous_href"],
    ['<a href="https://shop.example.test<b>/">x</a>', "ambiguous_href"],
    ['<a href="https://shop.example.test/?email=someone@example.test">x</a>', "url_holds_address"],
    [
      '<a href="https://shop.example.test/?email=someone%40example.test">x</a>',
      "url_holds_address",
    ],
    ['<a href="https://shop.example.test/u/someone%2540example.test">x</a>', "url_holds_address"],
    ['<a href="https://shop.example.test/?e=someone%40example%2Etest">x</a>', "url_holds_address"],
    ['<a href="https://shop.example.test/?e=someone@ex\u00e4mple.test">x</a>', "url_holds_address"],
    [`<a href="https://shop.example.test/${"a".repeat(2000)}">x</a>`, "url_too_long"],
  ])("leaves %s as it is: %s", (html, reason) => {
    const out = rewrite(html);
    expect(out.email.html).toBe(html);
    expect(out.links).toEqual([]);
    expect(reasons(html)).toEqual([reason]);
  });

  it("keeps `&name=` in a query, which HTML does not read as a character reference in an attribute", () => {
    const out = rewrite('<a href="https://shop.example.test/?a=1&copy=2&lt=3&amp=4">x</a>');
    expect(out.links).toEqual([
      { index: 0, url: "https://shop.example.test/?a=1&copy=2&lt=3&amp=4" },
    ]);
  });

  it("tracks the first links up to the cap and leaves the rest", () => {
    const html = Array.from(
      { length: MAX_TRACKED_LINKS + 2 },
      (_, i) => `<a href="https://shop.example.test/${i}">l${i}</a>`,
    ).join("");
    const out = rewrite(html);
    expect(out.links).toHaveLength(MAX_TRACKED_LINKS);
    expect(out.email.html).toContain(`<a href="https://shop.example.test/${MAX_TRACKED_LINKS}">`);
    expect(reasons(html)).toEqual(["too_many_links", "too_many_links"]);
  });

  it("tracks the link numbered 9,999, the highest index a token holds", () => {
    const html = "<a href>x</a>".repeat(9_999) + '<a href="https://shop.example.test/a">A</a>';
    expect(rewrite(html).links).toEqual([{ index: 9_999, url: "https://shop.example.test/a" }]);
  });

  it("leaves every link numbered above 9,999", () => {
    const html = "<a href>x</a>".repeat(10_000) + '<a href="https://shop.example.test/a">A</a>';
    const out = rewrite(html);
    expect(out.links).toEqual([]);
    expect(out.skipped.at(-1)).toEqual({
      reason: "too_many_links",
      index: 10_000,
      url: "https://shop.example.test/a",
    });
  });

  it("puts no address, customer ID, or other field into a token: only the link's own URL", () => {
    const out = rewriteTrackedLinks(
      {
        text: "t",
        html: '<a href="https://shop.example.test/a">Shop</a>',
        to: "someone@example.test",
        from: "sender@example.test",
        subject: "Hello someone",
      } as { text: string; html: string },
      tracking,
      message,
    );
    const token = out.email.html!.match(/\/c\/([^"]+)"/)![1]!;
    const payload = Buffer.from(token.split(".")[0]!, "base64url").toString("utf8");
    expect(Object.keys(JSON.parse(payload) as object).sort()).toEqual([
      "kid",
      "link_index",
      "message_id",
      "project_id",
      "t",
      "url",
    ]);
    expect(payload).not.toContain("someone");
    expect(payload).not.toContain("sender");
  });
});

describe("link numbering is a fixed function of the HTML", () => {
  // Reports turn a recorded link_index back into a URL by numbering the
  // version's HTML again (ADR 0055). Changing this list renumbers links of mail
  // already sent: it needs a new ADR.
  it("numbers the links of a realistic email exactly so", () => {
    const html = `<!doctype html><html><head><style>a{color:red}</style></head><body>
<!--[if mso]><table><tr><td><a href="https://shop.example.test/mso">MSO</a></td></tr></table><![endif]-->
<a href="https://shop.example.test/"><img src="https://shop.example.test/logo.png" alt="Shop"></a>
<p>Hello, <a href="https://shop.example.test/sale?utm=mail&amp;x=1">see the sale</a>.</p>
<a name="anchor">no href</a>
<a href="mailto:help@example.test">Write to us</a>
<a href="{{ account_url }}">Your account</a>
<svg><a href="https://shop.example.test/svg">in svg</a></svg>
<a href="https://shop.example.test/docs" data-cl-no-track>Docs</a>
<a href="https://shop.example.test/blog">shop.example.test/blog</a>
<a href="https://app.example.test/u/prj_1/msg_abc/tok">Unsubscribe</a>
<script><!-- </script><a href="https://shop.example.test/after-script">after</a>
</body></html>`;
    const { links, skipped } = findTrackableLinks(html, rules);
    const numbered = [
      ...links.map((l) => [l.index, l.url, "rewritten"]),
      ...skipped.map((s) => [s.index, s.url, s.reason]),
    ].sort((a, b) => (a[0] as number) - (b[0] as number));
    expect(numbered).toEqual([
      [0, "https://shop.example.test/", "rewritten"],
      [1, "https://shop.example.test/sale?utm=mail&x=1", "rewritten"],
      [2, null, "not_http"],
      [3, null, "not_http"],
      [4, "https://shop.example.test/docs", "opted_out"],
      [5, "https://shop.example.test/blog", "link_text_is_url"],
      [6, "https://app.example.test/u/prj_1/msg_abc/tok", "unsubscribe_link"],
    ]);
  });
});

describe("reading HTML without being fooled", () => {
  it.each([
    '<!-- <a href="https://shop.example.test/a">x</a> -->',
    '<!--x <a href="https://shop.example.test/a">x</a> --!>',
    "<script>var s = '<a href=\"https://shop.example.test/a\">x</a>';</script>",
    '<style>a::after { content: "<a href=\\"https://shop.example.test/a\\">" }</style>',
    '<textarea><a href="https://shop.example.test/a">x</a></textarea>',
    '<title><a href="https://shop.example.test/a">x</a></title>',
    "<img alt=\"<a href='https://shop.example.test/a'>x</a>\">",
    "<img alt='<a href=\"https://shop.example.test/a\">x</a>'>",
    "<p title='<a href=\"https://shop.example.test/a\">'>x</p>",
    '<![CDATA[<a href="https://shop.example.test/a">]]',
    '<a href="https://shop.example.test/a"',
    '<a href="https://shop.example.test/a',
    '<abbr href="https://shop.example.test/a">x</abbr>',
    '<area href="https://shop.example.test/a">',
    '<link href="https://shop.example.test/a.css">',
    '<a data-href="https://shop.example.test/a">x</a>',
    '<a xhref="https://shop.example.test/a">x</a>',
    '< a href="https://shop.example.test/a">x</a>',
    '<a-href="https://shop.example.test/a">x</a>',
    '<plaintext><a href="https://shop.example.test/a">x</a>',
    '<script><!-- </script> --><a href="x">',
    '<svg><a href="https://shop.example.test/a">x</a></svg>',
    '<SVG viewBox="0 0 1 1"><g><a href="https://shop.example.test/a">x</a></g></SVG>',
    '<svg><svg></svg><a href="https://shop.example.test/a">x</a></svg>',
    '<math><mi><a href="https://shop.example.test/a">x</a></mi></math>',
    '<svg><![CDATA[ x > <a href="https://shop.example.test/a">y</a> ]]></svg>',
    '<svg><!-- </svg> --><a href="https://shop.example.test/a">x</a></svg>',
    '<svg><![CDATA[ </svg> ]]><a href="https://shop.example.test/a">x</a></svg>',
    '<svg a=b/><a href="https://shop.example.test/a">x</a></svg>',
    '<svg><!x </svg><a href="https://shop.example.test/a">x</a>',
    '<svg><?x </svg><a href="https://shop.example.test/a">x</a>',
    '<svg><g title="</svg>"><a href="https://shop.example.test/a">x</a></g></svg>',
  ])("rewrites nothing in %s", (html) => {
    expect(rewrite(html).email.html).toBe(html);
  });

  it("resumes after a comment, a raw-text element, and a quoted `>`", () => {
    for (const html of [
      '<!-- c --><a href="https://shop.example.test/a">x</a>',
      '<!----><a href="https://shop.example.test/a">x</a>',
      '<!--><a href="https://shop.example.test/a">x</a>',
      '<!---><a href="https://shop.example.test/a">x</a>',
      '<!-- a --!><a href="https://shop.example.test/a">x</a>',
      '<script>if (a < b) {}</script><a href="https://shop.example.test/a">x</a>',
      '<style>p > a {}</style ><a href="https://shop.example.test/a">x</a>',
      '<STYLE>x</sTyLe><a href="https://shop.example.test/a">x</a>',
      '<p title="a > b"><a href="https://shop.example.test/a">x</a></p>',
      '<!doctype html><a href="https://shop.example.test/a">x</a>',
      '<?xml version="1.0"?><a href="https://shop.example.test/a">x</a>',
      '</p attr=">"><a href="https://shop.example.test/a">x</a>',
      'a < b <a href="https://shop.example.test/a">x</a>',
      '<a/href="https://shop.example.test/a">x</a>',
      '<a title="</a>" href="https://shop.example.test/a">x</a>',
      '<svg><a href="https://shop.example.test/x">x</a></svg><a href="https://shop.example.test/a">x</a>',
      '<svg/><a href="https://shop.example.test/a">x</a>',
      '<math></math><a href="https://shop.example.test/a">x</a>',
      '<svg></ a="></svg>"<a href="https://shop.example.test/a">x</a>',
    ]) {
      expect(rewrite(html).links, html).toEqual([{ index: 0, url: "https://shop.example.test/a" }]);
    }
  });

  it("takes a link's text up to its end tag, the next link, or the end of the document", () => {
    expect(reasons('<a href="https://shop.example.test/a">shop.example.test')).toEqual([
      "link_text_is_url",
    ]);
    const nested = findTrackableLinks(
      '<a href="https://shop.example.test/a">Shop <a href="https://shop.example.test/b">shop.example.test</a>',
      rules,
    );
    expect(nested.links.map((l) => l.url)).toEqual(["https://shop.example.test/a"]);
    expect(nested.skipped.map((s) => s.reason)).toEqual(["link_text_is_url"]);
  });

  it("does not count text in comments or raw-text elements as link text", () => {
    expect(
      rewrite(
        '<a href="https://shop.example.test/a"><!-- shop.example.test -->Shop<style>x.y</style></a>',
      ).links,
    ).toHaveLength(1);
  });

  it("stays linear on hostile input", () => {
    const started = performance.now();
    rewrite("<!--x-->".repeat(12_500));
    rewrite("<!--x--!>".repeat(11_000));
    rewrite("<svg>".repeat(20_000));
    rewrite("<svg></svg>".repeat(9_000));
    rewrite("<svg>" + "<svg ".repeat(20_000));
    rewrite("<svg>" + "</svg ".repeat(15_000));
    rewrite("<math>" + "<math x".repeat(12_000));
    rewrite(`<a href="https://shop.example.test/a">x${"!".repeat(90_000)}x</a>`);
    rewrite("<a ".repeat(50_000));
    rewrite("<!--".repeat(50_000));
    rewrite('<a href="'.repeat(50_000));
    rewrite(`<a ${"x=y ".repeat(50_000)}>`);
    rewrite("<script>".repeat(50_000));
    rewrite(`<a href="https://shop.example.test/a">${"&".repeat(100_000)}</a>`);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("never throws, whatever the input", () => {
    for (const html of [
      "<",
      "<a",
      "<a ",
      "<a href",
      "<a href=",
      "<a href='",
      "</",
      "<!",
      "<!-",
      "&",
      "\u0000<a\u0000>",
    ]) {
      expect(() => rewrite(html)).not.toThrow();
      expect(rewrite(html).email.html).toBe(html);
    }
  });

  it("refuses a tracking origin on the app's host, which must be a host of its own (ADR 0055)", () => {
    for (const trackingOrigin of ["https://app.example.test", "http://app.example.test:8080"]) {
      expect(() =>
        linkTracking({ keys, trackingOrigin, appOrigin: APP, otherServedOrigins: [] }),
      ).toThrow();
    }
  });

  it("refuses a tracking origin on any other host the installation serves, such as the API's or MCP's (#145)", () => {
    const otherServedOrigins = ["https://api.example.test", "https://mcp.example.test"];
    for (const trackingOrigin of [
      "https://api.example.test",
      "https://api.example.test.",
      "http://mcp.example.test:8443",
    ]) {
      expect(() =>
        linkTracking({ keys, trackingOrigin, appOrigin: APP, otherServedOrigins }),
      ).toThrow(
        new TrackingSettingError(
          "TRACKING_ORIGIN",
          "must be on a host of its own, not the app, API, or MCP host",
        ),
      );
    }
    expect(
      linkTracking({ keys, trackingOrigin: TRACK, appOrigin: APP, otherServedOrigins }).origins
        .trackingOrigin,
    ).toBe(TRACK);
  });

  it("refuses a message ID a token cannot hold before rewriting anything", () => {
    expect(() =>
      rewriteTrackedLinks({ text: "t", html: "<p>no links</p>" }, tracking, {
        projectId: "prj_1",
        messageId: "msg é",
      }),
    ).toThrow();
  });

  it("refuses a tracking origin that is not an origin, so a path or a quote cannot enter the href", () => {
    for (const trackingOrigin of [
      "https://links.example.test/x",
      'https://links.example.test"',
      "links.example.test",
      "javascript:x",
    ]) {
      expect(() =>
        linkTracking({ keys, trackingOrigin, appOrigin: APP, otherServedOrigins: [] }),
      ).toThrow();
      expect(() => linkOrigins({ trackingOrigin, appOrigin: APP })).toThrow();
    }
    expect(() => linkOrigins({ trackingOrigin: null, appOrigin: "app.example.test" })).toThrow();
  });
});

describe("tracking a send step's html with its variables filled in (ADR 0072)", () => {
  const version =
    '<a href="https://shop.example.test/?e={{ customer.email }}">mine</a> ' +
    '<a href="https://shop.example.test/p?plan={{ customer.plan }}">plan</a>';
  const filledEmail = renderEmail(
    { subject: "s", body: "b", html: version },
    {
      customer: { id: "c_1", email: "ada@example.test", attributes: { plan: "a=b" } },
      event: null,
    },
  ) as RenderedEmail;
  const filled = filledEmail.html!;

  it("skips a link whose filled-in URL holds an address, so no address enters a click token", () => {
    const out = rewrite(filled);
    expect(out.skipped).toContainEqual(
      expect.objectContaining({ index: 0, reason: "url_holds_address" }),
    );
    expect(out.email.html).toContain("ada@example.test");
    expect(trackedIn(out.email.html!).map((t) => t?.linkIndex)).toEqual([1]);
  });

  it("reads a large filled-in URL in linear time", () => {
    const html = `<a href="a${" ".repeat(2_000_000)}b">A</a>`;
    const started = performance.now();
    rewrite(html);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("judges a huge href and a huge link text on their start", () => {
    const skipped = (href: string, text: string) =>
      rewrite(`<a href="${href}">${text}</a>`).skipped.map((s) => s.reason);
    const quotes = "&quot;".repeat(80_000);
    expect(skipped(`https://s.example/?${quotes}`, "A")).toEqual(["url_too_long"]);
    expect(skipped(` \n https://s.example/?${quotes}`, "A")).toEqual(["url_too_long"]);
    expect(skipped(`a${quotes}`, "A")).toEqual(["not_http"]);
    // Text that starts as a URL is one; padding does not hide it, and prose stays prose.
    expect(skipped("https://s.example/", `https://s.example/${quotes}`)).toEqual([
      "link_text_is_url",
    ]);
    expect(skipped("https://s.example/", `${" ".repeat(50_000)}www.s.example`)).toEqual([
      "link_text_is_url",
    ]);
    expect(skipped("https://s.example/", `${"&nbsp;".repeat(50_000)}www.s.example`)).toEqual([
      "link_text_is_url",
    ]);
    expect(skipped("https://s.example/", "many words ".repeat(20_000))).toEqual([]);
    // A start that shows nothing, or only brackets and quotes, counts as a URL, whatever follows.
    expect(skipped("https://s.example/", `${"&nbsp;".repeat(5_000)}two words`)).toEqual([
      "link_text_is_url",
    ]);
    expect(skipped("https://s.example/", quotes)).toEqual(["link_text_is_url"]);
    // An href too long as written is not read, even one whose references decode to a short URL.
    const padded = `&#${"0".repeat(20_000)}65;`;
    expect(skipped(`https://s.example/${padded}`, "A")).toEqual(["url_too_long"]);
    expect(skipped(`https://s.example/${"&#x00041;".repeat(1_900)}`, "A")).toEqual([]);
  });

  it("tracks the escaped value as the URL it reads as, at the index reports give the version's link", () => {
    const out = rewrite(filled);
    expect(out.links).toEqual([{ index: 1, url: "https://shop.example.test/p?plan=a=b" }]);
    expect(findTrackableLinks(version, rules).links).toEqual([
      {
        index: 0,
        url: "https://shop.example.test/?e=%7B%7B%20customer.email%20%7D%7D",
      },
      {
        index: 1,
        url: "https://shop.example.test/p?plan=%7B%7B%20customer.plan%20%7D%7D",
      },
    ]);
  });
});
