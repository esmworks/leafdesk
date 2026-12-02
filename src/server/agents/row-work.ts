/**
 * Which agents work on which rows of a database now (lib/row-agents.ts): the runs on a row
 * (an automation's, a request's, an assignment's: their source names the row and its database)
 * that wait, work or wait for an owner. Views read it with the rows (actions/databases.ts
 * loadDatabaseAction), only for rows the viewer was given; the worker tells open views when a row's
 * run starts or ends (run.ts `rowRunMoved`), which reload it.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentRun, workspaceAgent } from "@/db/schema";
import { rowAgents, type RowAgentWork } from "@/lib/row-agents";
import { getCollab } from "@/server/collab/bridge";

const OPEN = ["pending", "running", "awaiting_approval"] as const;

/** Per row id of `rowIds` (rows of `databaseId`), the agents at work on it; rows without any are left out. */
export async function agentsOnRows(databaseId: string, rowIds: string[]): Promise<Record<string, RowAgentWork[]>> {
  if (!rowIds.length) return {};
  // Few runs are open at a time (agent_run_due_idx is on the status), so the rows are matched after.
  const runs = await db
    .select({ rowId: sql<string>`${agentRun.source}->>'rowId'`, status: agentRun.status, userId: workspaceAgent.userId, name: workspaceAgent.name, icon: workspaceAgent.icon })
    .from(agentRun)
    .innerJoin(workspaceAgent, eq(workspaceAgent.id, agentRun.agentId))
    .where(and(inArray(agentRun.status, [...OPEN]), sql`${agentRun.source}->>'databaseId' = ${databaseId}`, sql`${agentRun.source}->>'rowId' is not null`));
  const wanted = new Set(rowIds);
  const byRow = new Map<string, typeof runs>();
  for (const run of runs) {
    if (!wanted.has(run.rowId)) continue;
    byRow.set(run.rowId, [...(byRow.get(run.rowId) ?? []), run]);
  }
  const out: Record<string, RowAgentWork[]> = {};
  for (const [rowId, list] of byRow) {
    const shown = rowAgents(list);
    if (shown.length) out[rowId] = shown;
  }
  return out;
}

/**
 * A run on a row started, waits again or ended: open views of its database read their rows again
 * (`db:<id>` "rows", as a row write tells them). Nothing to tell outside the app's server.
 */
export function rowRunMoved(source: unknown) {
  const s = source as { rowId?: unknown; databaseId?: unknown } | null;
  if (!s || typeof s.rowId !== "string" || typeof s.databaseId !== "string") return;
  try {
    getCollab().broadcast(`db:${s.databaseId}`, "rows");
  } catch {}
}
