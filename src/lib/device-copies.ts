/**
 * Pure rules shared by the copies areas keep on the device (components/offline/device-store.ts):
 * what is known of each kept thing, and which go once there are too many or they weren't used
 * for long. The Mail tab has finer rules of its own (lib/mail-local.ts).
 */

/** A kept thing, as its area's database lists it. */
export type DeviceCopyEntry = { key: string; workspaceId: string; usedAt: number; bytes: number };

/** Kept things go when they weren't opened for this long. */
export const DEVICE_COPY_MAX_AGE_MS = 60 * 24 * 60 * 60_000;

/** The keys that go: what wasn't used for `maxAgeMs`, and past the `maxCount` newest-used. */
export function entriesPastLimits(entries: DeviceCopyEntry[], now: number, { maxCount, maxAgeMs = DEVICE_COPY_MAX_AGE_MS }: { maxCount: number; maxAgeMs?: number }): string[] {
  const fresh = entries.filter((e) => now - e.usedAt <= maxAgeMs).sort((a, b) => b.usedAt - a.usedAt);
  const kept = new Set(fresh.slice(0, maxCount).map((e) => e.key));
  return entries.filter((e) => !kept.has(e.key)).map((e) => e.key);
}

/** About how much room a value takes as stored (strings are UTF-16 in memory). */
export const roughBytes = (value: unknown) => JSON.stringify(value).length * 2;
