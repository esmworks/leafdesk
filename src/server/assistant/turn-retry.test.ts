import { describe, expect, it } from "vitest";
import { TURN_RETRY_DELAYS_MS } from "@/lib/turn-retry";
import { AiError } from "@/server/ai/errors";
import { passingFailureRetries } from "./turn-retry";

const passing = () => new AiError("provider", "The AI provider failed: 529 overloaded", undefined, true);

describe("passingFailureRetries", () => {
  it("asks again after each wait, then gives up", async () => {
    const waits: number[] = [];
    const retry = passingFailureRetries(undefined, async (ms) => {
      waits.push(ms);
      return true;
    });
    expect(await retry(passing())).toBe(true);
    expect(await retry(passing())).toBe(true);
    expect(await retry(passing())).toBe(false);
    expect(waits).toEqual([...TURN_RETRY_DELAYS_MS]);
  });

  it("never asks again for a failure that would fail the same way", async () => {
    const retry = passingFailureRetries(undefined, async () => true);
    expect(await retry(new AiError("provider", "The AI provider failed: 401 invalid key"))).toBe(false);
    expect(await retry(new AiError("limitReached", "limit", undefined, true))).toBe(false);
    expect(await retry(new AiError("aborted", "Cancelled"))).toBe(false);
    expect(await retry(new Error("boom"))).toBe(false);
  });

  it("asks again after a slow provider's timeout", async () => {
    const retry = passingFailureRetries(undefined, async () => true);
    expect(await retry(new AiError("timeout", "slow", undefined, true))).toBe(true);
  });

  it("stops waiting when the run is stopped", async () => {
    const stop = new AbortController();
    const retry = passingFailureRetries(stop.signal);
    const asked = retry(passing());
    stop.abort();
    expect(await asked).toBe(false);
    expect(await retry(passing())).toBe(false);
  });
});
