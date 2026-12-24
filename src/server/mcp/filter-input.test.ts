import { describe, expect, it } from "vitest";
import * as z from "zod";
import { readFilters } from "./filter-input";
import { refusingUnknownArguments } from "./strict-arguments";

const problem = (filters: unknown) => readFilters(filters).issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");

describe("readFilters", () => {
  it("leaves filters written as documented as they are", () => {
    const filters = [
      { property: "Status", op: "is_any_of", value: ["Todo"] },
      { type: "group", combinator: "or", rules: [{ property: "Due", op: "is_within", value: "next_n_days", days: 7 }] },
    ];
    expect(readFilters(filters)).toEqual({ filters, issues: [] });
    expect(readFilters("Status = Todo")).toEqual({ filters: "Status = Todo", issues: [] });
  });

  it("understands an operator's other names at every level", () => {
    const rule = (op: string) => ({ property: "Stock", op, value: 5 });
    const group = (rule: unknown) => ({ type: "group", rules: [{ type: "group", rules: [{ type: "group", rules: [rule] }] }] });
    const given = [{ property: "Stock", operator: ">=", value: 5 }, rule("Greater than"), group({ property: "Stock", operator: "eq", value: 5 })];
    expect(readFilters(given)).toEqual({ filters: [rule("gte"), rule("gt"), group(rule("equals"))], issues: [] });
  });

  it("says what a rule without a known operator had", () => {
    expect(problem([{ property: "Status", comparison: "equals", value: "Todo" }])).toMatch(
      /^filters\.0: op: .*This rule has no "op", only: property, comparison, value\./,
    );
    expect(problem([{ property: "Status", op: "matches", value: "Todo" }])).toMatch(/^filters\.0: op: .*This rule has "matches"\./);
    expect(problem([{ property: "Status", op: "constructor" }])).toMatch(/This rule has "constructor"/);
    expect(problem([{ type: "group", rules: [{ property: "Status", value: "Todo" }] }])).toMatch(/This rule has no "op", only: property, value\./);
  });

  it("reads the filters of a tool that takes them, and no other argument", async () => {
    const list = z.array(z.object({}).loose());
    const takes = refusingUnknownArguments(z.object({ filters: list.optional(), values: list.optional() }))["~standard"];
    const eq = [{ property: "Status", operator: "eq", value: "Todo" }];
    expect(await takes.validate({ filters: eq, values: eq })).toEqual({
      value: { filters: [{ property: "Status", op: "equals", value: "Todo" }], values: eq },
    });
    expect(await takes.validate({})).toEqual({ value: {} });
    expect(await takes.validate({ filters: [{ property: "Status" }] })).toMatchObject({ issues: [{ path: ["filters", 0] }] });
  });
});
