// SPDX-License-Identifier: AGPL-3.0-only
import { helpLinks } from "../help-links";
import { WebLink } from "../ui/WebLink";

/**
 * Help in the sidebar's footer: a disclosure with the links the installation names, and
 * nothing at all where it names none. A web link opens in a new tab, so the page stays as it
 * was; a mail link opens the mail app.
 */
export function Help() {
  const links = helpLinks();
  if (links.length === 0) return null;
  return (
    <nav className="help" aria-label="Help">
      <details>
        <summary>Help</summary>
        <ul>
          {links.map(({ label, href, web }) => {
            return (
              <li key={label}>
                <WebLink href={href} web={web}>
                  {label}
                </WebLink>
              </li>
            );
          })}
        </ul>
      </details>
    </nav>
  );
}
