import { PERIOD_NONE } from "@/lib/dashboard-period";
import { rowButtonColor, rowButtonLabel } from "@/lib/row-buttons";
import type {
  FilterCombinator,
  FilterEntry,
  FilterOp,
  FilterRule,
  FormCondition,
  PropertyOptions,
  PropertyType,
  SortRule,
  ViewConfig,
  ViewType,
} from "@/db/schema/app";
import type { AggregateResult } from "@/lib/aggregate";
import { agendaDateProperty, agendaPriorityProperty, agendaStatusProperty, showsUndated } from "@/lib/agenda";
import { AUTOFILL_BODY, AUTOFILL_TITLE, isAutofillType, type AiAutofillConfig } from "@/lib/ai";
import { columnSettings, columnSortOf, pivotColumnProperty, pivotData, pivotMeasure, pivotRowProperty } from "@/lib/pivot";
import {
  boardMeasure,
  canStack,
  chartAccumulateOf,
  chartData,
  chartGroupProperty,
  chartMeasure,
  chartSortOf,
  chartTypeOf,
  measureFormat,
  measureRows,
  OTHER_KEY,
} from "@/lib/chart";
import {
  FILTER_COMBINATORS,
  FILTER_OPS,
  filterValues,
  isDayCount,
  isFilterGroup,
  isListOp,
  isRelativeDateRange,
  MAX_FILTER_DEPTH,
  MAX_FILTER_RULES,
  MAX_RELATIVE_DAYS,
  RELATIVE_DATE_RANGES,
  rangeNeedsDays,
} from "@/lib/filters";
import { asFiles } from "@/lib/files";
import { formDefaults, formQuestions, isPublicAskable, type ResolvedQuestion } from "@/lib/forms";
import { groupDateByOf, groupedType, groupTextByOf, numberGroupName, type GroupContext, type GroupSettings, type GroupValue } from "@/lib/grouping";
import { pageLabel } from "@/lib/labels";
import {
  CREATED_KEY,
  displayValue,
  isGroupable,
  isSortable,
  PropertyValueError,
  sortStatusOptions,
  TEXT_GROUP_TYPES,
  TITLE_KEY,
  UPDATED_KEY,
} from "@/lib/properties";
import { derivedType, formulaForEditing, rollupFormat, TITLE_FIELD, valueType } from "@/lib/derived";
import { dependencySettings } from "@/lib/dependencies";
import { parentOf } from "@/lib/dependent-options";
import { propertyDescription } from "@/lib/property-description";
import { valueFormat } from "@/lib/number-format";
import { formulaReferences, type PropertyLevel } from "@/lib/property-access";
import { parseFormula, relatedReads } from "@/lib/formula";
import { holdsOptions, holdsPeople, holdsTimestamp, isDerived, isReadOnlyType, PERSON_ME, STATUS_GROUPS } from "@/lib/property-types";
import { parseUniqueId, uniqueIdPrefix } from "@/lib/unique-id";

export type PropertyDef = { id: string; name: string; type: PropertyType; options: PropertyOptions };

/** Related database and its live rows per relation property id (see databases.getRelationTargets). */
export type RelationTargets = Record<
  string,
  {
    database: { id: string; title: string } | null;
    pairedName?: string | null;
    rows: { id: string; title: string }[];
    /** The related database's properties (rollups name the one they read). */
    properties?: PropertyDef[];
  }
>;

/** People person properties can show and hold (see databases.getPeople). */
export type PersonLookup = { id: string; name: string; email: string | null; active?: boolean };

/** Everything needed to show linked rows and people by name (see databases.getLookups). */
export type Lookups = { relations: RelationTargets; people: PersonLookup[] };

const NO_LOOKUPS: Lookups = { relations: {}, people: [] };

/** A related row by id or (case-insensitive, unique) title. */
function relatedRowId(prop: PropertyDef, targets: RelationTargets, value: unknown): string {
  const rows = targets[prop.id]?.rows ?? [];
  const raw = String(value ?? "").trim();
  const byId = rows.find((r) => r.id === raw);
  if (byId) return byId.id;
  const matches = rows.filter((r) => r.title.trim().toLowerCase() === raw.toLowerCase());
  if (matches.length === 1) return matches[0].id;
  throw new PropertyValueError(
    matches.length
      ? `"${raw}" matches ${matches.length} rows related to "${prop.name}"; use a row id`
      : `"${raw}" is not a row of the database related to "${prop.name}"`,
  );
}

/**
 * A person filter value: "me" stays "me" (it means whoever looks at the view), anything else is a
 * user id, email or (unique, case-insensitive) name of someone the caller can see.
 */
function personId(prop: PropertyDef, people: PersonLookup[], value: unknown): string {
  const raw = String(value ?? "").trim();
  if (raw.toLowerCase() === PERSON_ME) return PERSON_ME;
  const needle = raw.toLowerCase();
  const found =
    people.find((p) => p.id === raw) ??
    people.find((p) => p.email?.toLowerCase() === needle) ??
    (() => {
      const byName = people.filter((p) => p.name.trim().toLowerCase() === needle);
      if (byName.length > 1) {
        throw new PropertyValueError(`"${raw}" matches ${byName.length} people for "${prop.name}"; use an email or user id`);
      }
      return byName[0];
    })();
  if (!found) throw new PropertyValueError(`"${raw}" is not a person in this workspace (filter on "${prop.name}")`);
  return found.id;
}

export { FILTER_OPS } from "@/lib/filters";

const SPECIAL_KEYS: Record<string, string> = {
  title: TITLE_KEY,
  created_at: CREATED_KEY,
  updated_at: UPDATED_KEY,
};

const VALUE_OPS = new Set<FilterOp>([
  "contains",
  "does_not_contain",
  "equals",
  "not_equals",
  "is_any_of",
  "is_none_of",
  "gt",
  "gte",
  "lt",
  "lte",
  "is_within",
]);
const COMPARISONS = new Set<FilterOp>(["gt", "gte", "lt", "lte"]);
const DAY_OPS = new Set<FilterOp>(["equals", "gt", "gte", "lt", "lte"]);

/** Whether a property (or built-in key) holds dates or timestamps that relative date filters apply to. */
function holdsDates(key: string, prop: PropertyDef | undefined) {
  return prop ? valueType(prop) === "date" || holdsTimestamp(prop.type) : key === CREATED_KEY || key === UPDATED_KEY;
}

/** Timestamps and dates worked out by formulas: filtered by day, with a YYYY-MM-DD value (as date properties are). */
function filtersByDay(prop: PropertyDef) {
  return holdsTimestamp(prop.type) || (isDerived(prop.type) && derivedType(prop) === "date");
}

const PEOPLE_LABELS: Record<string, string> = { person: "Person", created_by: "Created by", last_edited_by: "Last edited by" };

function available(props: PropertyDef[]) {
  return ["title", "created_at", "updated_at", ...props.map((p) => `${p.name} (${p.type})`)].join(", ");
}

/** Resolves a property reference (id, case-insensitive name, or a special key) to its storage key. */
export function resolvePropertyKey(props: PropertyDef[], key: string): { key: string; prop?: PropertyDef } {
  const byId = props.find((p) => p.id === key);
  if (byId) return { key: byId.id, prop: byId };
  const needle = key.trim().toLowerCase();
  const byName = props.find((p) => p.name.trim().toLowerCase() === needle);
  if (byName) return { key: byName.id, prop: byName };
  const special = SPECIAL_KEYS[needle];
  if (special) return { key: special };
  throw new PropertyValueError(`Unknown property "${key}". Available: ${available(props)}`);
}

function optionId(prop: PropertyDef, value: unknown): string {
  const options = prop.options.options ?? [];
  const needle = String(value ?? "").trim().toLowerCase();
  const option = options.find((o) => o.id === value || o.name.trim().toLowerCase() === needle);
  if (!option) {
    throw new PropertyValueError(
      `"${String(value)}" is not an option of "${prop.name}". Options: ${options.map((o) => o.name).join(", ") || "none"}`,
    );
  }
  return option.id;
}

export type FilterInput = { property: string; op: FilterOp; value?: unknown; days?: number };
export type FilterGroupInput = { type: "group"; combinator?: FilterCombinator; rules: FilterEntryInput[] };
export type FilterEntryInput = FilterInput | FilterGroupInput;
export type SortInput = { property: string; direction?: "asc" | "desc" };

/** Converts an agent-facing filter (names, option names) to a stored FilterRule (ids). */
export function toFilterRule(props: PropertyDef[], input: FilterInput, lookups: Lookups = NO_LOOKUPS): FilterRule {
  const { key, prop } = resolvePropertyKey(props, input.property);
  if (input.days !== undefined && input.op !== "is_within") {
    throw new PropertyValueError(`"days" only applies to is_within filters (on "${input.property}")`);
  }
  if (!VALUE_OPS.has(input.op)) return { propertyId: key, op: input.op };
  if (input.value === undefined || input.value === null || input.value === "") {
    throw new PropertyValueError(`Filter "${input.op}" on "${input.property}" needs a value`);
  }
  if (input.op === "is_within") return relativeDateRule(key, prop, input);
  if (isListOp(input.op)) return listRule(key, prop, input, lookups);
  if (Array.isArray(input.value)) {
    throw new PropertyValueError(`Filter "${input.op}" on "${input.property}" takes a single value; is_any_of and is_none_of take a list`);
  }
  let value: unknown = input.value;
  // A formula filters like a property of its result type.
  const type = prop && valueType(prop);
  if (prop?.type === "checklist") {
    throw new PropertyValueError(`Checklist "${prop.name}" supports is_empty and is_not_empty`);
  } else if (prop?.type === "files") {
    throw new PropertyValueError(`Files "${prop.name}" supports is_empty and is_not_empty`);
  } else if (prop?.type === "place") {
    if (input.op !== "contains" && input.op !== "does_not_contain") {
      throw new PropertyValueError(`Place "${prop.name}" supports contains and does_not_contain (on its address), is_empty and is_not_empty`);
    }
    value = String(value);
  } else if (prop?.type === "unique_id") {
    if (!COMPARISONS.has(input.op) && input.op !== "equals" && input.op !== "not_equals") {
      throw new PropertyValueError(`Unique ID "${prop.name}" supports equals, not_equals, gt, gte, lt, lte, is_empty and is_not_empty`);
    }
    const n = parseUniqueId(value, uniqueIdPrefix(prop));
    if (n === null) {
      const prefix = uniqueIdPrefix(prop);
      throw new PropertyValueError(`"${prop.name}" filter value must be one of its IDs (${prefix ? `${prefix}-12 or ` : ""}12)`);
    }
    value = n;
  } else if (prop && filtersByDay(prop)) {
    if (!DAY_OPS.has(input.op)) {
      throw new PropertyValueError(
        `"${prop.name}" supports equals (on the day), gt (after), gte (on or after), lt (before), lte (on or before), is_within, is_empty and is_not_empty`,
      );
    }
    const day = String(value);
    if (!/^\d{4}-\d{2}-\d{2}/.test(day) || Number.isNaN(Date.parse(day.slice(0, 10)))) {
      throw new PropertyValueError(`"${prop.name}" filter value must be a date (YYYY-MM-DD)`);
    }
    value = day.slice(0, 10);
  } else if (prop?.type === "relation") {
    if (input.op !== "contains" && input.op !== "not_equals") {
      throw new PropertyValueError(
        `Relation "${prop.name}" supports contains, not_equals (does not contain), is_any_of, is_none_of, is_empty and is_not_empty`,
      );
    }
    value = relatedRowId(prop, lookups.relations, value);
  } else if (prop && holdsPeople(prop.type)) {
    if (input.op !== "contains" && input.op !== "not_equals") {
      throw new PropertyValueError(
        `${PEOPLE_LABELS[prop.type]} "${prop.name}" supports contains, not_equals (does not contain), is_any_of, is_none_of, is_empty and is_not_empty`,
      );
    }
    value = personId(prop, lookups.people, value);
  } else if (prop && holdsOptions(prop.type)) {
    if (COMPARISONS.has(input.op)) {
      throw new PropertyValueError(`"${input.op}" is not supported on select property "${prop.name}"`);
    }
    value = optionId(prop, value);
  } else if (type === "checkbox") {
    if (value === "true") value = true;
    else if (value === "false") value = false;
  } else if (prop && type === "number" && (COMPARISONS.has(input.op) || input.op === "equals" || input.op === "not_equals")) {
    const n = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(n)) throw new PropertyValueError(`"${prop.name}" filter value must be a number`);
    value = n;
  }
  return { propertyId: key, op: input.op, value };
}

/**
 * An is_any_of / is_none_of rule: a list of options (select, status, multi_select), related rows or
 * people ("me" included), each named as a single rule would name it. A single value counts as a
 * list of one.
 */
function listRule(key: string, prop: PropertyDef | undefined, input: FilterInput, lookups: Lookups): FilterRule {
  const values = filterValues(input.value);
  if (!values.length) throw new PropertyValueError(`Filter "${input.op}" on "${input.property}" needs at least one value`);
  let toId: (value: unknown) => string;
  if (prop?.type === "relation") toId = (v) => relatedRowId(prop, lookups.relations, v);
  else if (prop && holdsPeople(prop.type)) toId = (v) => personId(prop, lookups.people, v);
  else if (prop && holdsOptions(prop.type)) toId = (v) => optionId(prop, v);
  else {
    throw new PropertyValueError(
      `${input.op} applies to select, status, multi_select, relation, person, created_by and last_edited_by properties; "${input.property}" is ${prop?.type ?? "text"}`,
    );
  }
  return { propertyId: key, op: input.op, value: [...new Set(values.map(toId))] };
}

/** An is_within rule: a relative range on a date, plus a day count for past / next N days. */
function relativeDateRule(key: string, prop: PropertyDef | undefined, input: FilterInput): FilterRule {
  if (!holdsDates(key, prop)) {
    throw new PropertyValueError(
      `is_within only applies to date, created_time and last_edited_time properties and created_at / updated_at; "${input.property}" is ${prop?.type ?? "text"}`,
    );
  }
  const range = String(input.value).trim().toLowerCase();
  if (!isRelativeDateRange(range)) {
    throw new PropertyValueError(`is_within takes one of: ${RELATIVE_DATE_RANGES.join(", ")} (got "${String(input.value)}")`);
  }
  if (!rangeNeedsDays(range)) {
    if (input.days !== undefined) throw new PropertyValueError(`"days" only applies to past_n_days and next_n_days`);
    return { propertyId: key, op: "is_within", value: range };
  }
  if (!isDayCount(input.days)) {
    throw new PropertyValueError(`${range} needs "days", a whole number from 1 to ${MAX_RELATIVE_DAYS}`);
  }
  return { propertyId: key, op: "is_within", value: range, days: input.days };
}

/**
 * Converts agent-facing filters (rules and groups, see toFilterRule) to a stored filter tree.
 * Groups may nest MAX_FILTER_DEPTH levels; a group's combinator defaults to "and".
 */
export function toFilterEntries(props: PropertyDef[], inputs: FilterEntryInput[], lookups: Lookups = NO_LOOKUPS): FilterEntry[] {
  let count = 0;
  const convert = (entries: FilterEntryInput[], depth: number): FilterEntry[] =>
    entries.map((entry) => {
      if ("type" in entry && entry.type === "group") {
        if (depth >= MAX_FILTER_DEPTH) {
          throw new PropertyValueError(`Filter groups can be nested at most ${MAX_FILTER_DEPTH} levels deep`);
        }
        // The innermost group comes unchecked by the tools' input schema (see filtersInput).
        const combinator = entry.combinator ?? "and";
        if (!FILTER_COMBINATORS.includes(combinator)) throw new PropertyValueError(`A filter group's combinator must be "and" or "or"`);
        if (!Array.isArray(entry.rules) || !entry.rules.length) throw new PropertyValueError("A filter group needs at least one rule");
        return { type: "group", combinator, rules: convert(entry.rules, depth + 1) };
      }
      if (++count > MAX_FILTER_RULES) throw new PropertyValueError(`A view can have at most ${MAX_FILTER_RULES} filter rules`);
      // Those of the innermost group come unchecked by the tools' input schema (see filtersInput).
      const rule = entry as Partial<FilterInput>;
      if (typeof rule.property !== "string" || !rule.property) throw new PropertyValueError("A filter rule needs a property");
      if (!FILTER_OPS.includes(rule.op as FilterOp)) {
        throw new PropertyValueError(`Unknown filter operator "${String(rule.op)}". Use one of: ${FILTER_OPS.join(", ")}`);
      }
      return toFilterRule(props, entry as FilterInput, lookups);
    });
  return convert(inputs, 0);
}

export function toSortRule(props: PropertyDef[], input: SortInput): SortRule {
  const { key, prop } = resolvePropertyKey(props, input.property);
  if (prop && !isSortable(prop.type)) {
    throw new PropertyValueError(`Relation "${prop.name}" can't be sorted`);
  }
  return { propertyId: key, direction: input.direction ?? "asc" };
}

/**
 * Row values keyed by property name with option names instead of ids, related rows as
 * `{id, title}`, people as `{id, name}` and files as `{name, url}` (absolute with `appUrl`).
 * Empty values are omitted.
 */
export function displayProperties(
  props: PropertyDef[],
  values: Record<string, unknown>,
  lookups: Lookups = NO_LOOKUPS,
  appUrl = "",
) {
  const out: Record<string, unknown> = {};
  for (const prop of props) {
    const value =
      prop.type === "files"
        ? asFiles(values[prop.id]).map((f) => ({ name: f.name, url: `${appUrl}${f.url}` }))
        : prop.type === "relation"
        ? relatedRows(prop, lookups.relations, values[prop.id])
        : holdsPeople(prop.type)
          ? assignedPeople(lookups.people, values[prop.id])
          : displayValue(prop, values[prop.id]);
    if (value === null || value === undefined || (Array.isArray(value) && value.length === 0)) continue;
    out[prop.name] = value;
  }
  return out;
}

function relatedRows(prop: PropertyDef, targets: RelationTargets, value: unknown) {
  if (!Array.isArray(value)) return null;
  const byId = new Map((targets[prop.id]?.rows ?? []).map((r) => [r.id, r]));
  return value.flatMap((id) => {
    const row = byId.get(id);
    return row ? [{ id: row.id, title: pageLabel(row.title) }] : [];
  });
}

/** People of a person value the caller can see; ids of unknown people are left out. */
function assignedPeople(people: PersonLookup[], value: unknown) {
  if (!Array.isArray(value)) return null;
  const byId = new Map(people.map((p) => [p.id, p]));
  return value.flatMap((id) => {
    const person = byId.get(id);
    return person ? [{ id: person.id, name: person.name }] : [];
  });
}

function keyName(props: PropertyDef[], key: string) {
  return props.find((p) => p.id === key)?.name ?? key;
}

/**
 * A view's stored config with property and option names, for get_database output. Chart settings
 * are described with their defaults when `type` is "chart", and a dashboard's widgets each like a view.
 */
export function describeViewConfig(props: PropertyDef[], config: ViewConfig, lookups: Lookups = NO_LOOKUPS, type?: ViewType): object {
  const byId = new Map(props.map((p) => [p.id, p]));
  const describeEntry = (f: FilterEntry): object => {
    if (isFilterGroup(f)) return { type: "group", combinator: f.combinator, rules: f.rules.map(describeEntry) };
    const prop = byId.get(f.propertyId);
    const value =
      !prop || f.value === undefined || f.op === "is_within"
        ? f.value
        : Array.isArray(f.value)
          ? f.value.map((v) => filterValue(prop, v))
          : filterValue(prop, f.value);
    return {
      property: keyName(props, f.propertyId),
      op: f.op,
      ...(value !== undefined ? { value } : {}),
      ...(f.days !== undefined ? { days: f.days } : {}),
    };
  };
  const filterValue = (prop: PropertyDef, value: unknown) => {
    if (holdsPeople(prop.type)) return lookups.people.find((p) => p.id === value)?.name ?? value;
    if (prop.type !== "relation") return displayValue(prop, value) ?? value;
    const row = lookups.relations[prop.id]?.rows.find((r) => r.id === value);
    return row ? pageLabel(row.title) : value;
  };
  return {
    ...(config.groupBy ? { group_by: keyName(props, config.groupBy), ...describeGrouping(byId.get(config.groupBy), config) } : {}),
    ...(config.subGroupBy && byId.has(config.subGroupBy) ? { sub_group_by: keyName(props, config.subGroupBy) } : {}),
    ...(config.colorColumns === false ? { color_columns: false } : {}),
    ...(config.dateBy ? { date_by: keyName(props, config.dateBy) } : {}),
    ...(config.endDateBy ? { end_date_by: keyName(props, config.endDateBy) } : {}),
    ...(config.placeBy ? { place_by: keyName(props, config.placeBy) } : {}),
    ...(config.zoom ? { zoom: config.zoom } : {}),
    ...(config.calendarMode ? { calendar_mode: config.calendarMode } : {}),
    ...(config.showTable === false ? { show_table: false } : {}),
    ...(config.showWeekends === false ? { show_weekends: false } : {}),
    ...(config.showIcons === false ? { show_icons: false } : {}),
    ...(config.wrapProperties ? { wrap_properties: true } : {}),
    ...(config.loadLimit ? { load_limit: config.loadLimit } : {}),
    ...(config.cardSize ? { card_size: config.cardSize } : {}),
    ...(config.cover ? { cover: config.cover.source === "property" ? keyName(props, config.cover.propertyId) : config.cover.source } : {}),
    ...(config.subItems ? { sub_items: config.subItems } : {}),
    ...(config.openRows === "page" || config.openRows === "center" ? { open_rows: config.openRows } : {}),
    ...(config.periodBy ? { period_by: config.periodBy === PERIOD_NONE ? PERIOD_NONE : keyName(props, config.periodBy) } : {}),
    ...(config.comparison ? { comparison: config.comparison } : {}),
    ...(type === "dashboard" ? { period: config.period || "all" } : {}),
    ...(type === "chart" ? describeChart(props, config) : {}),
    ...(type === "pivot" ? describePivot(props, config) : {}),
    ...(type === "agenda" ? describeAgenda(props, config) : {}),
    ...(type === "board" ? describeBoard(props, config) : {}),
    ...(config.filters?.length ? { filters: config.filters.map(describeEntry) } : {}),
    ...(config.filters?.length && config.filterCombinator === "or" ? { filter_combinator: "or" } : {}),
    ...(config.sorts?.length
      ? { sorts: config.sorts.map((s) => ({ property: keyName(props, s.propertyId), direction: s.direction })) }
      : {}),
    ...(config.colorRules?.length
      ? {
          color_rules: config.colorRules.map((r) => ({
            color: r.color,
            ...(r.propertyId !== undefined ? { property: keyName(props, r.propertyId) } : {}),
            filters: (r.filters ?? []).map(describeEntry),
            ...(r.filterCombinator === "or" ? { filter_combinator: "or" } : {}),
          })),
        }
      : {}),
    ...(config.form ? { form: describeForm(props, config.form, lookups) } : {}),
    ...(type === "dashboard"
      ? {
          widgets: (config.widgets ?? []).map((w) => ({
            id: w.id,
            title: w.title || null,
            width: w.span,
            color: w.color ?? null,
            type: w.view.type,
            ...describeViewConfig(props, w.view.config, lookups, w.view.type),
          })),
        }
      : {}),
  };
}

/** A form view's questions (skipping ones about deleted properties), texts and default values, by name. */
function describeForm(props: PropertyDef[], form: NonNullable<ViewConfig["form"]>, lookups: Lookups) {
  const defaults = formDefaults(form, props);
  return {
    ...(form.title ? { title: form.title } : {}),
    ...(form.description ? { description: form.description } : {}),
    questions: formQuestions(form, props).map((q, _, all) => ({
      property: q.prop?.name ?? "title",
      ...(q.required ? { required: true } : {}),
      ...(q.label ? { label: q.label } : {}),
      ...(q.description ? { description: q.description } : {}),
      ...(q.prop && !isPublicAskable(q.prop.type) ? { public: false } : {}),
      ...(q.showIf ? { asked_when: describeCondition(q.showIf, all) } : {}),
      ...(q.minChoices !== undefined ? { min_choices: q.minChoices } : {}),
      ...(q.maxChoices !== undefined ? { max_choices: q.maxChoices } : {}),
    })),
    ...(Object.keys(defaults).length
      ? { defaults: displayProperties(props.filter((p) => p.id in defaults), defaults, lookups) }
      : {}),
    ...(form.confirmation ? { confirmation_message: form.confirmation } : {}),
    ...(form.allowAnother === false ? { allow_another: false } : {}),
    ...(form.showOwnAnswers ? { shows_own_answers: true } : {}),
    ...(form.oneByOne ? { one_question_at_a_time: true } : {}),
  };
}

/** A question's condition by name: the question it is about, the check, and option names or the text. */
function describeCondition(condition: FormCondition, questions: ResolvedQuestion<PropertyDef>[]) {
  const source = questions.find((q) => q.propertyId === condition.propertyId);
  const options = source?.prop?.options.options;
  return {
    question: source?.prop?.name ?? "title",
    check: condition.op,
    ...(condition.values ? { values: condition.values.map((v) => options?.find((o) => o.id === v)?.name ?? v) } : {}),
  };
}

/** What a board's column headers show, by name, when it isn't the card count (a stale calculation counts cards, like the board does). */
function describeBoard(props: PropertyDef[], config: ViewConfig) {
  const measure = boardMeasure(config, props);
  return measure.kind === "count" ? {} : { aggregate: measure.fn, aggregate_property: keyName(props, measure.prop.id) };
}

/** A chart's settings by name: what it measures (a stale calculation counts rows, like the chart does). */
function describeChart(props: PropertyDef[], config: ViewConfig) {
  const measure = chartMeasure(config, props);
  const chartType = chartTypeOf(config);
  const aggregate = {
    aggregate: measure.kind === "count" ? "count" : measure.fn,
    ...(measure.kind === "aggregate" ? { aggregate_property: keyName(props, measure.prop.id) } : {}),
  };
  // A number groups, stacks and sorts nothing.
  if (chartType === "number") return { chart_type: chartType, ...aggregate };
  const stackBy = config.stackBy && props.find((p) => p.id === config.stackBy);
  // Like the chart itself, a chart without a (usable) saved grouping groups the way a board would.
  const groupBy = chartGroupProperty(props, config);
  const accumulate = chartAccumulateOf(config, groupBy, measure);
  return {
    ...(groupBy ? { group_by: groupBy.name } : {}),
    chart_type: chartType,
    ...aggregate,
    ...(accumulate ? { accumulate } : {}),
    ...(stackBy && canStack(chartType, measure) && !accumulate ? { stack_by: stackBy.name } : {}),
    // Running totals go oldest first whatever the saved sort.
    chart_sort: accumulate ? "group" : chartSortOf(config),
    ...(config.showValues ? { show_values: true } : {}),
    ...(chartType === "donut" ? { show_legend: config.showLegend !== false } : {}),
  };
}

/**
 * A pivot's settings by name, as create_database_view takes them: its rows (group_by, falling back
 * as the pivot does), what its cells calculate (a stale calculation counts rows) and its columns.
 */
/** An agenda's settings as create_database_view takes them, with the properties it falls back to (see lib/agenda). */
function describeAgenda(props: PropertyDef[], config: ViewConfig) {
  const date = agendaDateProperty(config, props);
  return {
    ...(date ? { date_by: date.name } : {}),
    agenda: {
      status_by: agendaStatusProperty(config, props)?.name ?? null,
      priority_by: agendaPriorityProperty(config, props)?.name ?? null,
      show_undated: showsUndated(config),
    },
  };
}

function describePivot(props: PropertyDef[], config: ViewConfig) {
  const rowBy = pivotRowProperty(props, config);
  const columnBy = pivotColumnProperty(props, config, rowBy);
  const measure = pivotMeasure(config, props);
  const columns = columnSettings(config);
  return {
    ...(rowBy ? { group_by: rowBy.name, ...describeGrouping(rowBy, config) } : {}),
    aggregate: measure.kind === "count" ? "count" : measure.fn,
    ...(measure.kind === "aggregate" ? { aggregate_property: keyName(props, measure.prop.id) } : {}),
    chart_sort: chartSortOf(config),
    pivot: {
      columns_by: columnBy?.name ?? null,
      ...(columnBy ? describeSettings(columnBy, columns, "column") : {}),
      ...(columnBy ? { column_sort: columnSortOf(config) } : {}),
      show_totals: config.showTotals !== false,
    },
  };
}

/**
 * What a pivot view shows over `rows` (already filtered), for query_database: its columns' labels,
 * then each row group's values in that order (null where no rows fall), its total, the columns'
 * totals and the grand total. Plain numbers; created and edited times count by their UTC day.
 */
export function describePivotTable(
  props: PropertyDef[],
  config: ViewConfig,
  rows: { id: string; properties: Record<string, unknown> }[],
  lookups: Lookups = NO_LOOKUPS,
) {
  const rowBy = pivotRowProperty(props, config);
  if (!rowBy) return { note: "This pivot has no property to group rows by; add a select, status, date, text or other groupable property." };
  const columnBy = pivotColumnProperty(props, config, rowBy);
  const contextFor = (prop: PropertyDef): GroupContext => ({
    people: lookups.people.map((p) => ({ id: p.id, name: p.name, active: p.active !== false })),
    relationRows: prop.type === "relation" ? (lookups.relations[prop.id]?.rows ?? []).map((r) => ({ ...r, icon: null })) : undefined,
    dayOf: (value) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null),
  });
  const data = pivotData(rows, {
    rowBy,
    columnBy,
    measure: pivotMeasure(config, props),
    config,
    rowContext: contextFor(rowBy),
    ...(columnBy ? { columnContext: contextFor(columnBy) } : {}),
  });
  const valueOf = (cell: { rows: unknown[]; result: AggregateResult | null }) =>
    cell.rows.length && cell.result && cell.result.format !== "date" ? cell.result.value : null;
  return {
    group_by: rowBy.name,
    ...(columnBy ? { columns_by: columnBy.name, columns: data.columns.map((c) => chartGroupLabel(columnBy, c.value)) } : {}),
    rows: data.rows.map((r) => ({
      group: chartGroupLabel(rowBy, r.value),
      ...(columnBy ? { values: r.cells.map(valueOf) } : {}),
      total: valueOf(r.total),
      row_count: r.total.rows.length,
    })),
    ...(columnBy ? { column_totals: data.columns.map((c) => valueOf(c.total)) } : {}),
    grand_total: valueOf(data.grand),
    ...(data.moreColumns ? { note: `${data.moreColumns} more columns aren't shown.` } : {}),
  };
}

/** A chart group's name: an option, person, related row or status group, a date bucket, checked or not. */
function chartGroupLabel(prop: PropertyDef, value: GroupValue): string {
  switch (value.kind) {
    case "none":
      return `No ${prop.name}`;
    case "option":
      return value.option.name || "Untitled";
    case "status_group":
      return value.group;
    case "person":
      return value.person.name;
    case "checkbox":
      return value.checked ? "Checked" : "Unchecked";
    case "relation":
      return pageLabel(value.row.title);
    case "text":
      return value.text;
    case "letter":
      return value.letter;
    case "number":
      // Plain numbers, as row values are given: "1000 – 2000".
      return numberGroupName(value, { ...prop, options: {} }, (n) => String(n));
    case "date":
      switch (value.by) {
        case "day":
          return value.start;
        case "week":
          return `${value.start} to ${value.end}`;
        case "month":
          return value.start.slice(0, 7);
        case "quarter":
          return `${value.start.slice(0, 4)}-Q${Math.floor(Number(value.start.slice(5, 7)) / 3) + 1}`;
        case "year":
          return value.start.slice(0, 4);
      }
  }
}

/**
 * What a chart view plots over `rows` (already filtered), for query_database: one entry per bar,
 * point or slice with its label, value and row count, and stacked segments by series. Values are
 * plain numbers in `format` (percentages as fractions, date ranges in days); null when a group has
 * nothing to measure. Created and edited times count by their UTC day. With running totals each
 * point's value and row count are the running ones, and `period_value` the period's own.
 */
export function describeChartSeries(
  props: PropertyDef[],
  config: ViewConfig,
  rows: { id: string; properties: Record<string, unknown> }[],
  lookups: Lookups = NO_LOOKUPS,
) {
  if (chartTypeOf(config) === "number") {
    const measure = chartMeasure(config, props);
    const result = measureRows(rows, measure);
    return { format: measureFormat(measure), value: result && result.format !== "date" ? result.value : null, row_count: rows.length };
  }
  const groupBy = chartGroupProperty(props, config);
  if (!groupBy) return { note: "This chart has no property to group by; add a select, status, date or other groupable property." };
  const measure = chartMeasure(config, props);
  const stackBy = props.find((p) => p.id === config.stackBy && p.id !== groupBy.id && isGroupable(p.type)) ?? null;
  const contextFor = (prop: PropertyDef): GroupContext => ({
    people: lookups.people.map((p) => ({ id: p.id, name: p.name, active: p.active !== false })),
    relationRows: prop.type === "relation" ? (lookups.relations[prop.id]?.rows ?? []).map((r) => ({ ...r, icon: null })) : undefined,
    dayOf: (value) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null),
  });
  const data = chartData(rows, {
    groupBy,
    stackBy,
    measure,
    config,
    context: contextFor(groupBy),
    ...(stackBy ? { stackContext: contextFor(stackBy) } : {}),
  });
  const label = (prop: PropertyDef, key: string, value: GroupValue, other?: boolean) => (other || key === OTHER_KEY ? "Other" : chartGroupLabel(prop, value));
  const valueOf = (result: AggregateResult | null) => (result && result.format !== "date" ? result.value : null);
  const accumulate = chartAccumulateOf(config, groupBy, measure);
  return {
    group_by: groupBy.name,
    format: data.format,
    ...(accumulate ? { accumulate, total: data.total } : {}),
    series: data.groups.map((g) => ({
      group: label(groupBy, g.key, g.value, g.other),
      ...(g.value.kind === "date" ? { start: g.value.start, end: g.value.end } : {}),
      value: valueOf(g.result),
      row_count: g.rows.length,
      ...(g.period ? { period_value: valueOf(g.period.result) } : {}),
      ...(data.series.length
        ? {
            segments: g.segments
              .map((s, i) => ({ series: label(stackBy!, s.key, data.series[i].value, data.series[i].other), value: valueOf(s.result), row_count: s.rows.length }))
              .filter((s) => s.row_count > 0),
          }
        : {}),
    })),
  };
}

/** How an AI autofill property is filled in, with property names instead of ids. */
function describeAutofill(config: AiAutofillConfig, props: PropertyDef[]) {
  const source =
    config.source === AUTOFILL_TITLE || config.source === AUTOFILL_BODY
      ? config.source
      : props.find((p) => p.id === config.source)?.name;
  return {
    mode: config.mode,
    ...(config.mode === "translation" ? { language: config.language, source } : {}),
    ...(config.mode === "custom" ? { prompt: config.prompt, include_body: Boolean(config.includeBody) } : {}),
    auto_update: Boolean(config.auto),
    ...(config.requires?.length
      ? { only_rows_with: config.requires.flatMap((id) => props.find((p) => p.id === id)?.name ?? []) }
      : {}),
  };
}

/** The grouping settings that apply to how a view groups by `prop`. */
function describeGrouping(prop: PropertyDef | undefined, config: ViewConfig) {
  return {
    ...(prop ? describeSettings(prop, config, "group") : {}),
    ...(config.hideEmptyGroups ? { hide_empty_groups: true } : {}),
  };
}

/** The settings of grouping by `prop` that apply to its type, named `group_…` or a pivot's `column_…`. */
function describeSettings(prop: PropertyDef, settings: GroupSettings, prefix: "group" | "column") {
  const type = groupedType(prop);
  if (type === "date" || holdsTimestamp(type)) return { [`${prefix}_date_by`]: groupDateByOf(settings) };
  if (type === "status") return { [`${prefix}_status_by`]: settings.groupStatusBy === "group" ? "group" : "option" };
  if (TEXT_GROUP_TYPES.has(type)) return { [`${prefix}_text_by`]: groupTextByOf(settings) };
  // An unset range width is worked out from the values: null says so.
  if (type === "number") return { [`${prefix}_number_by`]: settings.groupNumberBy ?? null };
  return {};
}

/** The caller's level on a restricted property (see server/property-access PropertyAccessInfo). */
export type PropertyAccessNote = { level: PropertyLevel; perRow: boolean };

/**
 * How a restricted property's access reads in tool output: the caller's level, and whether rows
 * decide it (a person property exception: the level is the most any row gives).
 */
export function describeAccess(info: PropertyAccessNote | undefined) {
  if (!info) return {};
  return { access: info.level, ...(info.perRow ? { access_per_row: true } : {}) };
}

/**
 * The properties whose values a row leaves out (the caller may not see them there) and those it
 * shows read-only, by name, for row output. Empty lists are left out.
 */
export function describeRowAccess(props: PropertyDef[], row: { hidden?: string[]; readOnly?: string[] }) {
  const names = (ids: string[] | undefined) => (ids ?? []).flatMap((id) => props.find((p) => p.id === id)?.name ?? []);
  const hidden = names(row.hidden);
  const readOnly = names(row.readOnly);
  return {
    ...(hidden.length ? { hidden_properties: hidden } : {}),
    ...(readOnly.length ? { read_only_properties: readOnly } : {}),
  };
}

/** A property's access settings (server/property-access PropertyAccessSettings) for tool output. */
export type AccessSettingsInput = {
  everyone: PropertyLevel | "inherit";
  exceptions: (
    | { kind: "user"; id: string; name: string; email: string | null; level: PropertyLevel }
    | { kind: "group"; id: string; name: string; level: PropertyLevel }
    | { kind: "person"; id: string; name: string; level: PropertyLevel }
  )[];
  /** Others with full access to the database, whom the rules don't hold. */
  fullAccess?: { count: number; names: string[] };
};

export function describeAccessSettings(settings: AccessSettingsInput) {
  return {
    everyone: settings.everyone,
    exceptions: settings.exceptions.map((e) =>
      e.kind === "user"
        ? { user_id: e.id, name: e.name, ...(e.email ? { email: e.email } : {}), level: e.level }
        : e.kind === "group"
          ? { group_id: e.id, group: e.name, level: e.level }
          : { person_property: e.name, level: e.level },
    ),
    ...(settings.fullAccess?.count
      ? { not_restricted: { people_with_full_access: settings.fullAccess.count, names: settings.fullAccess.names } }
      : {}),
  };
}

/**
 * A property for get_database and friends. `props` (the database's properties the caller may
 * know of) name the properties a formula uses. `access`: the caller's level when the property is
 * restricted. `restricted`: some properties are kept from the caller, so a formula that reads one
 * of those (a property not in `props`) doesn't show its expression, which would name it by id.
 */
export function describeProperty(
  prop: PropertyDef,
  lookups: Lookups = NO_LOOKUPS,
  props: PropertyDef[] = [prop],
  { access, restricted = false }: { access?: PropertyAccessNote; restricted?: boolean } = {},
) {
  const relation = prop.type === "relation" ? prop.options.relation : undefined;
  const target = lookups.relations[prop.id];
  const expression = prop.options.formula?.expression ?? "";
  const known = new Set(props.map((p) => p.id));
  // Properties of related databases the caller may know of, by which formulas read related rows.
  const relatedProps = Object.values(lookups.relations).flatMap((r) => r?.properties ?? []);
  const relatedKnown = new Set(relatedProps.map((p) => p.id));
  const readsUnknown =
    prop.type === "formula" &&
    ((restricted && formulaReferences(expression).some((r) => r !== TITLE_FIELD && !known.has(r))) ||
      relatedReads(parseFormula(expression).ast).some((n) => n.key !== TITLE_FIELD && !relatedKnown.has(n.key)));
  const description = propertyDescription(prop);
  return {
    id: prop.id,
    name: prop.name,
    type: prop.type,
    // What it holds and how to fill it, in the words of whoever set the database up.
    ...(description ? { description } : {}),
    ...describeAccess(access),
    ...(prop.type === "formula"
      ? { formula: readsUnknown ? null : formulaForEditing(expression, props, TITLE_FIELD, relatedProps), result_type: derivedType(prop) }
      : {}),
    ...(prop.type === "rollup" ? { rollup: describeRollup(prop, lookups, props) } : {}),
    // How the app shows the values; they stay plain numbers here (a percentage as its fraction).
    ...(valueFormat(prop) ? { number_format: valueFormat(prop) } : {}),
    ...(prop.type === "date" && prop.options.date
      ? {
          date_options: {
            display: prop.options.date.display ?? "date",
            reminder_days_before: prop.options.date.reminder?.daysBefore ?? null,
            ...(prop.options.date.reminder ? { time_zone: prop.options.date.reminder.timeZone } : {}),
          },
        }
      : {}),
    ...(prop.type === "unique_id" ? { prefix: uniqueIdPrefix(prop) } : {}),
    // What it says on rows; what a click does is the automations with trigger button_clicked.
    ...(prop.type === "button" ? { button: { label: rowButtonLabel(prop), color: rowButtonColor(prop) } } : {}),
    // Each row names one person at most: a write naming more is refused.
    ...(prop.type === "person" && prop.options.person?.single ? { one_person: true } : {}),
    // No two rows hold the same value: a write repeating another row's is refused.
    ...(prop.options.unique ? { unique: true } : {}),
    // A row must hold a value: a write emptying it is refused, and new rows must give it.
    ...(prop.options.required ? { required: true } : {}),
    ...(holdsOptions(prop.type) ? { options: (prop.options.options ?? []).map((o) => o.name) } : {}),
    ...describeDependency(prop, props),
    ...(prop.type === "status" ? { status_groups: statusGroups(prop) } : {}),
    ...(relation
      ? {
          // A related database they can't see isn't named, not even by id.
          ...(target && !target.database ? {} : { related_database_id: relation.databaseId }),
          ...(target?.database ? { related_database: pageLabel(target.database.title) } : {}),
          two_way: Boolean(relation.pairedPropertyId),
          // Each row links one row at most: a write linking more is refused (update_database_property one_row).
          ...(relation.single ? { one_row: true } : {}),
          ...(target?.pairedName ? { paired_property: target.pairedName } : {}),
          // Sub-items (see set_sub_items): this property holds each row's parent, or lists its sub-items.
          ...(relation.role === "parent"
            ? { sub_items_role: "parent" }
            : props.some((p) => p.options.relation?.role === "parent" && p.options.relation.pairedPropertyId === prop.id)
              ? { sub_items_role: "sub_items" }
              : {}),
          // Dependencies (see set_dependencies): this property lists the rows each row waits for, or the rows waiting for it.
          ...(relation.role === "blocked_by"
            ? { dependency_role: "blocked_by", dependencies: describeDependencies(prop, props) }
            : props.some((p) => p.options.relation?.role === "blocked_by" && p.options.relation.pairedPropertyId === prop.id)
              ? { dependency_role: "blocking" }
              : {}),
        }
      : {}),
    ...(prop.type === "person"
      ? {
          people: lookups.people
            .filter((p) => p.active !== false)
            .map((p) => ({ id: p.id, name: p.name, ...(p.email ? { email: p.email } : {}) })),
        }
      : {}),
    ...(isReadOnlyType(prop.type) ? { read_only: true } : {}),
    // Filled in by the app's AI (values stay ordinary, editable text); see lib/ai AiAutofillConfig.
    ...(isAutofillType(prop.type) && prop.options.ai ? { ai_autofill: describeAutofill(prop.options.ai, props) } : {}),
  };
}

/**
 * A select depending on another (lib/dependent-options), by names: the property it depends on, and
 * for each option offered only with some of its options, those. Options left out are always offered.
 */
function describeDependency(prop: PropertyDef, props: PropertyDef[]) {
  const parent = parentOf(prop, props);
  if (!parent) return {};
  const names = new Map((parent.options.options ?? []).map((o) => [o.id, o.name]));
  const optionParents = Object.fromEntries(
    (prop.options.options ?? []).flatMap((o) => {
      const under = (o.parentOptionIds ?? []).flatMap((id) => names.get(id) ?? []);
      return under.length ? [[o.name, under]] : [];
    }),
  );
  return { depends_on: parent.name, option_parents: optionParents };
}

/** How rows follow the rows they wait for, by names (see set_dependencies). */
function describeDependencies(prop: PropertyDef, props: PropertyDef[]) {
  const settings = dependencySettings(prop, props);
  const name = (id: string | null) => (id && props.find((p) => p.id === id)?.name) || null;
  return {
    shift: settings.shift,
    skip_weekends: settings.skipWeekends,
    start_property: name(settings.start),
    end_property: name(settings.end),
  };
}

/**
 * What a rollup calculates, by names: its relation, the related database's property ("title"
 * for the related rows' titles; null when gone or hidden), the function and what values it gives.
 */
function describeRollup(prop: PropertyDef, lookups: Lookups, props: PropertyDef[]) {
  const config = prop.options.rollup;
  const relation = props.find((p) => p.id === config?.relationPropertyId && p.type === "relation");
  const target =
    config?.targetPropertyId === TITLE_FIELD
      ? TITLE_FIELD
      : (relation && lookups.relations[relation.id]?.properties?.find((p) => p.id === config?.targetPropertyId)?.name) || null;
  const format = rollupFormat(config?.function);
  return {
    relation: relation?.name ?? null,
    property: target,
    function: config?.function ?? null,
    result_type: derivedType(prop),
    // Percentages are fractions (0.25 = 25%) in values; filters compare percent points (25).
    format,
    ...(format === "percent" ? { display: config?.display ?? "number" } : {}),
  };
}

/** Option names of a status property per group, in order. */
function statusGroups(prop: PropertyDef) {
  const options = sortStatusOptions(prop.options.options ?? []);
  return Object.fromEntries(STATUS_GROUPS.map((group) => [group, options.filter((o) => o.group === group).map((o) => o.name)]));
}
