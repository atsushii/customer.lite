// SPDX-License-Identifier: AGPL-3.0-only
import { instantAtLocalTime, timeZone } from "../reports/time-zone";

/** A one-time trigger's minute in its named IANA zone (ADR 0016). */
export function onceInstant(at: string, timezone: string): number | null {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(at)) return null;
  const nominal = Date.parse(at + ":00Z");
  if (!Number.isFinite(nominal) || new Date(nominal).toISOString().slice(0, 16) !== at) return null;
  const zone = timeZone(timezone);
  return zone === null ? null : instantAtLocalTime(nominal, zone);
}

/** A description suitable for a confirmation or approval; never includes customer IDs. */
export function recipientDescription(
  recipients: { inAudience: string } | { customers: string[] } | { customerCount: number },
  audienceName?: string,
): string {
  if ("inAudience" in recipients)
    return audienceName
      ? `${audienceName} (${recipients.inAudience})`
      : `Saved audience ${recipients.inAudience}`;
  const count = "customers" in recipients ? recipients.customers.length : recipients.customerCount;
  return `${count} selected customer${count === 1 ? "" : "s"}`;
}
