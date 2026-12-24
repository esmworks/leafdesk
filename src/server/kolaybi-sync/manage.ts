import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { connection, databaseSync } from "@/db/schema";
import { EMPTY_MENTION, MENTION, newMentionId } from "@/lib/mentions";
import type { ImportResult } from "@/lib/import/result";
import { DEFAULT_JIRA_INTERVAL, isJiraInterval } from "@/lib/jira-sync";
import {
  KOLAYBI_LINKS,
  KOLAYBI_OPEN_VIEW,
  KOLAYBI_TABLES,
  KOLAYBI_TITLES,
  kolaybiAccess,
  kolaybiFields,
  type KolaybiMapping,
  type KolaybiQuery,
  type KolaybiSource,
  type KolaybiSyncView,
  type KolaybiTable,
} from "@/lib/kolaybi-sync";
import { redactError } from "@/lib/redact";
import { AccessError, requireMembership, requirePageAccess } from "@/server/access";
import { getCollab, type WriteActor } from "@/server/collab/bridge";
import { asSetup } from "@/server/database-changes";
import { addProperty, addView, requireDatabase } from "@/server/databases";
import { discardDatabase, recordImport } from "@/server/import/csv";
import { JiraError } from "@/server/jira-sync/client";
import { claimSync, runAndRecord, type SyncRow } from "@/server/jira-sync/run";
import { createPage, requireDatabasePlace, type DatabaseSeedNames } from "@/server/pages";
import { sealJson } from "@/server/secret-box";
import { withSyncReach } from "@/server/sync-reach";
import { takeSyncSetup } from "@/server/sync-setup";
import { kolaybiConnection, KolaybiReader } from "./read";

/**
 * Setting up, changing and stopping KolayBi syncs (lib/kolaybi-sync; runs in ./run, held and
 * recorded by server/jira-sync/run). Setting up makes a page with the five linked databases on it,
 * each a sync of its own of one `group`, then runs them; the first read of years of invoices goes
 * on after the answer. How often, the connection and "Sync now" are for every database of the
 * group the person has full access to; stopping is for one. Whoever changes or runs a sync by hand
 * is who it runs as from then on. Nothing secret is kept: the connection holds the key.
 */

const SITE_URL = "https://ofis.kolaybi.com";
const TITLE = "KolayBi";
/** The databases as the page lists them. */
const LISTED: KolaybiTable[] = ["documents", "associates", "movements", "vaults", "products"];
/** How long someone waits for a run; it goes on without them. */
const WAIT_MS = 30_000;

function interval(value: unknown): number {
  if (value === undefined) return DEFAULT_JIRA_INTERVAL;
  if (!isJiraInterval(value)) throw new JiraError("invalidInput", "Not an interval a sync offers");
  return value;
}

/** The connections the person may sync through, in the order they were added. */
export async function kolaybiSources(userId: string, workspaceId: string): Promise<KolaybiSource[]> {
  const { role } = await requireMembership(userId, workspaceId);
  const rows = await db.select().from(connection).where(eq(connection.workspaceId, workspaceId)).orderBy(connection.createdAt);
  return rows.flatMap((row) => (kolaybiAccess(row, role) ? [{ id: row.id, name: row.name }] : []));
}

/** The connection, if the person may sync through it into `workspaceId`, and the company it opens. */
async function usableConnection(userId: string, connectionId: unknown, workspaceId: string) {
  if (typeof connectionId !== "string" || !connectionId) throw new JiraError("invalidInput", "Choose a connection");
  const row = await kolaybiConnection(userId, connectionId);
  // A connection's books stay in its workspace.
  if (row.workspaceId !== workspaceId) throw new JiraError("forbidden", "That connection is in another workspace");
  return { row, company: await withSyncReach(userId, workspaceId, () => new KolaybiReader(userId, row).company()) };
}

export type KolaybiSyncInput = {
  workspaceId: string;
  /** The page the databases go under; null for the top level. */
  parentId: string | null;
  /** At the top level: the teamspace; private to the person when left out or null, as books are not everyone's to see. */
  teamspaceId?: string | null;
  title?: string;
  connectionId: unknown;
  intervalMinutes?: unknown;
  seedNames?: DatabaseSeedNames;
};

/** Makes the databases of a company's books and keeps them in step from then on. A failure before the first read takes them back. */
async function untrackedCreateKolaybiSync(actor: WriteActor, input: KolaybiSyncInput): Promise<ImportResult> {
  const { userId } = actor;
  const every = interval(input.intervalMinutes);
  const place = { workspaceId: input.workspaceId, parentId: input.parentId, teamspaceId: input.teamspaceId ?? null };
  await requireDatabasePlace(userId, place);
  const workspaceId = input.parentId ? (await requirePageAccess(userId, input.parentId, "edit")).workspaceId : input.workspaceId;
  takeSyncSetup(userId);
  const { row, company } = await usableConnection(userId, input.connectionId, workspaceId);

  const home = await createPage(actor, { ...place, title: (input.title?.trim() || TITLE).slice(0, 200) }, { audit: false });
  const made: { id: string; title: string; table: KolaybiTable }[] = [];
  const group = crypto.randomUUID();
  try {
    const now = new Date();
    for (const [i, table] of KOLAYBI_TABLES.entries()) {
      const database = await createPage(
        actor,
        { workspaceId, parentId: home.id, kind: "database", title: KOLAYBI_TITLES[table], seedNames: input.seedNames, seedProperties: false },
        { audit: false },
      );
      made.push({ id: database.id, title: database.title, table });
      const mapping = {} as KolaybiMapping;
      for (const [field, { name, type, number }] of kolaybiFields(table)) {
        const target = made.find((m) => m.table === KOLAYBI_LINKS[field]);
        const relation = type === "relation" && target ? { databaseId: target.id, twoWay: true, pairedName: KOLAYBI_TITLES[table] } : undefined;
        mapping[field] = (await addProperty(userId, database.id, { name, type, number, relation })).id;
      }
      if (table === "documents") {
        // What is still to be paid or collected, the soonest due first.
        await addView(userId, database.id, {
          name: KOLAYBI_OPEN_VIEW,
          type: "table",
          config: {
            filters: [
              { propertyId: mapping.remaining, op: "not_equals", value: 0 },
              // One deleted at KolayBi is owed no more.
              { propertyId: mapping.gone, op: "is_empty" },
            ],
            sorts: [{ propertyId: mapping.due, direction: "asc" }],
          },
        });
      }
      const query: KolaybiQuery = { connectionId: row.id, companyId: company.id, companyName: company.name, table, group };
      await db.insert(databaseSync).values({
        workspaceId,
        databaseId: database.id,
        source: "kolaybi",
        siteUrl: SITE_URL,
        query,
        mapping,
        secrets: sealJson({}),
        intervalMinutes: every,
        nextRunAt: every > 0 ? new Date(now.getTime() + every * 60_000) : null,
        runAs: userId,
        createdBy: userId,
        // The runs due at once go in this order: customers before their invoices.
        createdAt: new Date(now.getTime() + i),
      });
    }
    // The page would open empty: it lists its databases, the one looked at most first.
    const links = LISTED.map((table) => made.find((m) => m.table === table)!.id);
    await getCollab().appendBlocks(
      home.id,
      links.map((pageId) => ({ type: "bulletListItem", content: [{ type: MENTION, props: { ...EMPTY_MENTION, id: newMentionId(), kind: "page", pageId } }] })),
      actor,
    );
  } catch (error) {
    await discardDatabase({ id: home.id, workspaceId });
    throw error;
  }
  const rows = await runGroup(userId, group);
  const result: ImportResult = {
    pages: [{ id: home.id, title: home.title, kind: "page" }, ...made.map(({ id, title }) => ({ id, title, kind: "database" as const }))],
    created: { pages: 1, databases: made.length, rows, templates: 0, files: 0 },
    warnings: [],
    moreWarnings: 0,
  };
  await recordImport(userId, workspaceId, result, "kolaybi");
  return result;
}

type KolaybiSyncRow = SyncRow & { source: "kolaybi"; query: KolaybiQuery; mapping: KolaybiMapping };

/** The database's KolayBi sync; null when it has none, or one from elsewhere. */
async function syncOf(databaseId: string): Promise<KolaybiSyncRow | null> {
  const [row] = await db.select().from(databaseSync).where(eq(databaseSync.databaseId, databaseId));
  return row?.source === "kolaybi" ? (row as KolaybiSyncRow) : null;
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

/** The group's syncs whose databases the person has full access to, in the order they are read. */
async function groupOf(userId: string, group: string): Promise<KolaybiSyncRow[]> {
  const rows = (await db
    .select()
    .from(databaseSync)
    .where(and(eq(databaseSync.source, "kolaybi"), sql`${databaseSync.query} ->> 'group' = ${group}`))
    .orderBy(asc(databaseSync.createdAt))) as KolaybiSyncRow[];
  const managed: KolaybiSyncRow[] = [];
  for (const row of rows) if (await canManage(userId, row.databaseId)) managed.push(row);
  return managed;
}

/**
 * Runs a group's syncs one after another as `userId`, waiting for them WAIT_MS at most; the rest
 * go on on their own. One already running is left to it. Returns how many records came by then.
 */
async function runGroup(userId: string, group: string): Promise<number> {
  let count = 0;
  const work = (async () => {
    for (const { id } of await groupOf(userId, group)) {
      await db.update(databaseSync).set({ runAs: userId, enabled: true }).where(eq(databaseSync.id, id));
      const held = await claimSync(id);
      if (held) count += (await runAndRecord(held)).count ?? 0;
    }
  })();
  work.catch((error) => console.error("[kolaybi sync] could not run", group, redactError(error)));
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work, new Promise<void>((resolve) => (timer = setTimeout(resolve, WAIT_MS)))]).finally(() => clearTimeout(timer));
  return count;
}

/** `viewer`: who may manage it, to list the connections they may switch to; null for others. */
async function view(row: KolaybiSyncRow, viewer: string | null, now = new Date()): Promise<KolaybiSyncView> {
  const [through] = await db.select({ name: connection.name }).from(connection).where(eq(connection.id, row.query.connectionId)).limit(1);
  return {
    companyName: row.query.companyName,
    connectionId: row.query.connectionId,
    connection: through?.name ?? null,
    choices: viewer ? await kolaybiSources(viewer, row.workspaceId) : [],
    intervalMinutes: row.intervalMinutes,
    enabled: row.enabled,
    running: Boolean(row.runningUntil && row.runningUntil > now),
    lastRunAt: row.lastRunAt?.toISOString() ?? null,
    lastCount: row.lastCount,
    lastError: row.lastError,
    // KolayBi's own words about a refused read, for those who may change the sync.
    lastErrorDetail: viewer ? row.lastErrorDetail : null,
    canManage: viewer !== null,
  };
}

/** A database's KolayBi sync, for anyone who can see the database; null when it has none. */
export async function getKolaybiSync(userId: string, databaseId: string): Promise<KolaybiSyncView | null> {
  await requireDatabase(userId, databaseId, "view");
  const row = await syncOf(databaseId);
  return row ? view(row, (await canManage(userId, databaseId)) ? userId : null) : null;
}

async function requireSync(userId: string, databaseId: string) {
  await requireDatabase(userId, databaseId, "full");
  const row = await syncOf(databaseId);
  if (!row) throw new AccessError("This database isn't synced from KolayBi");
  return row;
}

/** Runs the database's group now, as the person asking from now on. */
export async function syncKolaybiNow(userId: string, databaseId: string): Promise<KolaybiSyncView> {
  const row = await requireSync(userId, databaseId);
  if (row.runningUntil && row.runningUntil > new Date()) throw new JiraError("alreadyRunning", "The sync is running");
  await runGroup(userId, row.query.group);
  return view((await syncOf(databaseId))!, userId);
}

export type KolaybiSyncPatch = { intervalMinutes?: unknown; connectionId?: unknown };

/**
 * Changes how often the group runs, or the connection it reads through (one that opens the same
 * company's books, which it syncs from at once). It runs as the person changing it from then on,
 * and is on again if it was paused.
 */
export async function updateKolaybiSync(userId: string, databaseId: string, patch: KolaybiSyncPatch): Promise<KolaybiSyncView> {
  const row = await requireSync(userId, databaseId);
  const changes: Partial<typeof databaseSync.$inferInsert> = { runAs: userId, enabled: true, failedRuns: 0 };
  if (patch.intervalMinutes !== undefined) {
    changes.intervalMinutes = interval(patch.intervalMinutes);
    changes.nextRunAt = changes.intervalMinutes > 0 ? new Date(Date.now() + changes.intervalMinutes * 60_000) : null;
  }
  let through: string | null = null;
  if (patch.connectionId !== undefined && patch.connectionId !== row.query.connectionId) {
    takeSyncSetup(userId);
    const usable = await usableConnection(userId, patch.connectionId, row.workspaceId);
    if (usable.company.id !== row.query.companyId) throw new JiraError("notFound", "The connection opens another company's books");
    through = usable.row.id;
  }
  for (const each of await groupOf(userId, row.query.group)) {
    await db
      .update(databaseSync)
      .set({ ...changes, ...(through ? { query: sql`${databaseSync.query} || ${JSON.stringify({ connectionId: through })}::jsonb` } : {}) })
      .where(eq(databaseSync.id, each.id));
  }
  if (through) await runGroup(userId, row.query.group);
  return view((await syncOf(databaseId))!, userId);
}

/** Stops syncing one database: it and its rows stay as they are, and so do the group's others. */
export async function stopKolaybiSync(userId: string, databaseId: string) {
  const row = await requireSync(userId, databaseId);
  await db.delete(databaseSync).where(eq(databaseSync.id, row.id));
}

/** createKolaybiSync, which starts the history of what it makes (server/database-changes.ts asSetup). */
export async function createKolaybiSync(...args: Parameters<typeof untrackedCreateKolaybiSync>) {
  return asSetup(() => untrackedCreateKolaybiSync(...args));
}
