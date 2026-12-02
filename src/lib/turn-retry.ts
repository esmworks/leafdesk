/**
 * How a model turn that failed on a passing provider error (AiError `transient`: overloaded,
 * unreachable, a stream cut off, the provider too slow) is asked again: after each of these waits,
 * on top of the quick retries the AI library makes itself before a turn fails at all. A run whose
 * turns keep failing ends as it did before, once the waits are used up.
 */
export const TURN_RETRY_DELAYS_MS = [10_000, 45_000] as const;

/** The wait before the next retry of a run's turns, `retried` retries made so far; null when none is left. */
export function turnRetryDelay(retried: number): number | null {
  return retried >= 0 && retried < TURN_RETRY_DELAYS_MS.length ? TURN_RETRY_DELAYS_MS[retried] : null;
}
