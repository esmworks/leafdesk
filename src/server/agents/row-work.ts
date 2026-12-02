/**
 * Which agents work on which rows of a database now (lib/row-agents.ts): the runs on a row
 * (an automation's, a request's, an assignment's: their source names the row and its database)
 * that wait, work or wait for an owner. Views read it with the rows (actions/databases.ts
 * loadDatabaseAction), only for rows the viewer was given; the worker tells open views when a row's
 * run starts or ends (run.ts `rowRunMoved`), which reload it. And what agents spent on one row, from
 * the runs kept (AGENT_RUN_HISTORY_DAYS), for the row's activity.
 */
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentRun, workspaceAgent } from "@/db/schema";
import { AGENT_RUN_HISTORY_DAYS } from "@/lib/agents";
import { rowAgents, type RowAgentSpend, type RowAgentWork } from "@/lib/row-agents";
import { pageAccessOf } from "@/server/access";
import { getCollab } from "@/server/collab/bridge";
import { agentLevels } from "./sharing";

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

/**
 * What each agent's runs on the row kept now (the last AGENT_RUN_HISTORY_DAYS) used, for someone who
 * may open the row: only agents they may use, whose month's usage they may read already
 * (usage.ts agentUsageMonths); none for a guest. Runs still going count what they used so far.
 */
export async function rowAgentSpend(userId: string, rowId: string): Promise<{ days: number; agents: RowAgentSpend[] }> {
  const days = AGENT_RUN_HISTORY_DAYS;
  const { page: row, level } = await pageAccessOf(userId, rowId);
  if (!row || level === "none") return { days, agents: [] };
  const spent = await db
    .select({
      agentId: workspaceAgent.id,
      userId: workspaceAgent.userId,
      name: workspaceAgent.name,
      icon: workspaceAgent.icon,
      runs: sql<number>`count(*)::int`,
      inputTokens: sql<number>`coalesce(sum((${agentRun.usage}->>'inputTokens')::bigint), 0)::float8`,
      outputTokens: sql<number>`coalesce(sum((${agentRun.usage}->>'outputTokens')::bigint), 0)::float8`,
      costUsd: sql<number>`coalesce(sum((${agentRun.usage}->>'costUsd')::numeric), 0)::float8`,
    })
    .from(agentRun)
    .innerJoin(workspaceAgent, eq(workspaceAgent.id, agentRun.agentId))
    // As agent_run_row_idx is written, so the row's runs are found by it.
    .where(and(sql`${agentRun.source}->>'rowId' = ${rowId}`, sql`${agentRun.source}->>'rowId' is not null`, isNotNull(agentRun.agentId), eq(agentRun.workspaceId, row.workspaceId)))
    .groupBy(workspaceAgent.id)
    .orderBy(desc(sql`count(*)`));
  if (!spent.length) return { days, agents: [] };
  const levels = await agentLevels(userId, row.workspaceId, spent.map((s) => s.agentId));
  return { days, agents: spent.filter((s) => (levels.get(s.agentId) ?? "none") !== "none").map(({ agentId: _agentId, ...rest }) => rest) };
}
