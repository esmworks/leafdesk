/**
 * The agents tab's Now list (rules pure in lib/agent-activity.ts): the runs the person started
 * (startedBy: their chats, requests, mentions, schedules) of the agents they may talk to, those
 * going or waiting for them and those that ended in the last hours, as viewRuns shows runs to them.
 * A chat's runs (one per message) make one line under the conversation's title.
 * Read by the tab (`read("agentActivity")`) while it is open.
 */
import { and, desc, eq, gt, inArray, or } from "drizzle-orm";
import { db } from "@/db";
import { agentRun, conversation } from "@/db/schema";
import { ACTIVITY_ENDED_MS, ACTIVITY_MAX, activityLabel, activityState, oneLinePerChat, type AgentActivityItem } from "@/lib/agent-activity";
import { agentPagePath } from "@/lib/agent-page";
import { agentSettingsPath } from "@/lib/agent-settings";
import { editsAgent, isAgentRun } from "@/lib/agents";
import { AccessError, workspaceOwnerIds } from "@/server/access";
import { listAgents, startedBy, viewRuns } from "./manage";

export async function agentActivity(userId: string, workspaceId: string, now = new Date()): Promise<AgentActivityItem[]> {
  let agents;
  try {
    agents = await listAgents(userId, workspaceId);
  } catch (error) {
    if (error instanceof AccessError) return [];
    throw error;
  }
  if (!agents.length) return [];
  const byId = new Map(agents.map((a) => [a.id, a]));
  const rows = await db
    .select()
    .from(agentRun)
    .where(
      and(
        eq(agentRun.workspaceId, workspaceId),
        inArray(agentRun.agentId, [...byId.keys()]),
        startedBy(userId),
        or(inArray(agentRun.status, ["pending", "running", "awaiting_approval"]), gt(agentRun.finishedAt, new Date(now.getTime() - ACTIVITY_ENDED_MS))),
      ),
    )
    .orderBy(desc(agentRun.createdAt))
    .limit(ACTIVITY_MAX);
  const runs = rows.filter(isAgentRun);
  if (!runs.length) return [];
  const owner = (await workspaceOwnerIds(workspaceId)).includes(userId);
  const views = await viewRuns(userId, runs, { exact: false, owner });
  const chats = [...new Set(runs.flatMap((run) => (run.source.kind === "chat" ? [run.source.conversationId] : [])))];
  const titles = new Map(
    chats.length
      ? (
          await db
            .select({ id: conversation.id, title: conversation.title })
            .from(conversation)
            .where(and(inArray(conversation.id, chats), eq(conversation.userId, userId)))
        ).map((row) => [row.id, row.title.replace(/\s+/g, " ").trim()])
      : [],
  );
  const items = views.flatMap((view, i): (AgentActivityItem & { chat: string | null })[] => {
    const run = runs[i];
    const agent = byId.get(run.agentId);
    if (!agent) return [];
    const state = activityState(view.status);
    const chat = run.source.kind === "chat" ? run.source.conversationId : null;
    return [
      {
        runId: view.id,
        agentId: agent.id,
        label: (chat && titles.get(chat)) || activityLabel(view),
        state,
        at: (state === "done" || state === "failed" ? view.finishedAt : null) ?? view.createdAt,
        href: chat || !editsAgent(agent) ? agentPagePath(workspaceId, agent.id) : agentSettingsPath(workspaceId, agent.id, "runs", view.id),
        chat,
      },
    ];
  });
  return oneLinePerChat(items, (item) => item.chat).map(({ chat: _chat, ...item }) => item);
}
