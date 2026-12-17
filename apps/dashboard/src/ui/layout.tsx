// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, type ReactNode, type Ref } from "react";
import { LabelledValues } from "./labelled-values";
import { LegalNotices } from "./LegalNotices";

const PRODUCT_NAME = "Customer.lite";

/** Sets the browser tab's title to the page's. */
export function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · ${PRODUCT_NAME}`;
  }, [title]);
}

/** The title of a page, a line under it (what identifies the page, or its purpose), and its page-wide actions. */
export function PageHeader({
  title,
  heading,
  description,
  actions,
}: {
  /** The page's name, for the tab's title, and its heading unless `heading` is given. */
  title: string;
  /** What the heading shows in place of `title`, such as a name tinted as author text. */
  heading?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  useDocumentTitle(title);
  return (
    <header className="page-header">
      <div className="page-header-text">
        {/* Focused after each navigation, so screen readers announce the new page. */}
        <h1 tabIndex={-1} data-page-title>
          {heading ?? title}
        </h1>
        {description === undefined ? null : <p className="muted">{description}</p>}
      </div>
      {actions === undefined ? null : <div className="page-header-actions">{actions}</div>}
    </header>
  );
}

/**
 * A page outside the shell, in two parts (DESIGN.md, "Sign-in and OAuth consent"): the brand,
 * the title and the form on the content surface, then a side part on the quiet surface.
 * They sit side by side on wide screens and are stacked, the form first, at narrow widths.
 */
export function TwoPartPage({
  title,
  children,
  side,
}: {
  /** The page's one heading. */
  title: string;
  /** The form part, under the heading. */
  children: ReactNode;
  /** The side part: its heading and what is under it. Without it the quiet surface is empty. */
  side?: { title: string; content: ReactNode };
}) {
  const titleId = useId();
  const sideTitleId = useId();
  return (
    <div className="two-part-page">
      <main className="two-part-main" aria-labelledby={titleId}>
        <p className="brand">
          <span className="brand-mark" aria-hidden="true" />
          {PRODUCT_NAME}
        </p>
        <div className="two-part-main-content stack">
          <h1 id={titleId}>{title}</h1>
          {children}
        </div>
        <LegalNotices />
      </main>
      {side === undefined ? (
        <div className="two-part-side" />
      ) : (
        <aside className="two-part-side" aria-labelledby={sideTitleId}>
          <div className="two-part-side-content stack">
            <h2 id={sideTitleId}>{side.title}</h2>
            {side.content}
          </div>
        </aside>
      )}
    </div>
  );
}

/** A titled section of a page. */
export function Panel({
  title,
  children,
  id,
  headingRef,
}: {
  title: string;
  children: ReactNode;
  /** For a link to the panel. */
  id?: string;
  /** For a page that moves the focus to the panel's heading when the panel appears. */
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  const headingId = useId();
  return (
    <section className="panel" id={id} aria-labelledby={headingId}>
      <div className="panel-header">
        <h2 id={headingId} ref={headingRef} tabIndex={headingRef === undefined ? undefined : -1}>
          {title}
        </h2>
      </div>
      <div className="panel-body">{children}</div>
    </section>
  );
}

/** A titled part of a page laid out on the page itself, not boxed: for page-level sections. */
export function Section({
  title,
  id,
  children,
}: {
  title: string;
  /** For a link to the section, as `#id`, which can move the focus to its heading. */
  id?: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section className="section" id={id} aria-labelledby={headingId}>
      <h2 id={headingId} tabIndex={id === undefined ? undefined : -1}>
        {title}
      </h2>
      {children}
    </section>
  );
}

/** One fact in a `summary-list`: its label above its value, which is `LabelledValues`. */
export function SummaryItem({ label, children }: { label: string; children: ReactNode }) {
  return (
    <li>
      <span className="summary-label">{label}</span>
      <span className="summary-value">
        <LabelledValues>{children}</LabelledValues>
      </span>
    </li>
  );
}
