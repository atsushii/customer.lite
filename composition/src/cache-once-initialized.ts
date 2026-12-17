// SPDX-License-Identifier: AGPL-3.0-only
import type { Clock } from "@customer-lite/core";

/**
 * A per-key cache of something built once, such as sign-in (ADR 0040), whose
 * initialization does I/O. A build is shared only once its initialization has
 * settled: on Workers, a request that awaits I/O begun by another request waits
 * forever if that request is canceled first. So while a build initializes, a
 * lookup builds its own, and the first build to initialize is kept.
 *
 * A build whose initialization rejects is kept, answering as it does, for
 * `cooldownMs`, unless one has initialized, and the first lookup after that
 * builds anew, while the failed one answers for another `cooldownMs`. So a
 * passing failure heals without a redeploy, and a persistent or slow one does
 * not rebuild on every request. A build that throws instead is not kept: the
 * throw reaches the caller, and the next lookup builds anew.
 */
export function cacheOnceInitialized<K extends object, V extends { initialized: Promise<void> }>(
  cooldownMs: number,
): (key: K, clock: Clock, build: () => V) => V {
  const kept = new WeakMap<K, { value: V; failedAt: number | null }>();
  return (key, clock, build) => {
    const existing = kept.get(key);
    if (
      existing !== undefined &&
      (existing.failedAt === null || clock.now() - existing.failedAt < cooldownMs)
    ) {
      return existing.value;
    }
    const value = build();
    if (existing !== undefined) existing.failedAt = clock.now();
    // A settled build replaces what is kept, unless that has initialized already.
    const keepUnlessInitialized = (failedAt: number | null) => {
      const initializedKept = kept.get(key)?.failedAt === null;
      if (!initializedKept) kept.set(key, { value, failedAt });
    };
    value.initialized.then(
      () => keepUnlessInitialized(null),
      () => keepUnlessInitialized(clock.now()),
    );
    return value;
  };
}
