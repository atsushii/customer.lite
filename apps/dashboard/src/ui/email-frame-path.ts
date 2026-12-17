// SPDX-License-Identifier: AGPL-3.0-only
// The path of the static page that shows an email's HTML (public/email-frame.html, ADR 0072).
// The server serves it with a policy of its own (composition/src/dashboard.ts), and
// apps/workers/test/dashboard.test.ts keeps this copy equal to composition's.
export const EMAIL_FRAME_PATH = "/email-frame";
