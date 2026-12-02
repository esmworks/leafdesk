import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, doublePrecision, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, type AnyPgColumn } from "drizzle-orm/pg-core";
import type {
  AgentAccessLevel,
  AgentKind,
  AgentModel,
  AgentPendingCall,
  AgentRowChanges,
  AgentRunCode,
  AgentRunContext,
  AgentRunSource,
  AgentRunStatus,
  AgentRunUsage,
  AgentStepRecord,
  ApprovalDecision,
  RunSource,
} from "@/lib/agents";
import { conversation, type ChatStepRecord } from "./ai";
import type { ChatMode, ChatThinking } from "@/lib/ai-chat";
import type { MailTriggerFilters } from "@/lib/agent-mail-trigger";
import type { AgentHelpersMode } from "@/lib/agent-team";
import type { AgentShareLevel } from "@/lib/agent-sharing";
import type { QuietHours } from "@/lib/quiet-hours";
import { apiToken } from "./api-tokens";
import { page, workspace, workspaceMember } from "./app";
import { user } from "./auth";
import { memberGroup } from "./groups";
import { mailbox } from "./mail";

/**
 * A paused run's conversation and counters. `messages` are the model's conversation as sent
 * (server/ai's AiMessage); `queue` the tool calls of the last turn not yet answered, the first
 * one waiting for approval; `decision` an owner's answer to it, set when the run is taken again;
 * `webFound` the addresses its web searches returned.
 */
export type AgentRunState = {
  messages: unknown[];
  queue: { id: string; name: string; arguments: Record<string, unknown> }[];
  rounds: number;
  writes: number;
  externalChars: number;
  webFound?: string[];
  /** It read email (agents/mail.ts): from then on it only reads pages and drafts email. */
  mailRead?: boolean;
  /** It, or its conversation before it, read files on the person's computer (lib/local-reads.ts): from then on nothing goes out. */
  localRead?: boolean;
  /** `always`: an AI chat's yes, and don't ask again in this answer. */
  decision?: { decision: ApprovalDecision | "always"; userId: string; note?: string };
  /**
   * An AI chat's run (server/ai-chat.ts): where its question sits in `messages`, the sources it may
   * cite (server/ai-tools.ts Registry), its steps so far, what its turns cost, the model that
   * answered, and when it started (ms).
   */
  chat?: { question: number; sources: unknown[]; steps: ChatStepRecord[]; spentUsd: number; answeredBy: string | null; startedAt: number };
  /**
   * An AI chat's run (source `assistant`): what it may change now. It starts as the person chose
   * and turns from `auto` to `ask` once the run read words no one in the conversation wrote.
   */
  mode?: ChatMode;
  /**
   * An AI chat's run: the kinds of change, in their places, that "yes, and don't ask again" covers
   * after words from outside, when it can't turn the mode `auto` (chat-dispatch.ts alikeKey).
   */
  alike?: string[];
};

/**
 * An agent of a workspace (see lib/agents.ts and server/agents). It acts as its own user (`userId`,
 * a bot user that can't sign in, a guest of the workspace), so it sees only the pages shared with
 * it and its changes show its name. Agents aren't deleted, only archived: their user stays, so
 * what they did keeps their name.
 */
export const workspaceAgent = pgTable(
  "workspace_agent",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    /** The agent's own user. */
    userId: text("user_id")
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    icon: text("icon"),
    description: text("description").notNull().default(""),
    /**
     * `external`: an agent outside Leafdesk (Claude Code, Cursor, any MCP client) that works as a teammate: it
     * has this user and sharing like the others but never runs here (see server/agents/external.ts). Never changes.
     */
    kind: text("kind").$type<AgentKind>().notNull().default("internal"),
    instructions: text("instructions").notNull().default(""),
    /** Paused agents don't run; their queued runs end as `agentDisabled`. */
    enabled: boolean("enabled").notNull().default(true),
    /** Whether its runs may read public web pages (and search the web, where the server has a search service). */
    webAccess: boolean("web_access").notNull().default(false),
    /** Addresses its runs may send email to, from the mailbox of the person a run works for (lib/agent-mail.ts). */
    mailRecipients: text("mail_recipients").array().notNull().default(sql`'{}'::text[]`),
    /** The most tokens its runs may use in a calendar month (UTC); null: no limit (see agent_usage). */
    monthlyTokenLimit: integer("monthly_token_limit"),
    /** Which of the server's models its runs use: "fast" is AI_FAST_MODEL, where the workspace's AI has one. */
    model: text("model").$type<AgentModel>().notNull().default("main"),
    /**
     * How much its model thinks (lib/ai-chat.ts ChatThinking, mapped as the chat maps it:
     * server/ai/thinking-levels.ts). "balanced" is the agent feature's own (features.ts).
     */
    thinking: text("thinking").$type<ChatThinking>().notNull().default("balanced"),
    /** Whether its runs write rows at once or propose the changes for review (lib/agents AGENT_ROW_CHANGES). */
    rowChanges: text("row_changes").$type<AgentRowChanges>().notNull().default("direct"),
    /** When calls an owner's rule lets go without asking wait instead (lib/quiet-hours.ts); null: never. */
    quietHours: jsonb("quiet_hours").$type<QuietHours>(),
    /** The most changes its runs may make in a day, together (agent_daily_change); null: no limit. */
    dailyChangeLimit: integer("daily_change_limit"),
    /** Which other agents it may ask (lib/agent-team.ts): none, those in agent_helper, or all. */
    helpersMode: text("helpers_mode").$type<AgentHelpersMode>().notNull().default("none"),
    /** Who chose "all" last: the agents it may ask are those this person may use, on each run. */
    helpersSetBy: text("helpers_set_by").references(() => user.id, { onDelete: "set null" }),
    /** The agent it reports to, its manager (lib/agent-team.ts); null: none. Archiving the manager clears it. */
    reportsTo: text("reports_to").references((): AnyPgColumn => workspaceAgent.id, { onDelete: "set null" }),
    /** It works only through its manager: reports go there, and people who can't edit it are sent there. */
    viaManagerOnly: boolean("via_manager_only").notNull().default(false),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index("workspace_agent_workspace_idx").on(t.workspaceId),
    index("workspace_agent_reports_to_idx").on(t.reportsTo),
    check("workspace_agent_kind_check", sql`${t.kind} in ('internal', 'external')`),
  ],
);

/**
 * How an external agent (workspace_agent.kind `external`) is told apart from other callers of the MCP
 * server and the REST API: one row per agent, bound either to a person's connected MCP app
 * (`userId` and `clientId`: the pair, never the client alone, as clients of URL ids are shared by
 * everyone) or to one of that person's API tokens (`tokenId`). `boundAt` is when the person
 * allowed it: a consent given again after it ends the binding (see server/agents/external.ts).
 */
export const externalAgentBinding = pgTable(
  "external_agent_binding",
  {
    agentId: text("agent_id")
      .primaryKey()
      .references(() => workspaceAgent.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    /** The person whose app or token it is. */
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The OAuth client of a connected MCP app; null for a token. */
    clientId: text("client_id"),
    /** The API token; null for a connected app. A revoked token deletes the binding. */
    tokenId: text("token_id").references(() => apiToken.id, { onDelete: "cascade" }),
    boundBy: text("bound_by").references(() => user.id, { onDelete: "set null" }),
    boundAt: timestamp("bound_at", { withTimezone: true }).notNull().defaultNow(),
    /** The last time the agent asked for or changed its work, and with which tool. */
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    lastTool: text("last_tool"),
  },
  (t) => [
    index("external_agent_binding_app_idx").on(t.userId, t.clientId),
    index("external_agent_binding_token_idx").on(t.tokenId),
    check("external_agent_binding_kind_check", sql`(${t.clientId} is not null) <> (${t.tokenId} is not null)`),
  ],
);

/**
 * A comment that mentions an external agent and waits for it (agents never run for it here, so no
 * notification exists): it is listed with its work until the agent marks it handled. `key` is
 * `comment:<id>` so a mention recorded twice is one.
 */
export const externalAgentMention = pgTable(
  "external_agent_mention",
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
    pageId: text("page_id")
      .notNull()
      .references(() => page.id, { onDelete: "cascade" }),
    threadId: text("thread_id").notNull(),
    commentId: text("comment_id").notNull(),
    mentionedBy: text("mentioned_by").references(() => user.id, { onDelete: "set null" }),
    /** What the comment said (cut), as data the agent reads. */
    excerpt: text("excerpt").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    handledAt: timestamp("handled_at", { withTimezone: true }),
    handledBy: text("handled_by").references(() => user.id, { onDelete: "set null" }),
  },
  (t) => [
    uniqueIndex("external_agent_mention_comment_idx").on(t.agentId, t.commentId),
    index("external_agent_mention_open_idx").on(t.agentId, t.handledAt),
    index("external_agent_mention_page_idx").on(t.pageId),
  ],
);

/**
 * One time an agent ran: what started it, what it did and how it ended. Runs wait here
 * (`pending`, from `nextAt`) until the agents' worker takes them, so a restart loses nothing.
 * Finished runs are kept AGENT_RUN_HISTORY_DAYS, as the agent's history.
 */
export const agentRun = pgTable(
  "agent_run",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    /** The agent it runs as; null for a person's own AI chat (source `assistant`), which runs as them. */
    agentId: text("agent_id").references(() => workspaceAgent.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    source: jsonb("source").$type<RunSource>().notNull(),
    context: jsonb("context").$type<AgentRunContext>().notNull(),
    /** The task the run was given (an automation action's prompt). */
    prompt: text("prompt").notNull().default(""),
    /**
     * The conversation the trigger that started it joined (server/triggers.ts): a fresh one, the one
     * of its key (a row, an email thread, a schedule) or a chat's own. Only a link: who sees the run
     * is still decided by its `source` (lib/agents.ts ownerSeesRun). Null for runs from before 0186.
     */
    conversationId: text("conversation_id").references((): AnyPgColumn => conversation.id, { onDelete: "set null" }),
    status: text("status").$type<AgentRunStatus>().notNull().default("pending"),
    code: text("code").$type<AgentRunCode>(),
    error: text("error"),
    steps: jsonb("steps").$type<AgentStepRecord[]>().notNull().default([]),
    /** What the agent said at the end; for a schedule's run it ended with finish_run, the reason it gave. */
    answer: text("answer").notNull().default(""),
    /**
     * A schedule's run that found nothing new and changed nothing (finish_run `nothing_new`): it
     * reports to no one, and the chat with the agent folds it to one line.
     */
    quiet: boolean("quiet").notNull().default(false),
    /**
     * A schedule's run: where it left off, for the schedule's next run (server/agents/memory.ts
     * `handoffFor`); each run leaves its own, and only the latest goes on.
     */
    handoff: text("handoff"),
    usage: jsonb("usage").$type<AgentRunUsage>(),
    /** Where a run that waits for approval stands, to go on from there (see server/agents/run). */
    state: jsonb("state").$type<AgentRunState>(),
    /** The call waiting for approval (status `awaiting_approval`; it fails at `nextAt`). */
    pending: jsonb("pending").$type<AgentPendingCall>(),
    /** How many times the worker took the run. */
    attempts: integer("attempts").notNull().default(0),
    nextAt: timestamp("next_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /**
     * A chat run its person stopped while the worker had it but it wasn't answering here (taken a
     * moment ago, or left running by a stopped server): it ends as stopped as it starts
     * (server/agents/run.ts stopRun). Cleared when it parks: what it asks then is a new question.
     */
    stopAskedAt: timestamp("stop_asked_at", { withTimezone: true }),
  },
  (t) => [
    index("agent_run_due_idx").on(t.status, t.nextAt),
    index("agent_run_agent_idx").on(t.agentId, t.createdAt),
    index("agent_run_conversation_idx").on(t.conversationId).where(sql`${t.conversationId} is not null`),
    // Tasks an agent gave others (server/agents/handoff.ts `agent_tasks`), read by the giving agent.
    index("agent_run_task_idx")
      .on(sql`(${t.source}->>'fromAgentId')`, t.createdAt)
      .where(sql`${t.source}->>'kind' = 'handoff' and ${t.source}->>'queued' = 'true'`),
    // Runs on a row (an automation's, a request's, an assignment's): what agents spent on it (server/agents/row-work.ts).
    index("agent_run_row_idx").on(sql`(${t.source}->>'rowId')`).where(sql`${t.source}->>'rowId' is not null`),
    // A person's own AI chat runs without an agent, and only it.
    check("agent_run_agent_check", sql`(${t.agentId} is null) = coalesce(${t.source}->>'kind' = 'assistant', false)`),
  ],
);

/** An agent's run (lib/agents.ts isAgentRun); a person's own AI chat's has no agent. */
export type AgentRunRow = typeof agentRun.$inferSelect & { agentId: string; source: AgentRunSource };

/**
 * What an agent's runs used in a calendar month (UTC), added to after each turn with the model, so
 * a run that fails still counts what it used. Kept AGENT_USAGE_MONTHS, longer than the runs.
 */
export const agentUsage = pgTable(
  "agent_usage",
  {
    agentId: text("agent_id")
      .notNull()
      .references(() => workspaceAgent.id, { onDelete: "cascade" }),
    /** The month's first day. */
    month: date("month").notNull(),
    runs: integer("runs").notNull().default(0),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
    costUsd: doublePrecision("cost_usd").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.agentId, t.month] })],
);

/**
 * The changes an agent's runs made in a day (its quiet hours' day, else UTC's), against its daily
 * limit: each change takes one before it is made (agents/daily-changes.ts). Kept a few days.
 */
export const agentDailyChange = pgTable(
  "agent_daily_change",
  {
    agentId: text("agent_id")
      .notNull()
      .references(() => workspaceAgent.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.agentId, t.day] })],
);

/**
 * A database an automation shared with an agent (edit, so it can change the rows it runs on), as
 * opposed to a share an owner set in the agent's settings: it's taken back once no automation of
 * the database runs the agent, and forgotten when an owner changes or removes the share themselves.
 */
export const agentDatabaseShare = pgTable(
  "agent_database_share",
  {
    agentId: text("agent_id")
      .notNull()
      .references(() => workspaceAgent.id, { onDelete: "cascade" }),
    databaseId: text("database_id")
      .notNull()
      .references(() => page.id, { onDelete: "cascade" }),
    /** The agent's own entry on the database before (view or comment; null: none), given back. */
    previousLevel: text("previous_level").$type<AgentAccessLevel>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.agentId, t.databaseId] })],
);

/**
 * A skill an owner gave an agent: a page whose body the agent follows on every run, after its own
 * instructions (see server/agents/skills.ts). A run uses it only while no one but the workspace's
 * owners may edit the page; otherwise the run leaves it out and says so in its steps.
 */
export const agentSkill = pgTable(
  "agent_skill",
  {
    agentId: text("agent_id")
      .notNull()
      .references(() => workspaceAgent.id, { onDelete: "cascade" }),
    pageId: text("page_id")
      .notNull()
      .references(() => page.id, { onDelete: "cascade" }),
    /** Order in the prompt, from 0. */
    position: integer("position").notNull().default(0),
    addedBy: text("added_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.agentId, t.pageId] }), index("agent_skill_page_idx").on(t.pageId)],
);

/**
 * An agent another agent may ask for help during its runs (see server/agents/handoff.ts): the
 * agent's "Agents it can ask". Both are agents of the same workspace; archiving the helper takes it
 * off every list.
 */
export const agentHelper = pgTable(
  "agent_helper",
  {
    agentId: text("agent_id")
      .notNull()
      .references(() => workspaceAgent.id, { onDelete: "cascade" }),
    helperId: text("helper_id")
      .notNull()
      .references(() => workspaceAgent.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.agentId, t.helperId] }), index("agent_helper_helper_idx").on(t.helperId)],
);

/**
 * Who an agent is shared with (see lib/agent-sharing.ts and server/agents/sharing.ts): a person
 * (`userId`), a group (`groupId`) or, with neither, everyone in the workspace, each at a level.
 * A person's entry points at their membership, so leaving the workspace takes it away; a group's
 * goes with the group. Workspace owners have full access without an entry.
 */
export const agentShare = pgTable(
  "agent_share",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    agentId: text("agent_id")
      .notNull()
      .references(() => workspaceAgent.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id").notNull(),
    userId: text("user_id"),
    groupId: text("group_id"),
    level: text("level").$type<AgentShareLevel>().notNull(),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("agent_share_principal_key").on(t.agentId, t.userId, t.groupId).nullsNotDistinct(),
    index("agent_share_user_idx").on(t.userId),
    index("agent_share_group_idx").on(t.groupId),
    foreignKey({
      name: "agent_share_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [workspace.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_share_member_fk",
      columns: [t.workspaceId, t.userId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_share_group_fk",
      columns: [t.groupId, t.workspaceId],
      foreignColumns: [memberGroup.id, memberGroup.workspaceId],
    }).onDelete("cascade"),
    check("agent_share_level_check", sql`${t.level} in ('full', 'edit', 'interact')`),
    check("agent_share_one_principal", sql`${t.userId} is null or ${t.groupId} is null`),
  ],
);

/**
 * Who may create agents when the workspace's `agentCreation` setting is "chosen": these people and
 * the members of these groups, besides the owners (see server/agents/sharing.ts). An entry goes
 * with the person leaving the workspace or the group being deleted.
 */
export const agentCreator = pgTable(
  "agent_creator",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id").notNull(),
    userId: text("user_id"),
    groupId: text("group_id"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("agent_creator_principal_key").on(t.workspaceId, t.userId, t.groupId).nullsNotDistinct(),
    index("agent_creator_group_idx").on(t.groupId),
    foreignKey({
      name: "agent_creator_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [workspace.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_creator_member_fk",
      columns: [t.workspaceId, t.userId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_creator_group_fk",
      columns: [t.groupId, t.workspaceId],
      foreignColumns: [memberGroup.id, memberGroup.workspaceId],
    }).onDelete("cascade"),
    check("agent_creator_one_principal", sql`(${t.userId} is null) <> (${t.groupId} is null)`),
  ],
);

/**
 * Someone with full access to an agent asking the workspace's owners for a higher monthly token
 * limit (server/agents/limits.ts): it waits (`pending`) until an owner raises the limit to
 * `tokens` or declines; one waits at a time per agent and person.
 */
export const agentLimitRequest = pgTable(
  "agent_limit_request",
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
    requestedBy: text("requested_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The monthly token limit asked for. */
    tokens: integer("tokens").notNull(),
    /** Why, in the asker's words. */
    note: text("note").notNull().default(""),
    status: text("status").$type<"pending" | "approved" | "declined">().notNull().default("pending"),
    decidedBy: text("decided_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [
    index("agent_limit_request_agent_idx").on(t.agentId),
    uniqueIndex("agent_limit_request_pending_idx").on(t.agentId, t.requestedBy).where(sql`${t.status} = 'pending'`),
    check("agent_limit_request_status_check", sql`${t.status} in ('pending', 'approved', 'declined')`),
  ],
);

/**
 * A mailbox its owner opened to an agent (server/agents/mail.ts): the agent's runs that work for
 * them and show what they did to them alone read its mail and save drafts in it. Only the
 * mailbox's owner adds or removes one; the mailbox going takes it away. With `onNewMail`, each new
 * email in its inbox that `filters` take starts a run with `task` (agents/mail-trigger.ts).
 */
export const agentMailbox = pgTable(
  "agent_mailbox",
  {
    agentId: text("agent_id")
      .notNull()
      .references(() => workspaceAgent.id, { onDelete: "cascade" }),
    mailboxId: text("mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    onNewMail: boolean("on_new_mail").notNull().default(false),
    task: text("task").notNull().default(""),
    filters: jsonb("filters").$type<MailTriggerFilters>().notNull().default({ senders: [], subject: "", knownOnly: false }),
    /** When new email last found the hourly or daily limit reached and started no run (lib/agents.ts MAX_MAIL_RUNS_PER_HOUR). */
    limitedAt: timestamp("limited_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.agentId, t.mailboxId] }), index("agent_mailbox_mailbox_idx").on(t.mailboxId)],
);
