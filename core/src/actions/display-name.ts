// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";

/**
 * A name a person gives a workspace, an organization or an API key, shown to other members (a
 * workspace's in mail to them too): no control characters (line breaks among
 * them), no format characters (bidirectional overrides and isolates,
 * zero-width characters, soft hyphens, tags), and no line or paragraph
 * separators, which can hide text or make a name read as something else. Emoji
 * joined with U+200D are refused too.
 */
export const displayName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((name) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name), {
    message: "must not contain control, format, or separator characters",
  });
