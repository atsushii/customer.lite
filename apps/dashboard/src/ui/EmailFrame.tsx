// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef } from "react";
import { EMAIL_FRAME_PATH } from "./email-frame-path";

/** The widths an email is shown at: a desktop mail app's (600px) and a phone's (375px). */
export type EmailWidth = "desktop" | "mobile";

/**
 * An email's HTML, shown only in the email frame (ADR 0072): a static page with a policy of its
 * own, embedded with `sandbox="allow-scripts"` so it runs in an opaque origin. The HTML goes to it
 * by postMessage once it has loaded, and again each time it changes; the frame shows it in an
 * inner frame that runs, submits and loads nothing but its inline styles and https: images. The
 * HTML is never put in the dashboard's own document.
 */
export function EmailFrame({ html, width }: { html: string; width: EmailWidth }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const loaded = useRef(false);
  const shown = useRef(html);
  // The frame is opaque, so it has no origin to name: "*" is the only target that reaches it.
  const post = () => frame.current?.contentWindow?.postMessage({ html: shown.current }, "*");
  useEffect(() => {
    shown.current = html;
    if (loaded.current) post();
  }, [html]);
  return (
    <div className="email-frame" data-width={width}>
      <iframe
        ref={frame}
        title="HTML part of the email"
        src={EMAIL_FRAME_PATH}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        onLoad={() => {
          loaded.current = true;
          post();
        }}
      />
    </div>
  );
}
