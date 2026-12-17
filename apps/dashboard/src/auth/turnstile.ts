// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { TURNSTILE_SITE_KEY_META_NAME } from "./turnstile-meta";

// Cloudflare Turnstile on the sign-in page (ADR 0040): where the installation configures it, every
// code request carries a token of its widget, which the server checks with Siteverify. The widget
// stays out of sight unless Turnstile needs the person to interact. Each token is good for one
// request, so the widget is reset for the next one as soon as a token is taken.

/** Turnstile's script, rendering widgets only when asked (`render=explicit`). */
export const TURNSTILE_SCRIPT_URL =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** How long a request waits for the widget's token before it gives up. */
export const TOKEN_WAIT_MS = 30_000;

/** The part of the `turnstile` global the page uses. */
export interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string | undefined;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

/** The site key the page names; null where Turnstile is not configured. */
export function turnstileSiteKeyOfPage(): string | null {
  return (
    document
      .querySelector(`meta[name="${TURNSTILE_SITE_KEY_META_NAME}"]`)
      ?.getAttribute("content") || null
  );
}

export const TurnstileSiteKeyContext = createContext<string | null>(null);

/** The site key of the sign-in page's widget; null where Turnstile is not configured. */
export function useTurnstileSiteKey(): string | null {
  return useContext(TurnstileSiteKeyContext);
}

let loading: Promise<TurnstileApi> | null = null;

/** The `turnstile` global, loading its script once if it is not there yet. */
function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile !== undefined) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT_URL;
    script.onload = () =>
      window.turnstile === undefined
        ? reject(new Error("Turnstile did not load"))
        : resolve(window.turnstile);
    script.onerror = () => {
      // A later page may try again.
      loading = null;
      reject(new Error("Turnstile did not load"));
    };
    document.head.append(script);
  });
  return loading;
}

export interface TurnstileWidget {
  /** The widget's container: a callback ref for the element it renders into. */
  container: (element: HTMLDivElement | null) => void;
  /**
   * A token for one request: the widget's current one, or the next it gives. Null when Turnstile
   * is not configured; rejects when the widget fails, no token comes in `TOKEN_WAIT_MS`, or the
   * script did not load.
   */
  takeToken: () => Promise<string | undefined>;
}

/** Renders Turnstile's widget with `siteKey` into the container, while there is one. */
export function useTurnstile(siteKey: string | null): TurnstileWidget {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const widget = useRef<{ api: TurnstileApi; id: string } | null>(null);
  const token = useRef<string | null>(null);
  const waiting = useRef<
    Array<{ resolve: (token: string) => void; reject: (error: Error) => void }>
  >([]);
  const loadFailure = useRef<Error | null>(null);

  useEffect(() => {
    if (siteKey === null || element === null) return;
    let removed = false;
    loadTurnstile().then(
      (api) => {
        if (removed) return;
        const id = api.render(element, {
          sitekey: siteKey,
          action: "sign-in",
          appearance: "interaction-only",
          callback: (given: string) => {
            const waiter = waiting.current.shift();
            if (waiter === undefined) token.current = given;
            else {
              waiter.resolve(given);
              if (id !== undefined) api.reset(id);
            }
          },
          "expired-callback": () => {
            token.current = null;
          },
          // Turnstile retries by itself; a request waiting meanwhile is told at once.
          "error-callback": () => {
            token.current = null;
            for (const waiter of waiting.current.splice(0)) {
              waiter.reject(new Error("Turnstile failed"));
            }
          },
        });
        if (id !== undefined) widget.current = { api, id };
      },
      (error: Error) => {
        loadFailure.current = error;
      },
    );
    return () => {
      removed = true;
      if (widget.current !== null) widget.current.api.remove(widget.current.id);
      widget.current = null;
      token.current = null;
    };
  }, [siteKey, element]);

  const takeToken = useCallback(async (): Promise<string | undefined> => {
    if (siteKey === null) return undefined;
    if (loadFailure.current !== null) throw loadFailure.current;
    const current = token.current;
    if (current !== null) {
      token.current = null;
      if (widget.current !== null) widget.current.api.reset(widget.current.id);
      return current;
    }
    return new Promise<string>((resolve, reject) => {
      const waiter = {
        resolve: (given: string) => {
          clearTimeout(timer);
          resolve(given);
        },
        reject: (error: Error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      const timer = setTimeout(() => {
        waiting.current = waiting.current.filter((w) => w !== waiter);
        reject(new Error("Turnstile gave no token"));
      }, TOKEN_WAIT_MS);
      waiting.current.push(waiter);
    });
  }, [siteKey]);

  return { container: setElement, takeToken };
}
