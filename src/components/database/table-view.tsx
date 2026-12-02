"use client";

import { IconGlyph } from "@/components/builtin-icon";
import { ArrowDown, ArrowUp, Bot, Plus } from "lucide-react";
import { useTimeZone, useTranslations } from "next-intl";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { cn } from "@/components/ui";
import { PHONE_QUERY, useMediaQuery } from "@/components/use-media-query";
import { useReorderDrag, type ReorderDragHandlers } from "@/components/use-reorder-drag";
import { useStuckMark } from "@/components/use-stuck-mark";
import type { ColumnAlign, ViewConfig } from "@/db/schema/app";
import type { AggregateFn } from "@/lib/aggregate";
import { isAutofillType } from "@/lib/ai";
import { canBeUnique } from "@/lib/unique-values";
import type { RowColors } from "@/lib/color-rules";
import { valueType } from "@/lib/derived";
import { arrangeGroups, canAddToGroup, groupDefaults, groupRowsBy, type Group } from "@/lib/grouping";
import { requestComments } from "@/lib/comments-request";
import { isEmptyValue, lostValues, planConversion } from "@/lib/convert-property";
import { isGroupableProperty, isSortable, moveProperty } from "@/lib/properties";
import { isAction, isReadOnlyType, isRequirable } from "@/lib/property-types";
import { rowButtonLabel } from "@/lib/row-buttons";
import { opensNewTab } from "@/lib/row-panel";
import { MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH } from "@/lib/views";
import { contentWidths, fittedWidth } from "./fit-column";
import { pageLabel } from "@/lib/labels";
import { takesNumberFormat } from "@/lib/number-format";
import { takesNumberDisplay } from "@/lib/number-display";
import { takesDateOptions } from "@/lib/date-options";
import type { SubItemLine } from "@/lib/sub-items";
import { cellText, type PasteColumn, type PastePlan } from "@/lib/table-clipboard";
import { AiCell, useAiAutofill } from "./ai-autofill";
import { useButtonAutomations } from "./automations-button";
import { SelectBox, useSelection } from "@/components/selection";
import { BulkActionBar } from "./bulk-actions";
import { uploadToPage } from "./files-cell";
import { Floating, useFloating } from "./floating";
import { GroupHeader, HiddenGroups, useGroupContext, useGroupName } from "./group-label";
import { usePeople } from "./person-cell";
import { OpenLink, PropertyCell } from "./property-cell";
import { PropertyTypeIcon } from "./property-icons";
import { PropertyAccessDialog } from "./property-access-dialog";
import { PropertyLock, usePropertyAccess } from "./property-access";
import type { PropertyMenuActions } from "./property-menu";
import { usePropertyHint } from "./property-hint";
import { HIDE_SCROLLBAR, StickyScrollbar } from "./scroll-x";
import { CalculationRow, showsCalculations } from "./table-calculations";
import { useRelations } from "./relation-context";
import { QuickAddContext } from "./quick-add";
import { RowMenu, type EditableColumn } from "./row-menu";
import { openRowProps, useOpenRow, useRowOpener } from "./row-panel-context";
import { useCellGrid } from "./use-cell-grid";
import type { ShownValue } from "./use-database";
import { useNewRow } from "./use-new-row";
import { useTableWindow } from "./use-table-window";
import { useToday } from "./use-today";
import { AddSubItemButton, SUB_ITEM_INDENT, SubItemCount, SubItemToggle, useSubItems } from "./sub-items";
import { inlineSign } from "@/components/direction";
import { useToggleAllGroups } from "@/components/toggle-all";
import { TITLE, type Property, type Row, type View } from "./types";
import type { DatabaseApi } from "./use-database";
import { RowAgents } from "./row-agents";
import { lazyPart } from "@/components/lazy-part";

// A column's menu and the new-property panel open on a click: loaded then.
const PropertyMenu = lazyPart(() => import("./property-menu").then((m) => m.PropertyMenu));
const AddPropertyPanel = lazyPart(() => import("./property-menu").then((m) => m.AddPropertyPanel));
// Opened by a right click on cells, or a tap on the selected one on a touch screen (see useCellGrid).
const CellMenu = lazyPart(() => import("./cell-menu").then((m) => m.CellMenu));

/** The Name column; narrower on phones so the next column peeks in. */
const NAME_WIDTH = { wide: 280, phone: 180 };
const WIDTHS: Partial<Record<Property["type"], number>> = { checkbox: 110, number: 140, date: 170 };
const defaultWidth = (p: Property) => WIDTHS[p.type] ?? 200;
const noSubscription = () => () => {};
/** Whether this browser can drive animations by a box's scroll (ScrollTimeline); false on the server. */
const useScrollTimelines = () => useSyncExternalStore(noSubscription, () => typeof ScrollTimeline === "function", () => false);
/** Room frozen columns leave for the others to scroll by; below it they don't freeze. */
const MIN_SCROLL_ROOM = 160;
/** The row controls' select box (selection.tsx), the part of them frozen columns leave in sight. */
const SELECT_BOX_WIDTH = 24;
/** Types whose pasted values are stored as the paste reads them, so they show before the server answers. */
const SHOWN_AS_PASTED = new Set<string>(["text", "number", "date", "checkbox", "url", "email", "phone"]);

/** What the table body shows, top to bottom: rows, and in a grouped table each group's header, "New" and calculations. */
type BodyItem =
  | { kind: "row"; key: string; line: SubItemLine<Row>; group?: Group<Row>; at: number }
  | { kind: "group" | "add" | "calc"; key: string; group: Group<Row> };
/** A row's key in the body: a row with several tags shows once in each of their groups. */
const rowKey = (rowId: string, group?: Group<Row>) => `${group?.key ?? ""}\u0000${rowId}`;
const rowIdOf = (key: string) => key.slice(key.lastIndexOf("\u0000") + 1);
const ROW_DRAG_TYPE = "application/x-leafdesk-row";
/** Heights to place rows by until they are measured (see useTableWindow). */
const ESTIMATE: Record<BodyItem["kind"], number> = { row: 34, group: 40, add: 33, calc: 34 };

/** The implicit Name column as a text property; `name` is its translated label. */
export function titleProperty(databaseId: string, name: string): Property {
  return {
    id: TITLE,
    databaseId,
    name,
    type: "text",
    options: {},
    position: 0,
    lastNumber: 0,
    deletedAt: null,
    deletedBy: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

export function TableView({
  workspaceId,
  databaseId,
  view,
  properties,
  rows,
  allRows = rows,
  api,
  readOnly,
  settingsReadOnly,
  locked,
  filtered,
  searched = false,
  guest,
  exportable,
  onFilter,
  colors,
  pageScroll = false,
}: {
  workspaceId: string;
  databaseId: string;
  view: View;
  properties: Property[];
  rows: Row[];
  /** Every row the viewer sees, the view's filters aside: what a type change would clear is counted on them. */
  allRows?: Row[];
  api: DatabaseApi;
  readOnly?: boolean;
  /** The view's settings can't be saved (a linked view its block doesn't let change), rows still can. */
  settingsReadOnly?: boolean;
  /** The schema is locked: rows stay editable, properties don't. */
  locked?: boolean;
  /** True when filters hide rows, to explain an empty table. */
  filtered: boolean;
  /** The search box narrowed the rows (see ViewSearch): an empty table says so. */
  searched?: boolean;
  /** Guests don't get bulk trash (see BulkActionBar). */
  guest?: boolean;
  /** Offers exporting the selection as CSV (see BulkActionBar). */
  exportable?: boolean;
  /** Adds a filter on a column (property id or "title") and opens the view's filters. */
  onFilter?: (columnId: string) => void;
  /** What the view's color rules color, by row id (see lib/color-rules). */
  colors?: ReadonlyMap<string, RowColors>;
  /**
   * The page scrolls the table sideways, not a box of its own (a database's own page): its header
   * row and its rows then move in the same scroll, in every browser. Inside a page's text a table
   * keeps its own box.
   */
  pageScroll?: boolean;
}) {
  const t = useTranslations("database");
  const tc = useTranslations("common");
  const opener = useRowOpener(workspaceId);
  const openRow = useOpenRow(opener);
  const { editTitleOf, typed, create: createNew, stopEditing, quick } = useNewRow(api, view, properties);
  const today = useToday();
  const { viewerId, people } = usePeople();
  const relations = useRelations();
  const ai = useAiAutofill();
  const access = usePropertyAccess();
  const buttonAutomations = useButtonAutomations();
  // Grouped only when the view asks for it (unlike boards, which always group).
  const groupBy = properties.find((p) => p.id === view.config.groupBy && isGroupableProperty(p));
  const groupContext = useGroupContext(groupBy);
  const groupName = useGroupName(groupBy);
  // Viewers can't save the view, so their collapsing stays on this page; so does what Mod+Alt+T
  // opens or closes (components/toggle-all.ts), for everyone, until a group is clicked.
  const [ownCollapsed, setOwnCollapsed] = useState<string[] | null>(null);
  const collapsed = useMemo(
    () => new Set(ownCollapsed ?? view.config.collapsedGroups ?? []),
    [ownCollapsed, view.config.collapsedGroups],
  );
  const grouping = useMemo(
    () => (groupBy ? arrangeGroups(groupRowsBy(rows, groupBy, view.config, groupContext), view.config) : null),
    [rows, groupBy, view.config, groupContext],
  );
  const groupKeys = useMemo(() => grouping?.shown.map((g) => g.key) ?? null, [grouping]);
  useToggleAllGroups(groupKeys, collapsed, setOwnCollapsed);
  // Sub-items nest under their parent within the table, or within each group.
  const subItems = useSubItems(view, properties, allRows);
  const linesOf = subItems.lines;
  const lines = useMemo(
    () => ({
      all: grouping ? [] : linesOf(rows),
      groups: new Map((grouping?.shown ?? []).map((g) => [g.key, linesOf(g.rows)] as const)),
    }),
    [grouping, rows, linesOf],
  );
  // Rows in the order they show, each once (a row with several tags shows in several groups):
  // what calculations count, and, leaving out collapsed groups and closed sub-items, what can be selected.
  // A view showing parents only leaves sub-items out of both; closed sub-items still count.
  const parentsOnly = subItems.parentsOnly;
  const [inView, expanded] = useMemo(() => {
    const unique = (rows: Row[]) => [...new Map(rows.map((r) => [r.id, r])).values()];
    if (!grouping) return [parentsOnly ? lines.all.map((l) => l.row) : rows, lines.all.map((l) => l.row)];
    return [
      unique(grouping.shown.flatMap((g) => (parentsOnly ? (lines.groups.get(g.key) ?? []).map((l) => l.row) : g.rows))),
      unique(grouping.shown.filter((g) => !collapsed.has(g.key)).flatMap((g) => (lines.groups.get(g.key) ?? []).map((l) => l.row))),
    ];
  }, [grouping, rows, collapsed, lines, parentsOnly]);
  const selection = useSelection(expanded);
  // Row controls before the Name column: the selection checkbox, plus the row menu for editors.
  const handles = readOnly ? 32 : 56;
  const phone = useMediaQuery(PHONE_QUERY);
  // The column being resized follows the pointer here; releasing saves the same width, so it doesn't jump.
  const [resizing, setResizing] = useState<{ key: string; width: number } | null>(null);
  const widthOf = (key: string, fallback: number) =>
    resizing?.key === key ? resizing.width : (view.config.columnWidths?.[key] ?? fallback);
  const colWidth = (p: Property) => widthOf(p.id, defaultWidth(p));
  // Phones keep the narrow Name column so the next one peeks in.
  const nameWidth = phone ? NAME_WIDTH.phone : widthOf(TITLE, NAME_WIDTH.wide);
  const hidden = new Set(view.config.hidden ?? []);
  const showIcons = view.config.showIcons !== false;
  const striped = !!view.config.stripedRows;
  const visible = properties.filter((p) => !hidden.has(p.id));
  const titleProp = titleProperty(databaseId, t("nameColumn"));
  const sortOf = (id: string) => view.config.sorts?.find((s) => s.propertyId === id)?.direction;

  // Frozen columns: the row controls and every column up to the one the view freezes through stay
  // put while the table scrolls sideways. A hidden freeze column freezes the shown ones before it.
  const box = useRef<HTMLDivElement>(null);
  const [boxWidth, setBoxWidth] = useState(0);
  // The box's padding before the table (the page's gutter, page-gutter-table), which changes with its width.
  const [gutter, setGutter] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    // Scrolled by the page, the box is as wide as the table: the room to show it is the page's.
    const page = pageScroll ? el?.closest("main") : null;
    const view = page ?? el;
    if (!el || !view) return;
    const measure = () => {
      setBoxWidth(view.clientWidth);
      setGutter(parseFloat(getComputedStyle(el).paddingInlineStart) || 0);
      // What stays in sight above and below the table is as wide as the page (globals.css).
      page?.style.setProperty("--page-width", `${page.clientWidth}px`);
    };
    measure();
    page?.toggleAttribute("data-scrolls-sideways", true);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (page) observer.observe(page);
    return () => {
      observer.disconnect();
      page?.removeAttribute("data-scrolls-sideways");
      page?.style.removeProperty("--page-width");
    };
  }, [pageScroll]);
  // The header row is a table of its own above the box (see the render), so it can stay in sight as
  // the page scrolls down; sideways, each follows the other. Scrolled by the page, both are in the
  // one scroll and nothing needs to follow.
  const headBox = useRef<HTMLDivElement>(null);
  const headWrapper = useRef<HTMLDivElement>(null);
  const scrollLinked = useScrollTimelines() && !pageScroll;
  const [headStrip, setHeadStrip] = useState<HTMLDivElement | null>(null);
  useStuckMark(headStrip);
  useEffect(() => {
    const rows = box.current;
    const head = headBox.current;
    if (pageScroll || !rows || !head) return;
    // A scroll one side made the other take is not followed back: its event comes a frame later,
    // when the side being scrolled has moved on, and would pull it back, so the table shakes.
    const echoes = new Map<HTMLElement, number>();
    const follow = (from: HTMLElement, to: HTMLElement) => () => {
      const echo = echoes.get(from) === from.scrollLeft;
      echoes.delete(from);
      if (echo || to.scrollLeft === from.scrollLeft) return;
      to.scrollLeft = from.scrollLeft;
      echoes.set(to, to.scrollLeft);
    };
    const fromRows = follow(rows, head);
    const fromHead = follow(head, rows);
    fromRows();
    rows.addEventListener("scroll", fromRows, { passive: true });
    head.addEventListener("scroll", fromHead, { passive: true });
    return () => {
      rows.removeEventListener("scroll", fromRows);
      head.removeEventListener("scroll", fromHead);
    };
  }, [pageScroll]);
  const columnKeys = [TITLE, ...visible.map((p) => p.id)];
  const columnWidths = [nameWidth, ...visible.map(colWidth)];
  const allKeys = [TITLE, ...properties.map((p) => p.id)];
  const through = allKeys.indexOf(view.config.frozenThrough ?? "");
  const frozenIndex = through < 0 ? -1 : columnKeys.filter((key) => allKeys.indexOf(key) <= through).length - 1;
  const leftOf = (i: number) => handles + columnWidths.slice(0, i).reduce((sum, w) => sum + w, 0);
  // Phones, and windows too narrow to leave room to scroll past the frozen columns, ignore it.
  const frozenCount =
    frozenIndex >= 0 && !phone && (!boxWidth || leftOf(frozenIndex + 1) <= boxWidth - MIN_SCROLL_ROOM) ? frozenIndex + 1 : 0;
  /**
   * Position and look of column `i` (-1: the row controls) when it is frozen. Sticky holds to the
   * box's padding edge, so frozen columns move with the table across the gutter and stop near the
   * box's edge, leaving nothing to scroll past on their side; of the row controls only the select box
   * stays in sight there. A row's own background (--row-bg: striped, hovered) shows on its frozen
   * cells but not on the row controls in the gutter.
   */
  const tucked = gutter + handles - SELECT_BOX_WIDTH;
  // Where the header's own frozen cells are moved instead (`held` false): see followRowsByTimeline.
  const frozen = (i: number, selected = false, held = true) =>
    frozenCount > 0 && i < frozenCount
      ? {
          style: held ? { insetInlineStart: (i < 0 ? 0 : leftOf(i)) - tucked } : undefined,
          className: cn(
            held ? "sticky z-30" : "relative z-30",
            selected ? "bg-[color-mix(in_srgb,var(--accent)_5%,var(--bg))]" : i < 0 ? "bg-bg" : "bg-[var(--row-bg,var(--bg))]",
            i === frozenCount - 1 && "shadow-[inset_-1px_0_0_var(--border)] rtl:shadow-[inset_1px_0_0_var(--border)]",
          ),
        }
      : { style: undefined, className: undefined };
  const headFrozen = (i: number) => frozen(i, false, !scrollLinked);
  // Scrolled by the page, the header's and the rows' boxes don't scroll: the page does.
  const ownScroll = !pageScroll && cn("overflow-x-auto", HIDE_SCROLLBAR);
  const frozenKeys = columnKeys.slice(0, frozenCount).join(" ");
  useLayoutEffect(() => {
    const rows = box.current;
    const head = headBox.current;
    const wrapper = headWrapper.current;
    const table = wrapper?.firstElementChild;
    if (!scrollLinked || !rows || !head || !wrapper || !(table instanceof HTMLElement)) return;
    // The row controls' cell and the frozen columns' (the first cells of the header row).
    const cells = frozenKeys ? [...(head.querySelector("thead")?.rows[0]?.cells ?? [])].slice(0, frozenKeys.split(" ").length + 1) : [];
    let stop: (() => void) | undefined;
    let gone = false;
    void import("./head-follow").then(({ followRowsByTimeline }) => {
      if (!gone) stop = followRowsByTimeline(rows, head, wrapper, table, cells, gutter + tucked);
    });
    return () => {
      gone = true;
      stop?.();
    };
  }, [scrollLinked, frozenKeys, gutter, tucked]);

  const setConfig = (config: ViewConfig) => api.updateView(view, { config });
  // Column widths and order change the view's settings, which only people who may save them change.
  const arrangeable = !readOnly && !settingsReadOnly;
  // The settings as they are when a resize ends, not as they were when it began.
  const latestConfig = useRef(view.config);
  useEffect(() => {
    latestConfig.current = view.config;
  }, [view.config]);
  // Double-clicking a column's edge fits it to its header and the rows shown (column `col` of the grid).
  function fitColumn(key: string, col: number) {
    const table = box.current?.querySelector("table");
    if (!table) return;
    const header = headBox.current?.querySelector("thead")?.rows[0]?.cells[col + 1];
    const cells = [...table.querySelectorAll<HTMLElement>("[data-cell]")].filter((el) => el.dataset.cell?.endsWith(`:${col}`));
    const width = fittedWidth(contentWidths(header ? [header, ...cells] : cells));
    const config = latestConfig.current;
    if (width !== (config.columnWidths?.[key] ?? null)) void setConfig({ ...config, columnWidths: { ...config.columnWidths, [key]: width } });
  }
  function startResize(key: string, start: number, e: React.PointerEvent<HTMLElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    // Captured, the handle keeps getting the pointer over other elements and outside the window.
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const from = e.clientX;
    // Right to left the handle is on the column's left edge: moving left widens it.
    const sign = inlineSign(handle);
    let width = start;
    const move = (ev: PointerEvent) => {
      width = Math.round(Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, start + (ev.clientX - from) * sign)));
      setResizing({ key, width });
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("lostpointercapture", end);
      const config = latestConfig.current;
      // Saving updates the view at once, in the same render that drops the live width.
      if (width !== start) void setConfig({ ...config, columnWidths: { ...config.columnWidths, [key]: width } });
      setResizing(null);
    };
    handle.addEventListener("pointermove", move);
    // Fires on release and cancel alike, once the capture ends.
    handle.addEventListener("lostpointercapture", end);
  }
  // `properties` is in the view's order with hidden ones too, so moving a column keeps them in place.
  const columnDrag = useReorderDrag("x", (moved, target, side) =>
    setConfig({ ...view.config, propertyOrder: moveProperty(properties, moved, target, side) }),
  );
  const setCalculation = (key: string, fn: AggregateFn | null) => {
    const calculations = { ...view.config.calculations };
    if (fn) calculations[key] = fn;
    else delete calculations[key];
    void setConfig({ ...view.config, calculations });
  };
  const wrapped = new Set(view.config.wrapped ?? []);
  const toggleWrap = (key: string) =>
    void setConfig({
      ...view.config,
      wrapped: wrapped.has(key) ? [...wrapped].filter((k) => k !== key) : [...wrapped, key],
    });
  const aligns = view.config.columnAlign ?? {};
  const setAlign = (key: string, align: ColumnAlign | null) => {
    const columnAlign = { ...view.config.columnAlign };
    if (align) columnAlign[key] = align;
    else delete columnAlign[key];
    void setConfig({ ...view.config, columnAlign });
  };
  // Changing a property's type: the values it would clear are counted here on the rows the viewer
  // sees, with the same conversion the server runs on every row.
  const typeChange = (p: Property): PropertyMenuActions["changeType"] => {
    const yes = t("propertyMenu.checkedText");
    return {
      lost: (type) => {
        const values = allRows.map((r) => r.properties[p.id]);
        if (values.every(isEmptyValue)) return 0;
        if (type === "relation") return null;
        const sourceTitles = new Map((relations?.targets[p.id]?.rows ?? []).map((r) => [r.id, r.title]));
        // Like the server, text only finds people still in the workspace.
        const known = type === "person" ? people.filter((person) => person.active) : people;
        return lostValues(values, planConversion(p, { type }, values, { people: known, sourceTitles, yes }));
      },
      apply: (change) => api.changePropertyType(p.id, { ...change, yes }),
    };
  };

  // A property added from a column's menu goes left or right of that column in this view.
  const placeBeside = (id: string | undefined, target: string, side: "before" | "after") => {
    if (!id || !arrangeable) return;
    const ids = properties.map((p) => p.id).filter((p) => p !== id);
    const propertyOrder = target === TITLE ? [id, ...ids] : moveProperty([...ids.map((p) => ({ id: p })), { id }], id, target, side);
    void setConfig({ ...latestConfig.current, propertyOrder });
  };
  const insertBeside = (target: string, sides: ("before" | "after")[]): PropertyMenuActions["insert"] => {
    if (locked || !arrangeable) return undefined;
    const place = (id: string | undefined, side: "before" | "after") => placeBeside(id, target, side);
    return {
      sides,
      onCreate: async (side, name, type, relation, derived) =>
        place((await api.addProperty(name, type, undefined, relation, derived))?.id, side),
      onCreateAutofill: ai.enabled
        ? async (side, name, config) => place((await api.addAutofillProperty(name, config, inView.map((r) => r.id)))?.id, side)
        : undefined,
    };
  };
  // What every column's menu does to the view; none of it when the view's settings can't be saved.
  const viewActions = (key: string, type: string): PropertyMenuActions =>
    settingsReadOnly
      ? {}
      : {
          filter: onFilter && (() => onFilter(key)),
          calculation: { type, fn: view.config.calculations?.[key], onChange: (fn) => setCalculation(key, fn) },
          toggleWrap: () => toggleWrap(key),
          wrapped: wrapped.has(key),
          // Property columns only: the Name column's title keeps its place by the row's icon.
          ...(key === TITLE ? {} : { align: { value: aligns[key] ?? null, onChange: (align) => setAlign(key, align) } }),
          // Up to a column that is frozen, the menu unfreezes instead (a freeze too wide to apply counts as none).
          ...(phone
            ? {}
            : frozenCount > columnKeys.indexOf(key)
              ? { unfreeze: () => setConfig({ ...view.config, frozenThrough: undefined }) }
              : { freeze: () => setConfig({ ...view.config, frozenThrough: key }) }),
        };
  const createOption = api.createOption;

  const addRow = async (group?: Group<Row>) => {
    const defaults = group && groupBy ? groupDefaults(groupBy, group) : {};
    await createNew(() => api.createRow(Object.keys(defaults).length ? { properties: defaults } : {}));
  };
  // A row given a parent (or sub-items) right in the table stays in sight: its new parent opens.
  const showMoved = (row: Row, propertyId: string, value: unknown) => {
    if (!subItems.nested || !Array.isArray(value)) return;
    if (propertyId === subItems.parent?.id && typeof value[0] === "string") subItems.expand(value[0]);
    if (propertyId === subItems.children?.id && value.length) subItems.expand(row.id);
  };
  // A sub-item lands in its parent's group too, so it shows right under it.
  const canAddSubItem = !readOnly && subItems.nested && !!subItems.parent && access.canEditValues(subItems.parent.id);
  const addSubItem = async (row: Row, group?: Group<Row>) => {
    if (!subItems.parent) return;
    subItems.expand(row.id);
    const defaults = group && groupBy && canAddTo(group) ? groupDefaults(groupBy, group) : {};
    await createNew(() => api.createRow({ properties: { ...defaults, [subItems.parent!.id]: [row.id] } }));
  };
  const canAddTo = (group: Group<Row>) =>
    !readOnly &&
    !!groupBy &&
    (group.value.kind === "none" || access.canEditValues(groupBy.id)) &&
    canAddToGroup(groupBy, group, { viewerId, today });

  const toggleCollapsed = (key: string) => {
    const next = collapsed.has(key) ? [...collapsed].filter((k) => k !== key) : [...collapsed, key];
    if (readOnly) setOwnCollapsed(next);
    else {
      setOwnCollapsed(null);
      void setConfig({ ...view.config, collapsedGroups: next });
    }
  };
  const setGroupHidden = (key: string, hide: boolean) => {
    const next = (view.config.hiddenGroups ?? []).filter((k) => k !== key);
    if (hide) next.push(key);
    void setConfig({ ...view.config, hiddenGroups: next });
  };

  // What a row's menu offers under "Edit property": the columns shown that the viewer may change there.
  const editableColumns = (row: Row): EditableColumn[] => [
    { key: TITLE, name: t("nameColumn"), type: "title" },
    ...visible
      .filter((p) => !isReadOnlyType(p.type) && access.valueAccess(row, p.id) === "edit")
      .map((p) => ({ key: p.id, name: p.name, type: p.type })),
  ];
  /** Opens the editor of the cell in line `at` and column `key`, as a click on it does. */
  const editCell = (at: number, key: string) => {
    const col = key === TITLE ? 0 : visible.findIndex((p) => p.id === key) + 1;
    // After the menu has closed, so the editor takes the focus.
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-cell="${at}:${col}"] [data-cell-edit]`)?.click());
  };

  /** A body row: `at` is its line among the rows the keyboard moves through, `index` its place in the body. */
  const renderRow = (line: SubItemLine<Row>, group: Group<Row> | undefined, at: number, index: number) => {
    const row = line.row;
    // The row open in the panel beside the table is tinted like a selected one.
    const selected = selection.isSelected(row.id) || openRow === row.id;
    const label = pageLabel(row.title, tc("untitled"));
    const drag = movable ? rowDrag.handlers(rowKey(row.id, group)) : undefined;
    // Color rules tint the whole row (its cells, the frozen ones too, but not the handles in the
    // gutter before it) or single cells.
    const colored = colors?.get(row.id);
    const mark = (key?: string) => {
      const cell = key ? colored?.cells?.[key] : undefined;
      return cell ? `tint-${cell} color-mark` : colored?.row ? "color-mark" : undefined;
    };
    return (
      <tr
        key={row.id}
        ref={measureRow}
        data-index={index}
        {...openRowProps(opener, row.id, false)}
        onDragOver={drag?.onDragOver}
        onDrop={drag?.onDrop}
        className={cn(
          "group",
          colored?.row && `tint-${colored.row}`,
          // --row-bg is what the row's cells paint (unset: nothing, so a page's pattern shows through):
          // every other row in a striped view, the row under the pointer. Color rules paint over it.
          selected ? "bg-accent/5" : cn(striped && at % 2 === 1 && "[--row-bg:var(--bg-subtle)]", "hover:[--row-bg:var(--bg-hover)]"),
          drag?.dragging && "opacity-50",
          drag?.dropSide === "before" && "[&>td]:shadow-[inset_0_2px_0_var(--accent)]",
          drag?.dropSide === "after" && "[&>td]:shadow-[inset_0_-2px_0_var(--accent)]",
        )}
      >
        <td className={cn("p-0 align-middle", frozen(-1, selected).className)} style={frozen(-1).style}>
          <div className="flex items-center justify-end">
            {!readOnly && (
              <RowMenu
                workspaceId={workspaceId}
                databaseId={databaseId}
                opener={opener}
                row={row}
                drag={drag}
                sorted={!!view.config.sorts?.length}
                columns={editableColumns(row)}
                api={api}
                onEditProperty={(key) => editCell(at, key)}
              />
            )}
            <SelectBox
              checked={selection.isSelected(row.id)}
              label={t("bulk.selectRow")}
              visible={selection.some}
              onToggle={(range) => selection.toggle(row.id, range)}
            />
          </div>
        </td>
        <td
          {...grid.cellProps(at, 0)}
          className={cn("relative border-b border-border p-0 align-top outline-none", frozen(0, selected).className ?? "bg-(--row-bg)", mark(TITLE))}
          style={frozen(0).style}
        >
          <CellMark
            active={grid.isActive(at, 0)}
            selected={grid.spans && grid.isSelected(at, 0)}
            filling={grid.fillingEdges(at, 0)}
            handle={grid.fillHandle(at, 0)}
          />
          <div className="flex font-medium" style={subItems.nested ? { paddingInlineStart: line.depth * SUB_ITEM_INDENT + 4 } : undefined}>
            {subItems.nested && <SubItemToggle line={line} title={label} onToggle={() => subItems.toggle(row.id)} className="h-[33px]" />}
            {showIcons && row.icon && <span className="flex h-[33px] shrink-0 items-center ps-2 leading-none"><IconGlyph icon={row.icon} /></span>}
            <div className="min-w-0 flex-1">
              <QuickAddContext value={editTitleOf === row.id ? quick : null}>
                <PropertyCell
                  prop={titleProp}
                  value={row.title}
                  wrap={wrapped.has(TITLE)}
                  readOnly={readOnly}
                  placeholder={tc("untitled")}
                  autoEdit={editTitleOf === row.id}
                  draft={editTitleOf === row.id ? typed : undefined}
                  onChange={(v) => {
                    stopEditing();
                    if (editTitleOf === row.id) quick.save(row.id, String(v ?? ""));
                    else void api.setCell(row.id, TITLE, v ?? "");
                  }}
                  onCreateOption={createOption}
                />
              </QuickAddContext>
            </div>
            {row.agents && <RowAgents agents={row.agents} compact className="h-[33px] pe-2" />}
            {subItems.parentsOnly && line.children > 0 && (
              <span className="flex h-[33px] items-center pe-8">
                <SubItemCount count={line.children} />
              </span>
            )}
          </div>
          <span className="absolute inset-y-0 inset-e-1 hidden items-center gap-1 group-hover:flex">
            {canAddSubItem && <AddSubItemButton title={label} onAdd={() => void addSubItem(row, group)} />}
            <OpenLink
              href={opener.href(row.id)}
              onClick={(e) => {
                // Links open in a new tab as usual; a plain click opens the row as the view says.
                if (opensNewTab(e)) return;
                e.preventDefault();
                opener.open(row.id, e);
              }}
            />
          </span>
        </td>
        {visible.map((p, i) => {
          const valueAccess = access.valueAccess(row, p.id);
          return (
            <td
              key={p.id}
              {...grid.cellProps(at, i + 1)}
              className={cn(
                "relative border-b border-s border-border p-0 align-top outline-none",
                frozen(i + 1, selected).className ?? "bg-(--row-bg)",
                mark(p.id),
              )}
              style={frozen(i + 1).style}
            >
              <CellMark
                active={grid.isActive(at, i + 1)}
                selected={grid.spans && grid.isSelected(at, i + 1)}
                filling={grid.fillingEdges(at, i + 1)}
                handle={grid.fillHandle(at, i + 1)}
              />
              {valueAccess === "hidden" ? (
                <PropertyCell prop={p} value={undefined} hidden align={aligns[p.id]} onChange={() => {}} onCreateOption={createOption} />
              ) : (
                <AiCell prop={p} rowId={row.id} readOnly={readOnly || valueAccess === "readOnly"}>
                  <PropertyCell
                    prop={p}
                    value={row.properties[p.id]}
                    style={row.styles?.[p.id]}
                    wrap={wrapped.has(p.id)}
                    align={aligns[p.id]}
                    readOnly={readOnly || valueAccess === "readOnly"}
                    onChange={(v) => {
                      showMoved(row, p.id, v);
                      void api.setCell(row.id, p.id, v);
                    }}
                    onCreateOption={createOption}
                    rowValues={row.properties}
                    upload={p.type === "files" ? uploadToPage(row.id) : undefined}
                    rowId={row.id}
                  />
                </AiCell>
              )}
            </td>
          );
        })}
        {!readOnly && <td className={cn("border-b border-s border-border bg-(--row-bg)", mark())} />}
      </tr>
    );
  };
  const columnCount = 2 + visible.length + (readOnly ? 0 : 1);
  const calculated = [TITLE, ...visible.map((p) => p.id)].some((key) => view.config.calculations?.[key]);
  const calculationColumns = [
    { key: TITLE, name: t("nameColumn"), type: TITLE, width: nameWidth },
    // A formula calculates like a property of its result type.
    ...visible.map((p) => ({ key: p.id, name: p.name, type: valueType(p), options: p.options, width: colWidth(p) })),
  ].map((column, i) => ({ ...column, frozen: frozen(i) }));

  const footer = (
    <CalculationRow
      offset={handles}
      columns={calculationColumns}
      rows={inView}
      calculations={view.config.calculations}
      readOnly={readOnly}
      onChange={setCalculation}
    />
  );
  const footerFirst = showsCalculations(calculationColumns, view.config.calculations);

  const totalWidth = handles + nameWidth + visible.reduce((sum, p) => sum + colWidth(p), 0) + (readOnly ? 0 : 36);

  // The body as one list, so only the rows near the visible part of the page render, and the rows
  // the keyboard moves through (a row shows once in every group it is in, so lines count by place).
  const items: BodyItem[] = [];
  const gridRows: { line: SubItemLine<Row>; item: number }[] = [];
  const placeOf = new Map<string, { list: SubItemLine<Row>[]; index: number }>();
  const addLines = (list: SubItemLine<Row>[], group?: Group<Row>) => {
    list.forEach((line, index) => {
      const key = rowKey(line.row.id, group);
      items.push({ kind: "row", key, line, group, at: gridRows.length });
      gridRows.push({ line, item: items.length - 1 });
      placeOf.set(key, { list, index });
    });
  };
  if (!grouping) addLines(lines.all);
  else
    for (const group of grouping.shown) {
      items.push({ kind: "group", key: `group\u0000${group.key}`, group });
      if (collapsed.has(group.key)) continue;
      addLines(lines.groups.get(group.key) ?? [], group);
      if (canAddTo(group)) items.push({ kind: "add", key: `add\u0000${group.key}`, group });
      if (calculated && group.rows.length > 0) items.push({ kind: "calc", key: `calc\u0000${group.key}`, group });
    }

  // While no sort orders the rows, a row's handle moves it among the rows of its group and, when
  // sub-items nest, under the same parent: it takes a position between the two it lands between.
  const movable = !readOnly && !view.config.sorts?.length;
  /** The rows the row shown as `key` moves among, in their order. */
  const siblingsOf = (key: string) => {
    const place = placeOf.get(key);
    if (!place) return [];
    const { list, index } = place;
    const depth = list[index].depth;
    let start = index;
    while (start > 0 && list[start - 1].depth >= depth) start--;
    let end = index + 1;
    while (end < list.length && list[end].depth >= depth) end++;
    return list.slice(start, end).filter((l) => l.depth === depth).map((l) => l.row);
  };
  const rowDrag = useReorderDrag(
    "y",
    (moved, target, side) => {
      const movedId = rowIdOf(moved);
      const siblings = siblingsOf(target);
      const others = siblings.filter((r) => r.id !== movedId);
      const at = others.findIndex((r) => r.id === rowIdOf(target)) + (side === "after" ? 1 : 0);
      if (siblings.findIndex((r) => r.id === movedId) === at) return;
      void api.moveRowBeside(movedId, rowIdOf(target), side);
    },
    ROW_DRAG_TYPE,
    (moved, target) => siblingsOf(target).some((r) => r.id === rowIdOf(moved)) && placeOf.get(moved)?.list === placeOf.get(target)?.list,
  );
  const [thead, setThead] = useState<HTMLTableSectionElement | null>(null);
  // The body renders on its own as the page scrolls (see TableBody); what it needs from here goes
  // through these refs: how to measure a row, and how to bring one into view.
  const bodyControls = useRef<BodyControls | null>(null);
  const measureRow = (el: HTMLTableRowElement | null) => bodyControls.current?.measure(el);

  const rowsById = useMemo(() => new Map(rows.map((r) => [r.id, r] as const)), [rows]);
  const gridColumns: PasteColumn[] = [{ key: TITLE, type: "title" }, ...visible.map((p) => ({ key: p.id, type: p.type }))];
  const timeZone = useTimeZone() ?? "UTC";
  const mayEditCell = (rowId: string | null, key: string) => {
    if (readOnly) return false;
    if (key === TITLE) return true;
    return access.valueAccess(rowId ? rowsById.get(rowId) : null, key) === "edit";
  };
  const grid = useCellGrid({
    box,
    rowCount: gridRows.length,
    columns: gridColumns,
    rowIdAt: (i) => gridRows[i].line.row.id,
    copyText: (r, c) => {
      const row = gridRows[r]?.line.row;
      if (!row) return null;
      if (c === 0) return row.title || null;
      const p = visible[c - 1];
      if (!p || access.valueAccess(row, p.id) === "hidden") return null;
      const titleOf = new Map((relations?.targets[p.id]?.rows ?? []).map((r) => [r.id, r.title] as const));
      const nameOf = new Map(people.map((person) => [person.id, person.name] as const));
      return cellText(p, row.properties[p.id], { titleOf, nameOf, fileText: (f) => `${f.name} (${window.location.origin}${f.url})` });
    },
    canEdit: mayEditCell,
    // Rows pasted past the last one are added; a grouped table wouldn't know which group they go in.
    canAddRows: !readOnly && !grouping,
    canFill: !readOnly,
    timeZone,
    write: (plan: PastePlan) => {
      const shown: ShownValue[] = plan.updates.flatMap((u) => [
        ...(u.title !== undefined ? [{ rowId: u.rowId, key: TITLE, value: u.title }] : []),
        ...Object.entries(u.values)
          .filter(([key]) => SHOWN_AS_PASTED.has(properties.find((p) => p.id === key)?.type ?? ""))
          .map(([key, value]) => ({ rowId: u.rowId, key, value })),
      ]);
      void api.pasteRows(plan, shown);
    },
    duplicateRow: readOnly
      ? undefined
      : (r) => {
          const row = gridRows[r]?.line.row;
          if (row) void api.duplicateRows([row.id]);
        },
    reveal: (r) => (gridRows[r] && bodyControls.current ? bodyControls.current.reveal(gridRows[r].item) : false),
  });

  // Each item is made once per render of the table: while only the scroll position changes, the body
  // gets back the same elements for the rows that stay, and React leaves them as they are.
  const made = new Map<number, React.ReactNode>();
  const renderItem = (index: number) => {
    if (!made.has(index)) made.set(index, makeItem(index));
    return made.get(index);
  };
  const makeItem = (index: number) => {
    const item = items[index];
    if (item.kind === "row") return renderRow(item.line, item.group, item.at, index);
    const group = item.group;
    if (item.kind === "group") {
      const name = groupName(group);
      return (
        <tr key={item.key} ref={measureRow} data-index={index}>
          <td colSpan={columnCount} className="p-0">
            <GroupHeader
              prop={groupBy!}
              group={group}
              name={name}
              open={!collapsed.has(group.key)}
              offset={handles}
              readOnly={readOnly}
              canAdd={canAddTo(group)}
              onToggle={() => toggleCollapsed(group.key)}
              onHide={() => setGroupHidden(group.key, true)}
              onAdd={() => addRow(group)}
            />
          </td>
        </tr>
      );
    }
    if (item.kind === "add") {
      return (
        <tr key={item.key} ref={measureRow} data-index={index}>
          <td colSpan={columnCount} className="p-0">
            <button
              type="button"
              onClick={() => addRow(group)}
              className="flex h-[33px] w-full items-center gap-1.5 px-2 text-sm text-fg-muted hover:bg-bg-hover hover:text-fg"
              style={{ paddingInlineStart: handles + 8 }}
            >
              <Plus className="h-4 w-4" />
              {t("table.new")}
            </button>
          </td>
        </tr>
      );
    }
    return (
      <tr key={item.key} ref={measureRow} data-index={index}>
        <td colSpan={columnCount} className="p-0">
          {/* Per-group results; calculations are picked in the table's own footer. */}
          <CalculationRow
            offset={handles}
            columns={calculationColumns}
            rows={parentsOnly ? (lines.groups.get(group.key) ?? []).map((l) => l.row) : group.rows}
            calculations={view.config.calculations}
            readOnly
            onChange={setCalculation}
          />
        </td>
      </tr>
    );
  };

  // Without vertical lines (Layout → Show vertical lines), only the rows' lines remain.
  const tableClass = cn("table-fixed border-collapse text-sm", view.config.showVerticalLines === false && "[&_td]:border-s-0 [&_th]:border-s-0");
  const colgroup = (
    <colgroup>
      <col style={{ width: handles }} />
      <col style={{ width: nameWidth }} />
      {visible.map((p) => (
        <col key={p.id} style={{ width: colWidth(p) }} />
      ))}
      {!readOnly && <col style={{ width: 36 }} />}
    </colgroup>
  );

  return (
    // The header row stays under the page's top bar until the table's end scrolls past it.
    <div
      className="[--table-head-top:2.75rem]"
      style={{ "--table-handles": `${handles + 8}px` } as React.CSSProperties}
    >
      {/* A box of its own: inside the rows' box, which scrolls sideways, sticky would hold to that box
          instead of the page. Above frozen columns (z-30), under the page's top bar (z-35). */}
      <div ref={setHeadStrip} className="sticky top-(--table-head-top) z-[31] data-stuck:bg-bg">
        <div ref={headBox} className={cn("page-gutter-table row-panel-room [color-scheme:light_dark]", ownScroll)}>
          {/* As wide as the table, so the box's end padding still counts toward its scroll, as the rows'
              box's does; clipped, so the moves below don't widen that scroll. */}
          <div className="w-fit overflow-x-clip">
            <div ref={headWrapper}>
              <table role="presentation" className={tableClass} style={{ width: totalWidth }}>
                {colgroup}
                {/* The header row on gray, frozen columns included (not the row handles beside it). */}
                <thead className="[&_th:not(:first-child)]:bg-bg-subtle">
                  <tr className="group">
                    <th className={cn("p-0 font-normal", headFrozen(-1).className)} style={headFrozen(-1).style}>
                      <div className="flex justify-end">
                        <SelectBox
                          checked={selection.all}
                          indeterminate={selection.some && !selection.all}
                          label={t("bulk.selectAll")}
                          visible={selection.some}
                          onToggle={selection.toggleAll}
                        />
                      </div>
                    </th>
                    <HeaderCell
                      prop={null}
                      label={t("nameColumn")}
                      icon="title"
                      sort={sortOf(TITLE)}
                      frozen={headFrozen(0)}
                      readOnly={readOnly}
                      onResize={!arrangeable || phone ? undefined : (e) => startResize(TITLE, nameWidth, e)}
                      onFit={() => fitColumn(TITLE, 0)}
                      resizing={resizing?.key === TITLE}
                      actions={{
                        ...viewActions(TITLE, TITLE),
                        sort: (direction) => setConfig({ ...view.config, sorts: [{ propertyId: TITLE, direction }] }),
                        insert: insertBeside(TITLE, ["after"]),
                      }}
                    />
                    {visible.map((p, i) => {
                      // Property access: changing the property itself needs "edit" on it.
                      const fixed = locked || !access.canEditSchema(p.id);
                      return (
                        <HeaderCell
                          key={p.id}
                          prop={p}
                          label={p.name}
                          icon={p.type}
                          align={aligns[p.id]}
                          sort={sortOf(p.id)}
                          frozen={headFrozen(i + 1)}
                          readOnly={readOnly}
                          drag={arrangeable ? columnDrag.handlers(p.id) : undefined}
                          onResize={arrangeable ? (e) => startResize(p.id, colWidth(p), e) : undefined}
                          onFit={() => fitColumn(p.id, i + 1)}
                          resizing={resizing?.key === p.id}
                          actions={{
                            ...viewActions(p.id, valueType(p)),
                            // A button holds nothing to filter or count by.
                            ...(isAction(p.type) ? { filter: undefined, calculation: undefined } : {}),
                            group:
                              settingsReadOnly || !isGroupableProperty(p) || groupBy?.id === p.id
                                ? undefined
                                : () => setConfig({ ...view.config, groupBy: p.id }),
                            ungroup: settingsReadOnly || groupBy?.id !== p.id ? undefined : () => setConfig({ ...view.config, groupBy: undefined }),
                            insert: insertBeside(p.id, ["before", "after"]),
                            rename: fixed ? undefined : (name) => api.renameProperty(p.id, name),
                            sort: isSortable(p.type)
                              ? (direction) => setConfig({ ...view.config, sorts: [{ propertyId: p.id, direction }] })
                              : undefined,
                            hide: settingsReadOnly ? undefined : () => setConfig({ ...view.config, hidden: [...(view.config.hidden ?? []), p.id] }),
                            setOptions: fixed ? undefined : (options) => api.setOptions(p, options),
                            setDependsOn: fixed ? undefined : (parentId) => api.setDependsOn(p, parentId),
                            setDescription: fixed ? undefined : (description) => api.setDescription(p, description),
                            setIcon: fixed ? undefined : (icon) => api.setPropertyIcon(p, icon),
                            setFormula: fixed ? undefined : (expression) => api.setFormula(p, expression),
                            setRollup: fixed ? undefined : (rollup) => api.setRollup(p, rollup),
                            setNumberFormat:
                              fixed || !takesNumberFormat(p.type, p.options.formula?.type) ? undefined : (format) => api.setNumberFormat(p, format),
                            setDateOptions: fixed || !takesDateOptions(p.type) ? undefined : (input) => api.setDateOptions(p, input),
                            setUniqueIdPrefix: fixed || p.type !== "unique_id" ? undefined : (prefix) => api.setUniqueIdPrefix(p, prefix),
                            setUrlPreview: fixed || p.type !== "url" ? undefined : (on) => api.setUrlPreview(p, on),
                            setButton: fixed || p.type !== "button" ? undefined : (options) => api.setRowButton(p, options),
                            editButtonAutomations:
                              p.type !== "button" || !buttonAutomations ? undefined : () => buttonAutomations({ propertyId: p.id, label: rowButtonLabel(p) }),
                            setNumberDisplay: fixed || !takesNumberDisplay(p) ? undefined : (display) => api.setNumberDisplay(p, display),
                            setRelationOptions: fixed || p.type !== "relation" ? undefined : (input) => api.setRelationOptions(p, input),
                            setOnePerson: fixed || p.type !== "person" ? undefined : (on) => api.setOnePerson(p, on),
                            setUnique: fixed || !canBeUnique(p.type) ? undefined : (on) => api.setUnique(p, on),
                            setRequired: fixed || !isRequirable(p.type) ? undefined : (on) => api.setRequired(p, on),
                            setOneRow: fixed || p.type !== "relation" ? undefined : (on) => api.setOneRow(p, on),
                            setStatusCheckbox: fixed || p.type !== "status" ? undefined : (on) => api.setStatusCheckbox(p, on),
                            makeTwoWay: fixed || p.type !== "relation" ? undefined : () => api.makeTwoWay(p),
                            setPageVisibility: fixed ? undefined : (visibility) => api.setPageVisibility(p, visibility),
                            setAutofill: fixed || !ai.enabled || !isAutofillType(p.type) ? undefined : (config) => api.setAutofill(p, config),
                            updateAllAutofill:
                              !ai.enabled || !ai.refresh || !p.options.ai || !access.canEditValues(p.id)
                                ? undefined
                                : () => ai.refresh?.(p.id, inView.map((r) => r.id)),
                            duplicate: fixed
                              ? undefined
                              : async () =>
                                  placeBeside(
                                    (await api.duplicateProperty(p.id, t("propertyMenu.copyName", { name: p.name })))?.id,
                                    p.id,
                                    "after",
                                  ),
                            changeType: fixed ? undefined : typeChange(p),
                            remove: fixed ? undefined : () => api.deleteProperty(p.id),
                          }}
                        />
                      );
                    })}
                    {!readOnly && (
                      <th className="border-y border-border p-0 text-start font-normal">
                        {!locked && (
                          <AddPropertyButton
                            onCreate={(name, type, relation, derived) => api.addProperty(name, type, undefined, relation, derived)}
                            onCreateAutofill={
                              ai.enabled ? (name, config) => api.addAutofillProperty(name, config, inView.map((r) => r.id)) : undefined
                            }
                            onCreateAiCheck={ai.enabled ? (name, rules, labels) => api.addAiCheck(name, rules, labels, inView.map((r) => r.id)) : undefined}
                          />
                        )}
                      </th>
                    )}
                  </tr>
                </thead>
              </table>
            </div>
          </div>
        </div>
      </div>
      <div
        ref={box}
        {...grid.containerProps}
        onPointerDown={(e) => (e.pointerType === "touch" || e.button === 2 || e.ctrlKey) && void CellMenu.preload()}
        className={cn(
          "page-gutter-table row-panel-room pb-3 outline-none [color-scheme:light_dark]",
          // A double tap edits a cell instead of zooming the page.
          "touch-manipulation",
          // Brought into view from the keyboard, a cell stops below the header row, not under it.
          "[&_[data-cell]]:scroll-mt-[calc(var(--table-head-top)+2.25rem)]",
          ownScroll,
          grid.spans && "select-none",
        )}
      >
        <table className={tableClass} style={{ width: totalWidth }}>
          {colgroup}
          {/* The column names again for screen readers, with no height; where the rows start (TableBody).
              Each cell holds its absolutely placed name, or the names escape the sideways scrolling and
              widen the whole page on a phone. */}
          <thead ref={setThead}>
            <tr>
              <th className="h-0 p-0" />
              {[t("nameColumn"), ...visible.map((p) => p.name)].map((name, i) => (
                <th key={i} className="relative h-0 p-0">
                  <span className="sr-only">{name}</span>
                </th>
              ))}
              {!readOnly && <th className="h-0 p-0" />}
            </tr>
          </thead>
          <TableBody
            start={thead}
            items={items}
            columns={columnCount}
            groupName={groupName}
            renderItem={renderItem}
            controls={bodyControls}
          />
        </table>
        {grid.menu && grid.bounds && gridRows[grid.menu.row] && (() => {
          const { row: at, cell, at: point } = grid.menu;
          const { top, bottom, left, right } = grid.bounds;
          const rowId = gridRows[at].line.row.id;
          // The rows of the cells selected, which duplicating and trashing take.
          const rowIds = gridRows.slice(top, bottom + 1).map((r) => r.line.row.id);
          const single = top === bottom && left === right;
          const editable = Array.from({ length: right - left + 1 }, (_, i) => left + i).some((c) =>
            rowIds.some((id) => mayEditCell(id, c === 0 ? TITLE : (visible[c - 1]?.id ?? ""))),
          );
          const edit = single ? cell.querySelector<HTMLElement>("[data-cell-edit]") : null;
          return (
            <CellMenu
              // A right click's menu closes on any press outside it, the cell's too.
              anchor={point ? null : cell}
              at={point}
              rows={rowIds.length}
              onClose={grid.closeMenu}
              // After the menu has closed, so the editor takes the focus.
              onEdit={edit && editable ? () => requestAnimationFrame(() => edit.click()) : undefined}
              onOpenRow={() => opener.open(rowId)}
              onCopy={() => void grid.copy().catch(() => {})}
              onPaste={editable ? () => void grid.paste().catch(() => {}) : undefined}
              onClear={editable ? grid.clear : undefined}
              onComment={
                readOnly || rowIds.length > 1
                  ? undefined
                  : () => {
                      opener.open(rowId);
                      requestComments(rowId);
                    }
              }
              onCopyLink={
                rowIds.length > 1
                  ? undefined
                  : () => void navigator.clipboard.writeText(new URL(opener.href(rowId), window.location.origin).href).catch(() => {})
              }
              onDuplicate={readOnly ? undefined : () => void api.duplicateRows(rowIds)}
              onTrash={readOnly ? undefined : () => void (rowIds.length > 1 ? api.deleteRows(rowIds) : api.deleteRow(rowId))}
            />
          );
        })()}
        {(grouping ? !grouping.shown.length : !rows.length) && (
          <div
            className="border-b border-border px-2 py-6 text-sm text-fg-faint"
            style={{ marginInlineStart: handles, width: totalWidth - handles }}
          >
            {searched ? t("table.noSearchMatches") : filtered ? t("table.noMatches") : t("table.noRows")}
          </div>
        )}
        {grouping && grouping.hidden.length > 0 && (
          <div style={{ marginInlineStart: handles }}>
            <HiddenGroups
              prop={groupBy!}
              groups={grouping.hidden}
              readOnly={readOnly}
              onShow={(key) => setGroupHidden(key, false)}
            />
          </div>
        )}
        {/* With results, right under the rows they add up; until then New sits under the rows. */}
        {footerFirst && footer}
        {!readOnly && !grouping && (
          <button
            type="button"
            onClick={() => addRow()}
            className="flex h-[33px] items-center gap-1.5 rounded-md px-2 text-sm text-fg-muted hover:bg-bg-hover hover:text-fg"
            style={{ marginInlineStart: handles, width: totalWidth - handles }}
          >
            <Plus className="h-4 w-4" />
            {t("table.new")}
          </button>
        )}
        {!footerFirst && footer}
        <BulkActionBar
          workspaceId={workspaceId}
          databaseId={databaseId}
          properties={properties}
          rows={expanded}
          selection={selection}
          api={api}
          readOnly={readOnly}
          guest={guest}
          exportable={exportable}
        />
      </div>
      {/* Scrolled by the page, the page's own bar shows at the window's bottom. */}
      {!pageScroll && <StickyScrollbar target={box} />}
    </div>
  );
}

function HeaderCell({
  prop,
  label,
  icon,
  align,
  sort,
  frozen,
  readOnly,
  drag,
  onResize,
  onFit,
  resizing,
  actions,
}: {
  prop: Property | null;
  label: string;
  icon: Property["type"] | "title";
  /** The column's values sit centered or at the end: its name goes with them. */
  align?: ColumnAlign;
  sort?: "asc" | "desc";
  /** A frozen column's position and look (see TableView). */
  frozen?: { style?: React.CSSProperties; className?: string };
  readOnly?: boolean;
  /** Moving the column by dragging its header; only property columns move. */
  drag?: ReorderDragHandlers;
  /** Starts resizing the column from the handle on its right edge. */
  onResize?: (e: React.PointerEvent<HTMLElement>) => void;
  /** Fits the column to what it holds: a double click on the same handle. */
  onFit?: () => void;
  /** The column is being resized: its handle stays lit. */
  resizing?: boolean;
  actions: React.ComponentProps<typeof PropertyMenu>["actions"];
}) {
  const t = useTranslations("database.table");
  const tAi = useTranslations("ai.autofill");
  const menu = useFloating<HTMLButtonElement>();
  const access = usePropertyAccess();
  const [accessOpen, setAccessOpen] = useState(false);
  const menuActions = prop && access.canManage ? { ...actions, openAccess: () => setAccessOpen(true) } : actions;
  const { hint, description } = usePropertyHint(prop, menu.el, menu.open);
  const descriptionId = useId();
  return (
    <th
      data-column={prop?.id}
      draggable={!!drag}
      onDragStart={drag?.onDragStart}
      onDragOver={drag?.onDragOver}
      onDrop={drag?.onDrop}
      onDragEnd={drag?.onDragEnd}
      style={frozen?.style}
      className={cn(
        "relative border-y border-border p-0 text-start font-normal",
        prop && "border-s",
        drag?.dragging && "opacity-50",
        frozen?.className,
      )}
    >
      {drag?.dropSide && (
        <span
          aria-hidden
          className={cn("pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-accent", drag.dropSide === "before" ? "-inset-s-px" : "-inset-e-px")}
        />
      )}
      <button
        ref={menu.ref}
        type="button"
        disabled={readOnly}
        onClick={menu.toggle}
        aria-describedby={description ? descriptionId : undefined}
        className={cn(
          "flex h-[33px] w-full items-center gap-1.5 px-2 text-[13px] text-fg-muted hover:bg-bg-hover disabled:hover:bg-transparent",
          align === "center" && "justify-center",
          align === "end" && "justify-end",
        )}
      >
        <PropertyTypeIcon type={icon} icon={prop?.options.icon} number={prop?.options.number} className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{label}</span>
        {prop?.options.required && isRequirable(prop.type) && (
          <span aria-hidden className="shrink-0 text-fg-faint">
            *
          </span>
        )}
        {prop && <PropertyLock propertyId={prop.id} />}
        {isAutofillType(prop?.type) && prop?.options.ai && <Bot className="h-3.5 w-3.5 shrink-0" aria-label={tAi("addEntry")} />}
        {sort === "asc" && <ArrowUp className="h-3 w-3 shrink-0 text-accent" aria-label={t("sortedAscending")} />}
        {sort === "desc" && <ArrowDown className="h-3 w-3 shrink-0 text-accent" aria-label={t("sortedDescending")} />}
      </button>
      {description && <span id={descriptionId} hidden>{description}</span>}
      {hint}
      {onResize && (
        <span
          aria-hidden
          // Draggable and cancelled, so pressing here doesn't start dragging the column itself.
          draggable
          onDragStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={onResize}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.stopPropagation();
            onFit?.();
          }}
          className="group/resize absolute inset-y-0 -inset-e-1 z-20 w-2 cursor-col-resize touch-none"
        >
          <span
            className={cn(
              "absolute inset-y-0 inset-s-[3px] w-0.5 transition-colors group-hover/resize:bg-accent/60",
              resizing && "bg-accent",
            )}
          />
        </span>
      )}
      <Floating open={menu.open} anchor={menu.el} onClose={menu.close} className="max-h-[calc(100vh-1rem)] overflow-y-auto">
        <PropertyMenu prop={prop} actions={menuActions} onDone={menu.close} />
      </Floating>
      {prop && accessOpen && <PropertyAccessDialog prop={prop} onClose={() => setAccessOpen(false)} />}
    </th>
  );
}

function AddPropertyButton({
  onCreate,
  onCreateAutofill,
  onCreateAiCheck,
}: {
  onCreate: React.ComponentProps<typeof AddPropertyPanel>["onCreate"];
  onCreateAutofill?: React.ComponentProps<typeof AddPropertyPanel>["onCreateAutofill"];
  onCreateAiCheck?: React.ComponentProps<typeof AddPropertyPanel>["onCreateAiCheck"];
}) {
  const t = useTranslations("database.table");
  const menu = useFloating<HTMLButtonElement>();
  return (
    <>
      <button
        ref={menu.ref}
        type="button"
        aria-label={t("addProperty")}
        title={t("addProperty")}
        onClick={menu.toggle}
        className="flex h-[33px] w-full items-center justify-center text-fg-muted hover:bg-bg-hover hover:text-fg"
      >
        <Plus className="h-4 w-4" />
      </button>
      <Floating open={menu.open} anchor={menu.el} onClose={menu.close} align="end">
        <AddPropertyPanel onCreate={onCreate} onCreateAutofill={onCreateAutofill} onCreateAiCheck={onCreateAiCheck} onDone={menu.close} />
      </Floating>
    </>
  );
}

type BodyControls = { measure: (el: HTMLTableRowElement | null) => void; reveal: (index: number) => boolean };

/**
 * The table's body: only the items near the visible part of the page (see useTableWindow), in runs
 * of the same group, each run a <tbody> named after its group. Scrolling renders this alone.
 */
function TableBody({
  start,
  items,
  columns,
  groupName,
  renderItem,
  controls,
}: {
  start: HTMLElement | null;
  items: BodyItem[];
  columns: number;
  groupName: (group: Group<Row>) => string;
  renderItem: (index: number) => React.ReactNode;
  controls: React.RefObject<BodyControls | null>;
}) {
  const body = useTableWindow({
    start,
    count: items.length,
    estimate: (i) => ESTIMATE[items[i].kind],
    keyOf: (i) => items[i].key,
  });
  const { measure, reveal } = body;
  const measured = useRef(new WeakSet<Element>());
  useLayoutEffect(() => {
    controls.current = { measure: (el) => measure?.(el), reveal };
    // Rows attach before this runs on the first render, and rows reused from an earlier render
    // don't attach again: whatever shows that isn't measured yet is measured here.
    if (!measure) return;
    for (const row of start?.closest("table")?.querySelectorAll<HTMLTableRowElement>(":scope > tbody > tr[data-index]") ?? []) {
      if (!measured.current.has(row)) {
        measured.current.add(row);
        measure(row);
      }
    }
  });
  const chunks: { group?: Group<Row>; indexes: number[] }[] = [];
  for (const index of body.indexes) {
    const { group } = items[index];
    const last = chunks[chunks.length - 1];
    if (last && last.group === group) last.indexes.push(index);
    else chunks.push({ group, indexes: [index] });
  }
  return (
    <>
      {body.padTop > 0 && <Spacer height={body.padTop} columns={columns} />}
      {chunks.map((chunk) =>
        chunk.group ? (
          <tbody key={chunk.group.key || "__none"} aria-label={groupName(chunk.group)}>
            {chunk.indexes.map(renderItem)}
          </tbody>
        ) : (
          <tbody key="rows">{chunk.indexes.map(renderItem)}</tbody>
        ),
      )}
      {body.padBottom > 0 && <Spacer height={body.padBottom} columns={columns} />}
    </>
  );
}

/** Stands in for body rows that aren't rendered (see useTableWindow), keeping the table's height. */
function Spacer({ height, columns }: { height: number; columns: number }) {
  return (
    <tbody aria-hidden>
      <tr>
        <td colSpan={columns} className="p-0" style={{ height }} />
      </tr>
    </tbody>
  );
}

/**
 * The active cell's outline and the selected range's tint over a body cell, a dashed outline over
 * the cells the fill handle is dragged across, and the handle itself at the range's bottom corner.
 */
function CellMark({
  active,
  selected,
  filling,
  handle,
}: {
  active: boolean;
  selected: boolean;
  /** The sides of the filled area this cell is on, while the fill handle is dragged over it. */
  filling: { top: boolean; bottom: boolean; start: boolean; end: boolean } | null;
  handle: { onMouseDown: (e: React.MouseEvent<HTMLElement>) => void } | null;
}) {
  const t = useTranslations("database.table");
  if (!active && !selected && !filling && !handle) return null;
  return (
    <>
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 z-10",
          selected && "bg-accent/10",
          active && "shadow-[inset_0_0_0_2px_var(--accent)]",
          filling && "border-dashed border-accent bg-accent/5",
          filling?.top && "border-t-2",
          filling?.bottom && "border-b-2",
          filling?.start && "border-s-2",
          filling?.end && "border-e-2",
        )}
      />
      {handle && (
        <span
          role="presentation"
          title={t("fillHandle")}
          onMouseDown={handle.onMouseDown}
          className="absolute -inset-e-1 -bottom-1 z-20 h-2 w-2 cursor-crosshair rounded-[1px] border border-bg bg-accent pointer-coarse:hidden"
        />
      )}
    </>
  );
}
