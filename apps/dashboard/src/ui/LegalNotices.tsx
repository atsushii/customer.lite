// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useRef, useState } from "react";
import { sourceCodeUrl } from "../help-links";
import { WebLink } from "./WebLink";

/** The project's website, which the attribution links to (NOTICE, section 7(b)). */
const PROJECT_URL = "https://customerlite.io";

/** The license's text at its publisher; the copy in the source is wherever SOURCE_URL points. */
const LICENSE_URL = "https://www.gnu.org/licenses/agpl-3.0.html";

/**
 * The installation's Appropriate Legal Notices (AGPL section 0, ADR 0027): one line at the foot of
 * the sidebar and of the pages outside the shell (the two-part pages and the first-run and plan
 * gates):
 *
 * - "Powered by Customer.lite", the attribution that NOTICE's section 7(b) term requires every
 *   version to keep, in sight. A modified version must say so here, under its 7(c) term, for
 *   example "Powered by Customer.lite (modified)".
 * - "Source code", the section 13 offer of the source to everyone who uses the installation, in
 *   sight, where the installation names its source.
 * - License, the line's item that opens the rest of the notices: the copyright line, that the work
 *   may be shared and changed under the license, that there is no warranty, and the license.
 *
 * The notice opens above the line, so License stays where it was (the line ends its column), and
 * License is brought into view if opening pushed it out of a scrolled sidebar.
 */
export function LegalNotices() {
  const source = sourceCodeUrl();
  const [open, setOpen] = useState(false);
  const noticeId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // `?.` twice: jsdom has no scrollIntoView.
    if (open) toggle.current?.scrollIntoView?.({ block: "nearest" });
  }, [open]);
  return (
    <div className="legal-notices">
      <p id={noticeId} hidden={!open}>
        © 2026 Customer.lite. Free software: you may share and change it under the{" "}
        <WebLink href={LICENSE_URL}>GNU AGPL v3</WebLink>. It comes with no warranty.
      </p>
      <p className="legal-notices-line">
        <WebLink href={PROJECT_URL}>Powered by Customer.lite</WebLink>
        {source === null ? null : <WebLink href={source}>Source code</WebLink>}
        {/* A button, not a <details> as Help's: the notice opens over the whole line, which a
            <details> in this wrapping row could not do. */}
        <button
          ref={toggle}
          type="button"
          aria-expanded={open}
          aria-controls={noticeId}
          onClick={() => setOpen((wasOpen) => !wasOpen)}
        >
          License
        </button>
      </p>
    </div>
  );
}
