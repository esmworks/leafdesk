import { describe, expect, it } from "vitest";
import { TURN_RETRY_DELAYS_MS, turnRetryDelay } from "./turn-retry";

describe("turnRetryDelay", () => {
  it("waits longer each time and gives up after the last wait", () => {
    expect(turnRetryDelay(0)).toBe(TURN_RETRY_DELAYS_MS[0]);
    expect(turnRetryDelay(1)).toBe(TURN_RETRY_DELAYS_MS[1]);
    expect(TURN_RETRY_DELAYS_MS[1]).toBeGreaterThan(TURN_RETRY_DELAYS_MS[0]);
    expect(turnRetryDelay(TURN_RETRY_DELAYS_MS.length)).toBeNull();
    expect(turnRetryDelay(-1)).toBeNull();
  });
});
