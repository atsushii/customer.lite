// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { closureMail, DEFAULT_PURGE_GRACE_DAYS, parsePurgeGraceDays } from "../src/index";

// The grace period's one rule for both targets, and the closure mail (ADR 0064).

describe("parsePurgeGraceDays", () => {
  it("is 7 days when unset or empty", () => {
    expect(DEFAULT_PURGE_GRACE_DAYS).toBe(7);
    expect(parsePurgeGraceDays(undefined)).toBe(7);
    expect(parsePurgeGraceDays("")).toBe(7);
  });

  it("takes a whole number of days from 0 to 14", () => {
    expect(parsePurgeGraceDays("0")).toBe(0);
    expect(parsePurgeGraceDays("3")).toBe(3);
    expect(parsePurgeGraceDays("14")).toBe(14);
  });

  it("refuses more than 14 days, and anything that is not a whole number", () => {
    for (const value of ["15", "30", "-1", "7.5", "1e1", " 7", "7 ", "0x7", "seven", "100"]) {
      expect(parsePurgeGraceDays(value), value).toBeNull();
    }
  });
});

describe("closureMail", () => {
  const workspace = {
    workspaceId: "wsp_a",
    name: "Acme",
    purgeAfter: Date.UTC(2026, 10, 8, 9, 30),
  };

  it("names the workspace and the purge date, and how to ask for a reopen", () => {
    const mail = closureMail({ contactUrl: "https://example.test/contact" }, workspace);
    expect(mail).toEqual({
      subject: 'Your workspace "Acme" has been closed',
      text: [
        "Hi,",
        "",
        'Your workspace "Acme" (wsp_a) has been closed. It no longer sends mail or runs workflows, no API key, session or assistant connection can use it, and it no longer appears in anyone\'s dashboard.',
        "",
        "Its data will be deleted for good after 8 Nov 2026, 09:30 UTC.",
        "",
        "If you didn't ask for this, or you want the workspace back as it was, please contact us before then:",
        "https://example.test/contact",
        "",
        "Please ask for it back rather than creating a new workspace: reopening it restores everything in it.",
        "",
        "Only the workspace's admins get this email; its other members aren't told.",
      ].join("\n"),
    });
  });

  it("says the workspace left every dashboard, to ask rather than start again, and who else is told", () => {
    const mail = closureMail({ contactUrl: null }, workspace);
    expect(mail.text).toContain("no longer appears in anyone's dashboard");
    expect(mail.text).toContain("rather than creating a new workspace");
    expect(mail.text).toContain("Only the workspace's admins get this email");
  });

  it("points to the operator without a contact link, and names the workspace by ID without a name", () => {
    const mail = closureMail({ contactUrl: null }, { ...workspace, name: "" });
    expect(mail.subject).toBe("Your workspace wsp_a has been closed");
    expect(mail.text).toContain("Your workspace (wsp_a) has been closed.");
    expect(mail.text).toContain("contact the operator of this service before then.");
  });
});
