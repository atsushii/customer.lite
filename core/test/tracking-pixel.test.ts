// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { linkTracking, trackingKeyRing, verifyOpenToken } from "../src/index";
import { addOpenPixel } from "../src/tracking/pixel";
import { OPEN_PATH_PREFIX, openUrl } from "../src/tracking/routes";

// Obviously fake test key, never a real secret.
const keys = trackingKeyRing([{ kid: "k1", secret: "test-only-fake-signing-key-one-0000000000" }]);
const tracking = linkTracking({
  keys,
  trackingOrigin: "https://track.example.test",
  appOrigin: "https://app.example.test",
  otherServedOrigins: [],
});
const message = { projectId: "prj_1", messageId: "msg_1" };

/** The pixel's token, read back from the HTML. */
function tokenOf(html: string): string {
  const src = /<img src="([^"]+)"/.exec(html)![1]!;
  expect(src.startsWith(`https://track.example.test${OPEN_PATH_PREFIX}`)).toBe(true);
  return src.slice(`https://track.example.test${OPEN_PATH_PREFIX}`.length);
}

describe("the open pixel (ADR 0046)", () => {
  it("is an invisible image whose token names the message and nothing else", () => {
    const { email, tracked } = addOpenPixel({ text: "Hi", html: "<p>Hi</p>" }, tracking, message);
    expect(tracked).toBe(true);
    const token = tokenOf(email.html!);
    expect(verifyOpenToken(keys, token)).toEqual(message);
    expect(email.html).toBe(
      `<p>Hi</p><img src="${openUrl("https://track.example.test", token)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">`,
    );
    expect(email.text).toBe("Hi");
  });

  it("goes just before the end of the body, so it stays inside the document", () => {
    const html = "<html><body><p>Hi</p></BODY>\n</html>";
    const { email } = addOpenPixel({ text: "Hi", html }, tracking, message);
    expect(email.html).toMatch(/^<html><body><p>Hi<\/p><img [^>]+><\/BODY>\n<\/html>$/);
  });

  it("goes before the last end of the body, never inside a tag that only starts like it", () => {
    const html = "<body><p>a</p></body><body><p>b</p></body><bodyx></bodyx>";
    const { email } = addOpenPixel({ text: "Hi", html }, tracking, message);
    expect(email.html).toMatch(
      /^<body><p>a<\/p><\/body><body><p>b<\/p><img [^>]+><\/body><bodyx><\/bodyx>$/,
    );
  });

  it("goes before the end of the body after text whose lower case is longer, as İ's is", () => {
    const html = "<p>İstanbul</p></body></html>";
    const { email } = addOpenPixel({ text: "Hi", html }, tracking, message);
    expect(email.html).toMatch(/^<p>İstanbul<\/p><img [^>]+><\/body><\/html>$/);
  });

  it.each([
    ["a space", "<p>a</p></body ><p>b</p>", "<p>a</p>", "</body ><p>b</p>"],
    ["a slash", "<p>a</p></body/>", "<p>a</p>", "</body/>"],
    ["the end of the HTML", "<p>a</p></body", "<p>a</p>", "</body"],
  ])("takes </body followed by %s for the end of the body", (_case, html, before, after) => {
    const { email } = addOpenPixel({ text: "Hi", html }, tracking, message);
    expect(email.html!.startsWith(before + "<img ")).toBe(true);
    expect(email.html!.endsWith(">" + after)).toBe(true);
  });

  it.each([
    [
      "a comment",
      "<p>a</p></body><!-- old footer </body> -->",
      "<p>a</p>",
      "</body><!-- old footer </body> -->",
    ],
    [
      "an Outlook conditional",
      "<p>a</p></body><!--[if mso]></body><![endif]-->",
      "<p>a</p>",
      "</body><!--[if mso]></body><![endif]-->",
    ],
    [
      "a script",
      "<p>a</p></body><script>var s = '</body>'</script>",
      "<p>a</p>",
      "</body><script>var s = '</body>'</script>",
    ],
  ])(
    "never takes an end of the body inside %s, where the image would never load",
    (_case, html, before, after) => {
      const { email } = addOpenPixel({ text: "Hi", html }, tracking, message);
      expect(email.html!.startsWith(before + "<img ")).toBe(true);
      expect(email.html!.endsWith(">" + after)).toBe(true);
    },
  );

  it.each([
    ["a comment that holds a >", "<p>a</p><!-- a>"],
    ["a comment that holds an end of the body", "<p>a</p><!-- </body> x>"],
    ["a processing instruction", "<p>a</p><?php echo"],
    ["a bogus comment", "<p>a</p></ x"],
    ["an end tag opened at the very end", "<p>a</p></"],
  ])("goes before %s that runs unclosed to the end, never into it", (_case, html) => {
    const { email } = addOpenPixel({ text: "Hi", html }, tracking, message);
    expect(email.html!.startsWith("<p>a</p><img ")).toBe(true);
    expect(email.html!.endsWith(">" + html.slice("<p>a</p>".length))).toBe(true);
  });

  it("takes a tag whose name only starts with body for no end of the body", () => {
    const html = "<p>a</p></body-x>";
    const { email } = addOpenPixel({ text: "Hi", html }, tracking, message);
    expect(email.html).toMatch(/^<p>a<\/p><\/body-x><img [^>]+>$/);
  });

  it("finds the end of the body in time linear in the HTML, however many times it appears", () => {
    // A quadratic search took over a second on HTML like this (#204 review).
    addOpenPixel({ text: "Hi", html: "<p>warm up</p>" }, tracking, message);
    const html = "</body>".repeat(30_000);
    const started = performance.now();
    const { email } = addOpenPixel({ text: "Hi", html }, tracking, message);
    // gstack-timing-ok: the quadratic search took seconds here; a linear one takes milliseconds.
    expect(performance.now() - started).toBeLessThan(1000);
    expect(email.html!.endsWith("</body>")).toBe(true);
    expect(email.html!.indexOf("<img ")).toBe(html.length - "</body>".length);
  });

  it("is added to no text-only email", () => {
    const email = { text: "Hi" };
    expect(addOpenPixel(email, tracking, message)).toEqual({ email, tracked: false });
  });

  it("refuses a message ID that is not a generated ID, before any work", () => {
    expect(() =>
      addOpenPixel({ text: "Hi", html: "<p>Hi</p>" }, tracking, { ...message, messageId: "a/b" }),
    ).toThrow();
  });
});
