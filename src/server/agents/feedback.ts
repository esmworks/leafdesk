/**
 * What people think of an agent's runs (table agent_run_feedback, rules in lib/agent-quality.ts):
 * anyone who sees a run (all of them for those who can edit the agent, their own for those who
 * only interact with it) rates it good or bad, with a note. Those who edit the agent read how the
 * last FEEDBACK_DAYS went and the notes on bad runs, the first place to look when it goes wrong;
 * a bad run can then become one of its tests (evals.ts).
 */
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentRun, agentRunFeedback, user } from "@/db/schema";
import { FEEDBACK_DAYS, FEEDBACK_NOTES_SHOWN, isAgentRunRating, MAX_FEEDBACK_NOTE, type AgentFeedbackSummary, type AgentRunFeedbackView, type AgentRunRating } from "@/lib/agent-quality";
import { AgentError } from "./errors";
import { agentWithLevel } from "./sharing";
import { startedBy } from "./manage";

/** A run of the agent the person sees, finished: only those are rated. */
async function ratableRun(userId: string, agentId: string, runId: string) {
  const { agent, level } = await agentWithLevel(userId, agentId, "interact");
  const [run] = await db
    .select({ id: agentRun.id, status: agentRun.status })
    .from(agentRun)
    .where(and(eq(agentRun.id, runId), eq(agentRun.agentId, agent.id), level === "interact" ? startedBy(userId) : undefined))
    .limit(1);
  if (!run) throw new AgentError("notFound", "Run not found");
  if (run.status !== "done" && run.status !== "failed") throw new AgentError("invalid", "Only a finished run is rated", { reason: "runUnfinished" });
  return { agent, run };
}

/** Rates a run (`rating` null takes the person's rating back); returns the run's feedback as they see it now. */
export async function rateAgentRun(userId: string, agentId: string, runId: string, rating: AgentRunRating | null, note: unknown): Promise<AgentRunFeedbackView> {
  if (rating !== null && !isAgentRunRating(rating)) throw new AgentError("invalid", "Unknown rating", { reason: "rating" });
  const text = typeof note === "string" ? note.trim() : "";
  if (text.length > MAX_FEEDBACK_NOTE) throw new AgentError("invalid", "The note is too long", { reason: "feedbackNote" });
  const { agent, run } = await ratableRun(userId, agentId, runId);
  if (rating === null) {
    await db.delete(agentRunFeedback).where(and(eq(agentRunFeedback.runId, run.id), eq(agentRunFeedback.userId, userId)));
  } else {
    const now = new Date();
    await db
      .insert(agentRunFeedback)
      .values({ runId: run.id, agentId: agent.id, userId, rating, note: text, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({ target: [agentRunFeedback.runId, agentRunFeedback.userId], set: { rating, note: text, updatedAt: now } });
  }
  return (await feedbackOfRuns(userId, [run.id])).get(run.id) ?? { mine: null, note: "", good: 0, bad: 0 };
}

/** The feedback on these runs as `userId` sees it: their own rating and note, and the counts. */
export async function feedbackOfRuns(userId: string, runIds: string[]): Promise<Map<string, AgentRunFeedbackView>> {
  const out = new Map<string, AgentRunFeedbackView>();
  if (!runIds.length) return out;
  const rows = await db
    .select({ runId: agentRunFeedback.runId, userId: agentRunFeedback.userId, rating: agentRunFeedback.rating, note: agentRunFeedback.note })
    .from(agentRunFeedback)
    .where(inArray(agentRunFeedback.runId, runIds));
  for (const row of rows) {
    const view = out.get(row.runId) ?? { mine: null, note: "", good: 0, bad: 0 };
    view[row.rating]++;
    if (row.userId === userId) {
      view.mine = row.rating;
      view.note = row.note;
    }
    out.set(row.runId, view);
  }
  return out;
}

/** How the agent's runs were rated in the last FEEDBACK_DAYS, and the newest notes on bad ones (those who edit it). */
export async function agentFeedbackSummary(userId: string, agentId: string): Promise<AgentFeedbackSummary> {
  const { agent } = await agentWithLevel(userId, agentId, "edit");
  const since = new Date(Date.now() - FEEDBACK_DAYS * 86_400_000);
  const recent = and(eq(agentRunFeedback.agentId, agent.id), gte(agentRunFeedback.updatedAt, since));
  const [counts] = await db
    .select({
      good: sql<number>`count(*) filter (where ${agentRunFeedback.rating} = 'good')`.mapWith(Number),
      bad: sql<number>`count(*) filter (where ${agentRunFeedback.rating} = 'bad')`.mapWith(Number),
    })
    .from(agentRunFeedback)
    .where(recent);
  const notes = await db
    .select({ runId: agentRunFeedback.runId, byName: user.name, note: agentRunFeedback.note, at: agentRunFeedback.updatedAt })
    .from(agentRunFeedback)
    .innerJoin(user, eq(user.id, agentRunFeedback.userId))
    .where(and(recent, eq(agentRunFeedback.rating, "bad"), sql`${agentRunFeedback.note} <> ''`))
    .orderBy(desc(agentRunFeedback.updatedAt))
    .limit(FEEDBACK_NOTES_SHOWN);
  return { good: counts?.good ?? 0, bad: counts?.bad ?? 0, notes: notes.map((n) => ({ ...n, at: n.at.toISOString() })) };
}
