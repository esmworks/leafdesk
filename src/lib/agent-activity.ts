/**
 * The agents tab's Now list (server/agents/activity.ts, components/sidebar/agent-activity.tsx):
 * the person's runs of the agents they may talk to that wait for them, work or wait their turn, and
 * those that ended in the last hours until they clear them. Pure and client-safe.
 */
import type { AgentRunStatus, AgentRunView } from "./agents";

export type ActivityState = "waiting" | "running" | "queued" | "done" | "failed";

export type AgentActivityItem = {
  runId: string;
  agentId: string;
  /** What the run was asked: the chat's title, the task, the mail's subject; empty when none shows. */
  label: string;
  state: ActivityState;
  /** When it started, or ended for one that did (ISO). */
  at: string;
  /** Where a click goes: the agent's chat for a chat's run, else the run in its settings (for those who may open them) or the agent's page. */
  href: string;
};

/** Ended runs stay this long, until cleared. */
export const ACTIVITY_ENDED_MS = 3 * 60 * 60_000;
/** The most items listed. */
export const ACTIVITY_MAX = 30;

const STATES: Record<AgentRunStatus, ActivityState> = {
  awaiting_approval: "waiting",
  running: "running",
  pending: "queued",
  done: "done",
  failed: "failed",
};

export const activityState = (status: AgentRunStatus): ActivityState => STATES[status];

/** Whether a state is one still going (or waiting for the person). */
export const activityOngoing = (state: ActivityState) => state === "waiting" || state === "running" || state === "queued";

/** A run's line: what it was asked, from whichever source it has. */
export function activityLabel(run: Pick<AgentRunView, "chat" | "request" | "schedule" | "mention" | "channel" | "handoff" | "mail" | "rowTitle">): string {
  const line =
    run.chat?.message || run.request?.task || run.mention?.task || run.channel?.task || run.handoff?.task || run.schedule?.task || run.mail?.subject || run.rowTitle || "";
  return line.replace(/\s+/g, " ").trim().slice(0, 200);
}

const ORDER: Record<ActivityState, number> = { waiting: 0, running: 1, queued: 2, done: 3, failed: 3 };

/** Waiting for the person first, then working, then waiting their turn, then the ended, newest first in each. */
export function sortActivity<T extends AgentActivityItem>(items: T[]): T[] {
  return [...items].sort((a, b) => ORDER[a.state] - ORDER[b.state] || Date.parse(b.at) - Date.parse(a.at));
}

/**
 * Sorted, with a chat's runs (one per message) as one line: the one `sortActivity` puts first, so
 * the chat shows as waiting or working while any of its runs does. `chatOf` names an item's
 * conversation; those with none (requests, schedules, mail …) each keep their own line.
 */
export function oneLinePerChat<T extends AgentActivityItem>(items: T[], chatOf: (item: T) => string | null): T[] {
  const seen = new Set<string>();
  return sortActivity(items).filter((item) => {
    const chat = chatOf(item);
    if (chat === null) return true;
    if (seen.has(chat)) return false;
    seen.add(chat);
    return true;
  });
}

/** The items shown: everything still going, and the ended ones after `clearedAt` (ms; null: none cleared). */
export function shownActivity(items: AgentActivityItem[], clearedAt: number | null): AgentActivityItem[] {
  return items.filter((item) => activityOngoing(item.state) || clearedAt === null || Date.parse(item.at) > clearedAt);
}
