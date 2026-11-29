import { describe, expect, it } from "vitest";
import { isMissingValue, isRequirable, missingRequired } from "./required-values";

describe("required values", () => {
  it("knows which types may be required", () => {
    expect(isRequirable("text")).toBe(true);
    expect(isRequirable("person")).toBe(true);
    expect(isRequirable("checkbox")).toBe(false);
    expect(isRequirable("formula")).toBe(false);
    expect(isRequirable("created_by")).toBe(false);
  });

  it("tells a missing value", () => {
    for (const value of [null, undefined, false, "", "  ", [], {}]) expect(isMissingValue(value)).toBe(true);
    for (const value of [0, "x", ["a"], { start: "2026-01-01" }, true]) expect(isMissingValue(value)).toBe(false);
  });

  it("lists the required properties a row leaves empty", () => {
    const props = [
      { id: "a", type: "text", options: { required: true } },
      { id: "b", type: "number", options: { required: true } },
      { id: "c", type: "text", options: {} },
      { id: "d", type: "checkbox", options: { required: true } },
    ];
    expect(missingRequired(props, { a: "Hi", b: null }).map((p) => p.id)).toEqual(["b"]);
    expect(missingRequired(props, { a: "Hi", b: 0 })).toEqual([]);
  });
});
