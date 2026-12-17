// SPDX-License-Identifier: AGPL-3.0-only
import { SignInError, type Session, type SignInClient } from "./sign-in-client";

/** The only code the fake accepts. */
export const FAKE_CODE = "123456";
const ATTEMPTS_PER_CODE = 3;
const GOOGLE_EMAIL = "google-user@example.test";
const STORAGE_KEY = "customer-lite.fake-session";

/**
 * A sign-in client with no server, for `vite` development and tests. It answers
 * as the auth routes do (ADR 0040): any address gets the code 123456; each code
 * allows 3 wrong attempts, and the attempt after them is refused as
 * `too_many_attempts` even with the right code. A code that was never requested,
 * or was used up, is `invalid_code`. Google signs in a fixed address.
 * The session survives a reload in sessionStorage when storage is available, so
 * the Google redirect keeps it.
 */
export function createFakeSignInClient(): SignInClient {
  const wrongAttempts = new Map<string, number>();
  let session: Session | null = load();

  function signIn(email: string) {
    session = { user: { id: `fake-${email}`, email } };
    store(session);
    return session.user;
  }

  return {
    async requestCode(email) {
      wrongAttempts.set(email, 0);
    },
    async verifyCode(email, code) {
      const wrong = wrongAttempts.get(email);
      if (wrong === undefined) throw new SignInError("invalid_code");
      if (wrong >= ATTEMPTS_PER_CODE) {
        wrongAttempts.delete(email);
        throw new SignInError("too_many_attempts");
      }
      if (code !== FAKE_CODE) {
        wrongAttempts.set(email, wrong + 1);
        throw new SignInError("invalid_code");
      }
      wrongAttempts.delete(email);
      return signIn(email);
    },
    async startGoogle({ callbackURL }) {
      signIn(GOOGLE_EMAIL);
      return callbackURL;
    },
    async getSession() {
      // Read from storage when there is any, so clearing it ends the session as an
      // expiry would, for trying the dashboard's session-ended path in development.
      const stored = loadOrUnavailable();
      if (stored !== undefined) session = stored;
      return session;
    },
    async signOut() {
      session = null;
      store(null);
    },
  };
}

function load(): Session | null {
  return loadOrUnavailable() ?? null;
}

/** The stored session; undefined when storage cannot be read. */
function loadOrUnavailable(): Session | null | undefined {
  try {
    const stored = sessionStorage.getItem(STORAGE_KEY);
    return stored === null ? null : (JSON.parse(stored) as Session);
  } catch {
    return undefined;
  }
}

function store(session: Session | null): void {
  try {
    if (session === null) sessionStorage.removeItem(STORAGE_KEY);
    else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    // The session then lasts until the page is reloaded.
  }
}
