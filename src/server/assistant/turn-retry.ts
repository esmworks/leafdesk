/**
 * Asking a run's failed turn again when the provider failed in passing (AiError `transient`),
 * after the waits of lib/turn-retry.ts. Used as (part of) a runTurns `retryTurn` hook: the turn's
 * tool calls were never answered, so nothing the run did is done twice. Stop (`signal`) ends a wait
 * at once, and the turn then fails as it would have.
 */
import { turnRetryDelay } from "@/lib/turn-retry";
import { isAiError } from "@/server/ai/errors";

/** A fresh counter for one run in this process: each call answers one failed turn. */
export function passingFailureRetries(signal?: AbortSignal, wait: (ms: number, signal?: AbortSignal) => Promise<boolean> = sleep) {
  let retried = 0;
  return async (error: unknown): Promise<boolean> => {
    if (!isAiError(error) || !error.transient || (error.code !== "provider" && error.code !== "timeout")) return false;
    if (signal?.aborted) return false;
    const delay = turnRetryDelay(retried);
    if (delay === null) return false;
    retried += 1;
    return wait(delay, signal);
  };
}

/** Waits `ms`; false when `signal` stopped the wait first. */
function sleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(false);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stopped);
      resolve(true);
    }, ms);
    const stopped = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener("abort", stopped, { once: true });
  });
}
