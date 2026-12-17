// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  forgetToken,
  keepToken,
  keptToken,
  tokenFromFragment,
} from "../src/pages/invitations/invitation-token";

afterEach(() => {
  vi.restoreAllMocks();
  forgetToken();
  sessionStorage.clear();
});

describe("an invitation's token on its way through sign-in", () => {
  it("is read from the link's fragment only", () => {
    expect(tokenFromFragment("#token=cl_inv_abc")).toBe("cl_inv_abc");
    expect(tokenFromFragment("#token=")).toBeNull();
    expect(tokenFromFragment("")).toBeNull();
  });

  it("is kept in this tab until forgotten", () => {
    keepToken("cl_inv_abc");
    expect(sessionStorage.getItem("customer-lite.invitation-token")).toBe("cl_inv_abc");
    expect(keptToken()).toBe("cl_inv_abc");
    forgetToken();
    expect(keptToken()).toBeNull();
  });

  it("lasts while the page is open where storage refuses only the write", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    keepToken("cl_inv_abc");
    expect(keptToken()).toBe("cl_inv_abc");
  });

  it("prefers the latest token to an older one left in storage a write could not replace", () => {
    sessionStorage.setItem("customer-lite.invitation-token", "cl_inv_older");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    keepToken("cl_inv_newer");
    expect(keptToken()).toBe("cl_inv_newer");
  });

  it("lasts while the page is open where storage is blocked", () => {
    const blocked = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(blocked);
    keepToken("cl_inv_abc");
    expect(keptToken()).toBe("cl_inv_abc");
    forgetToken();
    expect(keptToken()).toBeNull();
  });
});
