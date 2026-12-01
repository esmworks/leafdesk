import { describe, expect, it } from "vitest";
import { MOVE_GUARD_MS, MOVE_KEYS, moveKeyTaken } from "./mail-move-guard";

describe("moveKeyTaken", () => {
  it("takes a first press and one after a pause, never a repeat or a quick second press", () => {
    expect(moveKeyTaken(false, 10_000, 0)).toBe(true);
    expect(moveKeyTaken(true, 10_000, 0)).toBe(false);
    expect(moveKeyTaken(false, 10_000 + MOVE_GUARD_MS - 1, 10_000)).toBe(false);
    expect(moveKeyTaken(false, 10_000 + MOVE_GUARD_MS, 10_000)).toBe(true);
  });
  it("covers the keys that move a thread", () => {
    expect([...MOVE_KEYS]).toEqual(["e", "#", "!"]);
  });
});
