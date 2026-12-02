/**
 * Where a chat's runs keep what was said (`conversation` with an agent, see lib/agent-chat.ts): the run
 * reads the conversation before its message, and writes its answer there when it ends, however it
 * ends, with the files it attached; the messages that waited meanwhile (lib/agent-chat-queue.ts)
 * then go as the next turn. Kept apart from chat.ts (the chat's checks and lists), which queues
 * runs: the worker (run.ts) imports this.
 */
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { conversationFile, conversation, agentRun, file } from "@/db/schema";
import type { ChatStepRecord } from "@/db/schema/ai";
import { AGENT_CHAT_HISTORY, agentMessages, type AgentChatAnswerFile, type AgentChatMessageRecord } from "@/lib/agent-chat";
import { joinedPrompt, joiningRun, mergeTurnQuestions, queuedTurn, turnPrompt } from "@/lib/agent-chat-queue";
import { summaryTurn } from "@/lib/agent-chat-summary";
import { readEmail, type AgentRunCode, type AgentStepRecord } from "@/lib/agents";
import { firstLocalRead } from "@/lib/local-reads";
import { redactError, redactText, redactValue } from "@/lib/redact";
import { chatHistory } from "@/server/ai/prompts";
import { startTriggered } from "@/server/triggers";
import { kickAgents } from "./kick";

type Run = Pick<typeof agentRun.$inferSelect, "id" | "source" | "steps">;
type EndedRun = Run & Pick<typeof agentRun.$inferSelect, "agentId" | "workspaceId" | "context">;

/** The steps the people's chat knows how to put into a conversation's history (changes made, connection calls). */
const chatSteps = (steps: AgentStepRecord[] | undefined): ChatStepRecord[] =>
  (steps ?? []).filter((s): s is ChatStepRecord => s.kind !== "comment" && s.kind !== "email" && s.kind !== "tool" && s.kind !== "skill");

/**
 * The conversation before a chat run's message, for the model: whole turns, newest kept first,
 * within `budget` characters, AGENT_CHAT_HISTORY messages at most. In the agent's own chat (no chat
 * id) the person's other runs of the agent in that time (ownRunTurns) come in among them, so that
 * what it did on its own can be talked about. Empty for other runs. `mailRead`: a turn it takes
 * read email (lib/agents.ts readEmail), so the run is held as one that read it; a run sent from a
 * connected app leaves such turns out instead, as it may not have what they say. `localRead`: the
 * conversation, however far back, holds something read on the person's computer
 * (lib/local-reads.ts), so the run sends nothing out; a run sent from a connected app leaves out
 * every turn from the first that did instead.
 */
export async function chatRunHistory(
  run: Run,
  budget: number,
): Promise<{ messages: { role: "user" | "assistant"; content: string }[]; mailRead: boolean; localRead: boolean }> {
  if (run.source.kind !== "chat") return { messages: [], mailRead: false, localRead: false };
  const fromApp = Boolean(run.source.fromApp);
  const [found] = await db
    .select({ messages: conversation.messages, chatId: conversation.chatId, agentId: conversation.agentId })
    .from(conversation)
    .where(eq(conversation.id, run.source.conversationId));
  if (!found) return { messages: [], mailRead: false, localRead: false };
  const messages = agentMessages(found.messages);
  const at = messages.findIndex((m) => m.role === "user" && m.runId === run.id);
  const earlier = at >= 0 ? messages.slice(0, at) : messages;
  const local = firstLocalRead(earlier);
  // Messages that waited in the queue go with their answer as one question.
  const before = mergeTurnQuestions(fromApp && local >= 0 ? earlier.slice(0, local) : earlier).slice(-AGENT_CHAT_HISTORY);
  const turns = before.flatMap((m) => {
    const mail = readEmail(m.steps);
    // A summary the conversation started from: what was said before it.
    if (m.summary) return summaryTurn(m.content).map((t) => ({ ...t, steps: [] as ChatStepRecord[], attachments: undefined, at: m.at, mail }));
    const failed = m.code && !m.content ? "(No answer: the run failed.)" : m.content;
    const attached = m.attached?.length ? `\n\n(You attached the files ${m.attached.map((f) => `"${f.name}"`).join(", ")} to this answer.)` : "";
    // The files' text went to that run only: later ones know their names.
    const attachments = m.files?.map((f) => ({ id: "", name: f.name, contentType: "text/plain", size: f.size }));
    return [{ role: m.role, content: `${failed}${attached}`, steps: chatSteps(m.steps), attachments, at: m.at, mail }];
  });
  const own = found.chatId === null && found.agentId ? await ownRunTurns(found.agentId, run.source.userId, before[0]?.at ?? null, at >= 0 ? messages[at].at : null) : [];
  // Turns stay whole (a question, then its answer): a run that started while one was answered goes after it.
  const units: (typeof turns)[] = [];
  for (const turn of turns) {
    if (turn.role === "user" || !units.length) units.push([turn]);
    else units.at(-1)!.push(turn);
  }
  for (let i = 0; i < own.length; i += 2) units.push(own.slice(i, i + 2));
  const mailed = (unit: typeof turns) => unit.some((t) => t.mail);
  const kept = fromApp ? units.filter((unit) => !mailed(unit)) : units;
  return {
    messages: chatHistory(
      kept.sort((a, b) => a[0].at.localeCompare(b[0].at)).flat(),
      budget,
    ),
    mailRead: kept.some(mailed),
    localRead: !fromApp && local >= 0,
  };
}

/** What the person wrote earlier in a chat run's conversation: the addresses there are theirs to write to (ai-chat-mail.ts). */
export async function chatRunTyped(run: Run): Promise<string[]> {
  if (run.source.kind !== "chat") return [];
  const [found] = await db.select({ messages: conversation.messages }).from(conversation).where(eq(conversation.id, run.source.conversationId));
  return agentMessages(found?.messages ?? []).filter((m) => m.role === "user" && m.runId !== run.id).map((m) => m.content);
}

/** Runs of the person's own (other than chats) the history takes, at most. */
const OWN_RUN_TURNS = 5;

/**
 * The agent's finished runs the person started other than by chatting (a schedule they set last, a
 * task they asked for, a comment of theirs that mentioned it), since `from` (or the latest few) and
 * before `until`, each as a turn: what started it, then what it answered. They read with that
 * person's access (or the agent's lower one), as the chat does. Not a mention in a channel: its
 * answer was written over a thread anyone in the channel may have written, and stays there.
 */
async function ownRunTurns(agentId: string, userId: string, from: string | null, until: string | null) {
  const rows = await db
    .select({ source: agentRun.source, prompt: agentRun.prompt, answer: agentRun.answer, steps: agentRun.steps, createdAt: agentRun.createdAt })
    .from(agentRun)
    .where(
      and(
        eq(agentRun.agentId, agentId),
        eq(agentRun.status, "done"),
        sql`(${agentRun.source}->>'scheduledBy' = ${userId} or ${agentRun.source}->>'requestedBy' = ${userId} or ${agentRun.source}->>'mentionedBy' = ${userId})`,
        sql`${agentRun.source}->>'kind' <> 'channel'`,
        from ? sql`${agentRun.createdAt} >= ${from}::timestamptz` : undefined,
        until ? sql`${agentRun.createdAt} < ${until}::timestamptz` : undefined,
      ),
    )
    .orderBy(desc(agentRun.createdAt))
    .limit(OWN_RUN_TURNS);
  return rows
    .filter((r) => r.answer.trim())
    .flatMap((r) => {
      const at = r.createdAt.toISOString();
      const started = r.source.kind === "schedule" ? "on a schedule they set" : r.source.kind === "mention" ? "when they mentioned you in a comment" : "on a task they asked for";
      return [
        { role: "user" as const, content: `(Not a message: you ran ${started}, at ${at}. The task: ${r.prompt.slice(0, 1_000)})`, steps: [], attachments: undefined, at, mail: false },
        { role: "assistant" as const, content: r.answer, steps: chatSteps(r.steps), attachments: undefined, at, mail: readEmail(r.steps) },
      ];
    });
}

/** The files the agent attached to a chat run's answer (`attach_file`), oldest first. */
export async function answerFiles(runId: string): Promise<AgentChatAnswerFile[]> {
  return db
    .select({ id: file.id, name: file.name, size: file.size, contentType: file.contentType })
    .from(conversationFile)
    .innerJoin(file, eq(file.id, conversationFile.fileId))
    .where(eq(conversationFile.runId, runId))
    .orderBy(asc(conversationFile.createdAt));
}

/**
 * The messages waiting for a chat run that join it now, between its steps (lib/agent-chat-queue.ts
 * joiningRun says which): each is kept as a question of this run (`joined`), so the conversation and
 * the model's history read them with the turn's question (and the run's prompt, for a run that
 * starts over), and leaves the queue. Returns what the
 * model reads of them, or null when none join (or the answer was already written). Never throws:
 * the messages then wait for the answer to end, as before.
 */
export async function joinWaitingMessages(run: Pick<EndedRun, "id" | "source">): Promise<string | null> {
  if (run.source.kind !== "chat") return null;
  const source = run.source;
  try {
    return await db.transaction(async (tx) => {
      const [found] = await tx
        .select({ messages: conversation.messages, queue: conversation.queue })
        .from(conversation)
        .where(eq(conversation.id, source.conversationId))
        .for("update");
      if (!found || agentMessages(found.messages).some((m) => m.role === "assistant" && m.runId === run.id)) return null;
      const n = joiningRun(found.queue, source);
      if (!n) return null;
      const taken = found.queue.slice(0, n);
      const now = Date.now();
      const records: AgentChatMessageRecord[] = taken.map((q, i) => ({ role: "user", content: q.content, runId: run.id, joined: true, at: new Date(now + i).toISOString() }));
      await tx
        .update(conversation)
        .set({ messages: sql`${conversation.messages} || ${JSON.stringify(records)}::jsonb`, queue: found.queue.slice(n), updatedAt: new Date(now) })
        .where(eq(conversation.id, source.conversationId));
      // A run that starts over without its saved state (its worker stopped) reads them with its question.
      await tx
        .update(agentRun)
        .set({ prompt: sql`${agentRun.prompt} || ${`\n\n${turnPrompt(taken.map((q) => q.content))}`}` })
        .where(eq(agentRun.id, run.id));
      return joinedPrompt(taken.map((q) => q.content));
    });
  } catch (error) {
    console.error("[agents] could not join waiting messages to a chat run", redactError(error));
    return null;
  }
}

/**
 * Writes a chat run's answer (or that it failed, and why) to its conversation, with the files it
 * attached, once: a run ended twice (its worker stopped as it finished) adds nothing the second
 * time. The messages that waited for it go on at once as the next turn: one run (source `after`
 * this one), each kept as a question of it after the answer. The conversation's row is locked
 * meanwhile, as chat.ts locks it to queue a message, so none slips between. Called before the
 * run's status changes (run.ts finish): once a run reads as ended, its answer and the next turn
 * are there. Never throws: the run's ending is saved either way.
 */
export async function closeChatTurn(run: EndedRun, ending: { answer?: string; code?: AgentRunCode | null; steps?: AgentStepRecord[] }) {
  if (run.source.kind !== "chat") return;
  const source = run.source;
  try {
    // Without its steps (a run that threw), those it saved as it went: `run` holds them as it was claimed.
    const steps = ending.steps ?? (await db.select({ steps: agentRun.steps }).from(agentRun).where(eq(agentRun.id, run.id)))[0]?.steps ?? run.steps;
    const attached = await answerFiles(run.id);
    const next = await db.transaction(async (tx) => {
      const [found] = await tx
        .select({ messages: conversation.messages, queue: conversation.queue })
        .from(conversation)
        .where(eq(conversation.id, source.conversationId))
        .for("update");
      if (!found || agentMessages(found.messages).some((m) => m.role === "assistant" && m.runId === run.id)) return null;
      const now = Date.now();
      const record: AgentChatMessageRecord = {
        role: "assistant",
        content: redactText(ending.answer ?? "").slice(0, 8_000),
        runId: run.id,
        ...(ending.code ? { code: ending.code } : {}),
        steps: redactValue(steps),
        ...(attached.length ? { attached } : {}),
        at: new Date(now).toISOString(),
      };
      let added: AgentChatMessageRecord[] = [record];
      let nextRun: string | null = null;
      // A chat's run is always an agent's (agent_run_agent_check).
      if (found.queue.length && run.agentId) {
        const turn = queuedTurn(found.queue, "", now);
        const zone = turn.timeZone ?? ("timeZone" in run.context ? run.context.timeZone : undefined);
        // The queue's turn, in the conversation locked above: the trigger layer only links it there.
        const { run: queued } = await startTriggered({
          target: { agentId: run.agentId },
          workspaceId: run.workspaceId,
          source: {
            kind: "chat",
            userId: source.userId,
            conversationId: source.conversationId,
            ...(turn.fromApp ? { fromApp: true } : {}),
            after: run.id,
            ...(turn.telegram ? { telegram: true as const } : {}),
            ...(turn.slack ? { slack: true as const } : {}),
            ...(turn.teams ? { teams: true as const } : {}),
            ...(turn.otherApp ? { otherApp: true as const } : {}),
            ...(turn.sessionId ? { sessionId: turn.sessionId } : {}),
          },
          context: { actorId: source.userId, ...(zone ? { timeZone: zone } : {}), ...(turn.files.length ? { files: turn.files } : {}) },
          prompt: turn.prompt,
          conversation: { rule: "fixed", conversationId: source.conversationId },
          tx,
        });
        nextRun = queued.id;
        added = [record, ...turn.records.map((r) => ({ ...r, runId: queued.id }))];
      }
      await tx
        .update(conversation)
        .set({ messages: sql`${conversation.messages} || ${JSON.stringify(added)}::jsonb`, queue: [], updatedAt: new Date(now) })
        .where(eq(conversation.id, source.conversationId));
      return nextRun;
    });
    if (next) kickAgents();
  } catch (error) {
    console.error("[agents] could not keep a chat's answer", redactError(error));
  }
}
