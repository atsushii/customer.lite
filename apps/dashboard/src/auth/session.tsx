// SPDX-License-Identifier: AGPL-3.0-only
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Session, SignInClient, SignInRefusal, SignInUser } from "./sign-in-client";

/** How often an open dashboard reads the session, which extends it (ADR 0040: at least hourly). */
export const SESSION_READ_INTERVAL_MS = 60 * 60 * 1000;

export type SessionState =
  | { status: "loading" }
  /**
   * `ended`: the API refused a request as unauthorized, and the check then found no
   * session. It stays until the user signs in again.
   */
  | { status: "signed-out"; ended?: boolean }
  | { status: "signed-in"; session: Session }
  /** The first read failed, so the dashboard does not know whether anyone is signed in. */
  | { status: "error"; failure: SessionReadFailure };

/**
 * Why the first read failed: no answer; too many requests, or a busy server (ADR 0079),
 * each with the seconds the server's `Retry-After` gave, if any; or `server`, any other
 * answer that was neither a session nor signed out (a 5xx, or a 4xx such as a proxy's).
 */
export type SessionReadFailure =
  | { kind: "unreachable" }
  | { kind: "rate-limited" | "busy"; retryAfterSeconds: number | null }
  | { kind: "server" };

/**
 * How many busy reads in a row are tried again by themselves after the server's `Retry-After`;
 * after that, only Try again reads again, so a store that stays busy is not asked every second.
 */
export const BUSY_AUTOMATIC_RETRIES = 3;

/** A refusal the server answered with, which has a `code`; `fetch`'s `TypeError` got no answer. */
function isRefusal(error: unknown): error is SignInRefusal {
  return typeof (error as { code?: unknown } | null)?.code === "string";
}

function failureOf(error: unknown): SessionReadFailure {
  if (!isRefusal(error)) return { kind: "unreachable" };
  const retryAfterSeconds = error.retryAfter ?? null;
  if (error.code === "rate_limited") return { kind: "rate-limited", retryAfterSeconds };
  if (error.code === "temporarily_unavailable") return { kind: "busy", retryAfterSeconds };
  return { kind: "server" };
}

interface SessionValue {
  state: SessionState;
  client: SignInClient;
  /** Reads the session again, showing it as loading meanwhile. */
  reload: () => void;
  /**
   * Reads the session again in the background, after the API answered unauthorized;
   * the pages stay mounted. If it has ended, sign-in says so. Resolves true only when
   * the check confirmed the session; when a later read replaces the check, it resolves
   * with that read's answer. Calls while a check is in flight share it. After a check
   * that did not find a session, no other starts until a read finds one, or the user
   * signs in or out, so a page that keeps getting unauthorized cannot loop.
   */
  recheck: () => Promise<boolean>;
  /** Records the user a completed sign-in returned. */
  signedIn: (user: SignInUser) => void;
  /** Signs out; if that fails, reads the session again, so the state shows what the server holds. */
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

/**
 * Holds who is signed in. The session is read on load, whenever the window
 * regains focus, and every hour while the dashboard is open: the read is what
 * extends the session and its cookie (ADR 0040). A later read that fails keeps
 * the state, so a network blip does not sign the viewer out.
 */
export function SessionProvider({
  client,
  children,
}: {
  client: SignInClient;
  children: ReactNode;
}) {
  const [state, setState] = useState<SessionState>({ status: "loading" });
  // Every change of state takes a new generation; a read that returns after one
  // (a focus read racing a sign-in or a sign-out) is stale and is dropped.
  const generation = useRef(0);
  const latestRead = useRef<Promise<boolean> | null>(null);
  const recheckInFlight = useRef<Promise<boolean> | null>(null);
  // Set by a re-check; cleared when a read finds a session, or the user signs in or out.
  const awaitingSessionRead = useRef(false);
  // An unauthorized answer is waiting for a read: if the next read finds no session,
  // the session ended rather than was signed out.
  const refusedPending = useRef(false);
  // Counts sign-ins and sign-outs; a read started before one does not take a later read's answer.
  const epoch = useRef(0);
  // Busy reads in a row; any other answer resets it.
  const busyReads = useRef(0);

  /**
   * Resolves true when the read found a session and the state shows it. A read that a
   * later read replaced resolves with that read's answer; one that a sign-in or a
   * sign-out replaced resolves false.
   */
  const read = useCallback((): Promise<boolean> => {
    const started = ++generation.current;
    const startedEpoch = epoch.current;
    // Only called once a later read, a sign-in or a sign-out has replaced this read.
    const replaced = (): Promise<boolean> | false =>
      startedEpoch === epoch.current &&
      latestRead.current !== null &&
      latestRead.current !== thisRead
        ? latestRead.current
        : false;
    const thisRead: Promise<boolean> = client.getSession().then(
      (session) => {
        if (started !== generation.current) return replaced();
        busyReads.current = 0;
        const ended = refusedPending.current;
        refusedPending.current = false;
        if (session === null) {
          setState((current) => ({
            status: "signed-out",
            ended: ended || (current.status === "signed-out" && current.ended === true),
          }));
          return false;
        }
        awaitingSessionRead.current = false;
        setState({ status: "signed-in", session });
        return true;
      },
      (error: unknown) => {
        if (started !== generation.current) return replaced();
        let failure = failureOf(error);
        busyReads.current = failure.kind === "busy" ? busyReads.current + 1 : 0;
        if (failure.kind === "busy" && busyReads.current > BUSY_AUTOMATIC_RETRIES) {
          failure = { kind: "busy", retryAfterSeconds: null };
        }
        setState((current) =>
          current.status === "loading" ? { status: "error", failure } : current,
        );
        return false;
      },
    );
    latestRead.current = thisRead;
    return thisRead;
  }, [client]);

  const recheck = useCallback((): Promise<boolean> => {
    if (recheckInFlight.current !== null) return recheckInFlight.current;
    if (awaitingSessionRead.current) return Promise.resolve(false);
    awaitingSessionRead.current = true;
    refusedPending.current = true;
    const check = read().finally(() => {
      if (recheckInFlight.current === check) recheckInFlight.current = null;
    });
    recheckInFlight.current = check;
    return check;
  }, [read]);

  /**
   * A sign-in or a sign-out ends every read and check in flight: they resolve false,
   * and an unauthorized answer before it no longer marks the session ended.
   */
  const endReads = useCallback(() => {
    generation.current++;
    epoch.current++;
    latestRead.current = null;
    recheckInFlight.current = null;
    awaitingSessionRead.current = false;
    refusedPending.current = false;
  }, []);

  useEffect(() => {
    const plainRead = () => void read();
    plainRead();
    window.addEventListener("focus", plainRead);
    const timer = window.setInterval(plainRead, SESSION_READ_INTERVAL_MS);
    return () => {
      window.removeEventListener("focus", plainRead);
      window.clearInterval(timer);
    };
  }, [read]);

  // Stable, so a timer that calls it is not restarted by another change of state.
  const reload = useCallback(() => {
    setState({ status: "loading" });
    void read();
  }, [read]);

  const value = useMemo<SessionValue>(
    () => ({
      state,
      client,
      reload,
      recheck,
      signedIn: (user) => {
        endReads();
        setState({ status: "signed-in", session: { user } });
      },
      signOut: async () => {
        endReads();
        try {
          await client.signOut();
          // A read or a check started while signing out may still answer with the old session.
          endReads();
          setState({ status: "signed-out" });
        } catch {
          void read();
        }
      },
    }),
    [state, client, read, reload, recheck, endReads],
  );

  return <SessionContext value={value}>{children}</SessionContext>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (value === null) throw new Error("useSession is used outside SessionProvider");
  return value;
}
