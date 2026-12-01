/**
 * Keeping an agent's work good (server/agents/feedback.ts and evals.ts): what people think of its
 * runs, its tests and the runs of those tests on its instructions now, a draft or a saved version.
 * Pure: shared by the server and the settings page.
 */

/** What a person thought of a run. */
export const AGENT_RUN_RATINGS = ["good", "bad"] as const;
export type AgentRunRating = (typeof AGENT_RUN_RATINGS)[number];
export const isAgentRunRating = (value: unknown): value is AgentRunRating => (AGENT_RUN_RATINGS as readonly unknown[]).includes(value);

/** The longest note a rating keeps. */
export const MAX_FEEDBACK_NOTE = 1000;
/** How far back the agent's feedback summary counts. */
export const FEEDBACK_DAYS = 30;
/** Notes of bad runs the summary lists at most. */
export const FEEDBACK_NOTES_SHOWN = 10;

/** A run's feedback as its viewer sees it: theirs, and how many rated it each way. */
export type AgentRunFeedbackView = { mine: AgentRunRating | null; note: string; good: number; bad: number };

/** What people thought of the agent's runs in the last FEEDBACK_DAYS, for those who edit it. */
export type AgentFeedbackSummary = {
  good: number;
  bad: number;
  /** The newest notes on runs rated bad. */
  notes: { runId: string; byName: string; note: string; at: string }[];
};

// ------------------------------------------------------------------------------------- tests

/** Tests an agent may have. */
export const MAX_EVAL_CASES = 30;
export const MAX_EVAL_NAME = 120;
export const MAX_EVAL_INPUT = 6000;
export const MAX_EVAL_CRITERIA = 2000;
/** Test runs kept per agent; older ones are deleted as new ones start. */
export const EVAL_RUNS_KEPT = 20;
/** The longest answer of a test that is kept. */
export const MAX_EVAL_OUTPUT = 8000;

/** Which instructions a test run answers with. */
export type AgentEvalTarget = { kind: "current" } | { kind: "draft" } | { kind: "version"; number: number };

export function parseEvalTarget(value: unknown): AgentEvalTarget | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (v.kind === "current" || v.kind === "draft") return { kind: v.kind };
  if (v.kind === "version" && Number.isInteger(v.number) && (v.number as number) >= 1) return { kind: "version", number: v.number as number };
  return null;
}

/** `pass`/`fail`: the judge's verdict; `unjudged`: the test has no criteria, a person reads the answer; `error`: no answer. */
export type AgentEvalVerdict = "pass" | "fail" | "unjudged" | "error";

export type AgentEvalResult = { caseId: string; name: string; output: string; verdict: AgentEvalVerdict; reason: string };

export type AgentEvalCaseView = { id: string; name: string; input: string; criteria: string };

export type AgentEvalRunView = {
  id: string;
  target: AgentEvalTarget;
  status: "running" | "done" | "failed";
  results: AgentEvalResult[];
  total: number;
  passed: number;
  error: string | null;
  startedBy: string | null;
  createdAt: string;
  finishedAt: string | null;
};

/** An editor's draft of the agent's instructions, if any. */
export type AgentDraftView = { instructions: string; updatedAt: string; byName: string | null } | null;

/** A test as an editor wrote it, trimmed and checked; `null` with the reason it can't be kept. */
export function checkEvalCase(input: { name?: unknown; input?: unknown; criteria?: unknown }):
  | { ok: true; value: { name: string; input: string; criteria: string } }
  | { ok: false; reason: "evalInput" | "evalInputLength" | "evalNameLength" | "evalCriteriaLength" } {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const task = typeof input.input === "string" ? input.input.trim() : "";
  const criteria = typeof input.criteria === "string" ? input.criteria.trim() : "";
  if (!task) return { ok: false, reason: "evalInput" };
  if (task.length > MAX_EVAL_INPUT) return { ok: false, reason: "evalInputLength" };
  if (name.length > MAX_EVAL_NAME) return { ok: false, reason: "evalNameLength" };
  if (criteria.length > MAX_EVAL_CRITERIA) return { ok: false, reason: "evalCriteriaLength" };
  return { ok: true, value: { name, input: task, criteria } };
}

/**
 * The judge's answer read: JSON `{"pass": boolean, "reason": string}`, alone or in a code fence or
 * among other words. Null when no such object is found.
 */
export function parseVerdict(text: string): { pass: boolean; reason: string } | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    if (typeof value.pass !== "boolean") return null;
    return { pass: value.pass, reason: typeof value.reason === "string" ? value.reason.trim().slice(0, 1000) : "" };
  } catch {
    return null;
  }
}

/** How many of a run's results passed, and whether every one was judged. */
export function tally(results: AgentEvalResult[]): { passed: number; judged: boolean } {
  return { passed: results.filter((r) => r.verdict === "pass").length, judged: results.every((r) => r.verdict === "pass" || r.verdict === "fail") };
}

/** A run's task in words, to start a test from (what the person asked; empty when the viewer can't read it). */
export function runTaskText(run: {
  request: { task: string } | null;
  chat: { message: string } | null;
  schedule: { task: string } | null;
  mention: { task: string } | null;
  channel: { task: string } | null;
  handoff: { task: string } | null;
}): string {
  return (run.request?.task || run.chat?.message || run.schedule?.task || run.mention?.task || run.channel?.task || run.handoff?.task || "").trim().slice(0, MAX_EVAL_INPUT);
}
