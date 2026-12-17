// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";

/**
 * A link out of the dashboard, such as to the docs or the installation's contact. A web page
 * opens in a new tab with no referrer and says so: a muted "↗" for the eye and "(opens in a new
 * tab)" to a screen reader. A mail address (`web` false) opens the mail app and has no mark.
 */
export function WebLink({
  href,
  web = true,
  className,
  children,
}: {
  href: string;
  web?: boolean;
  className?: string;
  children: ReactNode;
}) {
  if (!web)
    return (
      <a href={href} className={className}>
        {children}
      </a>
    );
  return (
    <a href={href} className={className} target="_blank" rel="noreferrer">
      {children} <span className="visually-hidden">(opens in a new tab)</span>
      <span className="web-link-mark" aria-hidden="true">
        ↗
      </span>
    </a>
  );
}
