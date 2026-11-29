/**
 * A shared pipeline set up in one step: a database where anyone adds a request, an agent that does
 * each one and the automation that hands it the requests. A few people look after the agent (its
 * instructions, tests and ratings) and everyone else only adds rows; the board shows where each
 * request is, and whoever asked follows their row (row-follow.ts), so the agent marking it Done
 * reaches them: an automation on that change would never run, as agents' changes start none. Texts come from agentTemplates.json `pipeline` in the language of whoever sets it up.
 *
 * Made in this order, each step through the functions a person's own changes go through (so their
 * checks hold), inside asSetup: the database and its properties, the agent, then the automation
 * (saving it shares the database with the agent). Something failing midway takes back what was
 * made: the agent archived, the database discarded.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { teamspace } from "@/db/schema";
import { fill } from "@/lib/builtin-agents";
import { MAX_AGENT_DESCRIPTION, MAX_AGENT_INSTRUCTIONS, type AgentView } from "@/lib/agents";
import { createAutomation } from "@/server/automations/manage";
import { addProperty, addView } from "@/server/databases";
import { isLocale } from "@/i18n/config";
import { loadMessages } from "@/i18n/messages";
import { asSetup } from "@/server/database-changes";
import { discardDatabase } from "@/server/import/csv";
import { createPage, ENGLISH_SEED_NAMES } from "@/server/pages";
import { builtinAgentTexts } from "./builtin";
import { AgentError } from "./errors";
import { archiveAgent, createAgent } from "./manage";
import { requireAgentCreator } from "./sharing";

export const MAX_PIPELINE_NAME = 80;
/** What the agent does with each request: the heart of its instructions, which have room for the rest. */
export const MAX_PIPELINE_JOB = MAX_AGENT_INSTRUCTIONS - 1_500;

export type PipelineCreated = { agent: AgentView; databaseId: string };

export async function createPipeline(userId: string, workspaceId: string, input: { name?: unknown; job?: unknown }, { locale }: { locale?: string } = {}): Promise<PipelineCreated> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const job = typeof input.job === "string" ? input.job.trim() : "";
  if (!name || name.length > MAX_PIPELINE_NAME) throw new AgentError("invalid", "Name the pipeline", { reason: "pipelineName" });
  if (!job || job.length > MAX_PIPELINE_JOB) throw new AgentError("invalid", "Say what the agent does with each request", { reason: "pipelineJob" });
  await requireAgentCreator(userId, workspaceId);
  const t = (await builtinAgentTexts(locale)).pipeline;

  // In the workspace's default teamspace, which everyone is in: a pipeline is for the team.
  const [shared] = await db
    .select({ id: teamspace.id })
    .from(teamspace)
    .where(and(eq(teamspace.workspaceId, workspaceId), eq(teamspace.access, "default"), isNull(teamspace.archivedAt)))
    .orderBy(asc(teamspace.createdAt))
    .limit(1);
  const actor = { userId };
  // Its own status, not the starter one; the table view named in the setter's language.
  const views = isLocale(locale) ? (await loadMessages(locale)).database.views : null;
  return asSetup(async () => {
    const database = await createPage(actor, {
      workspaceId,
      teamspaceId: shared?.id ?? null,
      kind: "database",
      title: name,
      seedProperties: false,
      ...(views ? { seedNames: { ...ENGLISH_SEED_NAMES, table: views.table } } : {}),
    });
    let agentId: string | null = null;
    try {
      const status = await addProperty(userId, database.id, {
        name: t.status,
        type: "status",
        options: [
          { name: t.todo, group: "todo" },
          { name: t.doing, group: "in_progress" },
          { name: t.review, group: "in_progress" },
          { name: t.done, group: "done" },
        ],
      });
      const result = await addProperty(userId, database.id, { name: t.result, type: "text" });
      await addProperty(userId, database.id, { name: t.requestedBy, type: "created_by" });
      await addView(userId, database.id, { name: t.board, type: "board", config: { groupBy: status.id } });

      const agent = await createAgent(userId, workspaceId, {
        name,
        icon: "⚙️",
        description: job.replace(/\s+/g, " ").slice(0, MAX_AGENT_DESCRIPTION),
        instructions: fill(t.instructions, { database: name, job, result: result.name, status: status.name, done: t.done, review: t.review }),
      });
      agentId = agent.id;
      await createAutomation(userId, database.id, {
        name: fill(t.automation, { agent: name }),
        // Waits until the row has a title: a person adding one in the app types it after.
        trigger: { type: "row_created", filled: true },
        actions: [
          { type: "set_properties", values: { [status.id]: t.doing } },
          { type: "run_agent", agent: agent.id, prompt: t.task },
        ],
      });
      return { agent, databaseId: database.id };
    } catch (error) {
      if (agentId) await archiveAgent(userId, agentId).catch(() => undefined);
      await discardDatabase(database).catch(() => undefined);
      throw error;
    }
  });
}
