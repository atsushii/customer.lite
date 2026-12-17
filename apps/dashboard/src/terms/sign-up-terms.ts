// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useContext } from "react";
import {
  PRIVACY_URL_META_NAME,
  TERMS_URL_META_NAME,
  TERMS_VERSION_META_NAME,
} from "./sign-up-terms-meta";

/**
 * The Terms of Service a sign-up accepts (ADR 0071): their version, the Terms' effective date
 * `YYYY-MM-DD`, which a sign-in sends when its box is ticked, and the two pages the box links to.
 */
export interface SignUpTerms {
  version: string;
  termsUrl: string;
  privacyUrl: string;
}

/** The content of a meta element the Worker added; null when the page has none. */
function named(name: string): string | null {
  return document.querySelector(`meta[name="${name}"]`)?.getAttribute("content") || null;
}

/** Whether `value` is a web address, which a link may open. */
function isWebUrl(value: string): boolean {
  return URL.canParse(value) && ["https:", "http:"].includes(new URL(value).protocol);
}

/**
 * The Terms the page names (sign-up-terms-meta.ts); null where it names none, or not all three
 * with web addresses, as where the installation asks for none.
 */
export function signUpTermsOfPage(): SignUpTerms | null {
  const version = named(TERMS_VERSION_META_NAME);
  const termsUrl = named(TERMS_URL_META_NAME);
  const privacyUrl = named(PRIVACY_URL_META_NAME);
  if (version === null || termsUrl === null || privacyUrl === null) return null;
  if (!isWebUrl(termsUrl) || !isWebUrl(privacyUrl)) return null;
  return { version, termsUrl, privacyUrl };
}

export const SignUpTermsContext = createContext<SignUpTerms | null>(null);

/** The Terms a sign-up accepts; null where the installation asks for none. */
export function useSignUpTerms(): SignUpTerms | null {
  return useContext(SignUpTermsContext);
}
