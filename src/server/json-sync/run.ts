import { JSON_KIND_TYPES, jsonValues, keyOf, recordsAt, valueAt, type JsonMapping, type JsonQuery } from "@/lib/json-sync";
import { getProperties } from "@/server/databases";
import type { SyncRow } from "@/server/jira-sync/run";
import { openJson } from "@/server/secret-box";
import { applyRows, type SyncedDatabase } from "@/server/synced-rows";
import { fetchFeed, JsonFeedError, type JsonAuth } from "./client";

/**
 * A run of a JSON feed sync (lib/json-sync), called by server/jira-sync/run, which holds and records
 * every synced database's runs: the feed is read and its records written into the database, the key
 * field finding each row again and the title field naming it.
 */

/** The mapping's properties that still exist with the type their field needs; without its key property a run can't go on. */
async function liveMapping(databaseId: string, mapping: JsonMapping): Promise<JsonMapping> {
  const props = await getProperties(databaseId);
  if (!props.some((p) => p.id === mapping.key && p.type === "text")) throw new JsonFeedError("keyGone", "The key property is gone");
  return { key: mapping.key, fields: mapping.fields.filter((f) => props.some((p) => p.id === f.property && p.type === JSON_KIND_TYPES[f.kind])) };
}

/** Writes records into the database as `runAs` (who must be able to edit it). Returns how many rows it added and changed. */
export async function applyRecords(database: SyncedDatabase, runAs: string, query: JsonQuery, mapping: JsonMapping, records: Record<string, unknown>[]) {
  const live = await liveMapping(database.id, mapping);
  const items = records.flatMap((record) => {
    const key = keyOf(record, query.keyField);
    if (!key) return [];
    const title = valueAt(record, query.titleField);
    return [{ key, title: (typeof title === "string" || typeof title === "number" ? String(title) : "").slice(0, 2000) || key, values: { ...jsonValues(record, live), [live.key]: key } }];
  });
  return applyRows(database, runAs, live.key, items, await getProperties(database.id), []);
}

/** The records of a feed's answer, or JsonFeedError "failed" when the list isn't where it was. */
export function feedRecords(body: unknown, path: string) {
  const records = recordsAt(body, path);
  if (!records) throw new JsonFeedError("failed", "The records aren't where they were in the feed");
  return records;
}

/** One run of a feed sync whose database `runAs` may edit. */
export async function runJson(sync: SyncRow, database: SyncedDatabase, runAs: string) {
  const auth = openJson<JsonAuth>(sync.secrets);
  const query = sync.query as JsonQuery;
  const records = feedRecords(await fetchFeed(auth), query.path);
  const written = await applyRecords(database, runAs, query, sync.mapping as JsonMapping, records);
  return { count: records.length, ...written };
}
