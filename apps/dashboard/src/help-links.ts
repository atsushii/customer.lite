// SPDX-License-Identifier: AGPL-3.0-only
import {
  CHANGELOG_URL_META_NAME,
  CONTACT_URL_META_NAME,
  DOCS_URL_META_NAME,
  SOURCE_URL_META_NAME,
  STATUS_URL_META_NAME,
} from "./help-links-meta";

export interface HelpLink {
  label: string;
  href: string;
  /** A web page, which opens in a new tab; a mail address opens the mail app. */
  web: boolean;
}

/** The value of a meta element the Worker added, when it is a web address or, where allowed, a mail one. */
function namedUrl(name: string, schemes: readonly string[]): URL | null {
  const value = document.querySelector(`meta[name="${name}"]`)?.getAttribute("content");
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  return schemes.includes(url.protocol) ? url : null;
}

const WEB = ["https:", "http:"];

/** Where the docs are published, as a folder, where the page names them. */
function docsBase(): URL | null {
  const docs = namedUrl(DOCS_URL_META_NAME, WEB);
  if (docs !== null && !docs.pathname.endsWith("/")) docs.pathname += "/";
  return docs;
}

/**
 * The docs' page or section at `path` under docs/, where the page names the docs. A page is at
 * its path as the public site publishes it (docs/a/b.md at a/b/), and a section at the anchor
 * the site gives its heading ("## sending.pause" at #sendingpause).
 */
export function docsUrl(path: string): string | null {
  const docs = docsBase();
  return docs === null ? null : new URL(path, docs).href;
}

/** Where the installation takes contact, a web page or a mail address, where the page names one. */
export function contactLink(): HelpLink | null {
  const contact = namedUrl(CONTACT_URL_META_NAME, [...WEB, "mailto:"]);
  return contact === null
    ? null
    : { label: "Contact", href: contact.href, web: contact.protocol !== "mailto:" };
}

/**
 * The links Help offers, from what the page names (help-links-meta.ts): none is in the code, and
 * one the installation does not name is left out. The docs' pages are at their paths under
 * docs/, as the public site publishes them (docs/a/b.md at a/b/).
 */
export function helpLinks(): HelpLink[] {
  const links: HelpLink[] = [];
  const docs = docsBase();
  if (docs !== null) {
    links.push(
      { label: "Docs", href: docs.href, web: true },
      { label: "API reference", href: new URL("api/reference/", docs).href, web: true },
      {
        label: "MCP setup",
        href: new URL("mcp-setup/", docs).href,
        web: true,
      },
    );
  }
  const changelog = namedUrl(CHANGELOG_URL_META_NAME, WEB);
  if (changelog !== null) links.push({ label: "Changelog", href: changelog.href, web: true });
  const status = namedUrl(STATUS_URL_META_NAME, WEB);
  if (status !== null) links.push({ label: "Status", href: status.href, web: true });
  const contact = contactLink();
  if (contact !== null) links.push(contact);
  return links;
}

/**
 * Where the source code of what the installation runs can be had, where the page names a web
 * address for it: the AGPL's section 13 offer (ADR 0027), which `LegalNotices` keeps in sight.
 */
export function sourceCodeUrl(): string | null {
  return namedUrl(SOURCE_URL_META_NAME, WEB)?.href ?? null;
}
