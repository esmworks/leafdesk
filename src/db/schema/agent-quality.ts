import { boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { AgentEvalResult, AgentEvalTarget, AgentRunRating } from "@/lib/agent-quality";
import { agentRun, workspaceAgent } from "./agents";
import { workspace } from "./app";
import { user } from "./auth";

/**
 * What a person who sees a run thought of it (server/agents/feedback.ts): good or bad, with a note
 * saying why. One per run and person; it goes with the run, which is kept AGENT_RUN_HISTORY_DAYS.
 */
export const agentRunFeedback = pgTable(
  "agent_run_feedback",
  {
    runId: text("run_id")
      .notNull()
      .references(() => agentRun.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => workspaceAgent.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    rating: text("rating").$type<AgentRunRating>().notNull(),
    note: text("note").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.userId] }),
    index("agent_run_feedback_agent_idx").on(t.agentId, t.updatedAt),
    check("agent_run_feedback_rating_check", sql`${t.rating} in ('good', 'bad')`),
  ],
);

/**
 * Instructions an editor is trying out before everyone's runs get them (server/agents/evals.ts):
 * the agent's tests can run on them beside the instructions now, and publishing saves them as the
 * agent's instructions (a version like any change) and drops the draft. Kept apart from the agent's
 * row, so versions, copies and restores never carry a draft.
 */
export const agentDraft = pgTable("agent_draft", {
  agentId: text("agent_id")
    .primaryKey()
    .references(() => workspaceAgent.id, { onDelete: "cascade" }),
  instructions: text("instructions").notNull(),
  updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A test of an agent (server/agents/evals.ts): a task as someone would give it, and what a good
 * answer does, in words. Those who can edit the agent write them; a test run answers each with the
 * agent's instructions and skills and has a model judge the answer against `criteria`.
 */
export const agentEvalCase = pgTable(
  "agent_eval_case",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    agentId: text("agent_id")
      .notNull()
      .references(() => workspaceAgent.id, { onDelete: "cascade" }),
    name: text("name").notNull().default(""),
    input: text("input").notNull(),
    criteria: text("criteria").notNull().default(""),
    /** Order in the list, from 0. */
    position: integer("position").notNull().default(0),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("agent_eval_case_agent_idx").on(t.agentId, t.position)],
);

/**
 * One run of an agent's tests against a setup of its instructions (`target`): the instructions now,
 * the draft, or a saved version. `results` holds each test's answer and verdict as it comes in,
 * `updatedAt` when the last came; a run left `running` by a stopped server reads as failed
 * (evals.ts STALE_MS). One runs at a time per agent.
 */
export const agentEvalRun = pgTable(
  "agent_eval_run",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    agentId: text("agent_id")
      .notNull()
      .references(() => workspaceAgent.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    target: jsonb("target").$type<AgentEvalTarget>().notNull(),
    status: text("status").$type<"running" | "done" | "failed">().notNull().default("running"),
    results: jsonb("results").$type<AgentEvalResult[]>().notNull().default([]),
    total: integer("total").notNull().default(0),
    passed: integer("passed").notNull().default(0),
    /** Whether every test had criteria a model judged by (otherwise some answers wait for a person's eye). */
    judged: boolean("judged").notNull().default(true),
    error: text("error"),
    startedBy: text("started_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agent_eval_run_agent_idx").on(t.agentId, t.createdAt),
    uniqueIndex("agent_eval_run_running_idx").on(t.agentId).where(sql`${t.status} = 'running'`),
    check("agent_eval_run_status_check", sql`${t.status} in ('running', 'done', 'failed')`),
  ],
);
