// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useContext } from "react";
import { GOOGLE_SIGN_IN_META_NAME } from "./google-sign-in-meta";

/** Whether the page says the installation offers Google sign-in: never where it does not say so. */
export function googleSignInOfPage(): boolean {
  return (
    document.querySelector(`meta[name="${GOOGLE_SIGN_IN_META_NAME}"]`)?.getAttribute("content") ===
    "true"
  );
}

export const GoogleSignInContext = createContext(false);

/** Whether the sign-in page offers Google: only where the installation configures it (ADR 0040). */
export function useGoogleSignIn(): boolean {
  return useContext(GoogleSignInContext);
}
