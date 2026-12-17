// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import {
  browserTimeZone,
  deliveryPeriod,
  normalizeDeliveryLink,
  readDeliveryLink,
  writeDeliveryLink,
  type DeliveryLink,
  type DeliveryPeriod,
} from "./period";

/** The period a page's link names, and how to name another. */
export interface PeriodView {
  link: DeliveryLink;
  /** What the page says about a link it could not show as it was. */
  notes: string[];
  browserZone: string;
  /** The period's instants, the same for every read of the page until the link changes. */
  period: DeliveryPeriod;
  /** Names another period, interval or zone in the link, keeping its other parameters. */
  change: (next: Partial<DeliveryLink>) => void;
}

/**
 * The period, interval and zone of the page's link. The period is worked out from one instant,
 * when the page was opened or its link last changed, as opening that link would. So every read of
 * the page, metrics.get's and metrics.workflow's, asks for the same instants, and Try again reads
 * the same period again.
 */
export function usePeriodView(): PeriodView {
  const [params, setParams] = useSearchParams();
  const browserZone = useMemo(browserTimeZone, []);
  const [openedAt, setOpenedAt] = useState(() => Date.now());
  const { link, notes } = readDeliveryLink(params, browserZone);
  const { preset, timeZone } = link;
  const period = useMemo(
    () => deliveryPeriod(preset, timeZone, openedAt),
    [preset, timeZone, openedAt],
  );

  function change(next: Partial<DeliveryLink>) {
    setOpenedAt(Date.now());
    setParams(
      (current) => writeDeliveryLink(normalizeDeliveryLink({ ...link, ...next }), current),
      { replace: true, preventScrollReset: true },
    );
  }

  return { link, notes, browserZone, period, change };
}
