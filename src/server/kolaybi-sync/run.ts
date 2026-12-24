import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { databaseSync, page } from "@/db/schema";
import {
  kolaybiFields,
  KOLAYBI_LINKS,
  kolaybiRecord,
  movesNothing,
  MAX_KOLAYBI_LOOKUPS,
  readsWhole,
  recentFrom,
  type KolaybiMapping,
  type KolaybiQuery,
  type KolaybiRecord,
  type KolaybiTable,
} from "@/lib/kolaybi-sync";
import type { PropertyType } from "@/lib/property-types";
import { AccessError } from "@/server/access";
import { getCollab } from "@/server/collab/bridge";
import { getProperties, mergedProperties, notifyRows, requireDatabase, syncPairedRelationsMany, type DatabaseProperty } from "@/server/databases";
import { JiraError } from "@/server/jira-sync/client";
import type { SyncRow } from "@/server/jira-sync/run";
import { addOptions, applyRows, liveFields, type SyncedDatabase, type SyncedItem } from "@/server/synced-rows";
import { kolaybiConnection, KolaybiReader, WHOLE_LISTS } from "./read";

/**
 * A run of a KolayBi sync (lib/kolaybi-sync), called by server/jira-sync/run, which holds and
 * records every synced database's runs. KolayBi can't be asked what changed since a time, so a list
 * is read whole, or, once it is long, once a day: in between a run reads the invoices and movements
 * of the last weeks, every invoice still open there, and looks up the ones that were open here and
 * no longer are (a payment that came for an old invoice).
 *
 * Only a list that came whole says what is gone: a row whose record it lacks is ticked, never
 * deleted, and unticked should the record come back.
 */

type StoredRow = { id: string; title: string; properties: Record<string, unknown>; archivedAt: Date | null };

const rowsOf = (databaseId: string): Promise<StoredRow[]> =>
  db
    .select({ id: page.id, title: page.title, properties: page.properties, archivedAt: page.archivedAt })
    .from(page)
    .where(and(eq(page.parentId, databaseId), eq(page.isTemplate, false)));

const keyIn = (row: StoredRow, keyId: string) => (typeof row.properties[keyId] === "string" ? (row.properties[keyId] as string) : "");

/** The records a run reads, and whether they are all there are. */
async function readRecords(reader: KolaybiReader, query: KolaybiQuery, database: SyncedDatabase, live: Partial<Record<string, string>>, now: number) {
  const { table } = query;
  const records = new Map<string, KolaybiRecord>();
  const take = (items: unknown[], vault?: string) => {
    const read = items.map((item) => kolaybiRecord(table, item, vault));
    // Movements that come without what makes one would fill the rows with blanks: KolayBi's answer has changed.
    if (read.some((r) => !r) || (table === "movements" && read.length && read.every((r) => r!.values.date === null || r!.values.amount === null))) {
      throw new JiraError("badQuery", "KolayBi's records can't be read");
    }
    for (const record of read) records.set(record!.key, record!);
  };
  if (table !== "documents" && table !== "movements") {
    const { items, whole } = await reader[WHOLE_LISTS[table]]();
    take(items);
    return { records, whole };
  }
  const whole = readsWhole(query, now);
  const since = whole ? {} : { from: recentFrom(now) };
  if (table === "movements") {
    let complete = whole;
    const vaults = await reader.vaults();
    complete &&= vaults.whole;
    for (const vault of vaults.items) {
      const key = kolaybiRecord("vaults", vault)?.key;
      if (!key) continue;
      const list = await reader.list("list_vault_transactions", { vault_id: Number(key), ...since });
      take(
        list.items.filter((item) => !movesNothing(item)),
        key,
      );
      complete &&= list.whole;
    }
    return { records, whole: complete };
  }
  const list = await reader.documents(since);
  take(list.items);
  if (whole) return { records, whole: list.whole };
  const open = await reader.documents({ payment_status: "open" });
  take(open.items);
  if (open.whole && live.remaining) {
    const paidSince = (await rowsOf(database.id)).filter((row) => {
      const remaining = row.properties[live.remaining!];
      return !row.archivedAt && typeof remaining === "number" && remaining !== 0 && !records.has(keyIn(row, live.key!)) && !(live.gone && row.properties[live.gone] === true);
    });
    for (const row of paidSince.slice(0, MAX_KOLAYBI_LOOKUPS)) {
      const id = Number(keyIn(row, live.key!));
      if (!Number.isSafeInteger(id)) continue;
      try {
        const record = kolaybiRecord(table, await reader.call("get_commercial_doc", { commercial_doc_id: id }));
        // Only what is surely an invoice is written over the one known here.
        if (record && record.values.date !== null && record.values.total !== null) records.set(record.key, record);
      } catch (error) {
        // One that was deleted there is refused, in whatever words: the next whole read ticks its row.
        if (!(error instanceof JiraError) || !["badQuery", "notFound", "forbidden"].includes(error.code)) throw error;
      }
    }
  }
  return { records, whole: false };
}

/** A record's value as its property stores it. */
const storedValue = (prop: DatabaseProperty, value: unknown) =>
  prop.type === "select" && typeof value === "string" ? (prop.options.options?.find((o) => o.name.toLowerCase() === value.trim().toLowerCase())?.id ?? value) : value;

/** Writes the records as rows, the unchanged ones left alone, then ticks the rows whose record is gone. */
async function writeRecords(database: SyncedDatabase, runAs: string, table: KolaybiTable, live: Partial<Record<string, string>>, records: Map<string, KolaybiRecord>, whole: boolean) {
  const before = await getProperties(database.id);
  let added = false;
  for (const [field, { type }] of kolaybiFields(table)) {
    if (type !== "select" || !live[field]) continue;
    const names = new Set([...records.values()].flatMap((r) => (typeof r.values[field] === "string" ? [r.values[field] as string] : [])));
    added = (await addOptions(before.find((p) => p.id === live[field]), [...names].map((name) => ({ name })))) || added;
  }
  if (added) getCollab().broadcast(`db:${database.id}`, "schema");
  const props = added ? await getProperties(database.id) : before;
  const byId = new Map(props.map((p) => [p.id, p]));

  const keyId = live.key!;
  const stored = new Map<string, StoredRow>();
  for (const row of await rowsOf(database.id)) {
    const key = keyIn(row, keyId);
    if (key && (!stored.has(key) || (stored.get(key)!.archivedAt && !row.archivedAt))) stored.set(key, row);
  }
  const items: SyncedItem[] = [];
  for (const record of records.values()) {
    const values = Object.fromEntries(Object.entries(record.values).flatMap(([field, value]) => (live[field] ? [[live[field]!, value]] : [])));
    const row = stored.get(record.key);
    const unchanged =
      row && row.title.trim() === record.title.trim() && Object.entries(values).every(([id, value]) => (row.properties[id] ?? null) === (storedValue(byId.get(id)!, value) ?? null));
    if (!unchanged) items.push({ key: record.key, title: record.title, values });
  }
  if (whole && live.gone) {
    for (const [key, row] of stored) {
      if (row.archivedAt || records.has(key) || row.properties[live.gone] === true) continue;
      items.push({ key, title: row.title, values: { [live.gone]: true }, onlyUpdate: true, keepTitle: true });
    }
  }
  return items.length ? applyRows(database, runAs, keyId, items, props, []) : { created: 0, updated: 0 };
}

/**
 * Links the records' rows to the rows of what they name (an invoice's customer), with the other
 * side of the relation. Written together rather than value by value through the rows' checks, which
 * read every row of the related database for each; the person must be able to edit that database.
 * A record linking to one that isn't here yet keeps its link for the next run.
 */
async function linkRecords(database: SyncedDatabase, runAs: string, live: Partial<Record<string, string>>, group: string, records: Map<string, KolaybiRecord>) {
  const fields = Object.keys(KOLAYBI_LINKS).filter((field) => live[field]);
  if (!fields.length || !records.size) return;
  const props = await getProperties(database.id);
  const siblings = await db
    .select({ databaseId: databaseSync.databaseId, query: databaseSync.query, mapping: databaseSync.mapping })
    .from(databaseSync)
    .where(and(eq(databaseSync.workspaceId, database.workspaceId), eq(databaseSync.source, "kolaybi"), sql`${databaseSync.query} ->> 'group' = ${group}`));
  const targets = new Map<string, Map<string, string>>();
  for (const field of fields) {
    const databaseId = props.find((p) => p.id === live[field])?.options.relation?.databaseId;
    const sibling = siblings.find((s) => s.databaseId === databaseId && (s.query as KolaybiQuery).table === KOLAYBI_LINKS[field]);
    if (!databaseId || !sibling) continue;
    try {
      await requireDatabase(runAs, databaseId, "edit");
    } catch (error) {
      if (error instanceof AccessError) continue;
      throw error;
    }
    const keyId = (sibling.mapping as KolaybiMapping).key;
    targets.set(field, new Map((await rowsOf(databaseId)).filter((r) => !r.archivedAt).map((r) => [keyIn(r, keyId), r.id])));
  }
  if (!targets.size) return;

  const wanted = (row: StoredRow): Record<string, unknown> | null => {
    const record = records.get(keyIn(row, live.key!));
    if (!record || row.archivedAt) return null;
    const patch: Record<string, unknown> = {};
    for (const [field, rows] of targets) {
      const key = record.links[field];
      const id = key ? rows.get(key) : null;
      if (id === undefined) continue;
      const now = Array.isArray(row.properties[live[field]!]) ? (row.properties[live[field]!] as unknown[]) : [];
      if (id ? now.length !== 1 || now[0] !== id : now.length) patch[live[field]!] = id ? [id] : null;
    }
    return Object.keys(patch).length ? patch : null;
  };
  const changed = (await rowsOf(database.id)).filter((row) => wanted(row)).map((row) => row.id);
  for (let i = 0; i < changed.length; i += 200) {
    const touched = await db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: page.id, title: page.title, properties: page.properties, archivedAt: page.archivedAt })
        .from(page)
        .where(and(inArray(page.id, changed.slice(i, i + 200)), isNull(page.archivedAt)))
        .orderBy(page.id)
        .for("update");
      const changes = [];
      for (const row of rows) {
        const patch = wanted(row);
        if (!patch) continue;
        const set = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== null));
        const cleared = Object.keys(patch).filter((id) => patch[id] === null);
        await tx.update(page).set({ properties: mergedProperties(set, cleared), updatedBy: runAs }).where(eq(page.id, row.id));
        const after = { ...row.properties, ...set };
        for (const id of cleared) delete after[id];
        changes.push({ rowId: row.id, before: row.properties, after });
      }
      return syncPairedRelationsMany(database.id, changes, tx);
    });
    for (const id of touched) notifyRows(id);
  }
  if (changed.length) notifyRows(database.id);
}

/** The type each mapped property must still have to be written. */
const typesOf = (table: KolaybiTable) => Object.fromEntries(kolaybiFields(table).map(([field, { type }]) => [field, type])) as Record<string, PropertyType>;

/** One run of a KolayBi sync whose database `runAs` may edit. */
export async function runKolaybi(sync: SyncRow, database: SyncedDatabase, runAs: string, now = Date.now()) {
  const query = sync.query as KolaybiQuery;
  const live = liveFields<string>(sync.mapping as KolaybiMapping, typesOf(query.table), "key", await getProperties(database.id));
  const reader = new KolaybiReader(runAs, await kolaybiConnection(runAs, query.connectionId));
  // A new key on the connection can open another company, whose ids mean other records.
  if ((await reader.company()).id !== query.companyId) throw new JiraError("notFound", "The connection opens another company's books");
  const { records, whole } = await readRecords(reader, query, database, live, now);
  const written = await writeRecords(database, runAs, query.table, live, records, whole);
  await linkRecords(database, runAs, live, query.group, records);
  if (whole) {
    await db
      .update(databaseSync)
      .set({ query: sql`${databaseSync.query} || ${JSON.stringify({ wholeAt: new Date(now).toISOString(), wholeCount: records.size })}::jsonb` })
      .where(eq(databaseSync.id, sync.id));
  }
  return { count: whole ? records.size : Math.max(query.wholeCount ?? 0, records.size), ...written };
}
