import { eq } from "drizzle-orm";
import { db } from "@/db";
import { databaseSync } from "@/db/schema";
import type { ImportResult } from "@/lib/import/result";
import { DEFAULT_JIRA_INTERVAL, isJiraInterval } from "@/lib/jira-sync";
import {
  checkProposal,
  describeRecords,
  feedUrl,
  fieldName,
  findRecordsPath,
  JSON_KIND_TYPES,
  type JsonMapping,
  type JsonPreview,
  type JsonQuery,
  type JsonSyncView,
} from "@/lib/json-sync";
import { AccessError, requireMembership } from "@/server/access";
import type { WriteActor } from "@/server/collab/bridge";
import { addProperty, requireDatabase } from "@/server/databases";
import { asSetup } from "@/server/database-changes";
import { discardDatabase, recordImport } from "@/server/import/csv";
import { claimSync, runAndRecord, type SyncOutcome, type SyncRow } from "@/server/jira-sync/run";
import { createPage, requireDatabasePlace, type DatabaseSeedNames } from "@/server/pages";
import { openJson, sealJson } from "@/server/secret-box";
import { withSyncReach } from "@/server/sync-reach";
import { takeSyncSetup } from "@/server/sync-setup";
import { feedHeader, fetchFeed, JsonFeedError, type JsonAuth } from "./client";
import { proposeMapping } from "./propose";
import { applyRecords, feedRecords } from "./run";

/**
 * Setting up, changing and stopping JSON feed syncs (lib/json-sync; runs in ./run, held and
 * recorded by server/jira-sync/run). Reading a feed finds its records and their fields and proposes
 * which to keep (./propose.ts); the person changes the proposal, and setting it up makes a database
 * like an import: the key field as text, a property for each field kept, the title field as the
 * rows' titles. Changing, syncing and stopping need full access to the database; whoever changes a
 * sync or syncs it by hand is who it runs as from then on. The address and the header are kept
 * sealed: an address's query and a header may hold a key.
 */

/** The address and header as given, checked. */
function authOf(input: { url?: unknown; headerName?: unknown; headerValue?: unknown }): JsonAuth {
  const url = feedUrl(input.url);
  if (!url) throw new JsonFeedError("invalidSite", "Not an http(s) address");
  return { url, header: feedHeader(input.headerName, input.headerValue) };
}

/** What is shown of the address: no query, which may hold a key. */
const siteOf = (url: string) => {
  const u = new URL(url);
  return `${u.origin}${u.pathname}`;
};

function interval(value: unknown): number {
  if (value === undefined) return DEFAULT_JIRA_INTERVAL;
  if (!isJiraInterval(value)) throw new JsonFeedError("invalidInput", "Not an interval a sync offers");
  return value;
}

/** The records of a feed and where they are: `path` as given, or found when left out. */
async function readFeed(auth: JsonAuth, asked: unknown) {
  const body = await fetchFeed(auth);
  const path = typeof asked === "string" && asked.trim() ? asked.trim() : findRecordsPath(body);
  if (path === null) throw new JsonFeedError("failed", "No list of records in the feed");
  return { path, records: feedRecords(body, path) };
}

export type JsonFeedInput = { url?: unknown; headerName?: unknown; headerValue?: unknown; path?: unknown };

/**
 * Reads a feed for its setup: how many records, their fields, and a proposal of which to keep
 * named in `language`. Nothing is kept. Any member may read one.
 */
export async function previewJsonFeed(userId: string, workspaceId: string, input: JsonFeedInput, language: string): Promise<JsonPreview> {
  await requireMembership(userId, workspaceId);
  const auth = authOf(input);
  takeSyncSetup(userId);
  const { path, records } = await withSyncReach(userId, workspaceId, () => readFeed(auth, input.path));
  const fields = describeRecords(records);
  const { proposal, by } = await proposeMapping(userId, workspaceId, path, records, fields, language);
  return { count: records.length, fields, proposal, proposedBy: by };
}

export type JsonSyncInput = JsonFeedInput & {
  workspaceId: string;
  /** The page the database goes under; null for the top level. */
  parentId: string | null;
  /** At the top level: the teamspace, null for a private database, undefined for the default teamspace. */
  teamspaceId?: string | null;
  title?: string;
  /** The fields to keep, the key and the title, as the preview proposed and the person changed them. */
  proposal: unknown;
  intervalMinutes?: unknown;
  seedNames?: DatabaseSeedNames;
};

/**
 * Makes a database from a feed's records and keeps it in step from then on. The feed is read again
 * and the proposal checked against it before anything is made; a failure after that takes the
 * database back.
 */
async function untrackedCreateJsonSync(actor: WriteActor, input: JsonSyncInput): Promise<ImportResult> {
  const { userId } = actor;
  const auth = authOf(input);
  const every = interval(input.intervalMinutes);
  await requireDatabasePlace(userId, input);
  takeSyncSetup(userId);
  const { path, records } = await readFeed(auth, input.path);
  const proposal = checkProposal(input.proposal, describeRecords(records), path);
  if (!proposal) throw new JsonFeedError("invalidInput", "Choose the field that finds each record and the one that names it");
  const query: JsonQuery = { path, keyField: proposal.keyField, titleField: proposal.titleField };

  const database = await createPage(
    actor,
    {
      workspaceId: input.workspaceId,
      parentId: input.parentId,
      teamspaceId: input.teamspaceId,
      kind: "database",
      title: (input.title?.trim() || new URL(auth.url).hostname).slice(0, 200),
      seedNames: input.seedNames,
      seedProperties: false,
    },
    { audit: false },
  );
  try {
    const key = (await addProperty(userId, database.id, { name: fieldName(query.keyField), type: "text" })).id;
    const mapping: JsonMapping = { key, fields: [] };
    for (const field of proposal.fields) {
      const prop = await addProperty(userId, database.id, { name: field.name, type: JSON_KIND_TYPES[field.kind] });
      mapping.fields.push({ field: field.field, property: prop.id, kind: field.kind });
    }
    const written = await applyRecords(database, userId, query, mapping, records);
    const now = new Date();
    await db.insert(databaseSync).values({
      workspaceId: database.workspaceId,
      databaseId: database.id,
      source: "json",
      siteUrl: siteOf(auth.url),
      query,
      mapping,
      secrets: sealJson(auth),
      intervalMinutes: every,
      nextRunAt: every > 0 ? new Date(now.getTime() + every * 60_000) : null,
      lastRunAt: now,
      lastCount: records.length,
      runAs: userId,
      createdBy: userId,
    });
    const result: ImportResult = {
      pages: [{ id: database.id, title: database.title, kind: "database" }],
      created: { pages: 0, databases: 1, rows: written.created, templates: 0, files: 0 },
      warnings: [],
      moreWarnings: 0,
    };
    await recordImport(userId, database.workspaceId, result, "json");
    return result;
  } catch (error) {
    await discardDatabase(database);
    throw error;
  }
}

/** createJsonSync, with the reach of its maker (sync-reach.ts) and the history of what it makes (database-changes.ts asSetup). */
export async function createJsonSync(...args: Parameters<typeof untrackedCreateJsonSync>) {
  const [actor, input] = args;
  return withSyncReach(actor.userId, input.workspaceId, () => asSetup(() => untrackedCreateJsonSync(...args)));
}

/** The database's feed sync; null when it has none, or one from elsewhere. */
async function syncOf(databaseId: string): Promise<SyncRow | null> {
  const [row] = await db.select().from(databaseSync).where(eq(databaseSync.databaseId, databaseId));
  return row?.source === "json" ? row : null;
}

async function canManage(userId: string, databaseId: string) {
  try {
    await requireDatabase(userId, databaseId, "full");
    return true;
  } catch (error) {
    if (error instanceof AccessError) return false;
    throw error;
  }
}

function view(row: SyncRow, manage: boolean, now = new Date()): JsonSyncView {
  return {
    siteUrl: row.siteUrl,
    query: row.query as JsonQuery,
    header: manage ? (openJson<JsonAuth>(row.secrets).header?.name ?? "") : "",
    intervalMinutes: row.intervalMinutes,
    enabled: row.enabled,
    running: Boolean(row.runningUntil && row.runningUntil > now),
    lastRunAt: row.lastRunAt?.toISOString() ?? null,
    lastCount: row.lastCount,
    lastError: row.lastError,
    canManage: manage,
  };
}

/** A database's feed sync, for anyone who can see the database; null when it has none. */
export async function getJsonSync(userId: string, databaseId: string): Promise<JsonSyncView | null> {
  await requireDatabase(userId, databaseId, "view");
  const row = await syncOf(databaseId);
  return row ? view(row, await canManage(userId, databaseId)) : null;
}

async function requireSync(userId: string, databaseId: string) {
  await requireDatabase(userId, databaseId, "full");
  const row = await syncOf(databaseId);
  if (!row) throw new AccessError("This database isn't synced from a JSON feed");
  return row;
}

/** Runs a sync now, as the person asking from now on. Needs full access to the database. */
export async function syncJsonNow(userId: string, databaseId: string): Promise<JsonSyncView & { outcome: SyncOutcome }> {
  const row = await requireSync(userId, databaseId);
  await db.update(databaseSync).set({ runAs: userId, enabled: true }).where(eq(databaseSync.id, row.id));
  const held = await claimSync(row.id);
  if (!held) throw new JsonFeedError("alreadyRunning", "The sync is running");
  const outcome = await runAndRecord(held);
  return { ...view((await syncOf(databaseId))!, true), outcome };
}

/** Changes how often a sync runs; it runs as the person changing it from then on, and is on again if it was paused. */
export async function updateJsonSync(userId: string, databaseId: string, patch: { intervalMinutes?: unknown }) {
  const row = await requireSync(userId, databaseId);
  const changes: Partial<typeof databaseSync.$inferInsert> = { runAs: userId, enabled: true };
  if (patch.intervalMinutes !== undefined) {
    changes.intervalMinutes = interval(patch.intervalMinutes);
    changes.nextRunAt = changes.intervalMinutes > 0 ? new Date(Date.now() + changes.intervalMinutes * 60_000) : null;
  }
  await db.update(databaseSync).set(changes).where(eq(databaseSync.id, row.id));
  return view((await syncOf(databaseId))!, true);
}

/** Stops syncing: the database and its rows stay as they are, and its address and header are forgotten. */
export async function stopJsonSync(userId: string, databaseId: string) {
  const row = await requireSync(userId, databaseId);
  await db.delete(databaseSync).where(eq(databaseSync.id, row.id));
}
