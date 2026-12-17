// SPDX-License-Identifier: AGPL-3.0-only
import type { ComponentProps } from "react";

type Variant = "default" | "primary" | "danger";

export interface ButtonProps extends ComponentProps<"button"> {
  variant?: Variant;
  /** `small` is for actions inside a table row or the sidebar. */
  size?: "default" | "small";
}

export function Button({
  variant = "default",
  size = "default",
  className,
  type = "button",
  ...props
}: ButtonProps) {
  const classes = [
    "button",
    variant === "default" ? "" : `button-${variant}`,
    size === "small" ? "button-small" : "",
    className ?? "",
  ];
  return <button type={type} className={classes.filter(Boolean).join(" ")} {...props} />;
}
