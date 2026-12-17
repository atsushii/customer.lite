// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_CODE } from "../src/auth/fake-sign-in-client";
import { SignInError, type SignInClient } from "../src/auth/sign-in-client";
import { createSignUpTerms } from "../src/terms";
import { signUpTermsOfPage } from "../src/terms/sign-up-terms";
import {
  PRIVACY_URL_META_NAME,
  TERMS_URL_META_NAME,
  TERMS_VERSION_META_NAME,
} from "../src/terms/sign-up-terms-meta";
import { renderAt, stubClient, TEST_SESSION } from "./render";

// The Terms of Service at sign-up (ADR 0071, the maintainer's decision of 2026-11-30): where the
// installation asks for them, the sign-in page has one unticked box, "I agree to the Terms of
// Service and the Privacy Policy", before its actions. Neither action starts until it is ticked,
// and the sign-in carries the version it was ticked for, which the server records. There is no
// screen after sign-in.

const TERMS = {
  version: "2026-12-01",
  termsUrl: "https://site.example.test/terms",
  privacyUrl: "https://site.example.test/privacy",
};

const UNTICKED = "Tick the box to agree to the Terms of Service and the Privacy Policy.";

afterEach(() => {
  vi.unstubAllEnvs();
  document.head.querySelectorAll("meta").forEach((meta) => meta.remove());
});

/** A sign-in client whose code and Google steps succeed and are recorded. */
function recordingClient(overrides: Partial<SignInClient> = {}) {
  const requestCode = vi.fn<SignInClient["requestCode"]>(() => Promise.resolve());
  const verifyCode = vi.fn<SignInClient["verifyCode"]>(() => Promise.resolve(TEST_SESSION.user));
  const startGoogle = vi.fn<SignInClient["startGoogle"]>(() => Promise.resolve("#google"));
  const client = stubClient(null, { requestCode, verifyCode, startGoogle, ...overrides });
  return { client, requestCode, verifyCode, startGoogle };
}

const box = () =>
  screen.findByRole("checkbox", {
    name: /^I agree to the Terms of Service .*and the Privacy Policy .*\.$/,
  });

describe("the sign-in page, where the installation asks for Terms", () => {
  it("has one unticked box before its actions, linking to both pages", async () => {
    renderAt("/sign-in", { client: stubClient(null), terms: TERMS, googleSignIn: true });
    const agree = await box();
    expect(agree).not.toBeChecked();
    expect(agree).toBeRequired();
    const label = agree.closest("label")!;
    expect(within(label).getByRole("link", { name: /Terms of Service/ })).toHaveAttribute(
      "href",
      TERMS.termsUrl,
    );
    expect(within(label).getByRole("link", { name: /Privacy Policy/ })).toHaveAttribute(
      "href",
      TERMS.privacyUrl,
    );
    for (const name of ["Email me a code", "Continue with Google"]) {
      const action = screen.getByRole("button", { name });
      expect(agree.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // Not disabled: pressing it says what is missing, to a screen reader and an assistant too.
      expect(action).toBeEnabled();
    }
  });

  it.each(["Email me a code", "Continue with Google"])(
    "starts nothing from %s until the box is ticked, and says why at the box",
    async (name) => {
      const user = userEvent.setup();
      const { client, requestCode, startGoogle } = recordingClient();
      renderAt("/sign-in", { client, terms: TERMS, googleSignIn: true });
      await user.type(await screen.findByLabelText("Email"), "dev@example.test");
      await user.click(screen.getByRole("button", { name }));
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(UNTICKED);
      const agree = await box();
      expect(agree).toHaveFocus();
      expect(agree).toHaveAttribute("aria-invalid", "true");
      expect(agree).toHaveAccessibleDescription(UNTICKED);
      expect(requestCode).not.toHaveBeenCalled();
      expect(startGoogle).not.toHaveBeenCalled();

      await user.click(agree);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(agree).not.toHaveAttribute("aria-invalid");
    },
  );

  it("signs up with a code, sending the version the box was ticked for", async () => {
    const user = userEvent.setup();
    const { client, requestCode, verifyCode } = recordingClient();
    const view = renderAt("/sign-in?next=%2Fmessages", { client, terms: TERMS });
    await user.type(await screen.findByLabelText("Email"), "dev@example.test");
    await user.click(await box());
    await user.click(screen.getByRole("button", { name: "Email me a code" }));
    expect(requestCode).toHaveBeenCalledWith("dev@example.test", undefined);
    await user.type(await screen.findByLabelText("Code"), FAKE_CODE);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(verifyCode).toHaveBeenCalledWith("dev@example.test", FAKE_CODE, TERMS.version);
    await waitFor(() => expect(view.location()).toBe("/messages"));
  });

  it("starts Google with the version the box was ticked for, which its round trip carries", async () => {
    const user = userEvent.setup();
    const { client, startGoogle } = recordingClient();
    renderAt("/sign-in?next=%2Fmessages", { client, terms: TERMS, googleSignIn: true });
    await user.click(await box());
    await user.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(startGoogle).toHaveBeenCalledWith({
      callbackURL: "/sign-in?next=%2Fmessages",
      errorCallbackURL: "/sign-in?next=%2Fmessages",
      acceptedTermsVersion: TERMS.version,
    });
  });

  it("explains a sign-up the server refused because the Terms changed meanwhile", async () => {
    const user = userEvent.setup();
    const { client } = recordingClient({
      verifyCode: () => Promise.reject(new SignInError("terms_not_accepted")),
    });
    renderAt("/sign-in", { client, terms: TERMS });
    await user.type(await screen.findByLabelText("Email"), "dev@example.test");
    await user.click(await box());
    await user.click(screen.getByRole("button", { name: "Email me a code" }));
    await user.type(await screen.findByLabelText("Code"), FAKE_CODE);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The Terms of Service changed while this page was open. Reload the page, read them, and sign up again.",
    );
  });
  it("explains a Google sign-up the server refused because the Terms changed meanwhile", async () => {
    // Better Auth sends the browser back with the refusal's code (ADR 0071).
    // The page it comes back to has the current version already: no reload is asked for.
    renderAt("/sign-in?error=TERMS_NOT_ACCEPTED", { client: stubClient(null), terms: TERMS });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The Terms of Service changed. Read them, tick the box, and sign up again.",
    );
  });
});

describe("the sign-in page, where the installation asks for no Terms", () => {
  it("has no box, and signs in sending no version", async () => {
    const user = userEvent.setup();
    const { client, verifyCode } = recordingClient();
    renderAt("/sign-in", { client });
    await user.type(await screen.findByLabelText("Email"), "dev@example.test");
    await user.click(screen.getByRole("button", { name: "Email me a code" }));
    expect(screen.queryByRole("checkbox")).toBeNull();
    await user.type(await screen.findByLabelText("Code"), FAKE_CODE);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(verifyCode).toHaveBeenCalledWith("dev@example.test", FAKE_CODE, undefined);
  });
});

describe("the Terms the dashboard shows", () => {
  const name = (meta: string, content: string) => {
    const element = document.createElement("meta");
    element.name = meta;
    element.content = content;
    document.head.append(element);
  };

  it("are those the page names, in a production build", () => {
    vi.stubEnv("DEV", false);
    expect(createSignUpTerms()).toBeNull();
    name(TERMS_VERSION_META_NAME, TERMS.version);
    name(TERMS_URL_META_NAME, TERMS.termsUrl);
    name(PRIVACY_URL_META_NAME, TERMS.privacyUrl);
    expect(createSignUpTerms()).toEqual(TERMS);
  });

  it("are none unless the page names all three, with web addresses", () => {
    name(TERMS_VERSION_META_NAME, TERMS.version);
    name(TERMS_URL_META_NAME, TERMS.termsUrl);
    expect(signUpTermsOfPage()).toBeNull();
    name(PRIVACY_URL_META_NAME, "javascript:alert(1)");
    expect(signUpTermsOfPage()).toBeNull();
  });

  it("are example Terms in development, whose page the Worker does not serve", () => {
    vi.stubEnv("DEV", true);
    expect(createSignUpTerms()).toMatchObject({ version: expect.any(String) });
  });
});
