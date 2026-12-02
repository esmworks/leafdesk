// Client-safe: messages written to an agent while it answers (lib/agent-chat.ts). They wait with
// the conversation (`conversation.queue`), at most MAX_QUEUED, and when the answer ends
// (however it ends, server/agents/chat-store.ts closeChatTurn) they go together as the next turn:
// one run whose prompt is each of them in order, kept in the conversation one by one. Those written
// in the app's same session join the answer under way between its steps instead (joiningRun).

import { uniqueAttachmentName } from "./chat-attachments";
import type { AgentChatFileIn, AgentChatMessageRecord, AgentChatQueuedRecord, AgentChatQueuedView } from "./agent-chat";

/** Messages that may wait for an answer, at most. */
export const MAX_QUEUED = 5;

/** A run's prompt for messages that go as one turn: each in order, a blank line apart. */
export const turnPrompt = (messages: readonly string[]) =>
  messages
    .map((m) => m.trim())
    .filter(Boolean)
    .join("\n\n");

export const queueView = (queue: readonly AgentChatQueuedRecord[]): AgentChatQueuedView[] =>
  queue.map((q) => ({ id: q.id, content: q.content, at: q.at, files: (q.files ?? []).map((f) => ({ name: f.name, size: f.size })) }));

/**
 * The turn the queued messages make once the answer before them ends at `at` (ms): each as a
 * question of the run `runId`, a moment after the answer and in order; the run's prompt and files
 * (named apart from one another); whether a connected app sent one (the run is then one from an
 * app: no mail tools), whether the Telegram, Slack or Teams bot did (it follows the answer) and whether an app other
 * than those bots did (its words aren't the person's: assistant/dispatch.ts `untainted`); the web session they were
 * all sent from, only when it is one and the same (agents/computer.ts lends the computer only then);
 * and the clock the last one was written on.
 */
export function queuedTurn(queue: readonly AgentChatQueuedRecord[], runId: string, at: number) {
  const names: string[] = [];
  const files: AgentChatFileIn[] = [];
  const records: AgentChatMessageRecord[] = queue.map((q, i) => {
    const own = (q.files ?? []).map((f) => {
      const name = uniqueAttachmentName(names, f.name);
      names.push(name);
      files.push({ ...f, name });
      return { name, size: f.size };
    });
    return { role: "user", content: q.content, runId, at: new Date(at + 1 + i).toISOString(), ...(own.length ? { files: own } : {}) };
  });
  return {
    records,
    prompt: turnPrompt(queue.map((q) => q.content)),
    files,
    fromApp: queue.some((q) => q.fromApp),
    telegram: queue.some((q) => q.via === "telegram"),
    slack: queue.some((q) => q.via === "slack"),
    teams: queue.some((q) => q.via === "teams"),
    otherApp: queue.some((q) => q.fromApp && !q.via),
    sessionId: queue.length && queue.every((q) => q.sessionId && q.sessionId === queue[0].sessionId) ? queue[0].sessionId : undefined,
    timeZone: queue.findLast((q) => q.timeZone)?.timeZone,
  };
}

/**
 * A conversation's records with each turn's questions as one (messages that waited in the queue
 * share their run): what the model's history pairs with the answer.
 */
export function mergeTurnQuestions<T extends Pick<AgentChatMessageRecord, "role" | "content" | "runId" | "files" | "summary">>(records: readonly T[]): T[] {
  const out: T[] = [];
  for (const record of records) {
    const last = out.at(-1);
    if (last && record.role === "user" && last.role === "user" && last.runId === record.runId && !record.summary && !last.summary) {
      const files = [...(last.files ?? []), ...(record.files ?? [])];
      out[out.length - 1] = { ...last, content: turnPrompt([last.content, record.content]), ...(files.length ? { files } : {}) };
    } else out.push(record);
  }
  return out;
}

/** What a chat run came from, as far as joining it goes (lib/agents.ts AgentRunSource, kind `chat`). */
type JoinableSource = { fromApp?: boolean; telegram?: true; slack?: true; teams?: true; otherApp?: true; sessionId?: string };

/**
 * How many of the queue's first messages join the answer under way between its steps
 * (agents/run.ts), instead of waiting for it to end: only to an answer asked in the app, the messages
 * at the queue's head written there in the same web session, with no files (a run reads its files as
 * it starts). The first that doesn't, and all after it, keep waiting, so the order holds.
 */
export function joiningRun(queue: readonly AgentChatQueuedRecord[], source: JoinableSource): number {
  if (source.fromApp || source.telegram || source.slack || source.teams || source.otherApp) return 0;
  let n = 0;
  for (const q of queue) {
    if (q.fromApp || q.via || q.files?.length || (q.sessionId ?? null) !== (source.sessionId ?? null) || !q.content.trim()) break;
    n++;
  }
  return n;
}

/** What the model reads of messages that joined its work: after the results it waited for. */
export const joinedPrompt = (messages: readonly string[]) =>
  `The person wrote this while you were working. Take it into account from here on; it may change what they want:\n\n${turnPrompt(messages)}`;
