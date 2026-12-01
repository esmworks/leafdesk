"use server";

import { revalidatePath } from "next/cache";
import { getLocale, getTranslations } from "next-intl/server";
import type { ActionResult } from "@/app/actions/workspaces";
import type { AgentAccessLevel, AgentCommentRecord, AgentEmailRecord, AgentHandoffRecord, AgentRunView, AgentSkillRecord, AgentToolRecord } from "@/lib/agents";
import type { ChatStepView } from "@/lib/ai-chat";
import type { RepeatRule } from "@/lib/schedule";
import {
  ANSWER_PROPERTY_TYPES,
  COMPANY_PROPERTY_TYPES,
  FLAG_PROPERTY_TYPES,
  LOG_PROPERTY_TYPES,
  ROUTER_PROPERTY_TYPES,
  type BuiltinAgentSetup,
} from "@/lib/builtin-agents";
import { isDatabaseErrorCode, PropertyValueError } from "@/lib/properties";
import { AccessError } from "@/server/access";
import { isAiError } from "@/server/ai";
import { installBuiltinAgent } from "@/server/agents/builtin";
import { createPipeline } from "@/server/agents/pipeline";
import { agentCreationInfo } from "@/server/agents/creation";
import { createAgentFromDraft, draftAgent, type DraftedAgentInput } from "@/server/agents/draft";
import { duplicateAgent } from "@/server/agents/duplicate";
import {
  AgentError,
  archiveAgent,
  createAgent,
  listAgentAccess,
  listAgentRuns,
  removeAgentAccess,
  restoreAgent,
  setAgentAccess,
  sidebarAgents,
  updateAgent,
  type AgentInput,
} from "@/server/agents/manage";
import { helperChoices } from "@/server/agents/helpers";
import { agentMailboxesOf, setAgentMailbox, setAgentMailTrigger } from "@/server/agents/mail";
import { addAgentCreator, agentCreators, agentSharing, parseShareTarget, removeAgentCreator, removeAgentShare, setAgentShare } from "@/server/agents/sharing";
import { agentGrantSummary } from "@/server/connections/manage";
import type { AgentShareLevel } from "@/lib/agent-sharing";
import { addAgentMemory, deleteAgentMemory, keepAgentMemory, listAgentMemory, undoAgentCorrection, updateAgentMemory } from "@/server/agents/memory";
import { listAgentSchedules, removeAgentSchedule, setAgentSchedule } from "@/server/agents/schedules";
import { listAgentChains, removeAgentChain, runAgentChain, setAgentChain } from "@/server/agents/chains";
import type { AgentChainStep } from "@/lib/agent-chains";
import { addAgentSkill, listAgentSkills, removeAgentSkill } from "@/server/agents/skills";
import { decideLimitRequest, pendingLimitRequest, requestHigherLimit } from "@/server/agents/limits";
import { agentUsageMonths } from "@/server/agents/usage";
import { getAgentVersion, listAgentVersions, restoreAgentVersion } from "@/server/agents/versions";
import { agentFeedbackSummary, feedbackOfRuns, rateAgentRun } from "@/server/agents/feedback";
import {
  deleteAgentEvalCase,
  getAgentDraft,
  listAgentEvalCases,
  listAgentEvalRuns,
  publishAgentDraft,
  saveAgentDraft,
  saveAgentEvalCase,
  startAgentEvalRun,
} from "@/server/agents/evals";
import type { AgentRunFeedbackView, AgentRunRating } from "@/lib/agent-quality";
import { viewStep } from "@/server/ai-chat";
import { getProperties, requireDatabase } from "@/server/databases";
import { requireUserId } from "@/server/session";
import { agentActivity } from "@/server/agents/activity";

// Agents (see server/agents/manage.ts): those who may create them do, and those they are shared
// with (server/agents/sharing.ts) change, pause, archive and share them, choose what they may open
// and read their runs, as their level on each lets them. Expected failures come back translated: Next.js hides thrown
// messages in production.

/** Reasons an `invalid` error names, each with its own message. */
const INVALID_REASONS = ["pipelineName", "pipelineJob", "runUnfinished", "rating", "feedbackNote", "draftLength", "noDraft", "evalInput", "evalInputLength", "evalNameLength", "evalCriteriaLength", "tooManyEvals", "evalTarget", "noEvals", "evalRunning", "name", "icon", "level", "template", "database", "property", "option", "rules", "pages", "limit", "task", "taskLength", "repeat", "helpers", "manager", "managerLoop", "shareLevel", "mailRecipients", "requestTokens", "requestNote", "noLimit", "mailbox", "quietHours", "dailyChangeLimit", "chainName", "chainNameLength", "chainSteps", "chainAgent"] as const;
type InvalidReason = (typeof INVALID_REASONS)[number];
const isInvalidReason = (value: unknown): value is InvalidReason => (INVALID_REASONS as readonly unknown[]).includes(value);

async function fail(error: unknown): Promise<{ ok: false; error: string } | null> {
  const t = await getTranslations();
  // Drafting an agent asks the AI.
  if (isAiError(error)) return { ok: false, error: t(`ai.errors.${error.code}`, { seconds: error.retryAfterMs ? Math.ceil(error.retryAfterMs / 1000) : 0 }) };
  if (error instanceof AgentError) {
    const reason = error.params.reason;
    if (error.code === "invalid" && isInvalidReason(reason)) return { ok: false, error: t(`settings.agents.errors.reasons.${reason}`) };
    return { ok: false, error: t(`settings.agents.errors.${error.code}`, error.params) };
  }
  // Setting up a built-in agent adds properties and an automation: their errors are the database's.
  if (error instanceof PropertyValueError || (error instanceof Error && isDatabaseErrorCode((error as { code?: unknown }).code))) {
    const { code, params } = error as { code?: unknown; params?: Record<string, string> };
    if (isDatabaseErrorCode(code)) return { ok: false, error: t(`database.errors.${code}`, params ?? {}) };
  }
  if (error instanceof AccessError) return { ok: false, error: t("settings.agents.errors.accessDenied") };
  return null;
}

async function run<T>(workspaceId: string, fn: (userId: string) => Promise<T>, { refresh = false } = {}): Promise<ActionResult<T>> {
  const userId = await requireUserId();
  try {
    const data = await fn(userId);
    // The Agents tab lists them from the server.
    if (refresh) revalidatePath(`/w/${workspaceId}/settings`);
    return { ok: true, data };
  } catch (error) {
    const failed = await fail(error);
    if (failed) return failed;
    console.error("[agent action]", error);
    const t = await getTranslations("common");
    return { ok: false, error: t("genericError") };
  }
}

const input = (value: AgentInput): AgentInput => ({
  name: value?.name,
  icon: value?.icon,
  description: value?.description,
  instructions: value?.instructions,
  enabled: value?.enabled,
  webAccess: value?.webAccess,
  mailRecipients: Array.isArray(value?.mailRecipients) ? value.mailRecipients.map(String) : undefined,
  monthlyTokenLimit: value?.monthlyTokenLimit,
  model: value?.model,
  thinking: value?.thinking,
  rowChanges: value?.rowChanges,
  quietHours: value?.quietHours,
  dailyChangeLimit: value?.dailyChangeLimit,
  helperAgentIds: Array.isArray(value?.helperAgentIds) ? value.helperAgentIds.map(String) : undefined,
  helpersMode: value?.helpersMode,
  reportsTo: value?.reportsTo === null ? null : typeof value?.reportsTo === "string" ? value.reportsTo : undefined,
  viaManagerOnly: typeof value?.viaManagerOnly === "boolean" ? value.viaManagerOnly : undefined,
});

/** The agents the sidebar lists (sidebar.tsx), again after something changed. */
export async function sidebarAgentsAction(workspaceId: string) {
  return run(workspaceId, (userId) => sidebarAgents(userId, workspaceId));
}

/** The agents tab's Now list: the person's runs going, waiting or just ended (server/agents/activity.ts). */
export async function agentActivityAction(workspaceId: string) {
  return run(workspaceId, (userId) => agentActivity(userId, workspaceId));
}

/** The chains of agents the person may run, for the sidebar's agents tab (server/agents/chains.ts). */
export async function agentChainsAction(workspaceId: string) {
  return run(workspaceId, (userId) => listAgentChains(userId, workspaceId));
}

/** Adds a chain of agents, or changes one (`chainId`); the chains as they are then. */
export async function setAgentChainAction(
  workspaceId: string,
  chainId: string | null,
  value: { name: string; steps: AgentChainStep[]; repeats: boolean; rule: RepeatRule; timeZone: string },
) {
  return run(workspaceId, async (userId) => {
    await setAgentChain(userId, workspaceId, chainId, { name: value?.name, steps: value?.steps, repeats: value?.repeats, rule: value?.rule, timeZone: value?.timeZone });
    return listAgentChains(userId, workspaceId);
  });
}

export async function removeAgentChainAction(workspaceId: string, chainId: string) {
  return run(workspaceId, async (userId) => {
    await removeAgentChain(userId, workspaceId, chainId);
    return listAgentChains(userId, workspaceId);
  });
}

/** Run now: starts the chain as the person, who gets its report; the chains as they are then. */
export async function runAgentChainAction(workspaceId: string, chainId: string) {
  return run(workspaceId, async (userId) => {
    await runAgentChain(userId, workspaceId, chainId);
    return listAgentChains(userId, workspaceId);
  });
}

/** What the sidebar's New agent needs to open the same dialogs as Settings > Agents. */
export async function agentCreationAction(workspaceId: string) {
  return run(workspaceId, (userId) => agentCreationInfo(userId, workspaceId));
}

export async function createAgentAction(workspaceId: string, value: AgentInput) {
  return run(workspaceId, (userId) => createAgent(userId, workspaceId, input(value)), { refresh: true });
}

/** Changes an agent; `{ enabled }` alone pauses or resumes it. */
export async function updateAgentAction(workspaceId: string, agentId: string, patch: AgentInput) {
  return run(workspaceId, (userId) => updateAgent(userId, agentId, input(patch)), { refresh: true });
}

/** Copies an agent (server/agents/duplicate.ts): the copy, and how much of the setup it left out. */
export async function duplicateAgentAction(workspaceId: string, agentId: string) {
  return run(workspaceId, (userId) => duplicateAgent(userId, String(agentId)), { refresh: true });
}

export async function archiveAgentAction(workspaceId: string, agentId: string) {
  return run(workspaceId, (userId) => archiveAgent(userId, agentId), { refresh: true });
}

export async function restoreAgentAction(workspaceId: string, agentId: string) {
  return run(workspaceId, (userId) => restoreAgent(userId, agentId), { refresh: true });
}

/** The agents an owner may choose from for an agent's "Agents it can ask" (`agentId` null: a new agent), and those it has. */
export async function agentHelperChoicesAction(workspaceId: string, agentId: string | null) {
  return run(workspaceId, (userId) => helperChoices(userId, workspaceId, agentId ? String(agentId) : null));
}

/** Who the agent is shared with, and (for those with full access) who it may be shared with. */
export async function agentSharingAction(workspaceId: string, agentId: string) {
  return run(workspaceId, (userId) => agentSharing(userId, String(agentId)));
}

/** Shares the agent with a person, a group or everyone, at a level; returns the list as it is now. */
export async function setAgentShareAction(workspaceId: string, agentId: string, target: unknown, level: AgentShareLevel) {
  return run(
    workspaceId,
    (userId) => {
      const parsed = parseShareTarget(target);
      if (!parsed) throw new AgentError("notAMember", "Pick a person, a group or everyone");
      return setAgentShare(userId, String(agentId), parsed, level);
    },
    { refresh: true },
  );
}

/** Takes a person, a group or everyone off the agent's list; returns the list as it is now. */
export async function removeAgentShareAction(workspaceId: string, agentId: string, target: unknown) {
  return run(
    workspaceId,
    (userId) => {
      const parsed = parseShareTarget(target);
      if (!parsed) throw new AgentError("notAMember", "Pick a person, a group or everyone");
      return removeAgentShare(userId, String(agentId), parsed);
    },
    { refresh: true },
  );
}

/** For owners: the members and groups the "chosen" setting lets create agents, and those that may be added. */
export async function agentCreatorsAction(workspaceId: string) {
  return run(workspaceId, (userId) => agentCreators(userId, String(workspaceId)));
}

/** A person or a group from untrusted input, for the "chosen" list; null when it names neither. */
function creatorTarget(target: unknown) {
  const parsed = parseShareTarget(target);
  return parsed && parsed.kind !== "everyone" ? parsed : null;
}

/** Lets a member or a group create agents; returns the list as it is now. Owners only. */
export async function addAgentCreatorAction(workspaceId: string, target: unknown) {
  return run(workspaceId, (userId) => {
    const parsed = creatorTarget(target);
    if (!parsed) throw new AgentError("notAMember", "Pick a person or a group");
    return addAgentCreator(userId, String(workspaceId), parsed);
  });
}

/** Takes a member or a group off those who may create agents; returns the list as it is now. Owners only. */
export async function removeAgentCreatorAction(workspaceId: string, target: unknown) {
  return run(workspaceId, (userId) => {
    const parsed = creatorTarget(target);
    if (!parsed) throw new AgentError("notAMember", "Pick a person or a group");
    return removeAgentCreator(userId, String(workspaceId), parsed);
  });
}

/** The connections' tools the agent may use, named, for anyone it is shared with (owners change them in the Connections tab). */
export async function agentGrantSummaryAction(workspaceId: string, agentId: string) {
  return run(workspaceId, (userId) => agentGrantSummary(userId, String(agentId)));
}

export async function listAgentAccessAction(workspaceId: string, agentId: string) {
  return run(workspaceId, (userId) => listAgentAccess(userId, agentId));
}

/** The person's own mailboxes, each with whether the agent reads it (agents/mail.ts). */
export async function agentMailboxesAction(workspaceId: string, agentId: string) {
  return run(workspaceId, (userId) => agentMailboxesOf(userId, String(agentId)));
}

/** Opens one of the person's mailboxes to the agent, or closes it again. */
export async function setAgentMailboxAction(workspaceId: string, agentId: string, mailboxId: string, open: boolean) {
  return run(workspaceId, async (userId) => {
    await setAgentMailbox(userId, String(agentId), String(mailboxId), open === true);
    return agentMailboxesOf(userId, String(agentId));
  });
}

/** Sets whether new email in one of the person's mailboxes opened to the agent starts its runs (agents/mail-trigger.ts). */
export async function setAgentMailTriggerAction(workspaceId: string, agentId: string, mailboxId: string, trigger: unknown) {
  return run(workspaceId, async (userId) => {
    await setAgentMailTrigger(userId, String(agentId), String(mailboxId), trigger);
    return agentMailboxesOf(userId, String(agentId));
  });
}

export async function setAgentAccessAction(workspaceId: string, agentId: string, pageId: string, level: AgentAccessLevel) {
  return run(workspaceId, async (userId) => {
    await setAgentAccess(userId, agentId, String(pageId), level);
    return listAgentAccess(userId, agentId);
  });
}

export async function removeAgentAccessAction(workspaceId: string, agentId: string, pageId: string) {
  return run(workspaceId, async (userId) => {
    await removeAgentAccess(userId, agentId, String(pageId));
    return listAgentAccess(userId, agentId);
  });
}

export async function listAgentSkillsAction(workspaceId: string, agentId: string) {
  return run(workspaceId, (userId) => listAgentSkills(userId, agentId));
}

export async function addAgentSkillAction(workspaceId: string, agentId: string, pageId: string) {
  return run(workspaceId, async (userId) => {
    await addAgentSkill(userId, agentId, String(pageId));
    return listAgentSkills(userId, agentId);
  });
}

export async function removeAgentSkillAction(workspaceId: string, agentId: string, pageId: string) {
  return run(workspaceId, async (userId) => {
    await removeAgentSkill(userId, agentId, String(pageId));
    return listAgentSkills(userId, agentId);
  });
}

// Each of these answers with the agent's notes as they are now; keeping or dismissing a proposal
// also refreshes the list of agents, which counts the proposals waiting.

export async function listAgentMemoryAction(workspaceId: string, agentId: string) {
  return run(workspaceId, (userId) => listAgentMemory(userId, agentId));
}

export async function addAgentMemoryAction(workspaceId: string, agentId: string, text: string) {
  return run(
    workspaceId,
    async (userId) => {
      await addAgentMemory(userId, agentId, String(text));
      return listAgentMemory(userId, agentId);
    },
    { refresh: true },
  );
}

export async function updateAgentMemoryAction(workspaceId: string, agentId: string, memoryId: string, text: string) {
  return run(workspaceId, async (userId) => {
    await updateAgentMemory(userId, agentId, String(memoryId), String(text));
    return listAgentMemory(userId, agentId);
  });
}

/** Keeps a proposal, with `text` changed first when given. */
export async function keepAgentMemoryAction(workspaceId: string, agentId: string, memoryId: string, text?: string) {
  return run(
    workspaceId,
    async (userId) => {
      await keepAgentMemory(userId, agentId, String(memoryId), typeof text === "string" ? text : undefined);
      return listAgentMemory(userId, agentId);
    },
    { refresh: true },
  );
}

/** Deletes notes (dismisses proposals): some by id, every kept note, or every proposal. */
export async function deleteAgentMemoryAction(workspaceId: string, agentId: string, which: string[] | "kept" | "proposed") {
  const target = which === "kept" || which === "proposed" ? which : Array.isArray(which) ? which.map(String) : [];
  return run(
    workspaceId,
    async (userId) => {
      await deleteAgentMemory(userId, agentId, target);
      return listAgentMemory(userId, agentId);
    },
    { refresh: true },
  );
}

/** Takes back a correction a chat run kept at once (its step's Undo; `stepIndex`: where the step is in the run's steps). */
export async function undoAgentCorrectionAction(workspaceId: string, runId: string, memoryId: string, stepIndex: number) {
  return run(workspaceId, (userId) => undoAgentCorrection(userId, workspaceId, String(runId), String(memoryId), Number(stepIndex)));
}

/** A comment the agent wrote; its text only when the viewer can open the row it's on. */
export type AgentCommentView = Omit<AgentCommentRecord, "text"> & { text: string | null };
/** An email the agent drafted; its subject only when the viewer can open the row it's on. */
export type AgentEmailView = Omit<AgentEmailRecord, "subject"> & { subject: string | null };
export type AgentStepView = ChatStepView | AgentCommentView | AgentEmailView | AgentToolRecord | AgentSkillRecord | AgentHandoffRecord;
export type AgentRunDetails = Omit<AgentRunView, "steps"> & {
  steps: AgentStepView[];
  /** What the viewer and others thought of the run (server/agents/feedback.ts). */
  feedback: AgentRunFeedbackView;
};

/** An agent's schedules (server/agents/schedules.ts), for its owners. */
export async function listAgentSchedulesAction(workspaceId: string, agentId: string) {
  return run(workspaceId, (userId) => listAgentSchedules(userId, agentId));
}

/** Adds a schedule (`scheduleId` null) or changes one; returns the agent's schedules as they are now. */
export async function setAgentScheduleAction(
  workspaceId: string,
  agentId: string,
  scheduleId: string | null,
  /** `task` null keeps the one it has (one the owner can't read). */
  value: { rule: RepeatRule; timeZone: string; task: string | null; databaseId: string | null },
) {
  return run(workspaceId, async (userId) => {
    await setAgentSchedule(userId, agentId, scheduleId, { rule: value?.rule, timeZone: value?.timeZone, task: value?.task, databaseId: value?.databaseId ?? null });
    return listAgentSchedules(userId, agentId);
  });
}

export async function removeAgentScheduleAction(workspaceId: string, agentId: string, scheduleId: string) {
  return run(workspaceId, async (userId) => {
    await removeAgentSchedule(userId, agentId, scheduleId);
    return listAgentSchedules(userId, agentId);
  });
}

/** What the agent's runs used by month, this month first. */
export async function agentUsageAction(workspaceId: string, agentId: string) {
  return run(workspaceId, (userId) => agentUsageMonths(userId, agentId));
}

/** The higher limit the viewer asked the owners for and is still waiting on, if any. */
export async function pendingAgentLimitRequestAction(workspaceId: string, agentId: string) {
  return run(workspaceId, (userId) => pendingLimitRequest(userId, String(agentId)));
}

/** Asks the workspace's owners for a higher monthly token limit (full access, not an owner). */
export async function requestAgentLimitAction(workspaceId: string, agentId: string, tokens: number, note: string) {
  return run(workspaceId, (userId) => requestHigherLimit(userId, String(agentId), tokens, note));
}

/** An owner raises the limit to what was asked for, or declines (from the inbox). */
export async function decideAgentLimitRequestAction(workspaceId: string, requestId: string, approve: boolean) {
  return run(workspaceId, (userId) => decideLimitRequest(userId, String(workspaceId), String(requestId), approve === true), { refresh: true });
}

/** An agent's latest runs, with the pages their steps name as the viewer may see them now. */
export async function listAgentRunsAction(workspaceId: string, agentId: string): Promise<ActionResult<AgentRunDetails[]>> {
  return run(workspaceId, async (userId) => {
    // An owner approves a waiting call here: they see it exactly as it will be sent.
    const runs = await listAgentRuns(userId, agentId, undefined, { exact: true });
    const feedback = await feedbackOfRuns(userId, runs.map((r) => r.id));
    return Promise.all(
      runs.map(async (r) => ({
        ...r,
        feedback: feedback.get(r.id) ?? { mine: null, note: "", good: 0, bad: 0 },
        steps: await Promise.all(
          r.steps.map(async (step): Promise<AgentStepView> =>
            step.kind === "comment"
              ? { ...step, text: r.rowTitle === null ? null : step.text }
              : step.kind === "email"
                ? { ...step, subject: step.pageId !== null && r.rowTitle === null ? null : step.subject }
              : step.kind === "tool" || step.kind === "skill" || step.kind === "handoff"
                ? step
                : viewStep(userId, step),
          ),
        ),
      })),
    );
  });
}

/** Property types a built-in agent may use. */
const TEMPLATE_TYPES: readonly string[] = [
  ...new Set([...ROUTER_PROPERTY_TYPES, ...ANSWER_PROPERTY_TYPES, ...FLAG_PROPERTY_TYPES, ...LOG_PROPERTY_TYPES, ...COMPANY_PROPERTY_TYPES]),
];

/**
 * The properties of a database a built-in agent could use, for its setup (full access only), with
 * their descriptions and whether AI autofill fills them (which the company researcher leaves alone).
 */
export async function builtinAgentPropertiesAction(workspaceId: string, databaseId: string) {
  return run(workspaceId, async (userId) => {
    const database = await requireDatabase(userId, String(databaseId), "full");
    if (database.workspaceId !== workspaceId) throw new AccessError();
    const properties = await getProperties(database.id);
    return properties
      .filter((p) => TEMPLATE_TYPES.includes(p.type))
      .map((p) => ({
        id: p.id,
        name: p.name,
        type: p.type,
        options: (p.options.options ?? []).map((o) => ({ id: o.id, name: o.name, color: o.color })),
        description: p.options.description?.trim() || null,
        ai: Boolean(p.options.ai),
      }));
  });
}

/** Sets up a built-in agent on a database, in the owner's language. */
export async function installBuiltinAgentAction(workspaceId: string, setup: BuiltinAgentSetup) {
  const locale = await getLocale();
  return run(workspaceId, (userId) => installBuiltinAgent(userId, workspaceId, setup, { locale }), { refresh: true });
}

/** Sets up a shared pipeline (server/agents/pipeline.ts): a request database, its agent and automations, in the person's language. */
export async function createPipelineAction(workspaceId: string, value: { name: string; job: string }) {
  const locale = await getLocale();
  return run(workspaceId, (userId) => createPipeline(userId, workspaceId, { name: value?.name, job: value?.job }, { locale }), { refresh: true });
}

/** A draft of an agent doing what `description` says (server/agents/draft.ts); nothing is saved. */
export async function draftAgentAction(workspaceId: string, description: string) {
  return run(workspaceId, (userId) => draftAgent(userId, workspaceId, String(description ?? "")));
}

/** Creates an agent from a reviewed draft, with the shares, schedules and automations the owner kept. */
export async function createAgentFromDraftAction(workspaceId: string, value: DraftedAgentInput) {
  const t = await getTranslations("settings.agents.describe");
  return run(
    workspaceId,
    (userId) =>
      createAgentFromDraft(
        userId,
        workspaceId,
        { ...input(value), pages: value?.pages, schedules: value?.schedules, automations: value?.automations, timeZone: value?.timeZone },
        { automationName: (agent) => t("automationName", { agent }) },
      ),
    { refresh: true },
  );
}

// Versions of an agent's setup (server/agents/versions.ts). Restoring refreshes the list of agents:
// its name and settings may have changed.

export async function listAgentVersionsAction(workspaceId: string, agentId: string) {
  return run(workspaceId, (userId) => listAgentVersions(userId, agentId));
}

export async function getAgentVersionAction(workspaceId: string, agentId: string, number: number) {
  return run(workspaceId, (userId) => getAgentVersion(userId, agentId, Number(number)));
}

export async function restoreAgentVersionAction(workspaceId: string, agentId: string, number: number) {
  return run(workspaceId, (userId) => restoreAgentVersion(userId, agentId, Number(number)), { refresh: true });
}

// ------------------------------------------------------------------- feedback, drafts and tests

/** Rates one of the agent's runs the viewer sees (`rating` null takes theirs back). */
export async function rateAgentRunAction(workspaceId: string, agentId: string, runId: string, rating: AgentRunRating | null, note: string) {
  return run(workspaceId, (userId) => rateAgentRun(userId, String(agentId), String(runId), rating === null ? null : (String(rating) as AgentRunRating), note));
}

/** How the agent's runs were rated lately, for those who edit it. */
export async function agentFeedbackSummaryAction(workspaceId: string, agentId: string) {
  return run(workspaceId, (userId) => agentFeedbackSummary(userId, String(agentId)));
}

/** The agent's tests, its latest test runs and its draft, for those who edit it. */
export async function agentTestsAction(workspaceId: string, agentId: string) {
  return run(workspaceId, async (userId) => {
    const [cases, runs, draft] = await Promise.all([listAgentEvalCases(userId, String(agentId)), listAgentEvalRuns(userId, String(agentId)), getAgentDraft(userId, String(agentId))]);
    return { cases, runs, draft };
  });
}

export async function saveAgentEvalCaseAction(workspaceId: string, agentId: string, caseId: string | null, value: { name: string; input: string; criteria: string }) {
  return run(workspaceId, (userId) => saveAgentEvalCase(userId, String(agentId), caseId === null ? null : String(caseId), { name: value?.name, input: value?.input, criteria: value?.criteria }));
}

export async function deleteAgentEvalCaseAction(workspaceId: string, agentId: string, caseId: string) {
  return run(workspaceId, (userId) => deleteAgentEvalCase(userId, String(agentId), String(caseId)));
}

/** Runs the agent's tests (or those of `caseIds`) on its instructions now, its draft or a version. */
export async function startAgentEvalRunAction(workspaceId: string, agentId: string, target: unknown, caseIds?: string[]) {
  return run(workspaceId, (userId) => startAgentEvalRun(userId, String(agentId), target, Array.isArray(caseIds) ? caseIds.map(String) : undefined));
}

/** Keeps a draft of the agent's instructions (`null` drops it). */
export async function saveAgentDraftAction(workspaceId: string, agentId: string, instructions: string | null) {
  return run(workspaceId, (userId) => saveAgentDraft(userId, String(agentId), instructions === null ? null : String(instructions)));
}

/** Makes the draft the agent's instructions. */
export async function publishAgentDraftAction(workspaceId: string, agentId: string) {
  return run(workspaceId, (userId) => publishAgentDraft(userId, String(agentId)), { refresh: true });
}
