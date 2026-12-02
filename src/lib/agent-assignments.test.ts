import { describe, expect, it } from "vitest";
import { assignedTask, newlyNamed } from "./agent-assignments";

describe("newlyNamed", () => {
  it("finds only the people a write added", () => {
    const changes = [
      { rowId: "r1", before: { p: ["a"] }, after: { p: ["a", "b"] } },
      { rowId: "r2", before: {}, after: { p: ["c"], q: ["c", "d"] } },
      { rowId: "r3", before: { p: ["a"] }, after: { p: [] } },
    ];
    expect(newlyNamed(changes, ["p", "q"])).toEqual([
      { rowId: "r1", userId: "b", propertyId: "p" },
      { rowId: "r2", userId: "c", propertyId: "p" },
      { rowId: "r2", userId: "d", propertyId: "q" },
    ]);
  });

  it("ignores properties that aren't person ones and values that aren't lists", () => {
    expect(newlyNamed([{ rowId: "r", before: {}, after: { t: ["a"], p: "a" } }], ["p"])).toEqual([]);
  });
});

describe("assignedTask", () => {
  it("names the property without letting it break the quotes", () => {
    expect(assignedTask('Owner"\nX')).toContain('its "Owner  X" property');
    expect(assignedTask("  ")).toContain('its "person" property');
  });
});
