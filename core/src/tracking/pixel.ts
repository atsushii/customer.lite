// SPDX-License-Identifier: AGPL-3.0-only
import type { LinkTracking, TrackableEmail, TrackedMessage } from "./rewrite";
import { openUrl } from "./routes";
import { beforeLastEndTag } from "./html-links";
import { assertTokenIds, signOpenToken } from "./token";

// The open pixel (ADR 0046): one invisible image in a message's HTML part,
// whose URL is the tracker's `/o/<token>`, the token naming the project and
// the message only. A mail app that loads it reports an open; one that blocks
// images, or a text-only message, reports none.

/**
 * The email with the open pixel at the end of its HTML part, just before the
 * last `</body>` that is markup (never one in a comment or a script, where the
 * image would never load), and whether it was added. Only `html`
 * changes; a text-only email comes back as it is. Throws, before any work, when a
 * message ID is not a generated ID; the caller then sends the message without
 * it (ADR 0055: tracking never fails a send).
 */
export function addOpenPixel<E extends TrackableEmail>(
  email: E,
  tracking: LinkTracking,
  message: TrackedMessage,
): { email: E; tracked: boolean } {
  assertTokenIds(message);
  if (email.html === undefined) return { email, tracked: false };
  const token = signOpenToken(tracking.keys, message);
  const pixel = `<img src="${openUrl(tracking.origins.trackingOrigin, token)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">`;
  const end = beforeLastEndTag(email.html, "body");
  const html = email.html.slice(0, end) + pixel + email.html.slice(end);
  return { email: { ...email, html }, tracked: true };
}
