import { describe, expect, it } from "vitest";
import { focusMoved, PEEK_HOLD_MS, spaceDown, spaceUp } from "./row-peek";

describe("row peek", () => {
  it("closes a held card when Space is let go", () => {
    const open = spaceDown(null, "r1", 1000);
    expect(open).toEqual({ rowId: "r1", since: 1000, stays: false });
    expect(spaceUp(open, 1000 + PEEK_HOLD_MS)).toBeNull();
  });

  it("keeps a tapped card until Space comes again", () => {
    const tapped = spaceUp(spaceDown(null, "r1", 1000), 1100);
    expect(tapped).toEqual({ rowId: "r1", since: 1000, stays: true });
    expect(spaceUp(tapped, 5000)).toBe(tapped);
    expect(spaceDown(tapped, "r1", 5000)).toBeNull();
    expect(spaceUp(null, 5000)).toBeNull();
  });

  it("follows focus from row to row and closes when it leaves them", () => {
    const tapped = spaceUp(spaceDown(null, "r1", 0), 50);
    expect(focusMoved(tapped, "r2")).toEqual({ rowId: "r2", since: 0, stays: true });
    expect(focusMoved(tapped, "r1")).toBe(tapped);
    expect(focusMoved(tapped, null)).toBeNull();
    expect(focusMoved(null, "r2")).toBeNull();
  });
});
