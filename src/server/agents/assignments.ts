/**
 * Assigning a row to an agent: a member who names one of the workspace's agents in a row's person
 * property (agents they may use, offered there beside people: external-people.ts) queues a run of
 * it on that row, as if they had asked for it (source `request`, via `assigned`, held to their
 * access as well as the agent's; lib/agent-assignments.ts gives its task). The agent works like a
 * teammate the row was given to: it may change the row and comment on it.
 *
 * Only a person's own write starts runs: agents' writes (the agent moving its own row along),
 * automations' and syncs' don't, so nothing loops. A name kept or taken off starts nothing, and
 * neither does a paused or archived agent, AI turned off, the agent's month used up or
 * MAX_ASSIGNED_RUNS of its assigned runs waiting: the row keeps the name and the agent can be
 * asked again by assigning it anew. An outside agent (agents/external.ts) runs elsewhere and reads
 * its assigned rows itself.
 *
 * Called after every row write (databases.ts afterRowWrites); it never throws into the write.
 */
import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentRun, page, workspaceAgent } from "@/db/schema";
import { hasAgentLevel } from "@/lib/agent-sharing";
import { assignedTask, MAX_ASSIGNED_RUNS, MAX_ASSIGNED_STARTS, newlyNamed } from "@/lib/agent-assignments";
import { findMembership, isGuest } from "@/server/access";
import { aiAvailable } from "@/server/ai-writing";
import { recordAudit } from "@/server/audit";
import { redactError } from "@/lib/redact";
import { runningAutomation } from "@/server/automations/queue";
import { runningSync } from "@/server/sync-writes";
import { startTriggered } from "@/server/triggers";
import { kickAgents } from "./kick";
import { agentLevels } from "./sharing";
import { overMonthlyLimit } from "./usage";
import { isAgentUser } from "./users";

type Change = { rowId: string; before: Record<string, unknown>; after: Record<string, unknown> };
type PersonProperty = { id: string; name: string };

/** SQL: an agent's runs that assignments started. */
export const assignedRuns = sql`(${agentRun.source}->>'kind' = 'request' and ${agentRun.source}->>'via' = 'assigned')`;

/** Starts the runs of the agents `actorId`'s write newly named in `properties` (the database's person properties). */
export async function startAssignedAgents(actorId: string | null, databaseId: string, properties: PersonProperty[], changes: Change[]): Promise<void> {
  if (!actorId || !properties.length || runningAutomation() || runningSync()) return;
  const named = newlyNamed(changes, properties.map((p) => p.id));
  if (!named.length) return;
  try {
    await start(actorId, databaseId, properties, named);
  } catch (error) {
    console.error("[agents] could not start the runs of agents assigned to rows", redactError(error));
  }
}

async function start(actorId: string, databaseId: string, properties: PersonProperty[], named: ReturnType<typeof newlyNamed>) {
  const agents = await db
    .select({
      id: workspaceAgent.id,
      userId: workspaceAgent.userId,
      name: workspaceAgent.name,
      workspaceId: workspaceAgent.workspaceId,
      monthlyTokenLimit: workspaceAgent.monthlyTokenLimit,
      reportsTo: workspaceAgent.reportsTo,
      viaManagerOnly: workspaceAgent.viaManagerOnly,
    })
    .from(workspaceAgent)
    .where(
      and(
        inArray(workspaceAgent.userId, [...new Set(named.map((n) => n.userId))]),
        eq(workspaceAgent.kind, "internal"),
        eq(workspaceAgent.enabled, true),
        isNull(workspaceAgent.archivedAt),
      ),
    );
  if (!agents.length) return;
  const workspaceId = agents[0].workspaceId;
  // An agent's own write (or another agent's) assigns nothing: it isn't someone asking.
  if (await isAgentUser(actorId)) return;
  const membership = await findMembership(actorId, workspaceId);
  if (!membership || isGuest(membership.role)) return;
  const levels = await agentLevels(actorId, workspaceId, agents.map((a) => a.id), membership.role);
  // As the comments' @ menu offers them (mentions.ts): one that works only through its manager is
  // assigned only by those who may edit it.
  const mayAssign = (a: (typeof agents)[number]) => {
    const level = levels.get(a.id) ?? "none";
    return level !== "none" && !(a.viaManagerOnly && a.reportsTo && !hasAgentLevel(level, "edit"));
  };
  const byUser = new Map(agents.filter((a) => a.workspaceId === workspaceId && mayAssign(a)).map((a) => [a.userId, a]));
  const wanted = named.filter((n) => byUser.has(n.userId)).slice(0, MAX_ASSIGNED_STARTS);
  if (!wanted.length || !(await aiAvailable(workspaceId))) return;
  // Live rows of the database, not templates.
  const rows = await db
    .select({ id: page.id })
    .from(page)
    .where(
      and(
        inArray(page.id, [...new Set(wanted.map((w) => w.rowId))]),
        eq(page.parentId, databaseId),
        eq(page.workspaceId, workspaceId),
        isNull(page.archivedAt),
        eq(page.isTemplate, false),
        eq(page.inTemplate, false),
      ),
    );
  const live = new Set(rows.map((r) => r.id));
  const nameOf = new Map(properties.map((p) => [p.id, p.name]));
  const overLimit = new Map<string, boolean>();
  let started = 0;
  for (const { rowId, userId, propertyId } of wanted) {
    const agent = byUser.get(userId)!;
    if (!live.has(rowId)) continue;
    if (!overLimit.has(agent.id)) overLimit.set(agent.id, await overMonthlyLimit(agent));
    if (overLimit.get(agent.id)) continue;
    const runId = await db.transaction(async (tx) => {
      // Counted and queued under a lock on the agent, so assignments at the same moment can't all pass.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`agent_assigned:${agent.id}`}))`);
      const [waiting] = await tx
        .select({ n: count() })
        .from(agentRun)
        .where(and(eq(agentRun.agentId, agent.id), inArray(agentRun.status, ["pending", "running", "awaiting_approval"]), assignedRuns));
      if ((waiting?.n ?? 0) >= MAX_ASSIGNED_RUNS) return null;
      // Named again while its run on the row still waits or works: that run is the one.
      const [open] = await tx
        .select({ id: agentRun.id })
        .from(agentRun)
        .where(and(eq(agentRun.agentId, agent.id), inArray(agentRun.status, ["pending", "running", "awaiting_approval"]), assignedRuns, sql`${agentRun.source}->>'rowId' = ${rowId}`))
        .limit(1);
      if (open) return null;
      const { run, started: fresh } = await startTriggered({
        target: { agentId: agent.id },
        workspaceId,
        source: { kind: "request", requestedBy: actorId, via: "assigned", rowId, databaseId },
        context: { actorId },
        prompt: assignedTask(nameOf.get(propertyId) ?? ""),
        tx,
      });
      return fresh ? run.id : null;
    });
    if (!runId) continue;
    started += 1;
    await recordAudit({
      workspaceId,
      actorId,
      action: "agent.run_requested",
      target: { type: "user", id: agent.userId, label: agent.name },
      details: { name: agent.name, runId, rowId, assigned: true },
    });
  }
  if (started) kickAgents();
}
