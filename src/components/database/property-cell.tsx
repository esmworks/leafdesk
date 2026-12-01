"use client";

import { Check, ExternalLink, Plus, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { Fragment, useContext, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { cn, Switch } from "@/components/ui";
import {
  asChecklist,
  checklistProgress,
  isEmailAddress,
  isDoneStatus,
  isPhoneNumber,
  optionOf,
  phoneHref,
  sortStatusOptions,
  statusFromCheckbox,
  statusGroupOf,
} from "@/lib/properties";
import { derivedType, isErrorValue, rollupFormat } from "@/lib/derived";
import { asFormulaStyle, styleClasses, type FormulaStyle } from "@/lib/formula";
import { asFiles } from "@/lib/files";
import { asPlace } from "@/lib/place";
import { holdsPeople, isAction, isDerived, isReadOnlyType } from "@/lib/property-types";
import { FilesDisplay, FilesEditor, type UploadFile } from "./files-cell";
import { PlaceDisplay } from "./place-cell";
import { Floating } from "./floating";
import { useFormulaErrorMessage } from "./formula-editor";
import { PersonChips, PersonPicker } from "./person-cell";
import { QuickAddContext, QuickAddParts } from "./quick-add";
import { HiddenValue } from "./property-access";
import { RatingStars } from "./rating-stars";
import { RelationChips, RelationPicker } from "./relation-cell";
import { useRelations } from "./relation-context";
import type { ChecklistItem, Property, SelectOption } from "./types";
import { useToday, useViewerTimeZone } from "./use-today";
import { dateDraft, dateStartDay, draftValue, extendDraft, formatDateValue, parseDateValue, type DateDraft } from "@/lib/date-value";
import { searchFold } from "@/lib/search-fold";
import { relativeDay } from "@/lib/date-options";
import { dayNumber, dayString } from "@/lib/time-zone";
import type { ColumnAlign, DateFormatKind, DateOptions, FormulaConfig, NumberFormat, PropertyOptions } from "@/db/schema/app";
import { DatePhraseInput } from "@/components/date-phrase-input";
import type { DatePhrase } from "@/lib/date-phrase";
import { calculationFormat, formatInFormat, isDuration, isRating, numberText, ratingMax, readNumber, valueFormat } from "@/lib/number-format";
import { numberShare } from "@/lib/number-display";
import { formatClock, formatStyledDate, isStyled, type DateStyle } from "@/lib/date-format";
import { availableOptions, parentOf } from "@/lib/dependent-options";
import { formatUniqueId, uniqueIdPrefix } from "@/lib/unique-id";
import { useSchema } from "./schema-context";
import { MarkerChip, useRowCell } from "./row-cell-context";
import { RepeatMark, RepeatRow } from "./row-repeat";
import { dateMarker, DATE_MARKERS } from "@/lib/template-values";
import { lazyPart } from "@/components/lazy-part";
import { CELL_TYPE_EVENT } from "@/lib/cell-typing";

// The place editor (its search and suggestions) loads when a place is first edited.
const PlaceEditor = lazyPart(() => import("./place-editor").then((m) => m.PlaceEditor));
/** A button property's button (row-button-cell.tsx); its code loads with the first one shown. */
export const RowButtonCell = lazyPart(
  () => import("./row-button-cell").then((m) => m.RowButtonCell),
  ({ variant }) => <div className={variant === "table" ? "min-h-[33px]" : variant === "panel" ? "min-h-[30px]" : "h-5"} />,
);
// Only the date editor shows it: kept out of the first load the row panel brings along.
const DayGrid = lazyPart(() => import("./date-day-grid").then((m) => m.DayGrid), <div className="h-60" />);

export type CreateOption = (propertyId: string, name: string) => Promise<SelectOption | null>;

export function OptionChip({
  option,
  onRemove,
  className,
  dot,
}: {
  option: SelectOption;
  onRemove?: () => void;
  className?: string;
  /** Status options show a dot before the name. */
  dot?: boolean;
}) {
  const t = useTranslations("database.cell");
  const tc = useTranslations("common");
  return (
    <span
      className={cn(
        `opt-${option.color} inline-flex max-w-full min-w-0 items-center gap-0.5 rounded px-1.5 text-xs leading-5`,
        className,
      )}
    >
      {dot && <span aria-hidden className="me-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-70" />}
      <span className="truncate">{option.name || tc("untitled")}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={t("removeOption", { name: option.name })}
          className="-me-0.5 rounded opacity-60 hover:opacity-100"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}

/**
 * What showing a value needs of its property. Published pages send their visitors no more than this
 * (server/publication publishedProperty: no formula expression, AI prompt or reminder), and the
 * app's own properties fit it too.
 */
export type ShownProperty = Pick<Property, "id" | "name" | "type"> & {
  options: Omit<PropertyOptions, "formula" | "date" | "ai"> & {
    formula?: Pick<FormulaConfig, "type">;
    date?: Pick<DateOptions, "display" | "format" | "clock">;
  };
};

function optionsOf(prop: ShownProperty) {
  return prop.options.options ?? [];
}

function selectedOptions(prop: ShownProperty, value: unknown): SelectOption[] {
  const ids = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  const options = optionsOf(prop);
  return ids.map((id) => options.find((o) => o.id === id)).filter((o): o is SelectOption => Boolean(o));
}

/**
 * Formats stored date values in the UI locale (see lib/date-value): days as calendar days, which
 * the viewer's time zone must not shift ("Oct 12, 2026"), times on the viewer's clock ("Oct 12,
 * 2026, 14:30"), ranges with an arrow ("Oct 12 → Oct 14, 2026", "Oct 12, 2026, 14:30 → 16:00").
 * Anything else that starts with a day shows as that day.
 */
export function useFormatDate(style?: DateStyle | null) {
  const format = useFormatter();
  const timeZone = useViewerTimeZone();
  return (value: string) => {
    // A property's own format and clock (lib/date-format), when it sets them.
    const styled = isStyled(style) ? formatStyledDate(value, (d, options) => format.dateTime(d, options), timeZone, style) : null;
    if (styled !== null) return styled;
    const text = formatDateValue(value, (d, options) => format.dateTime(d, options), timeZone);
    if (text !== null) return text;
    const d = new Date(`${value.slice(0, 10)}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}/.test(value) || Number.isNaN(d.getTime())) return value;
    return format.dateTime(d, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
  };
}

/**
 * Shows a date property's value: relatively when its options say so and it is within a week of
 * the viewer's today ("tomorrow", "in 3 days"), with the date in the tooltip; as the date otherwise.
 */
function DateValue({ prop, value }: { prop: ShownProperty; value: string }) {
  const style = prop.options.date;
  const formatDate = useFormatDate(style);
  if (style?.display === "relative") return <RelativeDate value={value} style={style} />;
  return <span>{formatDate(value)}</span>;
}

/**
 * A date said relatively: "Tomorrow", "Tomorrow, 14:30", "Today → In 3 days", "Today, 14:30 →
 * 16:00". An end too far away to say relatively is written as a date; a start too far away writes
 * the whole value as dates.
 */
function RelativeDate({ value, style }: { value: string; style?: DateStyle }) {
  const formatDate = useFormatDate(style);
  const format = useFormatter();
  const locale = useLocale();
  const today = useToday();
  const timeZone = useViewerTimeZone();
  const parts = parseDateValue(value);
  const clock = (iso: string) => formatClock((d, options) => format.dateTime(d, options), new Date(iso), style?.clock, timeZone);
  const relative = (s: string, capital: boolean) => {
    const text = relativeDay(dateStartDay(s, timeZone) ?? "", today, locale);
    if (!text) return null;
    const said = capital ? text.charAt(0).toLocaleUpperCase(locale) + text.slice(1) : text;
    return parts?.time ? `${said}, ${clock(s)}` : said;
  };
  const start = parts && relative(parts.start, true);
  if (!parts || !start) return <span>{formatDate(value)}</span>;
  if (!parts.end) return <span title={formatDate(value)}>{start}</span>;
  const sameDay = dateStartDay(parts.start, timeZone) === dateStartDay(parts.end, timeZone);
  const end = parts.time && sameDay ? clock(parts.end) : (relative(parts.end, false) ?? formatDate(parts.end));
  return <span title={formatDate(value)}>{`${start} → ${end}`}</span>;
}

/**
 * A created or last edited time: as the property's date options say (a format, a clock, relative),
 * else date and time in the viewer's locale.
 */
function StampValue({ prop, value, formatDateTime }: { prop: ShownProperty; value: string; formatDateTime: (value: string) => string }) {
  const style = prop.options.date;
  const formatDate = useFormatDate(style);
  if (style?.display === "relative") return <RelativeDate value={value} style={style} />;
  return <span className="truncate">{isStyled(style) ? formatDate(value) : formatDateTime(value)}</span>;
}

/** Formats a timestamp (created or last edited time) as date and time in the viewer's locale and time zone. */
export function useFormatDateTime() {
  const format = useFormatter();
  return (value: string) => {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return value;
    return format.dateTime(d, { dateStyle: "medium", timeStyle: "short" });
  };
}

/**
 * Formats a number value in the UI locale (grouping and decimal separator), as a percentage or
 * an amount of money when the property's number format says so. `auto`: the most decimal places
 * when the format doesn't fix them (see lib/number-format).
 */
export function useFormatNumber() {
  const format = useFormatter();
  return (value: number, numberFormat?: NumberFormat | null, auto?: number) =>
    formatInFormat(value, numberFormat, (n, options) => format.number(n, options), auto);
}

export function isEmptyValue(prop: ShownProperty, value: unknown) {
  if (value === null || value === undefined || value === "") return true;
  // A formula's unticked checkbox counts as empty, like a checkbox property's.
  if (isDerived(prop.type)) return value === false || (Array.isArray(value) && value.length === 0);
  if (prop.type === "relation" || holdsPeople(prop.type)) return !Array.isArray(value) || value.length === 0;
  if (prop.type === "checklist") return asChecklist(value).length === 0;
  if (prop.type === "files") return asFiles(value).length === 0;
  if (prop.type === "place") return asPlace(value) === null;
  if (Array.isArray(value)) return selectedOptions(prop, value).length === 0;
  if (prop.type === "select" || prop.type === "status") return selectedOptions(prop, value).length === 0;
  if (prop.type === "checkbox") return value !== true;
  return false;
}

/**
 * Read-only rendering of a property value (board cards, read-only panels). `style`: how a styled
 * formula result shows (the row's `styles`).
 */
export function PropertyDisplay({ prop, value, wrap, style }: { prop: ShownProperty; value: unknown; wrap?: boolean; style?: FormulaStyle }) {
  const formatDateTime = useFormatDateTime();
  const formatNumber = useFormatNumber();
  if (prop.type === "status" && prop.options.statusDisplay === "checkbox") return <CheckboxBox checked={isDoneStatus(prop, value)} />;
  if (value === null || value === undefined || value === "") return null;
  switch (prop.type) {
    case "text":
      return <span className={cn(wrap ? "whitespace-pre-wrap break-words" : "truncate")}>{String(value)}</span>;
    case "number": {
      if (typeof value !== "number") return <span className="tabular-nums">{String(value)}</span>;
      if (isRating(prop.options.number)) return <RatingStars value={value} max={ratingMax(prop.options.number)} label={prop.name} />;
      const text = formatNumber(value, prop.options.number);
      const display = prop.options.numberDisplay;
      if (display) {
        return (
          <ProgressDisplay display={display.display} share={numberShare(value, display, prop.options.number)} text={text} color={display.color} />
        );
      }
      return <span className="tabular-nums">{text}</span>;
    }
    case "url":
      return (
        <a
          href={String(value)}
          target="_blank"
          rel="noreferrer noopener"
          className={cn("text-fg underline decoration-border underline-offset-2 hover:decoration-fg-muted", wrap ? "break-all" : "truncate")}
          onClick={(e) => e.stopPropagation()}
        >
          {String(value).replace(/^https?:\/\//i, "")}
        </a>
      );
    case "email":
    case "phone":
      return (
        <a
          href={prop.type === "email" ? `mailto:${String(value)}` : phoneHref(String(value))}
          className={cn("text-fg underline decoration-border underline-offset-2 hover:decoration-fg-muted", wrap ? "break-all" : "truncate")}
          onClick={(e) => e.stopPropagation()}
        >
          {String(value)}
        </a>
      );
    case "date": {
      const marker = dateMarker(value);
      return marker ? <MarkerChip marker={marker} /> : <DateValue prop={prop} value={String(value)} />;
    }
    case "created_time":
    case "last_edited_time":
      return <StampValue prop={prop} value={String(value)} formatDateTime={formatDateTime} />;
    case "checklist":
      return <ChecklistDisplay value={value} wrap={wrap} />;
    case "files":
      return <FilesDisplay value={value} wrap={wrap} />;
    case "place":
      return <PlaceDisplay value={value} wrap={wrap} />;
    case "unique_id":
      return <span className="truncate tabular-nums">{formatUniqueId(value, uniqueIdPrefix(prop))}</span>;
    case "checkbox":
      return <CheckboxBox checked={value === true} />;
    case "relation":
      return <RelationChips prop={prop} value={value} wrap={wrap} />;
    case "person":
    case "created_by":
    case "last_edited_by":
      return <PersonChips value={value} wrap={wrap} />;
    case "formula":
    case "rollup":
      return <DerivedDisplay prop={prop} value={value} wrap={wrap} style={prop.type === "formula" ? asFormulaStyle(style) : null} />;
    case "select":
    case "multi_select":
    case "status": {
      const selected = selectedOptions(prop, value);
      if (!selected.length) return null;
      return (
        <span data-cut-list="" className={cn("flex min-w-0 gap-1", wrap ? "flex-wrap" : "overflow-hidden")}>
          {selected.map((o) => (
            <OptionChip key={o.id} option={o} dot={prop.type === "status"} />
          ))}
        </span>
      );
    }
  }
}

/** A value of a related row beside its title in a relation's chips (lib/relation-options). */
type RowValues = { properties: Record<string, unknown>; hidden?: string[]; styles?: Record<string, FormulaStyle> };

/**
 * The properties a card or list entry shows for a row: those with a value, and those whose value
 * the viewer may not see (a lock stands in for it, see RowValue).
 */
export function shownValues<P extends Property>(props: P[], row: RowValues, { buttons = false } = {}): P[] {
  return props.filter((p) => row.hidden?.includes(p.id) || (buttons && isAction(p.type)) || !isEmptyValue(p, row.properties[p.id]));
}

/** A row's value, read-only: its display, or a lock when the viewer may not see it (property access). */
export function RowValue({ prop, row, wrap }: { prop: ShownProperty; row: RowValues; wrap?: boolean }) {
  if (row.hidden?.includes(prop.id)) return <HiddenValue />;
  return <PropertyDisplay prop={prop} value={row.properties[prop.id]} wrap={wrap} style={row.styles?.[prop.id]} />;
}

/** Classes and inline style of a styled formula result (see lib/formula style()). */
function styledProps(styles: readonly string[] | undefined, className?: string) {
  if (!styles?.length) return { className };
  const s = styleClasses(styles);
  const lines = [s.underline && "underline", s.strike && "line-through"].filter(Boolean).join(" ");
  return {
    className: cn(
      className,
      s.bold && "font-semibold",
      s.italic && "italic",
      s.code && "rounded bg-bg-subtle px-1 font-mono text-[0.9em]",
      s.background && `opt-${s.background} rounded px-1`,
      // After the background: a result's own text color wins over the background's.
      s.color && `fx-${s.color}`,
    ),
    style: lines ? { textDecorationLine: lines } : undefined,
  };
}

/**
 * A formula's value, shown as its result type, with its styles; a row the formula fails on shows
 * an error marker with the reason on hover.
 */
function DerivedDisplay({ prop, value, wrap, style }: { prop: ShownProperty; value: unknown; wrap?: boolean; style?: FormulaStyle | null }) {
  const t = useTranslations("database.formula");
  const errorMessage = useFormulaErrorMessage();
  const formatDate = useFormatDate();
  const formatDateTime = useFormatDateTime();
  const formatNumber = useFormatNumber();
  const textClass = wrap ? "whitespace-pre-wrap break-words" : "truncate";
  if (style && "parts" in style && typeof value === "string" && !isErrorValue(value)) {
    // Text put together from styled parts.
    return (
      <span className={textClass}>
        {style.parts.map((part, i) => (
          <span key={i} {...styledProps(part.styles)}>
            {part.text}
          </span>
        ))}
      </span>
    );
  }
  const whole = style && "styles" in style ? style.styles : undefined;
  if (isErrorValue(value)) {
    const message = t("errorTitle", { message: errorMessage(value.error) });
    return (
      <span className="inline-flex min-w-0 items-center gap-1 text-xs text-danger" title={message} aria-label={message}>
        <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{t("error")}</span>
      </span>
    );
  }
  if (Array.isArray(value)) {
    const links = prop.type === "rollup" ? prop.options.rollup?.links : undefined;
    if (links) return <RollupLinks kind={links} values={value.map(String)} className={textClass} />;
    return <span className={textClass}>{value.map(String).join(", ")}</span>;
  }
  if (prop.type === "rollup" && typeof value === "number") return <RollupNumber prop={prop} value={value} />;
  switch (derivedType(prop)) {
    case "number": {
      // A formula giving an amount or a percentage shows in its number format; as a bar or a ring when it says so.
      if (typeof value !== "number") return <span {...styledProps(whole, "tabular-nums")}>{String(value)}</span>;
      if (isRating(valueFormat(prop))) return <RatingStars value={value} max={ratingMax(valueFormat(prop))} label={prop.name} />;
      const text = formatNumber(value, valueFormat(prop));
      const display = prop.options.numberDisplay;
      if (display) return <ProgressDisplay display={display.display} share={numberShare(value, display, valueFormat(prop))} text={text} color={display.color} />;
      return <span {...styledProps(whole, "tabular-nums")}>{text}</span>;
    }
    case "checkbox":
      return whole ? (
        <span {...styledProps(whole, "inline-flex")}>
          <CheckboxBox checked={value === true} />
        </span>
      ) : (
        <CheckboxBox checked={value === true} />
      );
    case "date": {
      // A day, a time or a range (see lib/date-value), else a timestamp with its time.
      const text = String(value);
      return <span {...styledProps(whole, "truncate")}>{parseDateValue(text) || text.length <= 10 ? formatDate(text) : formatDateTime(text)}</span>;
    }
    default:
      return <span {...styledProps(whole, textClass)}>{String(value)}</span>;
  }
}

/** A rollup's URL, email or phone values, each a link that opens it (a page, a new email, a call). */
function RollupLinks({ kind, values, className }: { kind: "url" | "email" | "phone"; values: string[]; className: string }) {
  const hrefOf = (value: string) =>
    kind === "email" ? `mailto:${value}` : kind === "phone" ? phoneHref(value) : /^https?:\/\//i.test(value) ? value : null;
  return (
    <span className={className}>
      {values.map((value, i) => {
        const href = hrefOf(value);
        return (
          <Fragment key={i}>
            {i > 0 && ", "}
            {href ? (
              <a
                href={href}
                target={kind === "url" ? "_blank" : undefined}
                rel="noreferrer noopener"
                className="text-fg underline decoration-border underline-offset-2 hover:decoration-fg-muted"
                onClick={(e) => e.stopPropagation()}
              >
                {kind === "url" ? value.replace(/^https?:\/\//i, "") : value}
              </a>
            ) : (
              value
            )}
          </Fragment>
        );
      })}
    </span>
  );
}

/**
 * A rollup's number: a count or sum, a length of time in days, or a percentage shown as a
 * number, a bar or a ring (the rollup's display setting).
 */
function RollupNumber({ prop, value }: { prop: ShownProperty; value: number }) {
  const t = useTranslations("database.calculate");
  const format = useFormatter();
  const formatNumber = useFormatNumber();
  const relations = useRelations();
  const config = prop.options.rollup;
  const kind = rollupFormat(config?.function);
  if (kind === "days") return <span className="tabular-nums">{t("days", { count: value })}</span>;
  if (kind !== "percent") {
    // Averages and medians rarely end evenly; two decimals are plenty, as in table footers.
    const rounded = config?.function === "average" || config?.function === "median";
    // A sum of amounts is an amount: in the format of the number property (or formula) it reads
    // (filled in by the server, else from the related database when it's loaded here).
    const target = config && relations?.targets[config.relationPropertyId]?.properties.find((p) => p.id === config.targetPropertyId);
    const unit = config?.number ?? (config && target ? calculationFormat(config.function, { number: valueFormat(target) }) : undefined);
    const text = formatNumber(value, unit, rounded ? 2 : undefined);
    const display = prop.options.numberDisplay;
    if (display) return <ProgressDisplay display={display.display} share={numberShare(value, display, unit)} text={text} color={display.color} />;
    return <span className="tabular-nums">{text}</span>;
  }
  const text = format.number(value, { style: "percent", maximumFractionDigits: 1 });
  // A bar or a ring with its color and "divide by" (numberDisplay), else as the rollup's settings say.
  const display = prop.options.numberDisplay;
  if (display) {
    return <ProgressDisplay display={display.display} share={numberShare(value, display, { format: "percent" })} text={text} color={display.color} />;
  }
  if (config?.display === "bar" || config?.display === "ring") {
    return <ProgressDisplay display={config.display} share={Math.min(1, Math.max(0, value))} text={text} />;
  }
  return <span className="tabular-nums">{text}</span>;
}

/**
 * A share from 0 to 1 as a bar or a ring with `text` (the value) beside it: rollup percentages and
 * number properties shown that way. `color` is an option color; the accent color without one.
 */
export function ProgressDisplay({
  display,
  share,
  text,
  color,
}: {
  display: "bar" | "ring";
  share: number;
  text: string;
  color?: string;
}) {
  const label = <span className="text-xs text-fg-muted tabular-nums">{text}</span>;
  // Option colors paint charts in `--chart-<color>`, strong enough for a bar in both themes.
  const paint = color ? `var(--chart-${color})` : undefined;
  if (display === "bar") {
    return (
      <span className="flex min-w-0 items-center gap-2" title={text}>
        <span className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-bg-active">
          <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.round(share * 100)}%`, background: paint }} />
        </span>
        {label}
      </span>
    );
  }
  const r = 6;
  const length = 2 * Math.PI * r;
  return (
    <span className="flex min-w-0 items-center gap-1.5" title={text}>
      <svg viewBox="0 0 16 16" className="h-4 w-4 shrink-0 -rotate-90" aria-hidden>
        <circle cx="8" cy="8" r={r} fill="none" strokeWidth="2.5" className="stroke-bg-active" />
        <circle
          cx="8"
          cy="8"
          r={r}
          fill="none"
          strokeWidth="2.5"
          strokeLinecap="round"
          className="stroke-accent"
          style={paint ? { stroke: paint } : undefined}
          strokeDasharray={`${share * length} ${length}`}
        />
      </svg>
      {label}
    </span>
  );
}

/** A checklist's progress as a bar and "2/5"; wrapped (row panels, published pages) with its items. */
function ChecklistDisplay({ value, wrap }: { value: unknown; wrap?: boolean }) {
  const t = useTranslations("database.checklist");
  const progress = checklistProgress(value);
  if (!progress) return null;
  const bar = (
    <span className="flex min-w-0 items-center gap-2" title={t("progress", progress)}>
      <span className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-bg-active">
        <span
          className="block h-full rounded-full bg-accent"
          style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }}
        />
      </span>
      <span className="text-xs text-fg-muted tabular-nums">
        {progress.done}/{progress.total}
      </span>
    </span>
  );
  if (!wrap) return bar;
  return (
    <span className="flex min-w-0 flex-col gap-1 py-0.5">
      {bar}
      {asChecklist(value).map((item) => (
        <span key={item.id} className="flex min-w-0 items-start gap-2">
          <span className="mt-0.5">
            <CheckboxBox checked={item.checked} />
          </span>
          <span className={cn("break-words", item.checked && "text-fg-muted line-through")}>{item.text}</span>
        </span>
      ))}
    </span>
  );
}

export function CheckboxBox({ checked }: { checked: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border",
        checked ? "border-accent bg-accent text-accent-fg" : "border-fg-faint bg-bg",
      )}
    >
      {checked && <Check className="h-3 w-3" strokeWidth={3} />}
    </span>
  );
}

/**
 * Editable property value. Text-like values edit in a floating editor that covers the cell;
 * selects open an option picker; checkboxes toggle in place. Drafts are local, so refetches
 * never overwrite what the user is typing.
 */
export function PropertyCell({
  prop,
  value,
  onChange,
  onCreateOption,
  readOnly: readOnlyProp,
  hidden,
  variant = "table",
  wrap,
  align,
  autoEdit,
  draft,
  placeholder,
  upload,
  style,
  rowValues,
  onTab,
  rowId,
}: {
  prop: Property;
  value: unknown;
  onChange: (value: unknown) => void;
  onCreateOption: CreateOption;
  /**
   * Tab (Shift+Tab: `back`) in a text editor saves the value and calls this with the cell, which
   * then has the focus back: the view moves on to the next value from there.
   */
  onTab?: (cell: HTMLElement, back: boolean) => void;
  /** The row's values: a select depending on another offers the options that go with its value there. */
  rowValues?: Record<string, unknown>;
  readOnly?: boolean;
  /** How a styled formula result shows (the row's `styles`). */
  style?: FormulaStyle;
  /** The viewer may not see this value (property access): a lock stands in for it. */
  hidden?: boolean;
  /**
   * "list": a compact value in a list view's line, at the size of its other values. "card": a
   * value on a board or gallery card, where it shows as it does there.
   */
  variant?: "table" | "panel" | "list" | "card";
  wrap?: boolean;
  /** A table column's alignment (ViewConfig columnAlign): the value sits centered or at the cell's end. */
  align?: ColumnAlign;
  /** Start in edit mode (e.g. the title of a freshly created row). */
  autoEdit?: boolean;
  /** Text typed before the editor opened; a text editor starts with it instead of the value. */
  draft?: string;
  placeholder?: string;
  /** Files properties: where new files are stored (the row); without it files can only be removed. */
  upload?: UploadFile;
  /** The row the value is on: a button property's button needs it to be clicked. */
  rowId?: string;
}) {
  const t = useTranslations("database.cell");
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  // A row page's values are of its row (row-cell-context) without naming it.
  const cellRowId = useRowCell()?.rowId ?? rowId;
  // Who created or last edited a row, and when, is filled in by Leafdesk and never edited; formulas
  // are worked out from the row.
  const readOnly = readOnlyProp || hidden || isReadOnlyType(prop.type);
  const [editing, setEditing] = useState(Boolean(autoEdit) && !readOnly);
  // What was typed on the table's active cell to open its editor (see use-cell-grid).
  const [typed, setTyped] = useState<string>();
  useEffect(() => {
    if (!anchor || readOnly) return;
    const onType = (e: Event) => {
      setTyped((e as CustomEvent<string>).detail);
      setEditing(true);
    };
    anchor.addEventListener(CELL_TYPE_EVENT, onType);
    return () => anchor.removeEventListener(CELL_TYPE_EVENT, onType);
  }, [anchor, readOnly]);

  const base = cn(
    "flex min-w-0 items-center",
    variant === "list" ? "max-w-full rounded px-1 py-0.5 text-xs" : variant !== "card" && "w-full text-sm",
    // Lit on hover without moving the value from where the card shows it.
    variant === "card" && "-mx-1 -my-0.5 max-w-[calc(100%+0.5rem)] rounded px-1 py-0.5 text-xs",
    variant === "table" && "min-h-[33px] px-2 py-1",
    variant === "panel" && "min-h-[30px] rounded-md px-2 py-1",
    !readOnly && "cursor-pointer",
    !readOnly && variant === "panel" && "hover:bg-bg-hover",
    !readOnly && variant === "list" && "hover:bg-bg-active",
    !readOnly && variant === "card" && "hover:bg-fg/5",
    align === "center" && "justify-center text-center",
    align === "end" && "justify-end text-end",
  );

  if (hidden) {
    return (
      <div className={base}>
        <HiddenValue />
      </div>
    );
  }

  if (isAction(prop.type)) return <RowButtonCell prop={prop} rowId={rowId} readOnly={readOnlyProp} variant={variant} />;

  // A status shown as a checkbox ticks the first done option, or unticks to the first to-do one.
  if (prop.type === "status" && prop.options.statusDisplay === "checkbox") {
    const done = isDoneStatus(prop, value);
    return (
      <div className={cn(base, "cursor-default")}>
        <button
          type="button"
          role="checkbox"
          aria-checked={done}
          aria-label={prop.name}
          title={optionOf(prop, value)?.name}
          disabled={readOnly}
          data-cell-edit={readOnly ? undefined : ""}
          className="inline-flex disabled:cursor-default"
          onClick={() => {
            const next = statusFromCheckbox(prop, !done);
            if (next !== undefined) onChange(next);
          }}
        >
          <CheckboxBox checked={done} />
        </button>
      </div>
    );
  }

  // A rating's stars are clicked right in the cell.
  if (prop.type === "number" && isRating(prop.options.number)) {
    return (
      <div className={cn(base, "cursor-default")}>
        <RatingStars
          value={typeof value === "number" ? value : null}
          max={ratingMax(prop.options.number)}
          label={prop.name}
          onChange={readOnly ? undefined : (next) => onChange(next)}
        />
      </div>
    );
  }

  if (prop.type === "checkbox") {
    return (
      <div className={cn(base, "cursor-default")}>
        <button
          type="button"
          role="checkbox"
          aria-checked={value === true}
          aria-label={prop.name}
          disabled={readOnly}
          data-cell-edit={readOnly ? undefined : ""}
          className="inline-flex disabled:cursor-default"
          onClick={() => onChange(!(value === true))}
        >
          <CheckboxBox checked={value === true} />
        </button>
      </div>
    );
  }

  // A checkbox formula shows its box ticked or not, like a checkbox property.
  const empty = derivedType(prop) === "checkbox" && value === false ? false : isEmptyValue(prop, value);
  return (
    <>
      <div
        ref={setAnchor}
        className={base}
        role={readOnly ? undefined : "button"}
        tabIndex={readOnly ? undefined : 0}
        data-cell-edit={readOnly ? undefined : ""}
        // The table opens a cell's editor on a second click, and a text editor with what is typed.
        data-cell-open={readOnly ? undefined : TYPED_INTO.has(prop.type) ? "text" : ""}
        onClick={() => !readOnly && setEditing(true)}
        onKeyDown={(e) => {
          // In a table's cell Space peeks at the row (row-peek.tsx) and Enter edits; elsewhere both edit.
          const space = e.key === " " && !e.currentTarget.closest("[data-cell]");
          if (!readOnly && ((e.key === "Enter" && !e.shiftKey) || space) && e.target === e.currentTarget) {
            e.preventDefault();
            setEditing(true);
          }
        }}
      >
        {empty ? (
          (placeholder ?? (variant === "panel" ? t("empty") : null)) && (
            <span className="truncate text-fg-faint">{placeholder ?? t("empty")}</span>
          )
        ) : (
          <>
            <PropertyDisplay prop={prop} value={value} wrap={wrap} style={style} />
            {prop.type === "date" && cellRowId && <RepeatMark rowId={cellRowId} propertyId={prop.id} />}
          </>
        )}
      </div>
      {editing && (
        <CellEditor
          prop={prop}
          value={value}
          anchor={anchor}
          onChange={onChange}
          onCreateOption={onCreateOption}
          onClose={() => {
            setEditing(false);
            setTyped(undefined);
            // Closed from the keyboard (Enter, Esc), the cell takes focus back, so the keyboard
            // carries on from it; a click elsewhere keeps what it focused.
            setTimeout(() => {
              if ((!document.activeElement || document.activeElement === document.body) && anchor?.isConnected) {
                anchor.focus({ preventScroll: true });
              }
            });
          }}
          draft={typed ?? draft}
          escapeDiscards={typed !== undefined}
          upload={upload}
          rowValues={rowValues}
          onTab={onTab && anchor ? (back) => setTimeout(() => onTab(anchor, back)) : undefined}
          rowId={cellRowId}
        />
      )}
    </>
  );
}

/** The types whose editor is a text field (see CellEditor), which typing on a table's cell opens. */
const TYPED_INTO = new Set<Property["type"]>(["text", "number", "url", "email", "phone"]);

function CellEditor({
  prop,
  value,
  anchor,
  onChange,
  onCreateOption,
  onClose,
  draft,
  upload,
  rowValues,
  onTab,
  escapeDiscards,
  rowId,
}: {
  prop: Property;
  value: unknown;
  anchor: HTMLElement | null;
  onChange: (value: unknown) => void;
  onCreateOption: CreateOption;
  onClose: () => void;
  draft?: string;
  /** Esc closes a text editor without saving (it was opened by typing over the value). */
  escapeDiscards?: boolean;
  upload?: UploadFile;
  rowValues?: Record<string, unknown>;
  onTab?: (back: boolean) => void;
  /** The row the value is on: a date's editor offers to repeat it. */
  rowId?: string;
}) {
  switch (prop.type) {
    case "text":
    case "number":
    case "url":
    case "email":
    case "phone":
      return (
        <TextEditor
          prop={prop}
          value={value}
          anchor={anchor}
          onChange={onChange}
          onClose={onClose}
          startWith={draft}
          escapeDiscards={escapeDiscards}
          onTab={onTab}
        />
      );
    case "checklist":
      return (
        <Floating open anchor={anchor} onClose={onClose} className="w-80 p-0">
          <ChecklistEditor prop={prop} value={value} onChange={onChange} />
        </Floating>
      );
    case "files":
      return (
        <Floating open anchor={anchor} onClose={onClose} className="w-80 p-0">
          <FilesEditor name={prop.name} value={value} onChange={onChange} upload={upload} />
        </Floating>
      );
    case "place":
      return (
        <Floating open anchor={anchor} onClose={onClose} className="w-80 p-0">
          <PlaceEditor name={prop.name} value={value} onChange={onChange} onDone={onClose} />
        </Floating>
      );
    case "date":
      return (
        <DateEditor
          value={value}
          anchor={anchor}
          onChange={onChange}
          onClose={onClose}
          format={prop.options.date?.format}
          repeatOf={rowId ? { rowId, propertyId: prop.id } : undefined}
        />
      );
    case "select":
    case "multi_select":
    case "status":
      return (
        <Floating open anchor={anchor} onClose={onClose} className="w-72 p-0">
          <OptionPicker
            prop={prop}
            value={value}
            onChange={onChange}
            onCreateOption={onCreateOption}
            onDone={onClose}
            rowValues={rowValues}
          />
        </Floating>
      );
    case "relation":
      return (
        <Floating open anchor={anchor} onClose={onClose} className="w-auto p-0">
          <RelationPicker prop={prop} value={value} onChange={onChange} />
        </Floating>
      );
    case "person":
      return (
        <Floating open anchor={anchor} onClose={onClose} className="w-auto p-0">
          <PersonPicker prop={prop} value={value} onChange={onChange} />
        </Floating>
      );
    default:
      return null;
  }
}

/** Parses editor input into a storable value; returns undefined when it is invalid. */
export function parseInput(prop: Pick<Property, "type"> & { options?: PropertyOptions }, raw: string, locale?: string): unknown {
  const s = raw.trim();
  if (!s) return null;
  if (prop.type === "number") return readNumber(s, prop.options?.number, locale);
  if (prop.type === "url") {
    if (/^(https?:\/\/|mailto:)/i.test(s)) return s;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return `mailto:${s}`;
    if (/^[^\s]+\.[^\s]+$/.test(s)) return `https://${s}`;
    return undefined;
  }
  if (prop.type === "email") {
    const email = s.replace(/^mailto:/i, "");
    return isEmailAddress(email) ? email : undefined;
  }
  if (prop.type === "phone") {
    const phone = s.replace(/^tel:/i, "").replace(/\s+/g, " ");
    return isPhoneNumber(phone) ? phone : undefined;
  }
  return raw;
}

/**
 * Initial editor text for a stored value. Numbers use the locale's decimal separator (no
 * grouping), and percentages percent points, so what the user sees is what `parseInput` reads
 * back.
 */
export function editText(value: unknown, locale: string, numberFormat?: NumberFormat | null) {
  if (value === null || value === undefined) return "";
  return typeof value === "number" ? numberText(value, locale, numberFormat) : String(value);
}

/** Hint under a text editor whose draft can't be saved, per property type (`database.cell.*`). */
export const INVALID_INPUT: Partial<Record<Property["type"], "enterNumber" | "enterUrl" | "enterEmail" | "enterPhone">> = {
  number: "enterNumber",
  url: "enterUrl",
  email: "enterEmail",
  phone: "enterPhone",
};

/** The hint for a property's draft that can't be saved: a duration says how one is typed. */
export function invalidInputHint(prop: Pick<Property, "type"> & { options?: PropertyOptions }) {
  if (prop.type === "number" && isDuration(prop.options?.number)) return "enterDuration";
  return INVALID_INPUT[prop.type] ?? "enterUrl";
}

/** The keyboard a property's editor asks touch devices for: a duration takes "1:30" and "1h". */
export function inputModeOf(prop: Pick<Property, "type"> & { options?: PropertyOptions }) {
  return prop.type === "number" && isDuration(prop.options?.number) ? "text" : INPUT_MODE[prop.type];
}

/** Keyboard hints for touch devices. */
export const INPUT_MODE: Partial<Record<Property["type"], "decimal" | "email" | "tel">> = {
  number: "decimal",
  email: "email",
  phone: "tel",
};

function TextEditor({
  prop,
  value,
  anchor,
  onChange,
  onClose,
  startWith,
  escapeDiscards,
  onTab,
}: {
  prop: Property;
  value: unknown;
  anchor: HTMLElement | null;
  onChange: (value: unknown) => void;
  onClose: () => void;
  startWith?: string;
  escapeDiscards?: boolean;
  /** Tab saves and hands on to the next value (see PropertyCell onTab); without it Tab leaves the field. */
  onTab?: (back: boolean) => void;
}) {
  const t = useTranslations("database.cell");
  // A new row's title (see quick-add): what quick add recognises shows under the editor.
  const quickAdd = useContext(QuickAddContext);
  const locale = useLocale();
  const initial = editText(value, locale, prop.type === "number" ? prop.options.number : undefined);
  const [draft, setDraft] = useState(startWith || initial);
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  // Set once the editor has closed, so the blur that follows doesn't save it again.
  const closed = useRef(false);

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [draft]);

  const commit = () => {
    if (draft !== initial) {
      const parsed = parseInput(prop, draft, locale);
      // A second close attempt with an invalid draft discards it instead of trapping the user.
      if (parsed === undefined && !invalid) {
        setInvalid(true);
        input.current?.focus();
        return false;
      }
      if (parsed !== undefined) onChange(parsed);
    }
    closed.current = true;
    onClose();
    return true;
  };

  return (
    <Floating open cover anchor={anchor} onClose={commit} className="w-auto max-w-[min(28rem,calc(100vw-1rem))] p-0">
      <textarea
        ref={input}
        rows={1}
        value={draft}
        inputMode={inputModeOf(prop)}
        aria-label={prop.name}
        onBlur={() => {
          // Focus leaving the field saves and closes it, as the keyboard's Done does on a phone. Not
          // while the window itself loses focus (another app), which gives it back on return.
          if (closed.current || !document.hasFocus()) return;
          commit();
        }}
        onChange={(e) => {
          setDraft(prop.type === "text" ? e.target.value : e.target.value.replace(/\n/g, ""));
          setInvalid(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape" && escapeDiscards) {
            // Before the panel's own Esc, which saves: a key typed on a cell by mistake leaves its value as it was.
            e.preventDefault();
            e.stopPropagation();
            closed.current = true;
            onClose();
          } else if (e.key === "Tab" && onTab && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (commit()) onTab(e.shiftKey);
          }
        }}
        className={cn(
          "block w-full min-w-[240px] resize-none bg-transparent px-2 py-1.5 text-sm leading-5 outline-none",
          prop.type === "number" && "tabular-nums",
        )}
      />
      {/* A press here keeps the focus in the field, which would save and close on losing it. */}
      <div onMouseDown={(e) => e.preventDefault()}>
        {invalid && (
          <div className="border-t border-border px-2 py-1 text-xs text-danger">
            {t(invalidInputHint(prop))}
          </div>
        )}
        {quickAdd && (
          <div className="px-2 pb-1.5 empty:hidden">
            <QuickAddParts quick={quickAdd} text={draft} />
          </div>
        )}
      </div>
    </Floating>
  );
}

const MINUTES_PER_DAY = 24 * 60;

/** Minutes past midnight as an `<input type="time">` writes them ("14:30"). */
const clockText = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** "14:30" as minutes past midnight; null for an emptied field. */
function clockMinutes(text: string): number | null {
  const m = /^(\d{2}):(\d{2})/.exec(text);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * Edits a date: its day (or a range of days with "End date") and, with "Include time", its time
 * of day on the viewer's clock. Every change is saved right away. A new start moves the end
 * along, so a range keeps its length; an end can't go before the start. Days are typed or picked
 * from a month; Shift-clicking a second day there makes the date a range up to it. The phrase box
 * on top takes a date in words ("fri 5pm", "+2w" from the start shown), its time only with
 * "Include time" on; slash dates follow the property's format when it sets an order.
 */
export function DateEditor({
  value,
  anchor,
  onChange,
  onClose,
  format,
  repeatOf,
}: {
  value: unknown;
  anchor: HTMLElement | null;
  onChange: (value: unknown) => void;
  onClose: () => void;
  format?: DateFormatKind;
  /** The row and date property the value is: the editor offers to repeat the row (row-repeat.tsx). */
  repeatOf?: { rowId: string; propertyId: string };
}) {
  const t = useTranslations("database.cell");
  const tm = useTranslations("database.templateValues");
  const template = useRowCell()?.template === true;
  const timeZone = useViewerTimeZone();
  const today = useToday();
  const [draft, setDraft] = useState<DateDraft | null>(() => dateDraft(value, timeZone));
  const marker = dateMarker(value);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const save = (next: DateDraft | null) => {
    setDraft(next);
    onChange(next ? draftValue(next, timeZone) : null);
  };
  // Switches flipped on an empty date start it today.
  const base: DateDraft = draft ?? { start: today, end: null, time: false, startMinutes: 9 * 60, endMinutes: 10 * 60 };
  const setStart = (start: string) => {
    // An emptied field clears the date, like the Clear button.
    if (!start) return save(null);
    const shift = dayNumber(start) - dayNumber(base.start);
    save({ ...base, start, end: base.end && dayString(dayNumber(base.end) + shift) });
  };
  const setEnd = (end: string) => {
    if (end) save({ ...base, end: end < base.start ? base.start : end });
  };
  const setStartTime = (text: string) => {
    const minutes = clockMinutes(text);
    if (minutes === null) return;
    // On one day, the end moves along with the start.
    const endMinutes =
      base.end === base.start ? Math.min(base.endMinutes + minutes - base.startMinutes, MINUTES_PER_DAY - 1) : base.endMinutes;
    save({ ...base, startMinutes: minutes, endMinutes: Math.max(endMinutes, minutes) });
  };
  const setEndTime = (text: string) => {
    const minutes = clockMinutes(text);
    if (minutes !== null) save({ ...base, endMinutes: minutes });
  };
  const pick = (found: DatePhrase) => {
    if (found.kind === "day" || !base.time) return setStart(found.day);
    // A moment moves the start to its day and time; the end moves along, as with setStart and setStartTime.
    const shift = dayNumber(found.day) - dayNumber(base.start);
    const sameDay = base.end === base.start;
    const endMinutes = sameDay ? Math.min(base.endMinutes + found.minutes - base.startMinutes, MINUTES_PER_DAY - 1) : base.endMinutes;
    save({
      ...base,
      start: found.day,
      end: base.end && dayString(dayNumber(base.end) + shift),
      startMinutes: found.minutes,
      endMinutes: sameDay ? Math.max(endMinutes, found.minutes) : endMinutes,
    });
  };
  const field = "h-8 min-w-0 rounded-md border border-border bg-bg px-2 text-sm outline-none focus:border-accent";
  const hasEnd = draft?.end != null;
  const time = draft?.time === true;
  return (
    <Floating open anchor={anchor} onClose={onClose} className="max-h-[calc(100dvh-1rem)] w-72 overflow-y-auto p-2">
      {template && (
        // A row template's date may be the day (or moment) a row is added from it.
        <div className="mb-2 border-b border-border px-1 pb-2">
          <div className="pb-1 text-xs text-fg-muted">{tm("dateWhen")}</div>
          <div className="flex gap-1.5">
            {DATE_MARKERS.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={marker === m}
                onClick={() => {
                  onChange(m);
                  onClose();
                }}
                className={cn(
                  "inline-flex h-7 flex-1 items-center justify-center rounded-md border px-2 text-xs",
                  marker === m ? "border-accent bg-accent/10 text-accent" : "border-border text-fg-muted hover:bg-bg-hover hover:text-fg",
                )}
              >
                {tm(m)}
              </button>
            ))}
          </div>
        </div>
      )}
      <DatePhraseInput
        ref={input}
        onPick={pick}
        onDone={onClose}
        reference={draft?.start ?? today}
        order={format === "mdy" || format === "dmy" || format === "ymd" ? format : undefined}
        time={time}
        className="mb-1.5"
      />
      <div className="flex flex-col gap-1.5">
        <div className="flex gap-1.5">
          <input
            type="date"
            value={draft?.start ?? ""}
            aria-label={hasEnd ? t("startDate") : t("date")}
            onChange={(e) => setStart(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && onClose()}
            className={cn(field, "flex-1")}
          />
          {time && (
            <input
              type="time"
              value={clockText(base.startMinutes)}
              aria-label={hasEnd ? t("startTime") : t("time")}
              onChange={(e) => setStartTime(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && onClose()}
              className={cn(field, "w-28")}
            />
          )}
        </div>
        {hasEnd && (
          <div className="flex gap-1.5">
            <input
              type="date"
              value={draft?.end ?? ""}
              min={base.start}
              aria-label={t("endDate")}
              onChange={(e) => setEnd(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && onClose()}
              className={cn(field, "flex-1")}
            />
            {time && (
              <input
                type="time"
                value={clockText(base.endMinutes)}
                aria-label={t("endTime")}
                onChange={(e) => setEndTime(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && onClose()}
                className={cn(field, "w-28")}
              />
            )}
          </div>
        )}
      </div>
      <div className="mt-2 border-t border-border pt-2">
        <DayGrid
          start={draft?.start ?? null}
          end={draft?.end ?? null}
          today={today}
          onPick={(day, extend) => (extend && draft ? save(extendDraft(draft, day)) : setStart(day))}
        />
      </div>
      <div className="mt-2 flex flex-col gap-1.5 border-t border-border px-1 pt-2">
        <div className="flex items-center justify-between gap-2 text-sm">
          <span>{t("endDateSwitch")}</span>
          <Switch
            checked={hasEnd}
            label={t("endDateSwitch")}
            onChange={(on) =>
              save({
                ...base,
                end: on ? base.start : null,
                endMinutes: on ? Math.min(base.startMinutes + 60, MINUTES_PER_DAY - 1) : base.endMinutes,
              })
            }
          />
        </div>
        <div className="flex items-center justify-between gap-2 text-sm">
          <span>{t("includeTime")}</span>
          <Switch checked={time} label={t("includeTime")} onChange={(on) => save({ ...base, time: on })} />
        </div>
        {repeatOf && !template && (
          <RepeatRow rowId={repeatOf.rowId} propertyId={repeatOf.propertyId} value={draft ? draftValue(draft, timeZone) : null} />
        )}
      </div>
      <div className="mt-2 flex justify-between gap-2">
        <button
          type="button"
          className="rounded-md px-2 py-1 text-xs text-fg-muted hover:bg-bg-hover hover:text-fg"
          onClick={() => setStart(today)}
        >
          {t("today")}
        </button>
        <button
          type="button"
          className="rounded-md px-2 py-1 text-xs text-fg-muted hover:bg-bg-hover hover:text-fg"
          onClick={() => {
            onChange(null);
            onClose();
          }}
        >
          {t("clear")}
        </button>
      </div>
    </Floating>
  );
}

/**
 * Edits a checklist in place: tick items off, rename them (saved on Enter or leaving the field),
 * remove them and add new ones at the end. Every change is saved right away; typing that is
 * still in progress is saved when the editor closes.
 */
function ChecklistEditor({ prop, value, onChange }: { prop: Property; value: unknown; onChange: (value: unknown) => void }) {
  const t = useTranslations("database.checklist");
  // Local list so quick successive edits build on each other instead of on the last server state.
  const [items, setItems] = useState<ChecklistItem[]>(() => asChecklist(value));
  const latest = useRef(items);
  const [draft, setDraft] = useState("");
  // Tracked outside the DOM: closing by clicking outside unmounts the editor before blur fires.
  const pending = useRef<{ draft: string; renames: Record<string, string> }>({ draft: "", renames: {} });
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  const update = (fn: (list: ChecklistItem[]) => ChecklistItem[]) => {
    const next = fn(latest.current);
    if (next === latest.current) return;
    latest.current = next;
    setItems(next);
    onChange(next.length ? next : null);
  };
  const withPending = (list: ChecklistItem[]) => {
    const { draft: text, renames } = pending.current;
    pending.current = { draft: "", renames: {} };
    let next = list.map((x) => (renames[x.id]?.trim() && renames[x.id].trim() !== x.text ? { ...x, text: renames[x.id].trim() } : x));
    if (next.every((x, i) => x === list[i])) next = list;
    return text.trim() ? [...next, { id: crypto.randomUUID(), text: text.trim(), checked: false }] : next;
  };
  const flush = () => update(withPending);
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => () => flushRef.current(), []);

  const add = () => {
    flush();
    setDraft("");
  };
  const progress = checklistProgress(items);

  return (
    <div>
      <div className="flex items-center justify-between gap-2 border-b border-border bg-bg-subtle px-2 py-1.5">
        <span className="truncate text-xs font-medium text-fg-muted">{prop.name}</span>
        {progress && (
          <span className="text-xs text-fg-muted tabular-nums">{t("progress", progress)}</span>
        )}
      </div>
      <div className="max-h-72 overflow-y-auto p-1">
        {!items.length && <div className="px-2 py-1.5 text-xs text-fg-faint">{t("empty")}</div>}
        {items.map((item, i) => (
          <div key={item.id} className="group flex items-center gap-2 rounded px-1.5 py-0.5 hover:bg-bg-hover">
            <button
              type="button"
              role="checkbox"
              aria-checked={item.checked}
              aria-label={t("toggle", { text: item.text })}
              onClick={() =>
                update((list) => withPending(list).map((x) => (x.id === item.id ? { ...x, checked: !x.checked } : x)))
              }
              className="inline-flex"
            >
              <CheckboxBox checked={item.checked} />
            </button>
            <input
              defaultValue={item.text}
              aria-label={t("item", { index: i + 1 })}
              onChange={(e) => {
                pending.current.renames[item.id] = e.target.value;
              }}
              onBlur={(e) => {
                // A blank name keeps the old one; remove the item with its button instead.
                if (!e.target.value.trim()) e.target.value = item.text;
                flush();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.blur();
                  input.current?.focus();
                }
              }}
              className={cn(
                "h-6 min-w-0 flex-1 bg-transparent text-sm outline-none",
                item.checked && "text-fg-muted line-through",
              )}
            />
            <button
              type="button"
              aria-label={t("remove", { text: item.text })}
              onClick={() => update((list) => withPending(list).filter((x) => x.id !== item.id))}
              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-fg-muted opacity-0 group-hover:opacity-100 hover:text-danger focus:opacity-100 pointer-coarse:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2 border-t border-border px-2.5 py-1.5">
        <Plus className="h-3.5 w-3.5 shrink-0 text-fg-muted" />
        <input
          ref={input}
          value={draft}
          placeholder={t("addItem")}
          aria-label={t("newItem")}
          onChange={(e) => {
            setDraft(e.target.value);
            pending.current.draft = e.target.value;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          onBlur={add}
          className="h-6 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-fg-faint"
        />
      </div>
    </div>
  );
}

/**
 * Search/select/create options for select, multi-select and status values. Status options are
 * listed under their groups and only picked here; new ones are added in the property menu.
 */
export function OptionPicker({
  prop,
  value,
  onChange,
  onCreateOption,
  onDone,
  rowValues,
}: {
  prop: Property;
  value: unknown;
  onChange: (value: unknown) => void;
  onCreateOption: CreateOption;
  onDone: () => void;
  /** The row's values, for a select depending on another (lib/dependent-options); all options without them. */
  rowValues?: Record<string, unknown>;
}) {
  const t = useTranslations("database.cell");
  const schema = useSchema();
  const tGroup = useTranslations("database.statusGroups");
  const multi = prop.type === "multi_select";
  const status = prop.type === "status";
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  // Local selection so rapid multi-select toggles don't race the optimistic parent state.
  // Ids of deleted options are dropped: sending them back would make the server reject the edit.
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    (Array.isArray(value) ? (value as string[]) : typeof value === "string" ? [value] : []).filter((id) =>
      optionsOf(prop).some((o) => o.id === id),
    ),
  );
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  const options = useMemo(() => (status ? sortStatusOptions(optionsOf(prop)) : optionsOf(prop)), [prop, status]);
  // A select depending on another offers the options that go with the row's value there, and the
  // ones it holds already (to take them off); the others are hidden, which the list says.
  const parent = rowValues ? parentOf(prop, schema) : null;
  const offered = useMemo(() => {
    if (!parent || !rowValues) return options;
    const fit = new Set(availableOptions(prop, schema, rowValues).map((o) => o.id));
    return options.filter((o) => fit.has(o.id) || selectedIds.includes(o.id));
  }, [options, parent, prop, schema, rowValues, selectedIds]);
  const hiddenCount = options.length - offered.length;
  const q = searchFold(query.trim());
  const filtered = useMemo(() => offered.filter((o) => searchFold(o.name).includes(q)), [offered, q]);
  const exact = options.some((o) => searchFold(o.name) === q);
  const canCreate = !status && q.length > 0 && !exact;
  const items: ({ kind: "option"; option: SelectOption } | { kind: "create" })[] = [
    ...filtered.map((option) => ({ kind: "option" as const, option })),
    ...(canCreate ? [{ kind: "create" as const }] : []),
  ];

  const selected = selectedIds
    .map((id) => options.find((o) => o.id === id))
    .filter((o): o is SelectOption => Boolean(o));

  const setIds = (ids: string[]) => {
    setSelectedIds(ids);
    onChange(multi ? (ids.length ? ids : null) : (ids[0] ?? null));
  };

  const pick = (option: SelectOption) => {
    if (multi) {
      setIds(selectedIds.includes(option.id) ? selectedIds.filter((id) => id !== option.id) : [...selectedIds, option.id]);
      setQuery("");
    } else {
      setIds([option.id]);
      onDone();
    }
  };

  const create = async () => {
    const name = query.trim();
    if (!name || busy) return;
    setBusy(true);
    const option = await onCreateOption(prop.id, name);
    setBusy(false);
    if (!option) return;
    setQuery("");
    if (multi) setIds([...selectedIds.filter((id) => id !== option.id), option.id]);
    else {
      setIds([option.id]);
      onDone();
    }
  };

  /** Whether the i-th item is the first of its status group (status options list under group headings). */
  const groupStartsAt = (i: number) => {
    const item = items[i];
    const before = items[i - 1];
    if (item?.kind !== "option") return false;
    return before?.kind !== "option" || statusGroupOf(before.option) !== statusGroupOf(item.option);
  };

  const choose = (i: number) => {
    const item = items[i];
    if (!item) return;
    if (item.kind === "create") void create();
    else pick(item.option);
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1 border-b border-border bg-bg-subtle px-2 py-1.5">
        {selected.map((o) => (
          <OptionChip
            key={o.id}
            option={o}
            dot={status}
            onRemove={() => setIds(selectedIds.filter((id) => id !== o.id))}
          />
        ))}
        <input
          ref={input}
          value={query}
          placeholder={selected.length ? "" : t(status ? "searchStatus" : "searchOrCreate")}
          aria-label={t("optionInput", { property: prop.name })}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, items.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              choose(active);
            } else if (e.key === "Backspace" && !query && selectedIds.length) {
              setIds(selectedIds.slice(0, -1));
            }
          }}
          className="h-6 min-w-24 flex-1 bg-transparent text-sm outline-none placeholder:text-fg-faint"
        />
      </div>
      <div className="max-h-64 overflow-y-auto p-1">
        {!items.length && (!status || !options.length) && (
          <div className="px-2 py-1.5 text-xs text-fg-faint">{t(status ? "noStatusOptions" : "typeToCreate")}</div>
        )}
        {items.length > 0 && !status && (
          <div className="px-2 pt-1 pb-1.5 text-xs text-fg-muted">
            {multi ? t("selectOptions") : t("selectOption")}
          </div>
        )}
        {parent && hiddenCount > 0 && (
          <div className="px-2 pb-1.5 text-xs text-fg-faint">{t("hiddenByParent", { count: hiddenCount, parent: parent.name })}</div>
        )}
        {items.map((item, i) => (
          <Fragment key={item.kind === "create" ? "__create" : item.option.id}>
            {status && item.kind === "option" && groupStartsAt(i) && (
              <div className="px-2 pt-1.5 pb-1 text-xs text-fg-muted">{tGroup(statusGroupOf(item.option))}</div>
            )}
            <button
              type="button"
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(i)}
              className={cn(
                "flex w-full items-center gap-2 rounded px-2 py-1 text-start text-sm",
                i === active && "bg-bg-hover",
              )}
            >
              {item.kind === "create" ? (
                <>
                  <Plus className="h-3.5 w-3.5 text-fg-muted" />
                  <span className="text-fg-muted">{t("create")}</span>
                  <OptionChip option={{ id: "new", name: query.trim(), color: "gray" }} />
                </>
              ) : (
                <>
                  <OptionChip option={item.option} dot={status} />
                  <span className="flex-1" />
                  {selectedIds.includes(item.option.id) && <Check className="h-3.5 w-3.5 text-fg-muted" />}
                </>
              )}
            </button>
          </Fragment>
        ))}
      </div>
    </div>
  );
}

/** Small labelled icon link used for "Open" affordances. */
export function OpenLink({
  href,
  onClick,
  children,
}: {
  href: string;
  /** Runs on click; preventing the default keeps the link from navigating. */
  onClick?: (e: MouseEvent<HTMLAnchorElement>) => void;
  children?: ReactNode;
}) {
  const t = useTranslations("database.rowMenu");
  return (
    <Link
      href={href}
      className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-bg px-1.5 text-xs text-fg-muted shadow-sm hover:bg-bg-hover hover:text-fg"
      onClick={(e) => {
        e.stopPropagation();
        onClick?.(e);
      }}
    >
      <ExternalLink className="h-3 w-3" />
      {children ?? t("open")}
    </Link>
  );
}
