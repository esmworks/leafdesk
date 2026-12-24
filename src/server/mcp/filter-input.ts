import { FILTER_OPS } from "@/lib/filters";
import type { FilterOp } from "@/db/schema/app";

/** Other names models give an operator, by the one meant. Only those that can mean nothing else. */
const OP_NAMES: Record<string, FilterOp> = {
  "=": "equals",
  "==": "equals",
  eq: "equals",
  equal: "equals",
  is: "equals",
  "!=": "not_equals",
  "<>": "not_equals",
  ne: "not_equals",
  neq: "not_equals",
  not_equal: "not_equals",
  does_not_equal: "not_equals",
  is_not: "not_equals",
  ">": "gt",
  greater_than: "gt",
  ">=": "gte",
  greater_than_or_equal: "gte",
  greater_than_or_equal_to: "gte",
  "<": "lt",
  less_than: "lt",
  "<=": "lte",
  less_than_or_equal: "lte",
  less_than_or_equal_to: "lte",
  in: "is_any_of",
  any_of: "is_any_of",
  not_in: "is_none_of",
  none_of: "is_none_of",
  not_contains: "does_not_contain",
  not_empty: "is_not_empty",
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * One rule or group with its operator under `op` and by its own name. What isn't understood stays
 * as given, for the check to refuse.
 */
function plain(entry: unknown): unknown {
  if (!isObject(entry)) return entry;
  if (entry.type === "group") return Array.isArray(entry.rules) ? { ...entry, rules: entry.rules.map(plain) } : entry;
  const { operator, ...rule } = entry;
  const given = entry.op ?? operator;
  if (typeof given !== "string") return entry;
  const name = given.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const op = (FILTER_OPS as readonly string[]).includes(name) ? name : Object.hasOwn(OP_NAMES, name) ? OP_NAMES[name] : given;
  return { ...rule, op };
}

/** What is wrong with a rule's operator, or null: the plain check lists the operators without naming what it got. */
function opProblem(entry: unknown): string | null {
  if (!isObject(entry)) return null;
  if (entry.type === "group") {
    for (const rule of Array.isArray(entry.rules) ? entry.rules : []) {
      const problem = opProblem(rule);
      if (problem) return problem;
    }
    return null;
  }
  if ((FILTER_OPS as readonly unknown[]).includes(entry.op)) return null;
  const got = entry.op === undefined ? `This rule has no "op", only: ${Object.keys(entry).join(", ") || "nothing"}` : `This rule has ${JSON.stringify(entry.op)}`;
  return `op: Invalid option: expected one of ${FILTER_OPS.map((op) => `"${op}"`).join("|")}. ${got}. A rule looks like {"property": "Status", "op": "equals", "value": "Done"}`;
}

type Issue = { message: string; path: PropertyKey[] };

/**
 * A tool's `filters` as models write them, read before the tool's own check. They often write the
 * operator as other query languages do (`eq`, `>=`, or under `operator`), and a refusal that only
 * lists the operators doesn't tell them whether its name or its value was wrong. So the usual other
 * names are understood, and what is still unknown is named.
 */
export function readFilters(filters: unknown): { filters: unknown; issues: Issue[] } {
  if (!Array.isArray(filters)) return { filters, issues: [] };
  const entries = filters.map(plain);
  const issues = entries.flatMap((entry, i) => {
    const message = opProblem(entry);
    return message ? [{ message, path: ["filters", i] }] : [];
  });
  return { filters: entries, issues };
}
