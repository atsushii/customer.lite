// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import { useSession } from "../auth/session";
import { SessionErrorState } from "../auth/SessionErrorState";
import { returnPath, signInPath } from "../auth/sign-in-path";
import { useGoogleSignIn } from "../auth/google-sign-in";
import { SignInError, type SignInErrorCode } from "../auth/sign-in-client";
import { useTurnstile, useTurnstileSiteKey } from "../auth/turnstile";
import { useSignUpTerms, type SignUpTerms } from "../terms/sign-up-terms";
import { Button } from "../ui/Button";
import { TwoPartPage, useDocumentTitle } from "../ui/layout";
import { LoadingState } from "../ui/states";
import { useMounted } from "../ui/use-mounted";
import { WebLink } from "../ui/WebLink";
import { SERVER_BUSY } from "../workspaces/workspaces-client";
import { WorkflowStatus } from "./workflows/WorkflowStatus";

const MESSAGES: Record<SignInErrorCode, string> = {
  invalid_code: "That code is not right. Check it and try again.",
  code_expired: "That code has expired. Send another code.",
  too_many_attempts: "Too many wrong codes. Send another code.",
  terms_not_accepted:
    "The Terms of Service changed while this page was open. Reload the page, read them, and sign up again.",
  human_check_failed: "We couldn't check this browser. Reload the page, then try again.",
  disposable_email:
    "That looks like a disposable email address. Sign up with an address you will keep.",
  rate_limited: "Too many attempts. Wait a while, then try again.",
  temporarily_unavailable: SERVER_BUSY,
  unexpected: "Sign-in is not available right now. Try again later.",
};

/** Shown at the Terms' box when an action is pressed before it is ticked (ADR 0071). */
const UNTICKED = "Tick the box to agree to the Terms of Service and the Privacy Policy.";

/** Shown when Google sign-in sent the browser back with `?error=`. */
const GOOGLE_REFUSED = "Google sign-in did not complete. Try again, or sign in with an email code.";

/** Shown when Google came back refused for the Terms: this page has their current version already. */
const GOOGLE_TERMS_CHANGED =
  "The Terms of Service changed. Read them, tick the box, and sign up again.";

/**
 * What to say when Google sign-in sent the browser back with `?error=`: Better Auth passes on
 * the code of a sign-up refused for the Terms (ADR 0071); anything else is Google's refusal.
 */
function googleRefusal(error: string | null): string | null {
  if (error === null) return null;
  return error === "TERMS_NOT_ACCEPTED" ? GOOGLE_TERMS_CHANGED : GOOGLE_REFUSED;
}

/**
 * The refusal's `code` when it is one the dashboard explains; anything else,
 * a network failure included, is `unexpected`. Read by shape, so the auth
 * module's own error class needs no import here.
 */
function errorCode(error: unknown): SignInErrorCode {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code in MESSAGES ? (code as SignInErrorCode) : "unexpected";
}

/**
 * The page's title. Where the installation asks for the Terms at sign-up (ADR 0071), anyone may
 * sign up, and a first sign-in creates the account, so the page says it serves both.
 */
function titleFor(terms: SignUpTerms | null): string {
  return terms === null ? "Sign in" : "Sign in or create an account";
}

type Step = { name: "email" } | { name: "code"; email: string };

export function SignIn() {
  const terms = useSignUpTerms();
  const title = titleFor(terms);
  useDocumentTitle(title);
  const { state, client, signedIn, reload } = useSession();
  const navigate = useNavigate();
  const mounted = useMounted();
  const [params] = useSearchParams();
  const next = returnPath(params.get("next"));
  const [step, setStep] = useState<Step>({ name: "email" });
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(() => googleRefusal(params.get("error")));
  const [notice, setNotice] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [unticked, setUnticked] = useState(false);
  const agreeBox = useRef<HTMLInputElement>(null);
  const turnstile = useTurnstile(useTurnstileSiteKey());
  const offersGoogle = useGoogleSignIn();

  // Google comes back to this page signed in: the form waits for the session read, as
  // the pages behind RequireSession do.
  switch (state.status) {
    case "loading":
      return <LoadingState label="Checking your session" />;
    case "error":
      return <SessionErrorState failure={state.failure} onRetry={reload} />;
    case "signed-in":
      return <Navigate to={next} replace />;
  }

  /**
   * Whether the actions may start: the box is ticked, or no Terms are asked for. Otherwise says
   * so at the box and moves the focus to it.
   */
  function agreedOrAsk(): boolean {
    if (terms === null || agreed) return true;
    setError(null);
    setNotice(null);
    setUnticked(true);
    agreeBox.current?.focus();
    return false;
  }

  /** The version a sign-in carries: the Terms' the box was ticked for, and none unticked. */
  const acceptedTermsVersion = terms !== null && agreed ? terms.version : undefined;

  /** Runs one sign-in step, showing its refusal; resolves whether it succeeded. */
  async function run(action: () => Promise<void>): Promise<boolean> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      return true;
    } catch (caught) {
      setError(MESSAGES[errorCode(caught)]);
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** The widget's token for one code request; undefined where Turnstile is not configured. */
  async function turnstileToken(): Promise<string | undefined> {
    try {
      return await turnstile.takeToken();
    } catch {
      throw new SignInError("human_check_failed");
    }
  }

  const sendCode = (address: string) =>
    run(async () => {
      const token = await turnstileToken();
      await client.requestCode(address, token);
      setCode("");
      setStep({ name: "code", email: address });
    });

  function onEmailSubmit(event: FormEvent) {
    event.preventDefault();
    if (agreedOrAsk()) void sendCode(email.trim());
  }

  function onCodeSubmit(event: FormEvent, address: string) {
    event.preventDefault();
    void run(async () => {
      signedIn(await client.verifyCode(address, code.trim(), acceptedTermsVersion));
      if (mounted()) navigate(next, { replace: true });
    });
  }

  // Google comes back to this page either way, which then goes on to `next`: `next` travels
  // percent-encoded in the query, so Better Auth accepts the URL whatever `next` holds.
  const continueWithGoogle = () => {
    if (!agreedOrAsk()) return;
    void run(async () => {
      const back = signInPath(next);
      const google = await client.startGoogle({
        callbackURL: back,
        errorCallbackURL: back,
        ...(acceptedTermsVersion === undefined ? {} : { acceptedTermsVersion }),
      });
      if (mounted()) window.location.assign(google);
    });
  };

  return (
    <TwoPartPage
      title={title}
      side={{ title: "Review what your assistant built", content: <ExampleOfTheDashboard /> }}
    >
      {state.ended === true && step.name === "email" && error === null ? (
        <p className="form-error" role="alert">
          Your session has ended. Sign in again to go back to the page you were on.
        </p>
      ) : null}
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {notice === null ? null : (
        <p className="muted" role="status">
          {notice}
        </p>
      )}
      {step.name === "email" ? (
        <>
          {terms === null || state.ended === true ? null : (
            <p className="muted">New here? Your first sign-in creates your account.</p>
          )}
          <form className="stack" onSubmit={onEmailSubmit} aria-busy={busy}>
            <div className="field">
              <label htmlFor="email">Email</label>
              <input
                id="email"
                className="input"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>
            {terms === null ? null : (
              <AgreeToTerms
                terms={terms}
                box={agreeBox}
                agreed={agreed}
                unticked={unticked}
                onChange={(ticked) => {
                  setAgreed(ticked);
                  if (ticked) setUnticked(false);
                }}
              />
            )}
            <Button type="submit" variant="primary" disabled={busy}>
              Email me a code
            </Button>
          </form>
          {offersGoogle ? (
            <>
              <p className="divider">or</p>
              <Button onClick={continueWithGoogle} disabled={busy}>
                Continue with Google
              </Button>
            </>
          ) : null}
        </>
      ) : (
        <>
          <form
            className="stack"
            onSubmit={(event) => onCodeSubmit(event, step.email)}
            aria-busy={busy}
          >
            <p>
              We sent a 6-digit code to <strong>{step.email}</strong>. It works for 5 minutes.
            </p>
            <div className="field">
              <label htmlFor="code">Code</label>
              <input
                id="code"
                className="input input-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
            </div>
            <Button type="submit" variant="primary" disabled={busy}>
              Sign in
            </Button>
          </form>
          <div className="sign-in-links">
            <Button
              disabled={busy}
              onClick={() =>
                void sendCode(step.email).then((sent) => {
                  if (sent) setNotice("We sent a new code.");
                })
              }
            >
              Send another code
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                setError(null);
                setNotice(null);
                setStep({ name: "email" });
              }}
            >
              Use a different email
            </Button>
          </div>
        </>
      )}
      {/* Turnstile's widget, out of sight unless it needs the person; kept across both steps. */}
      <div ref={turnstile.container} />
    </TwoPartPage>
  );
}

/**
 * The clickwrap at sign-up (ADR 0071): one box, unticked to start with, whose label links to the
 * Terms of Service and the Privacy Policy. Signing up with it ticked is the acceptance. It sits
 * before both actions, which say at the box why they did not start while it is unticked.
 */
function AgreeToTerms({
  terms,
  box,
  agreed,
  unticked,
  onChange,
}: {
  terms: SignUpTerms;
  box: RefObject<HTMLInputElement | null>;
  agreed: boolean;
  unticked: boolean;
  onChange: (ticked: boolean) => void;
}) {
  const errorId = useId();
  return (
    <div className="stack-tight">
      <label className="check agree">
        <input
          ref={box}
          type="checkbox"
          // Not `required`: the browser's own message would stop the form before the page can
          // say why at the box, as it does for Google, which is outside the form.
          aria-required="true"
          checked={agreed}
          onChange={(event) => onChange(event.target.checked)}
          aria-invalid={unticked ? true : undefined}
          aria-describedby={unticked ? errorId : undefined}
        />
        <span>
          I agree to the <WebLink href={terms.termsUrl}>Terms of Service</WebLink> and the{" "}
          <WebLink href={terms.privacyUrl}>Privacy Policy</WebLink>.
        </span>
      </label>
      {unticked ? (
        <p className="form-error" role="alert" id={errorId}>
          {UNTICKED}
        </p>
      ) : null}
    </div>
  );
}

/**
 * What the dashboard shows, for someone who has not signed in: invented rows, labelled as
 * example data, and the same for everyone. It reads nothing (DESIGN.md).
 */
function ExampleOfTheDashboard() {
  const captionId = useId();
  return (
    <>
      <p className="muted">
        Your AI assistant creates workflows. Here you see what is live, what is a draft, and what is
        awaiting approval.
      </p>
      <div className="sign-in-example">
        <p id={captionId} className="sign-in-example-caption">
          Example data
        </p>
        <ul aria-labelledby={captionId}>
          <li>
            <span className="sign-in-example-name">Welcome series</span>
            <span className="waiting">v5 awaiting approval</span>
          </li>
          <li>
            <span className="sign-in-example-name">Trial ending reminder</span>
            <WorkflowStatus status="active" />
          </li>
          <li>
            <span className="sign-in-example-name">Payment failed</span>
            <WorkflowStatus status="draft" />
          </li>
        </ul>
      </div>
    </>
  );
}
