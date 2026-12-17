// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// Read as text, to run it as the page does.
import page from "../public/email-frame.html?raw";
import frameScript from "../public/email-frame.js?raw";
import { EMAIL_FRAME_PATH } from "../src/ui/email-frame-path";

// The page a send step's preview shows the email's HTML in (ADR 0072). The dashboard embeds it
// with sandbox="allow-scripts"; its script takes the HTML from the dashboard by postMessage and
// shows it in an inner frame with every sandbox flag set. The Worker gives it its own policy
// (apps/workers/test/dashboard.test.ts); a real browser proves what the two sandboxes stop.

function innerFrames(): HTMLIFrameElement[] {
  return [...document.body.querySelectorAll("iframe")];
}

beforeEach(() => {
  document.body.replaceChildren();
  new Function(frameScript)();
});

afterEach(() => document.body.replaceChildren());

describe("the email frame's page", () => {
  it("is the file the Worker serves at the frame's path", () => {
    expect(EMAIL_FRAME_PATH).toBe("/email-frame");
  });

  it("loads only its own script, a classic one, and nothing remote", () => {
    const scripts = [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts.map(([, attributes]) => attributes?.trim())).toEqual(['src="/email-frame.js"']);
    expect(scripts[0]?.[2]?.trim()).toBe("");
    expect(page).not.toMatch(/(src|href)="(https?:)?\/\//);
    expect(page).not.toMatch(/<link\b/);
  });
});

describe("the email frame's script", () => {
  it("makes one inner frame with every sandbox flag and no referrer", () => {
    const [frame, ...others] = innerFrames();
    expect(others).toEqual([]);
    expect(frame?.getAttribute("sandbox")).toBe("");
    expect(frame?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(frame?.getAttribute("title")).toBe("Email");
    expect(frame?.hasAttribute("src")).toBe(false);
  });

  it("shows the HTML its parent posts, as the frame's srcdoc", () => {
    window.dispatchEvent(
      new MessageEvent("message", { data: { html: "<p>Hi Ada</p>" }, source: window.parent }),
    );
    expect(innerFrames()[0]?.srcdoc).toBe("<p>Hi Ada</p>");
    window.dispatchEvent(
      new MessageEvent("message", { data: { html: "<p>Hi Bo</p>" }, source: window.parent }),
    );
    expect(innerFrames()[0]?.srcdoc).toBe("<p>Hi Bo</p>");
  });

  it("shows the email again when the inner frame loads anything but it, such as a blocked link", () => {
    const post = (html: string) =>
      window.dispatchEvent(new MessageEvent("message", { data: { html }, source: window.parent }));
    const frame = innerFrames()[0]!;
    post("<p>Hi Ada</p>");
    // The srcdoc's own load.
    frame.dispatchEvent(new Event("load"));
    frame.srcdoc = "";
    // A link followed in the frame: the page its policy left there loads instead.
    frame.dispatchEvent(new Event("load"));
    expect(frame.srcdoc).toBe("<p>Hi Ada</p>");
    // That load is the email's again, so it is not set once more.
    frame.srcdoc = "unchanged";
    frame.dispatchEvent(new Event("load"));
    expect(frame.srcdoc).toBe("unchanged");
  });

  it("ignores a message from any window but its parent", () => {
    const other = document.createElement("iframe");
    document.body.append(other);
    window.dispatchEvent(
      new MessageEvent("message", { data: { html: "<p>x</p>" }, source: other.contentWindow }),
    );
    window.dispatchEvent(new MessageEvent("message", { data: { html: "<p>x</p>" } }));
    expect(innerFrames()[0]?.srcdoc).toBe("");
  });

  it("ignores a message that holds no HTML", () => {
    for (const data of [null, "<p>x</p>", { html: 1 }, {}]) {
      window.dispatchEvent(new MessageEvent("message", { data, source: window.parent }));
    }
    expect(innerFrames()[0]?.srcdoc).toBe("");
  });
});
