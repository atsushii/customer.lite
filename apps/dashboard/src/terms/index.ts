// SPDX-License-Identifier: AGPL-3.0-only
import { signUpTermsOfPage, type SignUpTerms } from "./sign-up-terms";

// The one place that chooses which Terms the dashboard shows, as workspaces/index.ts does: `vite`
// development, whose page the Worker does not serve, shows example Terms, so the sign-in page's
// box can be seen; a production build shows those the page names.

export function createSignUpTerms(): SignUpTerms | null {
  return import.meta.env.DEV
    ? {
        version: "2026-12-01",
        termsUrl: "https://example.com/terms",
        privacyUrl: "https://example.com/privacy",
      }
    : signUpTermsOfPage();
}
