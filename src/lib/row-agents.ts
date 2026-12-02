/**
 * Agents working on a row right now, as views show them on its card or line: each agent with a run
 * on the row that waits, works or waits for an owner (server/agents/row-work.ts). Import-free: it is
 * read by every view.
 */
export type RowAgentState = "working" | "queued" | "waiting";

/** An agent at work on a row: its user (what a person value names), name, icon and how its run goes. */
export type RowAgentWork = { userId: string; name: string; icon: string | null; state: RowAgentState };

/** How a run that hasn't ended shows on its row; null for one that ended. */
export function rowAgentState(status: string): RowAgentState | null {
  if (status === "running") return "working";
  if (status === "pending") return "queued";
  if (status === "awaiting_approval") return "waiting";
  return null;
}

const RANK: Record<RowAgentState, number> = { working: 0, waiting: 1, queued: 2 };

/** One entry per agent, the furthest along of its runs on the row winning; working first, then by name. */
export function rowAgents(runs: { userId: string; name: string; icon: string | null; status: string }[]): RowAgentWork[] {
  const byAgent = new Map<string, RowAgentWork>();
  for (const run of runs) {
    const state = rowAgentState(run.status);
    if (!state) continue;
    const had = byAgent.get(run.userId);
    if (!had || RANK[state] < RANK[had.state]) byAgent.set(run.userId, { userId: run.userId, name: run.name, icon: run.icon, state });
  }
  return [...byAgent.values()].sort((a, b) => RANK[a.state] - RANK[b.state] || a.name.localeCompare(b.name));
}

/** What one agent's runs on a row used (server/agents/row-work.ts rowAgentSpend). */
export type RowAgentSpend = { userId: string; name: string; icon: string | null; runs: number; inputTokens: number; outputTokens: number; costUsd: number };
