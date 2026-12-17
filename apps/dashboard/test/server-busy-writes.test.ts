// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  createKeyRefusal,
  createProjectRefusal,
  revokeRefusal as revokeKeyRefusal,
} from "../src/pages/api-keys/refusals";
import {
  changeRefusal as memberChangeRefusal,
  inviteRefusal,
  mayHaveIssued,
  revokeRefusal as invitationRevokeRefusal,
} from "../src/pages/members/refusals";
import { writeRefusal } from "../src/pages/sending-domains/refusals";
import { changeRefusal as trackingRefusal } from "../src/pages/tracking/refusals";
import {
  createRefusal,
  deleteRefusal,
  rotateRefusal,
  updateRefusal,
} from "../src/pages/webhooks/refusals";
import {
  activationRefusal,
  saveRefusal,
  trackingChangeRefusal,
} from "../src/pages/workflows/refusals";
import { SERVER_BUSY_UNCHANGED_TEXT, serverBusy } from "./server-busy";

// A busy server rolled the change back (ADR 0079), so each write says, with one sentence, that
// nothing changed and to try again, never that it may have been made or could not be reached.
describe("what a write says when the server is busy", () => {
  it.each([
    ["a workflow save", () => saveRefusal(serverBusy())],
    ["a project", () => createProjectRefusal(serverBusy())],
    ["a new API key", () => createKeyRefusal(serverBusy())],
    ["an API key's revoke", () => revokeKeyRefusal(serverBusy())],
    ["a member's role change or removal", () => memberChangeRefusal(serverBusy())],
    ["an invitation's revoke", () => invitationRevokeRefusal(serverBusy())],
    ["an invitation", () => inviteRefusal(serverBusy(), "ada@example.test")],
    ["the project's tracking", () => trackingRefusal(serverBusy())],
    ["a new webhook endpoint", () => createRefusal(serverBusy())],
    ["a webhook endpoint's edit", () => updateRefusal(serverBusy())],
    ["a webhook endpoint's delete", () => deleteRefusal(serverBusy())],
    ["a signing secret's rotation", () => rotateRefusal(serverBusy(), "abcd")],
  ])("%s", (_, said) => {
    expect(said()).toBe(SERVER_BUSY_UNCHANGED_TEXT);
  });

  it("a workflow's activation, which Try again starts again", () => {
    expect(activationRefusal(serverBusy())).toEqual({
      message: SERVER_BUSY_UNCHANGED_TEXT,
      retry: true,
    });
  });

  it("a workflow's tracking, which it need not read again", () => {
    expect(trackingChangeRefusal(serverBusy())).toEqual({
      message: SERVER_BUSY_UNCHANGED_TEXT,
      unknown: false,
    });
  });

  it.each(["add", "check", "remove"] as const)("a sending domain's %s, with its code", (kind) => {
    expect(writeRefusal(kind, serverBusy())).toEqual({
      text: SERVER_BUSY_UNCHANGED_TEXT,
      code: "temporarily_unavailable",
      byHand: false,
    });
  });

  it("an invitation, whose pending list is read again: it may be issued before a later step is busy", () => {
    expect(mayHaveIssued(serverBusy())).toBe(true);
  });
});
