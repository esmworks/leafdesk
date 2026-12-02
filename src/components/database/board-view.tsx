"use client";

import { IconGlyph } from "@/components/builtin-icon";
import { cellMarkClass, colorMarkClass, type RowColors } from "@/lib/color-rules";
import { ArrowLeft, ArrowRightLeft, Check, ChevronRight, EyeOff, Ellipsis, Pencil, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Button, cn, MenuItem, MenuSeparator } from "@/components/ui";
import { pageLabel } from "@/lib/labels";
import { holdsPeople } from "@/lib/property-types";
import type { ChartAggregate, SelectOption } from "@/db/schema/app";
import { aggregateGroup } from "@/lib/aggregate";
import { boardAggregateFunctionsOf, boardMeasure, measureRows, type ChartMeasure } from "@/lib/chart";
import {
  arrangeGroups,
  boardGroupProperty,
  canAddToGroup,
  groupDefaults,
  groupRowsBy,
  groupsByStatusStage,
  groupTarget,
  moveGroupValue,
  subGroupProperty,
  type Group,
} from "@/lib/grouping";
import { isHiddenInView, positionBetween, SELECT_COLORS, statusColor } from "@/lib/properties";
import { firstRows, loadLimitOf } from "@/lib/load-limit";
import { Floating, useFloating } from "./floating";
import { GroupHeader, GroupLabel, HiddenGroups, useGroupContext, useGroupName } from "./group-label";
import { LoadMore } from "./load-more";
import { OpenRowItems } from "./open-row-items";
import { usePeople } from "./person-cell";
import { usePropertyAccess } from "./property-access";
import { shownValues, type CreateOption } from "./property-cell";
import { CardValue, type SetCardValue } from "./card-value";
import { QuickAddContext } from "./quick-add";
import { CardTitleInput } from "./card-title-input";
import { HIDE_SCROLLBAR, StickyScrollbar, useDragPan } from "./scroll-x";
import { openRowProps, useIsOpenRow, useRowOpener } from "./row-panel-context";
import { PropertyTypeIcon } from "./property-icons";
import { useFormatResult } from "./table-calculations";
import { useNewRow } from "./use-new-row";
import { isRtl } from "@/components/direction";
import { useToday } from "./use-today";
import { useToggleAllGroups } from "@/components/toggle-all";
import type { Property, Row, View } from "./types";
import type { DatabaseApi } from "./use-database";
import { RowAgents } from "./row-agents";

export function BoardView({
  workspaceId,
  view,
  properties,
  rows,
  api,
  readOnly,
  locked,
  onCreateGroupProperty,
  colors,
}: {
  workspaceId: string;
  view: View;
  properties: Property[];
  rows: Row[];
  api: DatabaseApi;
  readOnly?: boolean;
  /** The schema is locked: groups can't be added, renamed, recolored or deleted. */
  locked?: boolean;
  onCreateGroupProperty: () => void;
  /** What the view's color rules color, by row id (see lib/color-rules). */
  colors?: ReadonlyMap<string, RowColors>;
}) {
  const t = useTranslations("database");
  const { viewerId } = usePeople();
  const groupBy = boardGroupProperty(properties, view.config.groupBy);
  const subGroupBy = subGroupProperty(properties, view.config, groupBy);
  const showIcons = view.config.showIcons !== false;
  const wrapProperties = view.config.wrapProperties === true;
  const groupContext = useGroupContext(groupBy);
  const subGroupContext = useGroupContext(subGroupBy ?? undefined);
  const groupName = useGroupName(groupBy);
  const laneName = useGroupName(subGroupBy);
  const [dragId, setDragId] = useState<string | null>(null);
  // The column (and sub-group) a card was picked up from: a card with several people, tags or
  // linked rows shows in each of their columns, and moving it replaces only that column's value.
  const [dragFrom, setDragFrom] = useState<string | null>(null);
  const [dragLaneFrom, setDragLaneFrom] = useState<string | null>(null);
  // `cell`: the column's key, or with sub-groups the cell's (see cellKey).
  const [drop, setDrop] = useState<{ cell: string; index: number } | null>(null);
  const { editTitleOf, typed, create: createNew, stopEditing, quick, added } = useNewRow(api, view, properties);
  const today = useToday();
  // Column drag: the dragged column's key and the insertion index among the shown columns.
  const [dragCol, setDragCol] = useState<string | null>(null);
  const [colDrop, setColDrop] = useState<number | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  // Cards each column (or sub-group's cell) shows past the view's load limit, after "Load more" (lib/load-limit).
  const [more, setMore] = useState<Record<string, number>>({});
  const loadLimit = loadLimitOf(view.config);
  const access = usePropertyAccess();
  const scroller = useRef<HTMLDivElement>(null);
  useDragPan(scroller, !!groupBy);
  // Viewers can't save the view, so the sub-groups they fold stay on this page, as in tables.
  const [ownCollapsed, setOwnCollapsed] = useState<string[] | null>(null);
  const collapsedLanes = useMemo(
    () => new Set(ownCollapsed ?? view.config.collapsedSubGroups ?? []),
    [ownCollapsed, view.config.collapsedSubGroups],
  );

  // A drag redraws the board at each move over a column: the cards get only props that stay the
  // same then (the grouping, their properties, callbacks taking the row), so only the dragged one redraws.
  const cardProps = useMemo(
    () => (groupBy ? properties.filter((p) => p.id !== groupBy.id && p.id !== subGroupBy?.id && !isHiddenInView(view, p)) : []),
    [properties, groupBy, subGroupBy, view],
  );
  const arranged = useMemo(
    () => (groupBy ? arrangeGroups(groupRowsBy(rows, groupBy, view.config, groupContext), view.config) : null),
    [rows, groupBy, view.config, groupContext],
  );
  // Sub-groups take the default date and status grouping, in their natural order; only empty ones
  // can be left out (see ViewConfig subGroupBy).
  const lanes = useMemo(
    () =>
      subGroupBy
        ? arrangeGroups(groupRowsBy(rows, subGroupBy, {}, subGroupContext), { hideEmptyGroups: view.config.hideEmptyGroups }).shown.map(
            (lane) => ({ ...lane, ids: new Set(lane.rows.map((r) => r.id)) }),
          )
        : null,
    [rows, subGroupBy, subGroupContext, view.config.hideEmptyGroups],
  );
  const laneKeys = useMemo(() => lanes?.map((l) => l.key) ?? null, [lanes]);
  useToggleAllGroups(laneKeys, collapsedLanes, setOwnCollapsed);
  const onCardTitle = useCallback(
    (row: Row, title: string) => {
      stopEditing();
      if (title !== row.title) quick.save(row.id, title);
    },
    [stopEditing, quick],
  );
  const onCardDelete = useCallback((rowId: string) => void api.deleteRow(rowId), [api]);
  const onCardValue = useCallback<SetCardValue>((rowId, propertyId, value) => void api.setCell(rowId, propertyId, value), [api]);
  const onCardDragStart = useCallback((e: DragEvent<HTMLDivElement>, rowId: string, cell: string) => {
    e.dataTransfer.setData("text/plain", rowId);
    e.dataTransfer.effectAllowed = "move";
    const { col, lane } = splitCellKey(cell);
    setDragId(rowId);
    setDragFrom(col);
    setDragLaneFrom(lane);
  }, []);
  const onCardDragEnd = useCallback(() => {
    setDragId(null);
    setDragFrom(null);
    setDragLaneFrom(null);
    setDrop(null);
  }, []);

  if (!groupBy || !arranged) {
    return (
      <div className="page-gutter">
        <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border px-6 py-10">
          <div>
            <p className="text-sm font-medium">{t("board.needsSelectTitle")}</p>
            <p className="mt-1 text-sm text-fg-muted">{t("board.needsSelectBody")}</p>
          </div>
          {!readOnly && !locked && (
            <Button size="sm" onClick={onCreateGroupProperty}>
              <Plus className="h-3.5 w-3.5" />
              {t("board.addGroupProperty", { name: t("page.defaultGroupProperty") })}
            </Button>
          )}
        </div>
      </div>
    );
  }

  const measure = boardMeasure(view.config, properties);
  const setBoardAggregate = (boardAggregate: ChartAggregate | undefined) =>
    void api.updateView(view, { config: { ...view.config, boardAggregate } });
  const groupKey = (g: Group<Row>) => g.key;
  const { ordered, shown, hidden: hiddenGroups } = arranged;
  const groups = [...shown];
  // The "no value" column only earns space when it has cards; while dragging a card it appears at
  // the end (so the other columns don't shift) as a place to clear the value.
  const noValue = ordered.find((g) => g.value.kind === "none");
  const hiddenKeys = new Set(view.config.hiddenGroups ?? []);
  if (dragId && noValue && !groups.includes(noValue) && !hiddenKeys.has("") && groupTarget(groupBy, noValue) !== undefined) {
    groups.push(noValue);
  }
  const options = groupBy.options.options ?? [];
  // Property access: columns are the grouping property's options, which only "edit" may change;
  // a card changes column only where the viewer may change its value in that row.
  const fixedOptions = locked || !access.canEditSchema(groupBy.id);
  const canChangeGroup = (row: Row) => access.valueAccess(row, groupBy.id) === "edit";
  const canChangeLane = (row: Row) => !!subGroupBy && access.valueAccess(row, subGroupBy.id) === "edit";
  // Columns stand for options the board can add, rename, recolor and delete.
  const editsOptions =
    groupBy.type === "select" ||
    groupBy.type === "multi_select" ||
    (groupBy.type === "status" && !groupsByStatusStage(groupBy, view.config));
  // A card with several values shows in several columns (or sub-groups); which one it left matters.
  const listValued = (prop: Property) => prop.type === "multi_select" || prop.type === "relation" || holdsPeople(prop.type);

  const setGroupHidden = (key: string, hide: boolean) => {
    const next = [...hiddenKeys].filter((k) => k !== key);
    if (hide) next.push(key);
    void api.updateView(view, { config: { ...view.config, hiddenGroups: next } });
  };
  const toggleLane = (key: string) => {
    const next = collapsedLanes.has(key) ? [...collapsedLanes].filter((k) => k !== key) : [...collapsedLanes, key];
    if (readOnly) setOwnCollapsed(next);
    else {
      setOwnCollapsed(null);
      void api.updateView(view, { config: { ...view.config, collapsedSubGroups: next } });
    }
  };
  const updateOption = (id: string, patch: Partial<SelectOption>) =>
    api.setOptions(groupBy, options.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  const deleteGroup = (group: Group<Row>) => {
    const option = group.option;
    if (!option) return;
    if (
      group.rows.length &&
      !confirm(t("board.confirmDeleteGroup", { name: option.name, count: group.rows.length, property: groupBy.name }))
    ) {
      return;
    }
    void api.setOptions(groupBy, options.filter((o) => o.id !== option.id));
  };
  // A column's menu moves all its cards at once, as dragging each would (cards the viewer may not
  // move stay), or sends them all to the trash; both offer Undo.
  const movableCards = (group: Group<Row>) => group.rows.filter(canChangeGroup);
  const moveAll = (from: Group<Row>, to: Group<Row>) => {
    const target = groupTarget(groupBy, to);
    if (target === undefined) return;
    const left = listValued(groupBy) ? groupKey(from) || null : null;
    const values = new Map(movableCards(from).map((row) => [row.id, moveGroupValue(groupBy, row.properties[groupBy.id], left, target)]));
    if (values.size) void api.setCellValues(groupBy.id, values, { message: (count) => t("board.cardsMoved", { count }) });
  };
  const trashAll = (group: Group<Row>) => {
    const ids = group.rows.map((r) => r.id);
    if (!ids.length || !confirm(t("bulk.confirmTrash", { count: ids.length }))) return;
    void api.deleteRows(ids);
  };
  const manualOrder = !(view.config.sorts?.length);

  const onColDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (dragCol === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const cols = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-col]")];
    // Columns run from the right when the page does.
    const rtl = isRtl(e.currentTarget);
    let index = cols.findIndex((el) => {
      const r = el.getBoundingClientRect();
      return (e.clientX < r.left + r.width / 2) !== rtl;
    });
    if (index === -1) index = cols.length;
    if (index !== colDrop) setColDrop(index);
  };

  const onColDrop = (e: DragEvent<HTMLDivElement>) => {
    if (dragCol === null) return;
    e.preventDefault();
    const moved = dragCol;
    const at = colDrop;
    setDragCol(null);
    setColDrop(null);
    const shown = groups.map(groupKey);
    const from = shown.indexOf(moved);
    if (at === null || from === -1 || at === from || at === from + 1) return;
    // Place it before the column it was dropped in front of; columns that aren't shown (an empty
    // "no value") keep their place in the saved order.
    const before = shown[at];
    const order = ordered.map(groupKey).filter((k) => k !== moved);
    const i = before === undefined ? order.length : order.indexOf(before);
    order.splice(i, 0, moved);
    void api.updateView(view, { config: { ...view.config, groupOrder: order } });
  };

  type Lane = NonNullable<typeof lanes>[number];
  /** The cards of `group` in `lane`, or all of them without sub-groups. */
  const cardsOf = (group: Group<Row>, lane?: Lane) => (lane ? group.rows.filter((r) => lane.ids.has(r.id)) : group.rows);
  // Whether the dragged card stays in the lane it came from (a card with several values in the
  // sub-group property shows in several lanes, like in columns).
  const sameLaneOf = (row: Row, lane?: Lane) =>
    !lane || !subGroupBy || (listValued(subGroupBy) && dragLaneFrom !== null ? dragLaneFrom === lane.key : lane.ids.has(row.id));

  const onDragOver = (e: DragEvent<HTMLDivElement>, group: Group<Row>, lane?: Lane) => {
    if (!dragId) return;
    const dragged = rows.find((r) => r.id === dragId);
    if (!dragged) return;
    if (dragFrom !== groupKey(group) && (groupTarget(groupBy, group) === undefined || !canChangeGroup(dragged))) return;
    if (lane && subGroupBy && !sameLaneOf(dragged, lane) && (groupTarget(subGroupBy, lane) === undefined || !canChangeLane(dragged))) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const cards = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-card]")].filter(
      (el) => el.dataset.card !== dragId,
    );
    let index = cards.findIndex((el) => {
      const r = el.getBoundingClientRect();
      return e.clientY < r.top + r.height / 2;
    });
    if (index === -1) index = cards.length;
    const cell = cellKey(groupKey(group), lane?.key);
    if (drop?.cell !== cell || drop.index !== index) setDrop({ cell, index });
  };

  const onDrop = (e: DragEvent<HTMLDivElement>, group: Group<Row>, lane?: Lane) => {
    if (dragCol !== null) return;
    e.preventDefault();
    const rowId = dragId ?? e.dataTransfer.getData("text/plain");
    const cards = cardsOf(group, lane);
    const index = drop?.cell === cellKey(groupKey(group), lane?.key) ? drop.index : cards.length;
    const from = dragFrom;
    const laneFrom = dragLaneFrom;
    setDragId(null);
    setDragFrom(null);
    setDragLaneFrom(null);
    setDrop(null);
    const row = rows.find((r) => r.id === rowId);
    if (!row) return;
    const others = cards.filter((r) => r.id !== rowId);
    const sameGroup = listValued(groupBy) && from !== null ? from === groupKey(group) : group.rows.some((r) => r.id === rowId);
    const target = groupTarget(groupBy, group);
    if (!sameGroup && (target === undefined || !canChangeGroup(row))) return;
    const sameLane = !lane || !subGroupBy || (listValued(subGroupBy) && laneFrom !== null ? laneFrom === lane.key : lane.ids.has(rowId));
    const laneTarget = lane && subGroupBy ? groupTarget(subGroupBy, lane) : undefined;
    if (!sameLane && (laneTarget === undefined || !canChangeLane(row))) return;
    const move: { position?: number; groupBy?: string; groupValue?: string | null; groupFrom?: string | null } = {};
    if (!sameGroup) {
      move.groupBy = groupBy.id;
      move.groupValue = movedTarget(groupBy, row, target!);
      if (listValued(groupBy)) move.groupFrom = from || null;
    }
    if (manualOrder) {
      const position = positionBetween(others[index - 1]?.position, others[index]?.position);
      const currentIndex = cards.findIndex((r) => r.id === rowId);
      if (!sameGroup || !sameLane || currentIndex !== index) move.position = position;
    }
    // A card moved to another sub-group changes that property too, before its column and place
    // (server actions run one after another).
    if (!sameLane && subGroupBy) {
      void api.moveRow(rowId, {
        groupBy: subGroupBy.id,
        groupValue: movedTarget(subGroupBy, row, laneTarget!),
        ...(listValued(subGroupBy) ? { groupFrom: laneFrom || null } : {}),
      });
    }
    if (move.position === undefined && move.groupBy === undefined) return;
    void api.moveRow(rowId, move);
  };

  const addCard = async (group: Group<Row>, lane?: Lane) => {
    const defaults = { ...(lane && subGroupBy && canAddToLane(lane) ? groupDefaults(subGroupBy, lane) : {}), ...groupDefaults(groupBy, group) };
    await createNew(() => api.createRow(Object.keys(defaults).length ? { properties: defaults } : {}));
  };

  // Cards can't be given who created them or when: on such boards a new card lands in the
  // viewer's own column, or today's. Dragging never moves a card out of those (see groupTarget).
  const canAdd = (group: Group<Row>) =>
    !readOnly &&
    (group.value.kind === "none" || access.canEditValues(groupBy.id)) &&
    canAddToGroup(groupBy, group, { viewerId, today });
  const canAddToLane = (lane: Lane) =>
    !!subGroupBy && (lane.value.kind === "none" || access.canEditValues(subGroupBy.id)) && canAddToGroup(subGroupBy, lane, { viewerId, today });
  // Without colored columns every column takes the plain gray.
  const tint = (group: Group<Row>) =>
    view.config.colorColumns === false
      ? "gray"
      : group.value.kind === "option"
        ? group.value.option.color
        : group.value.kind === "status_group"
          ? statusColor(group.value.group)
          : "gray";
  const colFrom = dragCol === null ? -1 : groups.findIndex((g) => groupKey(g) === dragCol);
  const lineAt = colDrop !== null && colDrop !== colFrom && colDrop !== colFrom + 1 ? colDrop : null;

  /** A column's title bar: its name, figure, menu and add button; dragged to move the column. */
  const columnHeader = (group: Group<Row>) => {
    const key = groupKey(group);
    return (
      <>
        <header
          draggable={!readOnly && renaming !== key}
          title={readOnly ? undefined : t("board.moveColumn")}
          onDragStart={(e) => {
            const col = e.currentTarget.closest("section");
            if (col) {
              const r = col.getBoundingClientRect();
              e.dataTransfer.setDragImage(col, e.clientX - r.left, e.clientY - r.top);
            }
            e.dataTransfer.setData("application/x-leafdesk-column", key);
            e.dataTransfer.effectAllowed = "move";
            setDragCol(key);
          }}
          onDragEnd={() => {
            setDragCol(null);
            setColDrop(null);
          }}
          className={cn("flex h-8 items-center gap-2 px-1", !readOnly && "cursor-grab active:cursor-grabbing")}
        >
          {group.value.kind === "option" && renaming === key ? (
            <GroupNameInput
              initial={group.value.option.name}
              onDone={(name) => {
                setRenaming(null);
                if (name && group.value.kind === "option" && name !== group.value.option.name) {
                  void updateOption(key, { name });
                }
              }}
            />
          ) : (
            <GroupLabel prop={groupBy} group={group} className="font-medium" />
          )}
          {measure.kind === "count" ? (
            <ColumnFigure
              rows={group.rows}
              measure={measure}
              properties={properties}
              groupBy={groupBy.id}
              readOnly={readOnly}
              onChange={setBoardAggregate}
            />
          ) : (
            <span className="text-xs text-fg-muted tabular-nums" title={t("board.cardCount", { count: group.rows.length })}>
              {group.rows.length}
            </span>
          )}
          <span className="flex-1" />
          {!readOnly && (
            <GroupMenu
              option={editsOptions && group.value.kind === "option" ? group.value.option : null}
              locked={fixedOptions}
              onRename={() => setRenaming(key)}
              onColor={(color) => updateOption(key, { color })}
              onHide={() => setGroupHidden(key, true)}
              onDelete={() => deleteGroup(group)}
              groupBy={groupBy}
              movable={movableCards(group).length}
              cards={group.rows.length}
              moveTargets={ordered.filter((g) => groupKey(g) !== key && groupTarget(groupBy, g) !== undefined)}
              onMoveAll={(to) => moveAll(group, to)}
              onTrashAll={() => trashAll(group)}
            />
          )}
          {canAdd(group) && (
            <button
              type="button"
              aria-label={t("board.addCard")}
              title={t("board.addCard")}
              onClick={() => addCard(group)}
              className="inline-flex h-6 w-6 items-center justify-center rounded text-fg-muted opacity-0 group-hover/col:opacity-100 hover:bg-fg/10 hover:text-fg focus-visible:opacity-100 pointer-coarse:opacity-100"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          )}
        </header>
        {/* A calculation gets a line of its own under the column's name, where it has room. */}
        {measure.kind === "aggregate" && (
          <div className="flex px-1 pb-0.5">
            <ColumnFigure
              rows={group.rows}
              measure={measure}
              properties={properties}
              groupBy={groupBy.id}
              readOnly={readOnly}
              onChange={setBoardAggregate}
            />
          </div>
        )}
      </>
    );
  };

  /** The cards of a column (in one sub-group, when the board has them), where cards are dropped. */
  const cardList = (group: Group<Row>, lane?: Lane) => {
    const key = groupKey(group);
    const cell = cellKey(key, lane?.key);
    const cards = cardsOf(group, lane);
    // With a sort active a card can only change column: no target inside its own column,
    // and no insertion line, since the sort decides where it lands.
    const dropping = dragId !== null && drop?.cell === cell && (manualOrder || !cards.some((r) => r.id === dragId));
    const { shown, hidden } = firstRows(cards, loadLimit + (more[cell] ?? 0), added);
    const addable = canAdd(group) && (!lane || canAddToLane(lane));
    let visibleCount = 0;
    return (
      <div
        className={cn("flex min-h-10 flex-col gap-2 pt-1", lane && "rounded-lg transition-shadow", lane && dropping && "ring-2 ring-accent/50")}
        onDragOver={(e) => onDragOver(e, group, lane)}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(null);
        }}
        onDrop={(e) => onDrop(e, group, lane)}
      >
        {shown.map((row) => {
          // Where the row stands among the cell's cards other than the dragged one.
          const visibleIndex = row.id === dragId ? -1 : visibleCount++;
          return (
            <div key={row.id}>
              {dropping && manualOrder && drop.index === visibleIndex && <DropLine />}
              <Card
                workspaceId={workspaceId}
                row={row}
                showIcon={showIcons}
                wrap={wrapProperties}
                group={cell}
                props={cardProps}
                color={colors?.get(row.id)}
                readOnly={readOnly}
                dragging={dragId === row.id}
                editTitle={editTitleOf === row.id}
                typed={editTitleOf === row.id ? typed : undefined}
                onTitle={onCardTitle}
                onDelete={onCardDelete}
                onValue={onCardValue}
                onCreateOption={api.createOption}
                onDragStart={onCardDragStart}
                onDragEnd={onCardDragEnd}
              />
            </div>
          );
        })}
        {dropping && manualOrder && drop.index >= visibleCount && <DropLine />}
        {hidden > 0 && <LoadMore hidden={hidden} onClick={() => setMore((m) => ({ ...m, [cell]: (m[cell] ?? 0) + loadLimit }))} />}
        {addable && (
          <button
            type="button"
            onClick={() => addCard(group, lane)}
            className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-sm text-fg-muted hover:bg-fg/5 hover:text-fg"
          >
            <Plus className="h-3.5 w-3.5" />
            {t("board.new")}
          </button>
        )}
      </div>
    );
  };

  const columnClass = (group: Group<Row>) =>
    cn(`tint-${tint(group)}`, "relative flex w-[17rem] shrink-0 flex-col bg-[var(--opt-tint)] p-2", dragCol === groupKey(group) && "opacity-50");
  const colDragProps = {
    onDragOver: onColDragOver,
    onDragLeave: (e: DragEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setColDrop(null);
    },
    onDrop: onColDrop,
  };
  const extras = (!readOnly || hiddenGroups.length > 0) && (
    <div className="flex shrink-0 flex-col items-start gap-1">
      {!readOnly && !fixedOptions && editsOptions && <NewGroup onCreate={(name) => api.createOption(groupBy.id, name)} />}
      {hiddenGroups.length > 0 && (
        <HiddenGroups prop={groupBy} groups={hiddenGroups} readOnly={readOnly} onShow={(key) => setGroupHidden(key, false)} className="w-44" />
      )}
    </div>
  );

  return (
    <QuickAddContext value={quick}>
      <div ref={scroller} className={cn("page-gutter row-panel-room overflow-x-auto pb-6", HIDE_SCROLLBAR)}>
        {lanes && subGroupBy ? (
          // Sub-groups: the column titles once, then each sub-group with a cell per column.
          <div className="flex w-max flex-col gap-1">
            <div className="flex items-start gap-3" {...colDragProps}>
              {groups.map((group, i) => (
                <section
                  key={groupKey(group) || "__none"}
                  data-col={groupKey(group)}
                  aria-label={groupName(group)}
                  className={cn(columnClass(group), "group/col rounded-xl pb-1 transition-opacity")}
                >
                  {lineAt === i && <ColumnDropLine side="start" />}
                  {lineAt === groups.length && i === groups.length - 1 && <ColumnDropLine side="end" />}
                  {columnHeader(group)}
                </section>
              ))}
              {extras}
            </div>
            {lanes.map((lane) => {
              const open = !collapsedLanes.has(lane.key);
              const name = laneName(lane);
              return (
                <div key={lane.key || "__none"} role="group" aria-label={name}>
                  <GroupHeader
                    prop={subGroupBy}
                    group={lane}
                    name={name}
                    open={open}
                    readOnly={readOnly}
                    canAdd={false}
                    onToggle={() => toggleLane(lane.key)}
                    onAdd={() => undefined}
                  />
                  {open && (
                    <div className="flex items-stretch gap-3 pt-1">
                      {groups.map((group) => (
                        <div key={groupKey(group) || "__none"} className={cn(columnClass(group), "group/col rounded-xl")}>
                          {cardList(group, lane)}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex w-max items-start gap-3" {...colDragProps}>
            {groups.map((group, i) => {
              const key = groupKey(group);
              const dropping = dragId !== null && drop?.cell === key && (manualOrder || !group.rows.some((r) => r.id === dragId));
              return (
                <section
                  key={key || "__none"}
                  data-col={key}
                  aria-label={groupName(group)}
                  className={cn(columnClass(group), "group/col rounded-xl transition-[box-shadow,opacity]", dropping && "ring-2 ring-accent/50")}
                >
                  {lineAt === i && <ColumnDropLine side="start" />}
                  {lineAt === groups.length && i === groups.length - 1 && <ColumnDropLine side="end" />}
                  {columnHeader(group)}
                  {cardList(group)}
                </section>
              );
            })}
            {extras}
          </div>
        )}
      </div>
      <StickyScrollbar target={scroller} />
    </QuickAddContext>
  );
}

/** The drop target of a column, or of a column within a sub-group. */
function cellKey(col: string, lane?: string) {
  return lane === undefined ? col : `${lane}\u0000${col}`;
}

function splitCellKey(cell: string): { col: string; lane: string | null } {
  const at = cell.indexOf("\u0000");
  return at < 0 ? { col: cell, lane: null } : { col: cell.slice(at + 1), lane: cell.slice(0, at) };
}

/**
 * What a card moved into a group takes: the group's target, or for a date the row's date moved
 * there as a whole (a range keeps its length, a time its time on the viewer's clock), worked out
 * here in the viewer's zone; the server takes the moved value as it is.
 */
function movedTarget(prop: Property, row: Row, target: string | null): string | null {
  if (prop.type !== "date" || !target) return target;
  const moved = moveGroupValue(prop, row.properties[prop.id], null, target);
  return typeof moved === "string" ? moved : target;
}

/**
 * A column's figure: how many cards it has (in its header), or the board's calculation over one
 * property for its cards (on the line under it). Editors pick there what every column of the view shows.
 */
function ColumnFigure({
  rows,
  measure,
  properties,
  groupBy,
  readOnly,
  onChange,
}: {
  rows: Row[];
  measure: ChartMeasure;
  properties: Property[];
  /** The property the board groups by: the same in a whole column, so nothing to calculate. */
  groupBy: string;
  readOnly?: boolean;
  onChange: (aggregate: ChartAggregate | undefined) => void;
}) {
  const t = useTranslations("database");
  const tc = useTranslations("database.calculate");
  const menu = useFloating<HTMLButtonElement>();
  const formatResult = useFormatResult();
  const measurable = properties.filter((p) => p.id !== groupBy && boardAggregateFunctionsOf(p).length > 0);
  const result = measureRows(rows, measure);
  const value = measure.kind === "aggregate" && result ? formatResult(measure.fn, result, measure.prop.options) : "–";
  const figure =
    measure.kind === "count" ? (
      <span className="text-fg-muted">{rows.length}</span>
    ) : (
      <>
        <span className="truncate text-fg-faint">{tc(`label.${measure.fn}`)}</span>
        <span className="shrink-0 text-fg-muted">{value}</span>
      </>
    );
  const title =
    measure.kind === "count"
      ? t("board.cardCount", { count: rows.length })
      : `${t("chart.measureOf", { calculation: tc(`menu.${measure.fn}`), property: properties.find((p) => p.id === measure.prop.id)?.name ?? "" })}: ${value}`;
  const className = "flex min-w-0 items-center gap-1 text-xs tabular-nums";

  if (readOnly) {
    return (
      <span className={className} title={title}>
        {figure}
      </span>
    );
  }
  const pick = (aggregate: ChartAggregate | undefined) => {
    menu.close();
    onChange(aggregate);
  };
  const pickProperty = (prop: Property) => {
    const fns = boardAggregateFunctionsOf(prop);
    // Numbers are summed, dates show the earliest (what's due next) and checkboxes count the
    // checked ones by default; other types count their values.
    const fn = fns.find((f) => f === "sum" || f === "earliest_date") ?? fns[0];
    pick({ fn, propertyId: prop.id });
  };
  return (
    <>
      <button
        ref={menu.ref}
        type="button"
        draggable={false}
        title={`${title} · ${t("board.changeColumnFigure")}`}
        aria-label={`${title}. ${t("board.changeColumnFigure")}`}
        onClick={menu.toggle}
        className={cn(className, "-mx-1 h-6 rounded px-1 hover:bg-fg/10")}
      >
        {figure}
      </button>
      <Floating open={menu.open} anchor={menu.el} onClose={menu.close} align="start" className="max-h-96 overflow-y-auto">
        <div className="w-56">
          <div className="px-2 pt-1 pb-1 text-xs text-fg-muted">{t("board.columnsShow")}</div>
          <MenuItem
            active={measure.kind === "count"}
            icon={measure.kind === "count" ? <Check className="h-3.5 w-3.5" /> : <span />}
            onClick={() => pick(undefined)}
          >
            {t("board.cardCountOption")}
          </MenuItem>
          {measurable.length > 0 && <MenuSeparator />}
          {measurable.map((p) => (
            <MenuItem
              key={p.id}
              active={measure.kind === "aggregate" && measure.prop.id === p.id}
              icon={<PropertyTypeIcon type={p.type} icon={p.options.icon} number={p.options.number} />}
              onClick={() => (measure.kind === "aggregate" && measure.prop.id === p.id ? menu.close() : pickProperty(p))}
            >
              {p.name}
            </MenuItem>
          ))}
          {measure.kind === "aggregate" && (
            <>
              <MenuSeparator />
              <div className="px-2 pt-1 pb-1 text-xs text-fg-muted">{t("chart.calculation")}</div>
              {boardAggregateFunctionsOf(properties.find((p) => p.id === measure.prop.id)!).map((fn, i, fns) => (
                <Fragment key={fn}>
                  {i > 0 && aggregateGroup(fn) !== aggregateGroup(fns[i - 1]) && <MenuSeparator />}
                  <MenuItem
                    active={fn === measure.fn}
                    icon={fn === measure.fn ? <Check className="h-3.5 w-3.5" /> : <span />}
                    onClick={() => (fn === measure.fn ? menu.close() : pick({ fn, propertyId: measure.prop.id }))}
                  >
                    {tc(`menu.${fn}`)}
                  </MenuItem>
                </Fragment>
              ))}
            </>
          )}
        </div>
      </Floating>
    </>
  );
}

/**
 * The "…" menu on a column header: rename, hide, delete and color for options; hide for "no value";
 * and for its `cards`, moving them all to another column (the `movable` ones) or to the trash.
 */
function GroupMenu({
  option,
  locked,
  onRename,
  onColor,
  onHide,
  onDelete,
  groupBy,
  movable,
  cards,
  moveTargets,
  onMoveAll,
  onTrashAll,
}: {
  option: SelectOption | null;
  locked?: boolean;
  onRename: () => void;
  onColor: (color: string) => void;
  onHide: () => void;
  onDelete: () => void;
  groupBy: Property;
  movable: number;
  cards: number;
  moveTargets: Group<Row>[];
  onMoveAll: (to: Group<Row>) => void;
  onTrashAll: () => void;
}) {
  const t = useTranslations("database.board");
  const tBulk = useTranslations("database.bulk");
  const tColor = useTranslations("database.colors");
  const menu = useFloating<HTMLButtonElement>();
  // The cards' destinations, a page of the menu; it opens on its first page again.
  const [moving, setMoving] = useState(false);
  const run = (action: () => void) => () => {
    menu.close();
    action();
  };
  const canMove = movable > 0 && moveTargets.length > 0;
  return (
    <>
      <button
        ref={menu.ref}
        type="button"
        draggable={false}
        aria-label={t("groupActions")}
        title={t("groupActions")}
        onClick={() => {
          setMoving(false);
          menu.toggle();
        }}
        className={cn(
          "inline-flex h-6 w-6 items-center justify-center rounded text-fg-muted hover:bg-fg/10 hover:text-fg focus-visible:opacity-100 pointer-coarse:opacity-100",
          menu.open ? "opacity-100" : "opacity-0 group-hover/col:opacity-100",
        )}
      >
        <Ellipsis className="h-3.5 w-3.5" />
      </button>
      <Floating open={menu.open} anchor={menu.el} onClose={menu.close} align="end">
        {moving ? (
          <div className="w-52">
            <div className="flex items-center gap-1 border-b border-border px-1 py-1">
              <button
                type="button"
                aria-label={tBulk("back")}
                onClick={() => setMoving(false)}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-fg-muted hover:bg-bg-hover hover:text-fg"
              >
                <ArrowLeft className="h-3.5 w-3.5 rtl:-scale-x-100" />
              </button>
              <span className="truncate text-xs text-fg-muted">{t("moveAllTo", { count: cards })}</span>
            </div>
            <div className="max-h-72 overflow-y-auto p-1">
              {canMove &&
                moveTargets.map((to) => (
                  <MenuItem key={to.key} onClick={run(() => onMoveAll(to))}>
                    <GroupLabel prop={groupBy} group={to} />
                  </MenuItem>
                ))}
              {canMove && <MenuSeparator />}
              <MenuItem danger icon={<Trash2 className="h-3.5 w-3.5" />} onClick={run(onTrashAll)}>
                {t("trashTarget")}
              </MenuItem>
            </div>
          </div>
        ) : (
          <div className="w-52">
            {option && !locked && (
              <MenuItem icon={<Pencil className="h-3.5 w-3.5" />} onClick={run(onRename)}>
                {t("renameGroup")}
              </MenuItem>
            )}
            <MenuItem icon={<EyeOff className="h-3.5 w-3.5" />} onClick={run(onHide)}>
              {t("hideGroup")}
            </MenuItem>
            {option && !locked && (
              <MenuItem danger icon={<Trash2 className="h-3.5 w-3.5" />} onClick={run(onDelete)}>
                {t("deleteGroup")}
              </MenuItem>
            )}
            {cards > 0 && (
              <>
                <MenuSeparator />
                <MenuItem
                  icon={<ArrowRightLeft className="h-3.5 w-3.5" />}
                  trailing={<ChevronRight className="h-3.5 w-3.5 rtl:-scale-x-100" />}
                  onClick={() => setMoving(true)}
                >
                  {t("moveAll")}
                </MenuItem>
              </>
            )}
            {option && !locked && (
              <>
                <MenuSeparator />
                <div className="px-2 pt-1 pb-1 text-xs text-fg-muted">{t("colors")}</div>
                {SELECT_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    onClick={run(() => color !== option.color && onColor(color))}
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start text-sm hover:bg-bg-hover"
                  >
                    <span className={cn(`opt-${color}`, "h-4 w-4 rounded border border-fg/10")} />
                    <span className="flex-1">{tColor(color)}</span>
                    {color === option.color && <Check className="h-3.5 w-3.5 text-fg-muted" />}
                  </button>
                ))}
              </>
            )}
          </div>
        )}
      </Floating>
    </>
  );
}

function GroupNameInput({ initial, onDone }: { initial: string; onDone: (name: string) => void }) {
  const t = useTranslations("database.board");
  const [value, setValue] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    onDone(save ? value.trim() : initial);
  };
  useEffect(() => input.current?.select(), []);
  return (
    <input
      ref={input}
      value={value}
      aria-label={t("groupNameLabel")}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") finish(false);
      }}
      className="h-7 min-w-0 flex-1 rounded-md border border-border bg-bg px-2 text-sm outline-none focus:border-accent"
    />
  );
}

function ColumnDropLine({ side }: { side: "start" | "end" }) {
  return (
    <div
      aria-hidden
      className={cn("absolute inset-y-0 w-0.5 rounded bg-accent", side === "start" ? "-inset-s-[7px]" : "-inset-e-[7px]")}
    />
  );
}

/** Adds an option to the grouping property, which shows up as a new column at the end. */
function NewGroup({ onCreate }: { onCreate: (name: string) => Promise<unknown> }) {
  const t = useTranslations("database.board");
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // Enter or Escape ends the edit; the blur that follows must not end it a second time.
  const done = useRef(false);
  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  const start = () => {
    done.current = false;
    setEditing(true);
  };
  const finish = async (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const value = name.trim();
    if (save && value) {
      setSaving(true);
      await onCreate(value);
      setSaving(false);
    }
    setName("");
    setEditing(false);
  };

  if (!editing) {
    return (
      <button
        type="button"
        onClick={start}
        className="flex h-9 w-44 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm text-fg-muted hover:bg-bg-hover hover:text-fg"
      >
        <Plus className="h-3.5 w-3.5" />
        {t("newGroup")}
      </button>
    );
  }
  return (
    <div className="w-[17rem] shrink-0 rounded-xl bg-bg-subtle p-2">
      <input
        ref={input}
        value={name}
        disabled={saving}
        placeholder={t("namePlaceholder")}
        aria-label={t("groupNameLabel")}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => void finish(true)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void finish(true);
          if (e.key === "Escape") void finish(false);
        }}
        className="h-8 w-full rounded-md border border-border bg-bg px-2 text-sm outline-none focus:border-accent"
      />
    </div>
  );
}

function DropLine() {
  return <div className="mb-2 h-0.5 rounded bg-accent" />;
}

/** Values that show as chips of their own (an option's color, a linked row), so a card doesn't box them again. */
const CHIPPED = new Set<Property["type"]>(["select", "multi_select", "status", "relation", "button"]);

const Card = memo(function Card({
  workspaceId,
  row,
  showIcon,
  wrap,
  group,
  props,
  color,
  readOnly,
  dragging,
  editTitle,
  typed,
  onTitle,
  onDelete,
  onValue,
  onCreateOption,
  onDragStart,
  onDragEnd,
}: {
  workspaceId: string;
  row: Row;
  /** The view shows rows' page icons (see ViewConfig showIcons). */
  showIcon: boolean;
  /** Long values take more lines instead of being cut off (see ViewConfig wrapProperties). */
  wrap: boolean;
  /** The column the card is in (and its sub-group, see cellKey): a card with several values shows in several. */
  group: string;
  props: Property[];
  /** What color rules color on the card: the card, its name or values. */
  color?: RowColors;
  readOnly?: boolean;
  dragging: boolean;
  editTitle: boolean;
  /** Typed before the title editor opened. */
  typed?: string;
  onTitle: (row: Row, title: string) => void;
  onDelete: (rowId: string) => void;
  /** Changes a value shown on the card in place (see CardValue). */
  onValue: SetCardValue;
  onCreateOption: CreateOption;
  onDragStart: (e: DragEvent<HTMLDivElement>, rowId: string, group: string) => void;
  onDragEnd: () => void;
}) {
  const t = useTranslations("database");
  const tc = useTranslations("common");
  const opener = useRowOpener(workspaceId);
  const isOpen = useIsOpenRow(opener, row.id);
  const menu = useFloating<HTMLButtonElement>();
  const shown = shownValues(props, row, { buttons: true });

  return (
    <div
      data-card={row.id}
      {...openRowProps(opener, row.id, !editTitle)}
      draggable={!readOnly && !editTitle}
      onDragStart={(e) => onDragStart(e, row.id, group)}
      onDragEnd={onDragEnd}
      onClick={(e) => !editTitle && opener.open(row.id, e)}
      className={cn(
        "board-card group relative cursor-pointer rounded-lg px-3 py-2.5",
        colorMarkClass(color?.row),
        dragging && "opacity-40",
        isOpen && "outline-2 outline-accent/60",
      )}
    >
      {editTitle ? (
        <CardTitleInput initial={typed || row.title} onDone={(title) => onTitle(row, title)} />
      ) : (
        <div className="flex gap-1.5 pe-6 text-sm leading-5 font-medium">
          {showIcon && row.icon && <IconGlyph icon={row.icon} className="shrink-0" />}
          <span className={cn("min-w-0 break-words", !row.title && "text-fg-faint", cellMarkClass(color, "title"))}>
            {pageLabel(row.title, tc("untitled"))}
          </span>
        </div>
      )}
      {shown.length > 0 && (
        // Side by side, each value in a chip of its own (options bring their own colored chip);
        // wrapped values keep a line each.
        <div className={cn("mt-2 flex gap-1.5 text-xs", wrap ? "flex-col items-start" : "flex-wrap items-center")}>
          {shown.map((p) => (
            <div
              key={p.id}
              className={cn(
                "flex max-w-full min-w-0 text-fg-muted",
                wrap ? "items-start" : "items-center",
                !wrap && !CHIPPED.has(p.type) && "h-6 rounded-md border border-border bg-bg px-1.5",
                cellMarkClass(color, p.id),
              )}
              title={p.name}
            >
              <CardValue prop={p} row={row} wrap={wrap} readOnly={readOnly} onChange={onValue} onCreateOption={onCreateOption} />
            </div>
          ))}
        </div>
      )}
      {row.agents && <RowAgents agents={row.agents} className="mt-2" />}
      {!readOnly && !editTitle && (
        <div className="absolute top-1.5 inset-e-1.5" onClick={(e) => e.stopPropagation()}>
          <button
            ref={menu.ref}
            type="button"
            aria-label={t("board.cardActions")}
            onClick={menu.toggle}
            className={cn(
              "board-card flex h-6 w-6 items-center justify-center rounded-md text-fg-muted hover:text-fg",
              menu.open ? "visible" : "invisible group-hover:visible pointer-coarse:visible",
            )}
          >
            <Ellipsis className="h-3.5 w-3.5" />
          </button>
          <Floating open={menu.open} anchor={menu.el} onClose={menu.close} align="end">
            <OpenRowItems opener={opener} rowId={row.id} onDone={menu.close} />
            <MenuSeparator />
            <MenuItem
              danger
              icon={<Trash2 className="h-3.5 w-3.5" />}
              onClick={() => {
                menu.close();
                onDelete(row.id);
              }}
            >
              {tc("delete")}
            </MenuItem>
          </Floating>
        </div>
      )}
    </div>
  );
});
