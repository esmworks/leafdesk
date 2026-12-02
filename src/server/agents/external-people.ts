/**
 * Agents as the people a person property can name: they are teammates that get assigned work,
 * though their users aren't people (workspacePeople leaves agents out). Naming one of the
 * workspace's own agents starts its run on the row (assignments.ts); an outside agent (kind
 * `external`, see external.ts) reads the rows assigned to it itself. Offered, and accepted in a
 * value, never to guests: one of the workspace's own agents only to those who may edit it, since
 * naming it asks it for a run (only they do, run.ts); an outside agent to anyone who may use it
 * (any level on it, as its @ mention in comments is; one that works only through its manager, to
 * those who may edit it).
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { workspaceAgent } from "@/db/schema";
import { hasAgentLevel } from "@/lib/agent-sharing";
import { agentLevels } from "./sharing";

export type AgentPerson = { id: string; name: string; icon: string | null };

/** The workspace's live agents `userId` may assign rows to, by name; their user ids are what a person value holds. */
export async function agentPeople(userId: string, workspaceId: string): Promise<AgentPerson[]> {
  const rows = await db
    .select({
      agentId: workspaceAgent.id,
      kind: workspaceAgent.kind,
      id: workspaceAgent.userId,
      name: workspaceAgent.name,
      icon: workspaceAgent.icon,
      reportsTo: workspaceAgent.reportsTo,
      viaManagerOnly: workspaceAgent.viaManagerOnly,
    })
    .from(workspaceAgent)
    .where(and(eq(workspaceAgent.workspaceId, workspaceId), eq(workspaceAgent.enabled, true), isNull(workspaceAgent.archivedAt)))
    .orderBy(asc(workspaceAgent.name));
  if (!rows.length) return [];
  const levels = await agentLevels(userId, workspaceId, rows.map((r) => r.agentId));
  return rows
    .filter((r) => {
      const level = levels.get(r.agentId) ?? "none";
      if (r.kind === "internal") return hasAgentLevel(level, "edit");
      return level !== "none" && !(r.viaManagerOnly && r.reportsTo && !hasAgentLevel(level, "edit"));
    })
    .map(({ id, name, icon }) => ({ id, name, icon }));
}
