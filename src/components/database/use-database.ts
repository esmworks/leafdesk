"use client";

import type { RowButtonOptions } from "@/lib/row-buttons";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addPropertyAction,
  setSubItemsAction,
  setDependenciesAction,
  addViewAction,
  shareViewAction,
  duplicateViewAction,
  archiveRowsAction,
  changePropertyTypeAction,
  createRowAction,
  deletePropertyAction,
  duplicatePropertyAction,
  makeRelationTwoWayAction,
  deleteViewAction,
  duplicateRowsAction,
  setRowsIconAction,
  ensureOptionAction,
  moveRowAction,
  moveRowBesideAction,
  moveViewAction,
  pasteRowsAction,
  updatePropertyAction,
  renameRowAction,
  updateRowPropertiesAction,
  updateRowsPropertiesAction,
  updateViewAction,
  restoreRowsAction,
  type ActionResult,
} from "@/app/actions/databases";
import { addAiCheckPropertyAction, addAutofillPropertyAction, refreshAutofillAction, setAutofillAction } from "@/app/actions/ai";
import { archivePageAction, restorePageAction, setPageIconAction } from "@/app/actions/pages";
import { showToast } from "@/components/toast";
import { repeatNote } from "./row-repeat";
import { useChannel, useChannels } from "@/components/collab/use-channel";
import { useIsOffline, useOffline } from "@/components/offline/offline-context";
import { databaseSnapshotKey, deleteSnapshot, loadSnapshot, saveSnapshot } from "@/components/offline/offline-store";
import type { NumberDisplay, NumberFormat, PropertyType, SelectOption, ViewConfig, ViewType } from "@/db/schema/app";
import { MAX_AUTOFILL_ROWS, type AiAutofillConfig } from "@/lib/ai";
import { checkDateOptions, type DateOptionsInput } from "@/lib/date-options";
import { checkRelationOptions, type RelationOptionsInput } from "@/lib/relation-options";
import { withoutDeleted } from "@/lib/deleted-schema";
import { keepUnchanged } from "@/lib/keep-unchanged";
import type { DependencyInput } from "@/lib/dependencies";
import { compileFormulas, evaluateRow, mergeResults, relatedSchemasFrom, type CompiledFormula } from "@/lib/derived";
import { moveGroupValue } from "@/lib/grouping";
import { positionBetween } from "@/lib/properties";
import type { PageVisibility } from "@/lib/page-visibility";
import type { PastePlan } from "@/lib/table-clipboard";
import { withoutParentOptions } from "@/lib/dependent-options";
import type { RollupConfig } from "@/db/schema/app";
import type { DatabaseSnapshot, DerivedInput, Property, RelationInput, RollupInput, Row, View } from "./types";
import { TITLE } from "./types";
import { read } from "@/components/read";

type Pending = { rowId: string; key: string; value: unknown; version: number };
/** A value that shows in a cell before the server confirms it. */
export type ShownValue = Omit<Pending, "version">;

/** A failed database action; its message is already translated on the server. */
class ActionError extends Error {}

async function unwrap<T>(p: Promise<ActionResult<T>>): Promise<T> {
  const res = await p;
  if (!res.ok) throw new ActionError(res.error);
  return res.data;
}

/**
 * Client state for one database: server snapshot + optimistic overlays, kept fresh through the
 * `db:<id>` signal channel. Cell edits are layered as pending overlays until the server confirms,
 * so a refetch that races an in-flight write never flashes the old value.
 */
export function useDatabase(
  databaseId: string,
  /** `covers`: load gallery covers for a gallery the database itself doesn't have (a linked view). */
  { covers = false }: { covers?: boolean } = {},
) {
  const tc = useTranslations("common");
  const tb = useTranslations("database.bulk");
  const ta = useTranslations("ai.autofill");
  const tr = useTranslations("database.repeat");
  const locale = useLocale();
  const genericError = tc("genericError");
  // Other failures (thrown page actions, network errors) carry untranslated text, so they get
  // the generic message instead.
  const message = useCallback(
    (error: unknown) => (error instanceof ActionError ? error.message : genericError),
    [genericError],
  );
  const [snapshot, setSnapshot] = useState<DatabaseSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // When the rows on screen are the copy kept in this browser (the server couldn't be reached):
  // when that copy was saved. Such a copy is read-only.
  const [offlineCopyFrom, setOfflineCopyFrom] = useState<number | null>(null);
  const offlineUser = useOffline()?.userId;
  const snapshotKey = databaseSnapshotKey(databaseId, covers);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Record<string, Pending>>({});
  const [removed, setRemoved] = useState<Set<string>>(() => new Set());
  const seq = useRef(0);
  const version = useRef(0);

  const refetch = useCallback(async () => {
    const mine = ++seq.current;
    let unreachable = false;
    const res = await read("loadDatabase", databaseId, { covers }).catch((e: unknown) => {
      unreachable = true;
      return { ok: false as const, error: message(e) };
    });
    if (mine !== seq.current) return;
    if (!res.ok) {
      // Offline: show the rows from the last visit, if this browser kept them.
      const kept = unreachable && offlineUser ? await loadSnapshot<DatabaseSnapshot>(offlineUser, snapshotKey) : null;
      if (mine !== seq.current) return;
      if (kept) {
        setLoadError(null);
        setOfflineCopyFrom(kept.savedAt);
        setSnapshot(kept.data);
        return;
      }
      // The server answered no (e.g. access was taken away): its copy here goes too.
      if (!unreachable && offlineUser) void deleteSnapshot(offlineUser, snapshotKey);
      setLoadError(res.error);
      return;
    }
    setLoadError(null);
    setOfflineCopyFrom(null);
    // Rows and schema that didn't change keep their objects, so memoized cards and cells only
    // redraw where the write landed.
    setSnapshot((s) => (s ? keepUnchanged(s, res.data) : res.data));
    if (offlineUser) void saveSnapshot(offlineUser, snapshotKey, res.data);
  }, [databaseId, covers, message, offlineUser, snapshotKey]);

  useEffect(() => {
    void refetch();
  }, [refetch]);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useChannel(`db:${databaseId}`, (event) => {
    if (event !== "rows" && event !== "schema") return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void refetch(), 60);
  });
  // Titles and rows of related databases show up in relation cells.
  const relatedChannels = useMemo(
    () =>
      Object.values(snapshot?.relations ?? {}).flatMap((r) =>
        r.database && r.database.id !== databaseId ? [`db:${r.database.id}`] : [],
      ),
    [snapshot?.relations, databaseId],
  );
  useChannels(relatedChannels, (event) => {
    if (event !== "rows" && event !== "schema") return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void refetch(), 60);
  });
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const report = useCallback((e: unknown) => setError(message(e)), [message]);

  // A write marking a repeating row done says where its next copy goes (components/database/row-repeat).
  const snapshotNow = useRef(snapshot);
  useEffect(() => {
    snapshotNow.current = snapshot;
  }, [snapshot]);
  const noteRepeat = useCallback(
    (rowId: string, changes: Record<string, unknown>) => {
      const s = snapshotNow.current;
      const row = s?.rows.find((r) => r.id === rowId);
      const note = s && row ? repeatNote(locale, s.repeats?.[rowId], s.properties, row.properties, changes) : null;
      return () => void note?.then((words) => words && showToast({ message: words(tr) }));
    },
    [tr, locale],
  );

  // Formulas of a row the user just edited are worked out here right away, with the same code the
  // server uses, so the row doesn't show stale results until the refetch. Formulas reading related
  // rows stay as the server worked them out (their rows aren't loaded here).
  const formulas = useMemo(
    () => (snapshot ? compileFormulas(snapshot.properties, relatedSchemasFrom(snapshot.relations)) : new Map<string, CompiledFormula>()),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recompiled only when the properties change, not the rows
    [snapshot?.properties, snapshot?.relations],
  );
  const rows: Row[] = useMemo(() => {
    if (!snapshot) return [];
    const overlays = Object.values(pending);
    const context = { now: new Date(), people: snapshot.people, relations: snapshot.relations };
    return snapshot.rows
      .filter((r) => !removed.has(r.id))
      .map((row) => {
        const mine = overlays.filter((p) => p.rowId === row.id);
        if (!mine.length) return row;
        const next = { ...row, properties: { ...row.properties } };
        for (const p of mine) {
          if (p.key === TITLE) next.title = String(p.value ?? "");
          else if (p.value === null || p.value === undefined) delete next.properties[p.key];
          else next.properties[p.key] = p.value;
        }
        if (!formulas.size) return next;
        return mergeResults(next, evaluateRow(snapshot.properties, formulas, next, context), formulas);
      });
  }, [snapshot, pending, removed, formulas]);

  // The values on screen, which a list edit (tags, people, linked rows, files) started from: the
  // server merges what it added and took away into the list as it is then (lib/list-merge).
  const pendingNow = useRef(pending);
  useEffect(() => {
    pendingNow.current = pending;
  }, [pending]);
  const listBase = useCallback((rowId: string, values: Record<string, unknown>) => {
    const row = snapshotNow.current?.rows.find((r) => r.id === rowId);
    if (!row) return undefined;
    const base: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(values)) {
      const shown = pendingNow.current[`${rowId}\u0000${key}`];
      const before = shown ? shown.value : row.properties[key];
      if (Array.isArray(value) || Array.isArray(before)) base[key] = before ?? null;
    }
    return Object.keys(base).length ? base : undefined;
  }, []);

  const withPending = useCallback(
    async (rowId: string, key: string, value: unknown, write: () => Promise<unknown>) => {
      const token = `${rowId}\u0000${key}`;
      const v = ++version.current;
      setPending((p) => ({ ...p, [token]: { rowId, key, value, version: v } }));
      try {
        await write();
        await refetch();
      } catch (e) {
        report(e);
      } finally {
        setPending((p) => {
          if (p[token]?.version !== v) return p;
          const next = { ...p };
          delete next[token];
          return next;
        });
      }
    },
    [refetch, report],
  );

  const setCell = useCallback(
    (rowId: string, key: string, value: unknown) => {
      const note = key === TITLE ? () => {} : noteRepeat(rowId, { [key]: value });
      const base = key === TITLE ? undefined : listBase(rowId, { [key]: value });
      return withPending(rowId, key, value, async () => {
        if (key === TITLE) await unwrap(renameRowAction(rowId, String(value ?? "")));
        else await unwrap(updateRowPropertiesAction(rowId, { [key]: value }, base));
        note();
      });
    },
    [withPending, noteRepeat, listBase],
  );

  /**
   * Sets several properties of one row (a timeline bar's start and end), the title too under TITLE
   * (a new row named with quick add), and refetches once: the row shows the new values right away
   * and keeps them until the server confirms.
   */
  const setRowValues = useCallback(
    async (rowId: string, values: Record<string, unknown>) => {
      const keys = Object.keys(values);
      if (!keys.length) return;
      const base = listBase(rowId, values);
      const v = ++version.current;
      const tokens = keys.map((key) => `${rowId}\u0000${key}`);
      setPending((p) => {
        const next = { ...p };
        for (const key of keys) next[`${rowId}\u0000${key}`] = { rowId, key, value: values[key], version: v };
        return next;
      });
      const { [TITLE]: title, ...properties } = values;
      const note = noteRepeat(rowId, properties);
      try {
        await Promise.all([
          TITLE in values ? unwrap(renameRowAction(rowId, String(title ?? ""))) : null,
          Object.keys(properties).length ? unwrap(updateRowPropertiesAction(rowId, properties, base)) : null,
        ]);
        note();
        await refetch();
      } catch (e) {
        report(e);
      } finally {
        setPending((p) => {
          const next = { ...p };
          for (const token of tokens) if (next[token]?.version === v) delete next[token];
          return next;
        });
      }
    },
    [refetch, report, noteRepeat, listBase],
  );

  // The rows as they show now, for what a bulk write puts back on Undo (see setCellValues).
  const shownRows = useRef(rows);
  useEffect(() => {
    shownRows.current = rows;
  }, [rows]);

  /**
   * Writes one property (not the title) of several rows, each its own value, in one call per
   * distinct value: every row shows its new value right away, and rows the server skipped (see
   * databases.rowsWithAccess) are reported, then refetched back. Returns the rows written; throws
   * what the server refused.
   */
  const writeCells = useCallback(
    async (key: string, values: ReadonlyMap<string, unknown>) => {
      const v = ++version.current;
      const tokens = [...values.keys()].map((rowId) => `${rowId}\u0000${key}`);
      setPending((p) => {
        const next = { ...p };
        for (const [rowId, value] of values) next[`${rowId}\u0000${key}`] = { rowId, key, value, version: v };
        return next;
      });
      const byValue = new Map<string, { value: unknown; rowIds: string[] }>();
      for (const [rowId, value] of values) {
        const same = JSON.stringify(value ?? null);
        const group = byValue.get(same) ?? { value: value ?? null, rowIds: [] };
        group.rowIds.push(rowId);
        byValue.set(same, group);
      }
      try {
        const done: string[] = [];
        let skipped = 0;
        for (const { value, rowIds } of byValue.values()) {
          const result = await unwrap(updateRowsPropertiesAction(databaseId, rowIds, { [key]: value }));
          done.push(...result.done);
          skipped += result.skipped.length;
        }
        if (skipped) setError(tb("skipped", { count: skipped }));
        await refetch();
        return done;
      } finally {
        setPending((p) => {
          const next = { ...p };
          for (const token of tokens) if (next[token]?.version === v) delete next[token];
          return next;
        });
      }
    },
    [databaseId, refetch, tb],
  );

  /**
   * Sets one property on several rows, each to its own value (bulk edit, a board column's cards
   * moved together), then offers to undo it: Undo puts back the values the rows showed before.
   * `message` words the toast for the count of rows changed.
   */
  const setCellValues = useCallback(
    async (key: string, values: ReadonlyMap<string, unknown>, { message }: { message?: (count: number) => string } = {}) => {
      const before = new Map(shownRows.current.filter((r) => values.has(r.id)).map((r) => [r.id, r.properties[key] ?? null]));
      try {
        const done = (await writeCells(key, values)).filter((rowId) => before.has(rowId));
        if (!done.length) return;
        showToast({
          message: message?.(done.length) ?? tc("toast.rowsChanged", { count: done.length }),
          undo: async () => {
            try {
              await writeCells(key, new Map(done.map((rowId) => [rowId, before.get(rowId)])));
            } catch {
              showToast({ message: tc("toast.undoFailed") });
            }
          },
        });
      } catch (e) {
        report(e);
      }
    },
    [writeCells, report, tc],
  );

  /** Sets one property on several rows to the same value (see setCellValues). */
  const setCells = useCallback(
    (rowIds: string[], key: string, value: unknown) => setCellValues(key, new Map(rowIds.map((rowId) => [rowId, value]))),
    [setCellValues],
  );

  /**
   * Writes cells pasted into the table (see lib/table-clipboard planPaste) in one call. `shown` are
   * the values that show right away, already stored as they are (text, numbers, dates); the rest
   * (option and people names) show once the server has resolved them. Cells left out, here or by
   * the server, and rows the viewer can't change are reported.
   */
  const pasteRows = useCallback(
    async (plan: PastePlan, shown: ShownValue[] = []) => {
      const v = ++version.current;
      const tokens = shown.map((p) => `${p.rowId}\u0000${p.key}`);
      setPending((p) => {
        const next = { ...p };
        for (const item of shown) next[`${item.rowId}\u0000${item.key}`] = { ...item, version: v };
        return next;
      });
      try {
        const result = await unwrap(pasteRowsAction(databaseId, { updates: plan.updates, newRows: plan.newRows }));
        const leftOut = plan.invalid + plan.skipped + result.invalid;
        if (result.skippedRows) setError(tb("skipped", { count: result.skippedRows }));
        else if (leftOut) setError(tb("pasteLeftOut", { count: leftOut }));
        await refetch();
        return result;
      } catch (e) {
        report(e);
        return null;
      } finally {
        setPending((p) => {
          const next = { ...p };
          for (const token of tokens) if (next[token]?.version === v) delete next[token];
          return next;
        });
      }
    },
    [databaseId, refetch, report, tb],
  );

  /** Applies a local schema change immediately, then persists it and refetches. */
  const mutateSchema = useCallback(
    async <T,>(local: (s: DatabaseSnapshot) => DatabaseSnapshot, write: () => Promise<ActionResult<T>>) => {
      setSnapshot((s) => (s ? local(s) : s));
      try {
        const data = await unwrap(write());
        return data;
      } catch (e) {
        report(e);
        return null;
      } finally {
        await refetch();
      }
    },
    [refetch, report],
  );

  const patchProperty = (id: string, patch: Partial<Property>) => (s: DatabaseSnapshot) => ({
    ...s,
    properties: s.properties.map((p) => (p.id === id ? { ...p, ...patch } : p)),
  });

  const api = useMemo(
    () => ({
      refetch,
      setCell,
      setRowValues,
      setCells,
      setCellValues,
      pasteRows,
      clearError: () => setError(null),
      /** Shows an already translated message in the error banner. */
      showError: (message: string) => setError(message),
      report,

      /**
       * Adds a row: blank, from a row template (templateId), or from the default template of the
       * view (viewId) or else the database when there is one (useDefault, what "New" does). Returns its id.
       */
      async createRow(
        input: { title?: string; properties?: Record<string, unknown>; templateId?: string | null; useDefault?: boolean; viewId?: string } = {},
      ) {
        if (!snapshot) return null;
        try {
          const created = await unwrap(createRowAction(snapshot.database.workspaceId, databaseId, input));
          await refetch();
          return created.id;
        } catch (e) {
          report(e);
          return null;
        }
      },

      /** Moves a row to the trash; `quiet` leaves out the toast that offers to undo it. */
      async deleteRow(rowId: string, { quiet = false }: { quiet?: boolean } = {}) {
        setRemoved((s) => new Set(s).add(rowId));
        try {
          await archivePageAction(rowId);
          await refetch();
          if (quiet) return;
          showToast({
            message: tc("toast.rowsTrashed", { count: 1 }),
            undo: async () => {
              try {
                await restorePageAction(rowId);
              } catch {
                showToast({ message: tc("toast.undoFailed") });
              }
              await refetch();
            },
          });
        } catch (e) {
          report(e);
        } finally {
          setRemoved((s) => {
            const next = new Set(s);
            next.delete(rowId);
            return next;
          });
        }
      },

      /** Moves rows to the trash; they disappear right away and come back if the server refuses. */
      async deleteRows(rowIds: string[]) {
        setRemoved((s) => new Set([...s, ...rowIds]));
        try {
          const result = await unwrap(archiveRowsAction(databaseId, rowIds));
          if (result.skipped.length) setError(tb("skipped", { count: result.skipped.length }));
          await refetch();
          if (result.done.length) {
            showToast({
              message: tc("toast.rowsTrashed", { count: result.done.length }),
              undo: async () => {
                const restored = await restoreRowsAction(result.done);
                if (!restored.ok) showToast({ message: tc("toast.undoFailed") });
                await refetch();
              },
            });
          }
        } catch (e) {
          report(e);
        } finally {
          setRemoved((s) => new Set([...s].filter((id) => !rowIds.includes(id))));
        }
      },

      /** Gives a row an icon, or takes it away (null). */
      async setRowIcon(rowId: string, icon: string | null) {
        setSnapshot((s) => (s ? { ...s, rows: s.rows.map((r) => (r.id === rowId ? { ...r, icon } : r)) } : s));
        try {
          await setPageIconAction(rowId, icon);
        } catch (e) {
          report(e);
        } finally {
          await refetch();
        }
      },

      /** Gives the selected rows one icon, or takes theirs away (null); skipped rows are reported. */
      async setRowsIcon(rowIds: string[], icon: string | null) {
        const ids = new Set(rowIds);
        setSnapshot((s) => (s ? { ...s, rows: s.rows.map((r) => (ids.has(r.id) ? { ...r, icon } : r)) } : s));
        try {
          const result = await unwrap(setRowsIconAction(databaseId, rowIds, icon));
          if (result.skipped.length) setError(tb("skipped", { count: result.skipped.length }));
        } catch (e) {
          report(e);
        } finally {
          await refetch();
        }
      },

      async duplicateRows(rowIds: string[]) {
        try {
          const result = await unwrap(duplicateRowsAction(databaseId, rowIds));
          if (result.skipped.length) setError(tb("skipped", { count: result.skipped.length }));
        } catch (e) {
          report(e);
        } finally {
          await refetch();
        }
      },

      moveRow(
        rowId: string,
        move: { position?: number; groupBy?: string; groupValue?: string | null; groupFrom?: string | null },
      ) {
        setSnapshot((s) =>
          s
            ? {
                ...s,
                rows: s.rows.map((r) => {
                  if (r.id !== rowId) return r;
                  const properties = { ...r.properties };
                  const prop = move.groupBy ? s.properties.find((p) => p.id === move.groupBy) : undefined;
                  if (prop) {
                    const value = moveGroupValue(prop, properties[prop.id], move.groupFrom, move.groupValue);
                    if (value === null || (Array.isArray(value) && !value.length)) delete properties[prop.id];
                    else properties[prop.id] = value;
                  }
                  return { ...r, properties, position: move.position ?? r.position };
                }).sort((a, b) => a.position - b.position),
              }
            : s,
        );
        return mutateSchema((s) => s, () => moveRowAction(rowId, move));
      },

      /** Moves a row right before or after another (a table row dragged by its handle); the server picks its position. */
      moveRowBeside(rowId: string, targetId: string, side: "before" | "after") {
        return mutateSchema(
          (s) => {
            const moved = s.rows.find((r) => r.id === rowId);
            const rows = s.rows.filter((r) => r.id !== rowId);
            const at = rows.findIndex((r) => r.id === targetId);
            if (!moved || at < 0) return s;
            const index = side === "before" ? at : at + 1;
            const [before, after] = [rows[index - 1], rows[index]];
            // Between rows sharing a position it takes theirs; the rows keep their order until the server numbers them again.
            const tied = before && after && !(before.position < after.position);
            const position = tied ? before.position : positionBetween(before?.position, after?.position);
            rows.splice(index, 0, { ...moved, position });
            return { ...s, rows };
          },
          () => moveRowBesideAction(rowId, targetId, side),
        );
      },

      addProperty(name: string, type: PropertyType, options?: string[], relation?: RelationInput, derived?: DerivedInput) {
        return mutateSchema((s) => s, () => addPropertyAction(databaseId, { name, type, options, relation, ...derived }));
      },

      /** Turns sub-items on (new properties, or the relation `propertyId`) or off. */
      setSubItems(on: boolean, propertyId?: string) {
        return mutateSchema((s) => s, () => setSubItemsAction(databaseId, { on, propertyId }));
      },

      /** Turns dependencies on (new properties, or the relation `propertyId`) or off, or changes their settings. */
      setDependencies(on: boolean, input: { propertyId?: string; settings?: DependencyInput } = {}) {
        return mutateSchema((s) => s, () => setDependenciesAction(databaseId, { on, ...input }));
      },

      /** Saves a formula's expression (with property ids); the server checks it again. */
      setFormula(prop: Property, expression: string) {
        return mutateSchema(
          patchProperty(prop.id, { options: { ...prop.options, formula: { ...prop.options.formula, expression } } }),
          () => updatePropertyAction(prop.id, { formula: { expression } }),
        );
      },

      /** Saves a rollup's settings; the server checks them and works out the values again. */
      setRollup(prop: Property, rollup: RollupInput) {
        const { display, ...rest } = rollup;
        const options = { ...prop.options, rollup: { ...rest, ...(display ? { display } : {}) } as RollupConfig };
        return mutateSchema(patchProperty(prop.id, { options }), () => updatePropertyAction(prop.id, { rollup }));
      },

      /** Saves how a number property shows its values (null for plain numbers); the server checks it. */
      setNumberFormat(prop: Property, number: NumberFormat | null) {
        const { number: _old, ...rest } = prop.options;
        return mutateSchema(patchProperty(prop.id, { options: number ? { ...rest, number } : rest }), () =>
          updatePropertyAction(prop.id, { number }),
        );
      },

      /** Shows a number property as a bar or a ring (null for the number); the server checks it. */
      setNumberDisplay(prop: Property, display: NumberDisplay | null) {
        const { numberDisplay: _old, ...rest } = prop.options;
        return mutateSchema(patchProperty(prop.id, { options: display ? { ...rest, numberDisplay: display } : rest }), () =>
          updatePropertyAction(prop.id, { numberDisplay: display }),
        );
      },

      /** Saves whether a property shows on row pages (see lib/page-visibility). */
      setPageVisibility(prop: Property, pageVisibility: PageVisibility) {
        const { pageVisibility: _old, ...rest } = prop.options;
        const options = pageVisibility === "show" ? rest : { ...rest, pageVisibility };
        return mutateSchema(patchProperty(prop.id, { options }), () => updatePropertyAction(prop.id, { pageVisibility }));
      },

      /** Saves what a property holds and how to fill it (null or "" for nothing; see lib/property-description). */
      setDescription(prop: Property, description: string | null) {
        const { description: _old, ...rest } = prop.options;
        const text = description?.trim() ?? "";
        return mutateSchema(patchProperty(prop.id, { options: text ? { ...rest, description: text } : rest }), () =>
          updatePropertyAction(prop.id, { description: text || null }),
        );
      },

      /** Sets the icon a property shows instead of its type's (null for the type's). */
      setPropertyIcon(prop: Property, icon: string | null) {
        const { icon: _old, ...rest } = prop.options;
        return mutateSchema(patchProperty(prop.id, { options: icon ? { ...rest, icon } : rest }), () => updatePropertyAction(prop.id, { icon }));
      },

      /**
       * Makes a select depend on another select property (null: on nothing; see lib/dependent-options).
       * A new one forgets which options went with which of the old one's.
       */
      setDependsOn(prop: Property, dependsOn: string | null) {
        const { dependsOn: _old, ...rest } = prop.options;
        const options = rest.options ? { ...rest, options: withoutParentOptions(rest.options) } : rest;
        return mutateSchema(patchProperty(prop.id, { options: dependsOn ? { ...options, dependsOn } : options }), () =>
          updatePropertyAction(prop.id, { dependsOn }),
        );
      },

      /** Saves the prefix a unique ID property shows its rows' numbers with (null for none); the server checks it's free. */
      setUniqueIdPrefix(prop: Property, prefix: string | null) {
        const { uniqueId: _old, ...rest } = prop.options;
        return mutateSchema(patchProperty(prop.id, { options: prefix ? { ...rest, uniqueId: { prefix } } : rest }), () =>
          updatePropertyAction(prop.id, { prefix }),
        );
      },

      /** Saves a button property's label and color (lib/row-buttons); empty options are the plain button with its name. */
      setRowButton(prop: Property, options: RowButtonOptions) {
        const { button: _old, ...rest } = prop.options;
        return mutateSchema(patchProperty(prop.id, { options: Object.keys(options).length ? { ...rest, button: options } : rest }), () =>
          updatePropertyAction(prop.id, { button: options }),
        );
      },

      /** Shows a preview of the linked page under a URL property's links on row pages, or stops. */
      setUrlPreview(prop: Property, on: boolean) {
        const { url: _old, ...rest } = prop.options;
        return mutateSchema(patchProperty(prop.id, { options: on ? { ...rest, url: { preview: true } } : rest }), () =>
          updatePropertyAction(prop.id, { urlPreview: on }),
        );
      },

      /**
       * Saves where row pages show a relation and what its linked rows show (see
       * lib/relation-options); the server checks them, and the refetch brings the values shown.
       */
      setRelationOptions(prop: Property, input: RelationOptionsInput) {
        const current = prop.options.relation;
        const checked = current ? checkRelationOptions(input, current, null) : null;
        if (!checked?.ok) return;
        return mutateSchema(patchProperty(prop.id, { options: { ...prop.options, relation: checked.relation } }), () =>
          updatePropertyAction(prop.id, { relation: input }),
        );
      },

      /** Shows a status property as a checkbox ticked for its done options, or as the option. */
      setStatusCheckbox(prop: Property, on: boolean) {
        const { statusDisplay: _old, ...rest } = prop.options;
        return mutateSchema(patchProperty(prop.id, { options: on ? { ...rest, statusDisplay: "checkbox" } : rest }), () =>
          updatePropertyAction(prop.id, { statusDisplay: on ? "checkbox" : "option" }),
        );
      },

      /** Limits a person property to one person a row, or lifts the limit. */
      setOnePerson(prop: Property, on: boolean) {
        const { person: _old, ...rest } = prop.options;
        return mutateSchema(patchProperty(prop.id, { options: on ? { ...rest, person: { single: true } } : rest }), () =>
          updatePropertyAction(prop.id, { onePerson: on }),
        );
      },

      /** Keeps a property's values unique across rows, or lets rows share them (lib/unique-values); the server checks the rows first. */
      setUnique(prop: Property, on: boolean) {
        const { unique: _old, ...rest } = prop.options;
        return mutateSchema(patchProperty(prop.id, { options: on ? { ...rest, unique: true } : rest }), () =>
          updatePropertyAction(prop.id, { unique: on }),
        );
      },

      /** Makes rows hold a value of the property, or lets them leave it empty (lib/required-values). */
      setRequired(prop: Property, on: boolean) {
        const { required: _old, ...rest } = prop.options;
        return mutateSchema(patchProperty(prop.id, { options: on ? { ...rest, required: true } : rest }), () =>
          updatePropertyAction(prop.id, { required: on }),
        );
      },

      /** Limits a relation to one linked row a row, or lifts the limit (as setOnePerson does for people). */
      setOneRow(prop: Property, on: boolean) {
        const relation = prop.options.relation;
        if (!relation) return;
        const { single: _old, ...rest } = relation;
        return mutateSchema(patchProperty(prop.id, { options: { ...prop.options, relation: on ? { ...rest, single: true } : rest } }), () =>
          updatePropertyAction(prop.id, { oneRow: on }),
        );
      },

      /** Saves a date property's display and reminder (see lib/date-options); the server checks it. */
      setDateOptions(prop: Property, input: DateOptionsInput) {
        const checked = checkDateOptions(input, prop.options.date, new Date());
        if (!checked.ok) return;
        const { date: _old, ...rest } = prop.options;
        return mutateSchema(patchProperty(prop.id, { options: checked.options ? { ...rest, date: checked.options } : rest }), () =>
          updatePropertyAction(prop.id, { date: input }),
        );
      },

      /** Adds a row to another (related) database; returns its id. */
      async createRelatedRow(targetDatabaseId: string, title: string) {
        if (!snapshot) return null;
        try {
          const created = await unwrap(createRowAction(snapshot.database.workspaceId, targetDatabaseId, { title }));
          await refetch();
          return created.id;
        } catch (e) {
          report(e);
          return null;
        }
      },

      renameProperty(id: string, name: string) {
        return mutateSchema(patchProperty(id, { name }), () => updatePropertyAction(id, { name }));
      },

      setOptions(prop: Property, options: SelectOption[]) {
        return mutateSchema(patchProperty(prop.id, { options: { ...prop.options, options } }), () =>
          updatePropertyAction(prop.id, { options }),
        );
      },

      async createOption(propertyId: string, name: string): Promise<SelectOption | null> {
        try {
          const option = await unwrap(ensureOptionAction(propertyId, name));
          setSnapshot((s) =>
            s
              ? {
                  ...s,
                  properties: s.properties.map((p) => {
                    if (p.id !== propertyId) return p;
                    const options = p.options.options ?? [];
                    if (options.some((o) => o.id === option.id)) return p;
                    return { ...p, options: { ...p.options, options: [...options, option] } };
                  }),
                }
              : s,
          );
          return option;
        } catch (e) {
          report(e);
          return null;
        }
      },

      /** Makes a one-way relation two-way: the related database gets the paired property. */
      makeTwoWay(prop: Property, pairedName?: string) {
        return mutateSchema((s) => s, () => makeRelationTwoWayAction(prop.id, pairedName));
      },

      /** Copies a property with its values right after it; returns the copy. */
      duplicateProperty(id: string, name: string) {
        return mutateSchema((s) => s, () => duplicatePropertyAction(id, name));
      },

      /** Changes a property's type; the server converts the values and the snapshot reloads. */
      changePropertyType(id: string, change: Parameters<typeof changePropertyTypeAction>[1]) {
        return mutateSchema((s) => s, () => changePropertyTypeAction(id, change));
      },

      deleteProperty(id: string) {
        return mutateSchema(
          // Views ignore what they say about it until it is restored (see lib/deleted-schema).
          (s) => ({
            ...s,
            properties: s.properties.filter((p) => p.id !== id),
            views: s.views.map((v) => ({ ...v, config: withoutDeleted(v.config, new Set([id])) })),
          }),
          () => deletePropertyAction(id),
        );
      },

      /**
       * Adds a view; `personal`: only the viewer sees it (databaseView.ownerId). `config`: settings
       * it starts with over the type's defaults (an agenda's properties picked as it is made).
       */
      addView(name: string, type: ViewType, personal = false, config?: ViewConfig) {
        return mutateSchema((s) => s, () => addViewAction(databaseId, { name, type, personal, ...(config ? { config } : {}) }));
      },

      /** Shares a personal view with everyone who may see the database. */
      shareView(view: View) {
        return mutateSchema(
          (s) => ({ ...s, views: s.views.map((v) => (v.id === view.id ? { ...v, ownerId: null } : v)) }),
          () => shareViewAction(view.id),
        );
      },

      duplicateView(view: View, name: string) {
        return mutateSchema((s) => s, () => duplicateViewAction(view.id, name));
      },

      /** Renames a view, changes its settings or switches its layout (lib/view-layouts). */
      updateView(view: View, patch: { name?: string; config?: ViewConfig; type?: ViewType }) {
        return mutateSchema(
          (s) => ({
            ...s,
            views: s.views.map((v) =>
              v.id === view.id
                ? {
                    ...v,
                    ...(patch.name ? { name: patch.name } : {}),
                    ...(patch.config ? { config: patch.config } : {}),
                    ...(patch.type ? { type: patch.type } : {}),
                  }
                : v,
            ),
          }),
          () => updateViewAction(view.id, patch),
        );
      },

      /** Moves a view's tab before or after another one. */
      moveView(viewId: string, targetId: string, side: "before" | "after") {
        return mutateSchema(
          (s) => {
            const moved = s.views.find((v) => v.id === viewId);
            const rest = s.views.filter((v) => v.id !== viewId);
            const at = rest.findIndex((v) => v.id === targetId);
            if (!moved || at < 0) return s;
            rest.splice(side === "before" ? at : at + 1, 0, moved);
            return { ...s, views: rest.map((v, i) => ({ ...v, position: i + 1 })) };
          },
          () => moveViewAction(viewId, targetId, side),
        );
      },

      deleteView(viewId: string) {
        return mutateSchema(
          (s) => ({ ...s, views: s.views.filter((v) => v.id !== viewId) }),
          () => deleteViewAction(viewId),
        );
      },

      /** Turns AI autofill on, changes it, or (null) turns it off for a text property. */
      setAutofill(prop: Property, config: AiAutofillConfig | null) {
        const options = { ...prop.options };
        if (config) options.ai = config;
        else delete options.ai;
        return mutateSchema(patchProperty(prop.id, { options }), () => setAutofillAction(prop.id, config));
      },

      /** Adds a text property that AI fills in, and fills it in for `rowIds` (the view's rows). */
      addAutofillProperty(name: string, config: AiAutofillConfig, rowIds: string[]) {
        if (rowIds.length > MAX_AUTOFILL_ROWS) setError(ta("tooManyRows", { max: MAX_AUTOFILL_ROWS }));
        return mutateSchema((s) => s, () => addAutofillPropertyAction(databaseId, name, config, rowIds.slice(0, MAX_AUTOFILL_ROWS)));
      },

      /** Adds an AI check (lib/ai-checks.ts), checked at once for `rowIds` (the view's rows). */
      addAiCheck(name: string, rules: string, labels: { pass: string; fail: string }, rowIds: string[]) {
        if (rowIds.length > MAX_AUTOFILL_ROWS) setError(ta("tooManyRows", { max: MAX_AUTOFILL_ROWS }));
        return mutateSchema((s) => s, () => addAiCheckPropertyAction(databaseId, name, rules, labels, rowIds.slice(0, MAX_AUTOFILL_ROWS)));
      },

      /** Works the AI values of these rows out again (one row's refresh, or all rows of a view). */
      async refreshAutofill(propertyId: string, rowIds: string[]) {
        if (rowIds.length > MAX_AUTOFILL_ROWS) setError(ta("tooManyRows", { max: MAX_AUTOFILL_ROWS }));
        const ids = rowIds.slice(0, MAX_AUTOFILL_ROWS);
        // Pending right away; the refetch after the server queued them confirms it.
        setSnapshot((s) => {
          if (!s?.ai) return s;
          const states = { ...s.ai.states };
          for (const id of ids) states[id] = { ...states[id], [propertyId]: { status: "pending" } };
          return { ...s, ai: { ...s.ai, states } };
        });
        try {
          const result = await unwrap(refreshAutofillAction(propertyId, ids));
          if (result.skipped) setError(tb("skipped", { count: result.skipped }));
        } catch (e) {
          report(e);
        } finally {
          await refetch();
        }
      },
    }),
    // patchProperty is a pure helper; the rest are stable callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the workspace id of the snapshot is read
    [databaseId, snapshot?.database.workspaceId, refetch, setCell, setRowValues, setCells, setCellValues, pasteRows, mutateSchema, report, tb, ta],
  );

  // Back online: replace the offline copy with the server's rows.
  const offline = useIsOffline();
  useEffect(() => {
    if (!offline && offlineCopyFrom !== null) void refetch();
  }, [offline, offlineCopyFrom, refetch]);

  return { snapshot, rows, loadError, error, api, offlineCopyFrom };
}

export type DatabaseApi = ReturnType<typeof useDatabase>["api"];
