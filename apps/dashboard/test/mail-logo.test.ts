// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
import { describe, expect, it } from "vitest";
// Read as a data URL, as the logo test reads the favicon as text.
import dataUrl from "../public/mail-logo.png?inline";

// The logo at the end of every system mail (ADR 0029's amendment of 2026-12-02): white marks on
// the cobalt square, so it reads the same in a light or dark mail client. The Worker serves it on
// APP_ORIGIN at /mail-logo.png (composition/src/config.ts, MAIL_LOGO_PATH).

const png = Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), (c) => c.charCodeAt(0));
const view = new DataView(png.buffer);

/** The PNG's chunk types, in order. */
function chunks(): string[] {
  const types: string[] = [];
  for (let at = 8; at < png.length; at += 12 + view.getUint32(at)) {
    types.push(String.fromCharCode(...png.subarray(at + 4, at + 8)));
  }
  return types;
}

describe("the mail logo", () => {
  it("is a 120 px square PNG, sharp at the sign-off's 28 px on any screen", () => {
    expect(dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([120, 120]);
  });

  it("carries no metadata a public file should not, such as EXIF or text", () => {
    expect(chunks().filter((type) => ["eXIf", "tEXt", "iTXt", "zTXt"].includes(type))).toEqual([]);
  });
});
