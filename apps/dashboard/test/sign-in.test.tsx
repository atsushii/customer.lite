// SPDX-License-Identifier: AGPL-3.0-only
import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { AuthError, createAuthClient, type AuthErrorCode } from "@customer-lite/api-client";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { createFakeSignInClient, FAKE_CODE } from "../src/auth/fake-sign-in-client";
import { SESSION_READ_INTERVAL_MS, SessionProvider, useSession } from "../src/auth/session";
import {
  SignInError,
  type SignInClient,
  type SignInErrorCode,
  type SignInRefusal,
} from "../src/auth/sign-in-client";
import { createGoogleSignIn, createSignInClient } from "../src/auth";
import { GOOGLE_SIGN_IN_META_NAME } from "../src/auth/google-sign-in-meta";
import { returnPath, signInPath } from "../src/auth/sign-in-path";
import { ACCEPT_INVITATION_PATH } from "../src/pages/invitations/paths";
import { SOURCE_URL_META_NAME } from "../src/help-links-meta";
import {
  addPageMeta,
  deferred,
  leaveThenAnswer,
  precedes,
  removePageMeta,
  renderAt,
  stubClient,
  stubWorkspaces,
  TEST_SESSION,
} from "./render";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  sessionStorage.clear();
  removePageMeta();
});

async function requestCode(user: ReturnType<typeof userEvent.setup>, email: string) {
  await user.type(await screen.findByLabelText("Email"), email);
  await user.click(screen.getByRole("button", { name: "Email me a code" }));
  return screen.findByLabelText("Code");
}

describe("sign-in with an email code", () => {
  it("sends a signed-out viewer to sign-in, then back to the page they asked for", async () => {
    const user = userEvent.setup();
    const view = renderAt("/workflows?sort=name#top", { client: createFakeSignInClient() });
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(view.location()).toBe("/sign-in?next=%2Fworkflows%3Fsort%3Dname%23top");

    const code = await requestCode(user, "dev@example.test");
    expect(screen.getByText("dev@example.test")).toBeInTheDocument();
    await user.type(code, FAKE_CODE);
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Workflows" })).toBeInTheDocument();
    expect(view.location()).toBe("/workflows?sort=name#top");
    expect(screen.getByText("dev@example.test")).toBeInTheDocument();
  });

  it("explains a wrong code, and after 3 refuses the code even when right", async () => {
    const user = userEvent.setup();
    renderAt("/", { client: createFakeSignInClient() });
    const code = await requestCode(user, "dev@example.test");
    const attempts = [
      ["000000", "That code is not right. Check it and try again."],
      ["000000", "That code is not right. Check it and try again."],
      ["000000", "That code is not right. Check it and try again."],
      [FAKE_CODE, "Too many wrong codes. Send another code."],
    ];
    for (const [attempt, expected] of attempts) {
      await user.clear(code);
      await user.type(code, attempt!);
      await user.click(screen.getByRole("button", { name: "Sign in" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(expected!);
    }

    await user.click(screen.getByRole("button", { name: "Send another code" }));
    expect(await screen.findByRole("status")).toHaveTextContent("We sent a new code.");
    expect(screen.queryByRole("alert")).toBeNull();
    await user.clear(screen.getByLabelText("Code"));
    await user.type(screen.getByLabelText("Code"), FAKE_CODE);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
  });

  it("goes back to the email step", async () => {
    const user = userEvent.setup();
    renderAt("/", { client: createFakeSignInClient() });
    await requestCode(user, "dev@example.test");
    await user.click(screen.getByRole("button", { name: "Use a different email" }));
    expect(screen.getByLabelText("Email")).toHaveValue("dev@example.test");
  });

  it("explains an expired code", async () => {
    const user = userEvent.setup();
    const client = stubClient(null, {
      requestCode: () => Promise.resolve(),
      verifyCode: () => Promise.reject(new SignInError("code_expired")),
    });
    renderAt("/", { client });
    await user.type(await requestCode(user, "dev@example.test"), FAKE_CODE);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That code has expired. Send another code.",
    );
  });

  it.each([
    ["rate_limited", "Too many attempts. Wait a while, then try again."],
    ["human_check_failed", "We couldn't check this browser. Reload the page, then try again."],
    [
      "disposable_email",
      "That looks like a disposable email address. Sign up with an address you will keep.",
    ],
    ["unexpected", "Sign-in is not available right now. Try again later."],
    ["temporarily_unavailable", "The server is busy. Try again in a moment."],
  ] as const)("explains a refused code request (%s)", async (code, message) => {
    const user = userEvent.setup();
    const client = stubClient(null, { requestCode: () => Promise.reject(new SignInError(code)) });
    renderAt("/", { client });
    await user.type(await screen.findByLabelText("Email"), "dev@example.test");
    await user.click(screen.getByRole("button", { name: "Email me a code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByLabelText("Code")).toBeNull();
  });

  it("treats a network failure as sign-in being unavailable, without showing it", async () => {
    const user = userEvent.setup();
    const client = stubClient(null, {
      requestCode: () => Promise.reject(new TypeError("Failed to fetch secret-detail")),
    });
    renderAt("/", { client });
    await user.type(await screen.findByLabelText("Email"), "dev@example.test");
    await user.click(screen.getByRole("button", { name: "Email me a code" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Sign-in is not available right now.");
    expect(alert).not.toHaveTextContent("secret-detail");
  });
});

// Turnstile (ADR 0040): where the installation configures it, each code request carries a token of
// the widget, which is reset for the next request.
describe("sign-in with Turnstile", () => {
  /** A stand-in for the `turnstile` global: it records each render and hands out tokens on demand. */
  function stubTurnstile() {
    const rendered: Array<{ container: HTMLElement; options: Record<string, unknown> }> = [];
    let resets = 0;
    const api = {
      render: vi.fn((container: HTMLElement, options: Record<string, unknown>) => {
        rendered.push({ container, options });
        return "widget-1";
      }),
      reset: vi.fn(() => {
        resets += 1;
      }),
      remove: vi.fn(),
    };
    vi.stubGlobal("turnstile", api);
    const give = (token: string) =>
      act(() => (rendered.at(-1)!.options.callback as (token: string) => void)(token));
    return { api, rendered, give, resets: () => resets };
  }

  it("renders the widget out of sight with the site key, and sends its token with each code request", async () => {
    const user = userEvent.setup();
    const turnstile = stubTurnstile();
    const requestCodeSpy = vi.fn((_email: string, _token?: string) => Promise.resolve());
    const client = stubClient(null, { requestCode: requestCodeSpy });
    renderAt("/sign-in", { client, turnstileSiteKey: "placeholder-site-key" });
    await waitFor(() => expect(turnstile.rendered).toHaveLength(1));
    expect(turnstile.rendered[0]!.options).toMatchObject({
      sitekey: "placeholder-site-key",
      appearance: "interaction-only",
      action: "sign-in",
    });
    await turnstile.give("token-1");
    await requestCode(user, "dev@example.test");
    expect(requestCodeSpy).toHaveBeenLastCalledWith("dev@example.test", "token-1");
    expect(turnstile.resets()).toBe(1);

    // The next request waits for the reset widget's next token.
    await user.click(screen.getByRole("button", { name: "Send another code" }));
    expect(requestCodeSpy).toHaveBeenCalledTimes(1);
    await turnstile.give("token-2");
    expect(await screen.findByRole("status")).toHaveTextContent("We sent a new code.");
    expect(requestCodeSpy).toHaveBeenLastCalledWith("dev@example.test", "token-2");
    // The widget was rendered once, across both steps.
    expect(turnstile.rendered).toHaveLength(1);
  });

  it("explains a widget script that does not load, and sends nothing", async () => {
    const user = userEvent.setup();
    const requestCodeSpy = vi.fn((_email: string, _token?: string) => Promise.resolve());
    renderAt("/sign-in", {
      client: stubClient(null, { requestCode: requestCodeSpy }),
      turnstileSiteKey: "placeholder-site-key",
    });
    const script = await waitFor(() => {
      const found = document.head.querySelector<HTMLScriptElement>(
        'script[src^="https://challenges.cloudflare.com/"]',
      );
      expect(found).not.toBeNull();
      return found!;
    });
    act(() => script.onerror?.(new Event("error")));
    await user.type(await screen.findByLabelText("Email"), "dev@example.test");
    await user.click(screen.getByRole("button", { name: "Email me a code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't check this browser. Reload the page, then try again.",
    );
    expect(requestCodeSpy).not.toHaveBeenCalled();
    script.remove();
  });

  it("does not send a token that expired, and waits for the next", async () => {
    const user = userEvent.setup();
    const turnstile = stubTurnstile();
    const requestCodeSpy = vi.fn((_email: string, _token?: string) => Promise.resolve());
    renderAt("/sign-in", {
      client: stubClient(null, { requestCode: requestCodeSpy }),
      turnstileSiteKey: "placeholder-site-key",
    });
    await waitFor(() => expect(turnstile.rendered).toHaveLength(1));
    turnstile.give("token-old");
    act(() => (turnstile.rendered[0]!.options["expired-callback"] as () => void)());
    await user.type(await screen.findByLabelText("Email"), "dev@example.test");
    await user.click(screen.getByRole("button", { name: "Email me a code" }));
    expect(requestCodeSpy).not.toHaveBeenCalled();
    turnstile.give("token-new");
    await waitFor(() =>
      expect(requestCodeSpy).toHaveBeenLastCalledWith("dev@example.test", "token-new"),
    );
  });

  it("explains a widget that fails while a code request waits, and sends nothing", async () => {
    const user = userEvent.setup();
    const turnstile = stubTurnstile();
    const requestCodeSpy = vi.fn((_email: string, _token?: string) => Promise.resolve());
    renderAt("/sign-in", {
      client: stubClient(null, { requestCode: requestCodeSpy }),
      turnstileSiteKey: "placeholder-site-key",
    });
    await waitFor(() => expect(turnstile.rendered).toHaveLength(1));
    await user.type(await screen.findByLabelText("Email"), "dev@example.test");
    await user.click(screen.getByRole("button", { name: "Email me a code" }));
    act(() => (turnstile.rendered[0]!.options["error-callback"] as () => void)());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't check this browser. Reload the page, then try again.",
    );
    expect(requestCodeSpy).not.toHaveBeenCalled();
  });

  it("renders no widget and sends no token where Turnstile is not configured", async () => {
    const user = userEvent.setup();
    const turnstile = stubTurnstile();
    const requestCodeSpy = vi.fn((_email: string, _token?: string) => Promise.resolve());
    renderAt("/sign-in", { client: stubClient(null, { requestCode: requestCodeSpy }) });
    await requestCode(user, "dev@example.test");
    expect(requestCodeSpy).toHaveBeenLastCalledWith("dev@example.test", undefined);
    expect(turnstile.api.render).not.toHaveBeenCalled();
  });
});

// DESIGN.md, "Sign-in and OAuth consent": the form on the content surface, a quiet side part.
describe("the sign-in page's layout", () => {
  const parts = async () => ({
    form: await screen.findByRole("main", { name: "Sign in" }),
    side: screen.getByRole("complementary", { name: "Review what your assistant built" }),
  });

  it("is the form, then the side part, under one page heading, on both steps", async () => {
    const user = userEvent.setup();
    renderAt("/sign-in", { client: createFakeSignInClient() });
    for (const step of ["email", "code"]) {
      if (step === "code") await requestCode(user, "dev@example.test");
      const { form, side } = await parts();
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(within(form).getByRole("heading", { level: 1 })).toHaveTextContent("Sign in");
      expect(precedes(form, side)).toBe(true);
      // Nothing in the side part takes focus: the keyboard goes through the form alone.
      expect(within(side).queryAllByRole("link")).toEqual([]);
      expect(within(side).queryAllByRole("button")).toEqual([]);
      expect(side.querySelector("[tabindex], input, select, textarea")).toBeNull();
    }
  });

  // Where the installation asks for the Terms at sign-up (ADR 0071), anyone may sign up, and
  // the site's "Sign up" opens this page: it says that new accounts start here. Where it asks
  // for none, as where a list restricts sign-in, an unlisted address hears nothing back, so
  // the page offers no account.
  describe("for a new account", () => {
    const terms = {
      version: "2026-12-01",
      termsUrl: "https://example.test/terms/",
      privacyUrl: "https://example.test/privacy/",
    };
    const line = "New here? Your first sign-in creates your account.";

    it("says so in its title and on the email step where the installation takes sign-ups", async () => {
      const user = userEvent.setup();
      renderAt("/sign-in", { client: createFakeSignInClient(), terms });
      const form = await screen.findByRole("main", { name: "Sign in or create an account" });
      expect(within(form).getByRole("heading", { level: 1 })).toHaveTextContent(
        "Sign in or create an account",
      );
      expect(within(form).getByText(line)).toBeInTheDocument();
      await waitFor(() =>
        expect(document.title).toBe("Sign in or create an account · Customer.lite"),
      );
      await user.click(within(form).getByRole("checkbox"));
      await requestCode(user, "dev@example.test");
      expect(screen.queryByText(line)).toBeNull();
    });

    it("offers no account where the installation asks for no Terms", async () => {
      renderAt("/sign-in", { client: createFakeSignInClient() });
      expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
      expect(screen.queryByText(line)).toBeNull();
    });
  });

  // The AGPL's section 13 offer (ADR 0027) is on the pages laid out in two parts too.
  it("offers the source code under the form where the installation names it", async () => {
    addPageMeta(SOURCE_URL_META_NAME, "https://example.test/source/");
    renderAt("/sign-in", { client: stubClient(null) });
    const { form } = await parts();
    expect(within(form).getByRole("link", { name: /^Source code/ })).toHaveAttribute(
      "href",
      "https://example.test/source/",
    );
  });

  it("offers no source code where the installation names none", async () => {
    renderAt("/sign-in", { client: stubClient(null) });
    await parts();
    expect(screen.queryByRole("link", { name: /^Source code/ })).toBeNull();
  });

  // The AGPL section 7(b) attribution in NOTICE (ADR 0027, amendments of 2026-12-09 and 2026-12-10).
  it("says Powered by Customer.lite under the form, with no source named", async () => {
    renderAt("/sign-in", { client: stubClient(null) });
    const { form } = await parts();
    expect(within(form).getByRole("link", { name: /^Powered by Customer\.lite/ })).toHaveAttribute(
      "href",
      "https://customerlite.io",
    );
  });

  // The rest of the Appropriate Legal Notices (AGPL section 0), one click away under the form too.
  it("opens the copyright and license notice from License under the form", async () => {
    const user = userEvent.setup();
    renderAt("/sign-in", { client: stubClient(null) });
    const { form } = await parts();
    const notice = within(form).getByText(/It comes with no warranty\./);
    expect(notice).not.toBeVisible();
    await user.click(within(form).getByRole("button", { name: "License" }));
    expect(notice).toBeVisible();
    expect(notice.textContent).toMatch(
      /^© 2026 Customer\.lite\. Free software: you may share and change it under the GNU AGPL v3[^.]*\. It comes with no warranty\.$/,
    );
  });

  it("keeps a refusal in the form", async () => {
    renderAt("/sign-in?error=access_denied", { client: stubClient(null) });
    const { form } = await parts();
    expect(within(form).getByRole("alert")).toHaveTextContent("Google sign-in did not complete.");
  });

  it("labels the side part's list as example data", async () => {
    renderAt("/sign-in", { client: stubClient(null) });
    const { side } = await parts();
    expect(within(side).getByText("Example data")).toBeVisible();
    const example = within(side).getByRole("list", { name: "Example data" });
    expect(
      within(example)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Welcome seriesv5 awaiting approval",
      "Trial ending reminderLive",
      "Payment failedDraft",
    ]);
    // Every row the side part shows is inside the labelled example.
    expect(within(side).getAllByRole("listitem")).toHaveLength(3);
  });

  it("reads no workspace or project for the example", async () => {
    const read = vi.fn(() => Promise.reject(new Error("the sign-in page read data")));
    renderAt("/sign-in", {
      client: stubClient(null),
      workspaces: stubWorkspaces({ listWorkspaces: read, listProjects: read }),
      project: new Proxy({}, { get: () => read }) as never,
    });
    expect(within((await parts()).side).getAllByRole("listitem")).toHaveLength(3);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("sign-in with Google", () => {
  it("is offered after the email code, with an or between them, where the installation configures it", async () => {
    renderAt("/sign-in", { client: stubClient(null), googleSignIn: true });
    const code = await screen.findByRole("button", { name: "Email me a code" });
    const google = screen.getByRole("button", { name: "Continue with Google" });
    expect(code.compareDocumentPosition(google) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("or")).toBeInTheDocument();
  });

  // Better Auth has no Google provider there: its start would answer 404, which reads as an outage.
  it("is not offered, and no or is shown, where the installation does not configure it", async () => {
    renderAt("/sign-in", { client: stubClient(null) });
    expect(await screen.findByRole("button", { name: "Email me a code" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
    expect(screen.queryByText("or")).toBeNull();
  });

  it("navigates to the URL the client returns, asking Google to come back through the sign-in page", async () => {
    const user = userEvent.setup();
    const startGoogle = vi.fn(() => Promise.resolve("#google-authorization"));
    renderAt("/sign-in?next=%2Fmessages", {
      client: stubClient(null, { startGoogle }),
      googleSignIn: true,
    });
    await user.click(await screen.findByRole("button", { name: "Continue with Google" }));
    expect(startGoogle).toHaveBeenCalledWith({
      callbackURL: "/sign-in?next=%2Fmessages",
      errorCallbackURL: "/sign-in?next=%2Fmessages",
    });
    await waitFor(() => expect(window.location.hash).toBe("#google-authorization"));
  });

  // Better Auth refuses a relative callback URL with a `\` anywhere, or with an encoded
  // `/` or `\` in its path (`isSafeRelativeURL`, better-auth 1.7.25). The sign-in page's
  // URL has neither: `next` travels percent-encoded in its query. The same URL is checked
  // against Better Auth itself in adapters/auth-better-auth/test/google.test.ts.
  it("comes back to a page Better Auth would refuse as a callback URL itself", async () => {
    const user = userEvent.setup();
    const next = "/workflows/a%2Fb?q=\\#fr\\ag";
    const startGoogle = vi.fn((_: { callbackURL: string }) => Promise.resolve("#google"));
    renderAt(signInPath(next), { client: stubClient(null, { startGoogle }), googleSignIn: true });
    await user.click(await screen.findByRole("button", { name: "Continue with Google" }));
    const { callbackURL } = startGoogle.mock.calls[0]![0];
    expect(callbackURL).toBe("/sign-in?next=%2Fworkflows%2Fa%252Fb%3Fq%3D%5C%23fr%5Cag");

    const view = renderAt(callbackURL);
    await waitFor(() => expect(view.location()).toBe(next));
  });

  it("does not go to Google when its URL answers after the page was left", async () => {
    const user = userEvent.setup();
    const started = deferred<string>();
    const startGoogle = vi.fn(() => started.promise);
    const view = renderAt("/sign-in", {
      client: stubClient(null, { startGoogle }),
      googleSignIn: true,
    });
    await user.click(await screen.findByRole("button", { name: "Continue with Google" }));
    expect(startGoogle).toHaveBeenCalled();
    await leaveThenAnswer(
      view,
      screen.getByRole("heading", { level: 1 }),
      () => view.navigate(ACCEPT_INVITATION_PATH),
      () => started.resolve("#google-after-leaving"),
      // Turnstile's container is a callback ref that sets state as the page is taken off.
      { passiveEffects: "in-commit" },
    );
    expect(window.location.hash).not.toBe("#google-after-leaving");
  });

  it("checks the session before showing the form, so a viewer Google signed in never sees it", async () => {
    let answer: (session: typeof TEST_SESSION) => void = () => {};
    const getSession = () => new Promise<typeof TEST_SESSION>((resolve) => (answer = resolve));
    const view = renderAt("/sign-in?next=%2Fmessages", {
      client: stubClient(null, { getSession }),
    });
    expect(await screen.findByRole("status")).toHaveTextContent("Checking your session");
    expect(screen.queryByLabelText("Email")).toBeNull();
    await act(async () => answer(TEST_SESSION));
    expect(await screen.findByRole("heading", { level: 1, name: "Messages" })).toBeInTheDocument();
    expect(view.location()).toBe("/messages");
  });

  it("offers a retry, not the form, when the session cannot be read on the sign-in page", async () => {
    const user = userEvent.setup();
    const getSession = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue(TEST_SESSION);
    renderAt("/sign-in?next=%2Fmessages", { client: stubClient(null, { getSession }) });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not check your session");
    expect(screen.queryByLabelText("Email")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Messages" })).toBeInTheDocument();
  });

  it("explains a refused Google sign-in it was sent back from", async () => {
    renderAt("/sign-in?error=access_denied", { client: stubClient(null) });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Google sign-in did not complete. Try again, or sign in with an email code.",
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent("access_denied");
  });
});

describe("whether the dashboard offers Google sign-in", () => {
  it("is what the page says in a production build: offered only where it names it on", () => {
    vi.stubEnv("DEV", false);
    expect(createGoogleSignIn()).toBe(false);
    addPageMeta(GOOGLE_SIGN_IN_META_NAME, "false");
    expect(createGoogleSignIn()).toBe(false);
    removePageMeta();
    addPageMeta(GOOGLE_SIGN_IN_META_NAME, "true");
    expect(createGoogleSignIn()).toBe(true);
  });

  it("is offered in development, whose fake client signs in with Google", () => {
    vi.stubEnv("DEV", true);
    expect(createGoogleSignIn()).toBe(true);
  });
});

describe("the sign-in client", () => {
  it("is the fake in development, and the auth module in a production build", async () => {
    const fetch = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve(Response.json(null)),
    );
    vi.stubGlobal("fetch", fetch);
    vi.stubEnv("DEV", true);
    await createSignInClient().getSession();
    expect(fetch).not.toHaveBeenCalled();

    // The routes and request options are pinned in surfaces/api-client/test/auth.test.ts.
    vi.stubEnv("DEV", false);
    await createSignInClient().getSession();
    expect(fetch).toHaveBeenCalled();
  });

  // Guards `errorCode` in SignIn.tsx reading a refusal by shape: it fails if that becomes `instanceof SignInError`.
  it("explains the auth module's refusals", async () => {
    const user = userEvent.setup();
    const client = stubClient(null, {
      requestCode: () => Promise.resolve(),
      verifyCode: () => Promise.reject(new AuthError(400, "invalid_code", "Invalid OTP")),
    });
    renderAt("/", { client });
    await user.type(await requestCode(user, "dev@example.test"), FAKE_CODE);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That code is not right. Check it and try again.",
    );
  });

  // Compile-time: `createAuthClient()` stays a `SignInClient`, and its error codes are
  // exactly the ones the sign-in page explains.
  it("matches the auth module's types", () => {
    expectTypeOf(createAuthClient()).toExtend<SignInClient>();
    expectTypeOf<AuthErrorCode>().toEqualTypeOf<SignInErrorCode>();
    expectTypeOf<AuthError>().toExtend<SignInRefusal>();
  });
});

describe("the session", () => {
  it("lets a signed-in viewer through, and sends them on from the sign-in page", async () => {
    const view = renderAt("/sign-in?next=%2Fmessages");
    expect(await screen.findByRole("heading", { level: 1, name: "Messages" })).toBeInTheDocument();
    expect(view.location()).toBe("/messages");
  });

  it("signs out back to the sign-in page", async () => {
    const user = userEvent.setup();
    const signOut = vi.fn(() => Promise.resolve());
    const view = renderAt("/", { client: stubClient(TEST_SESSION, { signOut }) });
    await user.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(signOut).toHaveBeenCalledOnce();
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(view.location()).toBe("/sign-in");
  });

  it("shows an error with a retry when the first read fails", async () => {
    const user = userEvent.setup();
    const getSession = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue(TEST_SESSION);
    renderAt("/", { client: stubClient(null, { getSession }) });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not check your session");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
  });

  it("is read again on focus and every hour, which extends it, and a failed re-read keeps it", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const getSession = vi.fn().mockResolvedValue(TEST_SESSION);
    renderAt("/", { client: stubClient(null, { getSession }) });
    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
    expect(getSession).toHaveBeenCalledTimes(1);

    act(() => void window.dispatchEvent(new Event("focus")));
    expect(getSession).toHaveBeenCalledTimes(2);

    getSession.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => void vi.advanceTimersByTime(SESSION_READ_INTERVAL_MS));
    expect(getSession).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
  });

  it("says the server failed when it answered the first read with an error", async () => {
    const getSession = () => Promise.reject(new AuthError(500, "unexpected", "internal error"));
    renderAt("/", { client: stubClient(null, { getSession }) });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not check your session");
    expect(alert).toHaveTextContent("The server could not answer. Try again in a moment.");
    expect(alert).not.toHaveTextContent("could not reach");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("says the server could not be reached when the first read got no answer", async () => {
    const getSession = () => Promise.reject(new TypeError("Failed to fetch"));
    renderAt("/", { client: stubClient(null, { getSession }) });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The dashboard could not reach the server. Check your connection, then try again.",
    );
  });

  it("says when a rate-limited first read is tried again, and tries it then by itself", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const getSession = vi
      .fn()
      .mockRejectedValueOnce(new AuthError(429, "rate_limited", "too many requests", 42))
      .mockResolvedValue(TEST_SESSION);
    renderAt("/", { client: stubClient(null, { getSession }) });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Too many requests came from your network in a short time.");
    expect(alert).toHaveTextContent("The dashboard tries again in 42 seconds.");
    await act(async () => void (await vi.advanceTimersByTimeAsync(41_000)));
    expect(getSession).toHaveBeenCalledTimes(1);
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
    expect(getSession).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
  });

  it("says the server is busy when the first read finds it so, and tries again by itself after its Retry-After", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const getSession = vi
      .fn()
      .mockRejectedValueOnce(new AuthError(503, "temporarily_unavailable", "busy", 1))
      .mockResolvedValue(TEST_SESSION);
    renderAt("/", { client: stubClient(null, { getSession }) });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not check your session");
    expect(alert).toHaveTextContent("The server is busy. The dashboard tries again in 1 second.");
    expect(alert).not.toHaveTextContent("could not answer");
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
    expect(getSession).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
  });

  it("stops trying again by itself after three busy reads in a row, leaving Try again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const getSession = vi
      .fn()
      .mockRejectedValue(new AuthError(503, "temporarily_unavailable", "busy", 1));
    renderAt("/", { client: stubClient(null, { getSession }) });
    for (let read = 1; read <= 4; read++) {
      await waitFor(() => expect(getSession).toHaveBeenCalledTimes(read));
      expect(await screen.findByRole("alert")).toBeInTheDocument();
      await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
    }
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    expect(getSession).toHaveBeenCalledTimes(4);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The server is busy. Try again in a moment.",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("asks to try again in a moment when the server is busy and gives no retry time", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const getSession = vi
      .fn()
      .mockRejectedValue(new AuthError(503, "temporarily_unavailable", "busy"));
    renderAt("/", { client: stubClient(null, { getSession }) });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The server is busy. Try again in a moment.",
    );
    await act(async () => void (await vi.advanceTimersByTimeAsync(10 * 60_000)));
    expect(getSession).toHaveBeenCalledTimes(1);
  });

  it("asks to wait when a rate-limited first read gives no retry time, and does not retry by itself", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const getSession = vi
      .fn()
      .mockRejectedValueOnce(new AuthError(429, "rate_limited", "too many requests"))
      .mockResolvedValue(TEST_SESSION);
    renderAt("/", { client: stubClient(null, { getSession }) });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Too many requests came from your network in a short time. Wait a minute, then try again.",
    );
    await act(async () => void (await vi.advanceTimersByTimeAsync(10 * 60_000)));
    expect(getSession).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
  });

  it("does not retry by itself after a wait of more than an hour", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const getSession = vi
      .fn()
      .mockRejectedValue(new AuthError(429, "rate_limited", "too many requests", 3_000_000));
    renderAt("/", { client: stubClient(null, { getSession }) });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Too many requests came from your network in a short time. Try again in about 834 hours.",
    );
    await act(async () => void (await vi.advanceTimersByTimeAsync(2 * 60 * 60_000)));
    expect(getSession).toHaveBeenCalledTimes(1);
  });

  it("reads once more, not twice, when Try again is used before the wait ends", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const getSession = vi
      .fn()
      .mockRejectedValueOnce(new AuthError(429, "rate_limited", "too many requests", 42))
      .mockResolvedValue(TEST_SESSION);
    renderAt("/", { client: stubClient(null, { getSession }) });
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    expect(getSession).toHaveBeenCalledTimes(2);
  });

  it("says the same on the sign-in page", async () => {
    const getSession = () =>
      Promise.reject(new AuthError(429, "rate_limited", "too many requests", 90));
    renderAt("/sign-in", { client: stubClient(null, { getSession }) });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Too many requests came from your network in a short time. The dashboard tries again in about 2 minutes.",
    );
    expect(screen.queryByLabelText("Email")).toBeNull();
  });

  it("signs out a viewer whose session ended elsewhere, on the next read", async () => {
    const getSession = vi.fn().mockResolvedValueOnce(TEST_SESSION).mockResolvedValue(null);
    renderAt("/", { client: stubClient(null, { getSession }) });
    await screen.findByRole("heading", { level: 1, name: "Overview" });
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
  });
});

/** The session hook over a client whose reads answer `answers` in turn, then a session. */
function sessionWith(...answers: (() => Promise<typeof TEST_SESSION | null>)[]) {
  const getSession = vi.fn(() => (answers.shift() ?? (() => Promise.resolve(TEST_SESSION)))());
  const client = stubClient(null, { getSession });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SessionProvider client={client}>{children}</SessionProvider>
  );
  return { getSession, hook: renderHook(() => useSession(), { wrapper }) };
}

function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("the session re-check after an unauthorized answer", () => {
  it("checks once while a check is in flight, and both callers learn its answer", async () => {
    const check = held<typeof TEST_SESSION | null>();
    const { getSession, hook } = sessionWith(
      () => Promise.resolve(TEST_SESSION),
      () => check.promise,
    );
    await waitFor(() => expect(hook.result.current.state.status).toBe("signed-in"));
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = hook.result.current.recheck();
      second = hook.result.current.recheck();
    });
    expect(getSession).toHaveBeenCalledTimes(2);
    await act(async () => check.resolve(TEST_SESSION));
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
  });

  it("checks again after a check found a session", async () => {
    const { getSession, hook } = sessionWith();
    await waitFor(() => expect(hook.result.current.state.status).toBe("signed-in"));
    await act(async () => void (await hook.result.current.recheck()));
    await act(async () => void (await hook.result.current.recheck()));
    expect(getSession).toHaveBeenCalledTimes(3);
  });

  it("does not check again after a failed check, until a read finds a session", async () => {
    const { getSession, hook } = sessionWith(
      () => Promise.resolve(TEST_SESSION),
      () => Promise.reject(new TypeError("Failed to fetch")),
    );
    await waitFor(() => expect(hook.result.current.state.status).toBe("signed-in"));
    await act(async () => expect(await hook.result.current.recheck()).toBe(false));
    await act(async () => expect(await hook.result.current.recheck()).toBe(false));
    expect(getSession).toHaveBeenCalledTimes(2);

    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(getSession).toHaveBeenCalledTimes(3);
    await act(async () => expect(await hook.result.current.recheck()).toBe(true));
    expect(getSession).toHaveBeenCalledTimes(4);
  });

  it("checks again after the user signs in, following a check that found no session", async () => {
    const { getSession, hook } = sessionWith(
      () => Promise.resolve(TEST_SESSION),
      () => Promise.resolve(null),
      () => Promise.resolve(null),
    );
    await waitFor(() => expect(hook.result.current.state.status).toBe("signed-in"));
    await act(async () => expect(await hook.result.current.recheck()).toBe(false));
    act(() => hook.result.current.signedIn(TEST_SESSION.user));
    await act(async () => void (await hook.result.current.recheck()));
    expect(getSession).toHaveBeenCalledTimes(3);
    expect(hook.result.current.state).toEqual({ status: "signed-out", ended: true });
  });

  it("checks again after the user signs out, following a check that failed", async () => {
    const { getSession, hook } = sessionWith(
      () => Promise.resolve(TEST_SESSION),
      () => Promise.reject(new TypeError("Failed to fetch")),
    );
    await waitFor(() => expect(hook.result.current.state.status).toBe("signed-in"));
    await act(async () => expect(await hook.result.current.recheck()).toBe(false));
    await act(() => hook.result.current.signOut());
    await act(async () => void (await hook.result.current.recheck()));
    expect(getSession).toHaveBeenCalledTimes(3);
  });

  it("learns the answer of a read that replaced the check, and a session found there counts", async () => {
    const check = held<typeof TEST_SESSION | null>();
    const { hook } = sessionWith(
      () => Promise.resolve(TEST_SESSION),
      () => check.promise,
      () => Promise.resolve(TEST_SESSION),
    );
    await waitFor(() => expect(hook.result.current.state.status).toBe("signed-in"));
    let checked!: Promise<boolean>;
    act(() => void (checked = hook.result.current.recheck()));
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await act(async () => check.resolve(null));
    await expect(checked).resolves.toBe(true);
    expect(hook.result.current.state.status).toBe("signed-in");
  });

  it("says the session ended when a read that replaced the check finds none", async () => {
    const check = held<typeof TEST_SESSION | null>();
    const { hook } = sessionWith(
      () => Promise.resolve(TEST_SESSION),
      () => check.promise,
      () => Promise.resolve(null),
    );
    await waitFor(() => expect(hook.result.current.state.status).toBe("signed-in"));
    let checked!: Promise<boolean>;
    act(() => void (checked = hook.result.current.recheck()));
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await act(async () => check.resolve(TEST_SESSION));
    await expect(checked).resolves.toBe(false);
    expect(hook.result.current.state).toEqual({ status: "signed-out", ended: true });
  });

  it("does not say the session ended after a sign-out that a refusal raced", async () => {
    const signingOut = held<void>();
    const check = held<typeof TEST_SESSION | null>();
    const getSession = vi
      .fn<() => Promise<typeof TEST_SESSION | null>>()
      .mockResolvedValueOnce(TEST_SESSION)
      .mockReturnValueOnce(check.promise)
      .mockResolvedValue(null);
    const client = stubClient(null, { getSession, signOut: () => signingOut.promise });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <SessionProvider client={client}>{children}</SessionProvider>
    );
    const hook = renderHook(() => useSession(), { wrapper });
    await waitFor(() => expect(hook.result.current.state.status).toBe("signed-in"));
    let signedOut!: Promise<void>;
    act(() => void (signedOut = hook.result.current.signOut()));
    act(() => void hook.result.current.recheck());
    await act(async () => {
      signingOut.resolve();
      await signedOut;
    });
    // The check answers only after the sign-out, so it is stale and answers nothing.
    await act(async () => check.resolve(null));
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(hook.result.current.state).toEqual({ status: "signed-out", ended: false });
  });

  it("does not say the session ended after a sign-in that ends a check in flight", async () => {
    const check = held<typeof TEST_SESSION | null>();
    const { getSession, hook } = sessionWith(
      () => Promise.resolve(TEST_SESSION),
      () => check.promise,
      () => Promise.resolve(TEST_SESSION),
      () => Promise.resolve(null),
    );
    await waitFor(() => expect(hook.result.current.state.status).toBe("signed-in"));
    let checked!: Promise<boolean>;
    act(() => void (checked = hook.result.current.recheck()));
    act(() => hook.result.current.signedIn(TEST_SESSION.user));
    // The sign-in ends the check: a new one reads again, and the old one resolves false
    // even when a later read finds a session.
    await act(async () => expect(await hook.result.current.recheck()).toBe(true));
    expect(getSession).toHaveBeenCalledTimes(3);
    await act(async () => check.resolve(TEST_SESSION));
    await expect(checked).resolves.toBe(false);

    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(hook.result.current.state).toEqual({ status: "signed-out", ended: false });
  });

  it("keeps sharing the check after a sign-in when the check it ended answers", async () => {
    const before = held<typeof TEST_SESSION | null>();
    const after = held<typeof TEST_SESSION | null>();
    const { getSession, hook } = sessionWith(
      () => Promise.resolve(TEST_SESSION),
      () => before.promise,
      () => after.promise,
    );
    await waitFor(() => expect(hook.result.current.state.status).toBe("signed-in"));
    act(() => void hook.result.current.recheck());
    act(() => hook.result.current.signedIn(TEST_SESSION.user));
    act(() => void hook.result.current.recheck());
    await act(async () => before.resolve(TEST_SESSION));
    let shared!: Promise<boolean>;
    act(() => void (shared = hook.result.current.recheck()));
    expect(getSession).toHaveBeenCalledTimes(3);
    await act(async () => after.resolve(TEST_SESSION));
    await expect(shared).resolves.toBe(true);
  });

  it("forgets the unauthorized answer once a read has answered it", async () => {
    const { hook } = sessionWith(
      () => Promise.resolve(TEST_SESSION),
      () => Promise.resolve(TEST_SESSION),
      () => Promise.resolve(null),
    );
    await waitFor(() => expect(hook.result.current.state.status).toBe("signed-in"));
    await act(async () => expect(await hook.result.current.recheck()).toBe(true));
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(hook.result.current.state).toEqual({ status: "signed-out", ended: false });
  });

  it("says the session ended until the user signs in again, however often it is read", async () => {
    const { hook } = sessionWith(
      () => Promise.resolve(TEST_SESSION),
      () => Promise.resolve(null),
      () => Promise.resolve(null),
    );
    await waitFor(() => expect(hook.result.current.state.status).toBe("signed-in"));
    await act(async () => expect(await hook.result.current.recheck()).toBe(false));
    expect(hook.result.current.state).toEqual({ status: "signed-out", ended: true });

    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(hook.result.current.state).toEqual({ status: "signed-out", ended: true });

    act(() => hook.result.current.signedIn(TEST_SESSION.user));
    expect(hook.result.current.state.status).toBe("signed-in");
    await act(() => hook.result.current.signOut());
    expect(hook.result.current.state).toEqual({ status: "signed-out" });
  });
});

describe("the session, under failures and races", () => {
  it("re-reads the session when signing out fails, and stays signed in if it still is", async () => {
    const user = userEvent.setup();
    const getSession = vi.fn().mockResolvedValue(TEST_SESSION);
    const client = stubClient(null, {
      getSession,
      signOut: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    renderAt("/", { client });
    await user.click(await screen.findByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(getSession).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
  });

  it("drops a session read that returns after signing out completed", async () => {
    const user = userEvent.setup();
    let answerStaleRead: (session: typeof TEST_SESSION) => void = () => {};
    let finishSignOut: () => void = () => {};
    const getSession = vi
      .fn()
      .mockResolvedValueOnce(TEST_SESSION)
      .mockReturnValueOnce(new Promise((resolve) => (answerStaleRead = resolve)));
    const signOut = () => new Promise<void>((resolve) => (finishSignOut = resolve));
    renderAt("/", { client: stubClient(null, { getSession, signOut }) });
    await user.click(await screen.findByRole("button", { name: "Sign out" }));
    act(() => void window.dispatchEvent(new Event("focus")));
    await act(async () => finishSignOut());
    await screen.findByRole("heading", { name: "Sign in" });

    await act(async () => answerStaleRead(TEST_SESSION));
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
  });

  it("does not go on to the page asked for when the code is accepted after the page was left", async () => {
    const user = userEvent.setup();
    const verified = deferred<typeof TEST_SESSION.user>();
    const verifyCode = vi.fn(() => verified.promise);
    const view = renderAt("/sign-in?next=%2Fmessages", {
      client: stubClient(null, { requestCode: () => Promise.resolve(), verifyCode }),
    });
    const code = await requestCode(user, "dev@example.test");
    await user.type(code, FAKE_CODE);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(verifyCode).toHaveBeenCalled();
    await leaveThenAnswer(
      view,
      code,
      () => view.navigate(ACCEPT_INVITATION_PATH),
      () => verified.resolve(TEST_SESSION.user),
      // Turnstile's container is a callback ref that sets state as the page is taken off.
      { passiveEffects: "in-commit" },
    );
    expect(view.location()).toBe(ACCEPT_INVITATION_PATH);
  });

  it("drops a session read that returns after a sign-in completed", async () => {
    const user = userEvent.setup();
    let answerStaleRead: (session: null) => void = () => {};
    const getSession = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockReturnValueOnce(new Promise((resolve) => (answerStaleRead = resolve)));
    const client = stubClient(null, {
      getSession,
      requestCode: () => Promise.resolve(),
      verifyCode: () => Promise.resolve(TEST_SESSION.user),
    });
    renderAt("/", { client });
    const code = await requestCode(user, "dev@example.test");
    act(() => void window.dispatchEvent(new Event("focus")));
    await user.type(code, FAKE_CODE);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("heading", { level: 1, name: "Overview" });

    await act(async () => answerStaleRead(null));
    expect(screen.getByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
  });
});

describe("returnPath", () => {
  it("does not return to the sign-in page after signing in", async () => {
    const user = userEvent.setup();
    const view = renderAt("/sign-in?next=%2Fsign-in", { client: createFakeSignInClient() });
    await user.type(await requestCode(user, "dev@example.test"), FAKE_CODE);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
    expect(view.location()).toBe("/");
  });

  it.each([
    [null, "/"],
    ["/workflows?sort=name", "/workflows?sort=name"],
    ["//evil.example", "/"],
    ["https://evil.example/", "/"],
    ["/\\evil.example", "/"],
    ["/\t/evil.example", "/"],
    ["/.//evil.example", "/"],
    ["/%2e//evil.example", "/"],
    ["/./\\evil.example", "/"],
    ["/api/auth/sign-out", "/"],
    ["/mcp", "/"],
    ["/approvals/p/l", "/"],
    ["/workflows#history", "/workflows#history"],
    ["/%2F%2Fevil.example", "/%2F%2Fevil.example"],
    ["//[", "/"],
    ["//a b", "/"],
    ["//%", "/"],
    ["//:99999", "/"],
    ["workflows", "/"],
    ["/sign-in", "/"],
    ["/sign-in?next=%2Fmessages", "/"],
  ])("returns %s as %s", (next, expected) => {
    expect(returnPath(next)).toBe(expected);
  });
});
