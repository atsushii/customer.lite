// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type Ref } from "react";
import { Button } from "./Button";

type CopyResult = "" | "Copied." | "Copy failed. Select the text instead.";

/**
 * A button that copies `text`, and announces whether it did. `name` is its accessible name where
 * its visible word, `label`, is not enough to tell it from the others, and starts with that word.
 */
export function CopyButton({
  text,
  label = "Copy",
  name,
  ref,
}: {
  text: string;
  label?: string;
  name?: string;
  /** For a page that moves focus to it. */
  ref?: Ref<HTMLButtonElement>;
}) {
  const [copied, setCopied] = useState<CopyResult>("");
  return (
    <>
      <Button
        size="small"
        ref={ref}
        aria-label={name}
        onClick={() =>
          void (
            navigator.clipboard?.writeText(text) ?? Promise.reject(new Error("no clipboard"))
          ).then(
            () => setCopied("Copied."),
            () => setCopied("Copy failed. Select the text instead."),
          )
        }
      >
        {label}
      </Button>
      <span className="visually-hidden" role="status">
        {copied}
      </span>
    </>
  );
}

/**
 * Text to copy, such as a command or a key, set as code, with a copy button; the result is
 * announced.
 */
export function CopyableText({
  text,
  copyLabel = "Copy",
  ref,
}: {
  text: string;
  copyLabel?: string;
  /** The copy button, for a page that moves focus to it. */
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <div className="command">
      <code className="command-text">{text}</code>
      <CopyButton text={text} label={copyLabel} ref={ref} />
    </div>
  );
}
