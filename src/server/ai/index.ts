/**
 * The app's AI interface. Features (the editor's writing assistant, AI autofill properties, and
 * later semantic search and the chat panel) call these functions and never the AI library, so the
 * library behind them (pi-ai, see backend.ts) can be swapped.
 *
 * - `aiTargetFor(workspaceId)`: what a workspace's AI runs on: the own AI account attached to it
 *   (OWN_AI_KEYS_ENABLED, see server/ai-accounts.ts), else the server's AI_* settings (unless
 *   AI_ONLY_OWN_KEYS), else nothing. Every request names its workspace and runs on that one
 *   account: one payer per workspace, background work included.
 * - `aiEnabledFor()` / `aiInfoFor()` / `embeddingModelFor()` / `sttLimitsFor()`: per workspace.
 * - `complete()` / `stream()`: one model turn, optionally with tools (tool calls come back for the
 *   caller to run and answer with `role: "tool"` messages).
 * - `embed()`: vectors for texts, over an OpenAI-compatible /embeddings endpoint.
 * - `transcribe()`: the text of spoken audio, over an OpenAI-compatible /audio/transcriptions
 *   endpoint (STT_PROVIDER, set apart from the chat model).
 *
 * Every request is size-checked, time-limited, rate-limited per person and workspace, held to the
 * workspace's monthly cost limit, and logged and counted with its token usage but never its content
 * (see usage.ts). Callers check page access before building prompts:
 * nothing here knows about pages.
 */
import { randomUUID } from "node:crypto";
import { isContextOverflow, isRetryableAssistantError, Type, type Api, type AssistantMessage, type Context, type Message, type Model, type Tool } from "@earendil-works/pi-ai";
import { sharedLimiter, takeAll, type SlidingWindowLimiter } from "@/lib/rate-limit";
import { env } from "@/lib/env";
import { stripInvisible } from "@/lib/invisible-text";
import { readTextToolCalls, textToolFilter, type AcceptCall } from "@/lib/text-tool-calls";
import { redactText } from "@/lib/redact";
import { dropSpeechArtifacts } from "@/lib/speech-artifacts";
import { createBackend, streamTurn, type AiBackend, type AiThinking } from "./backend";
import { accountAiConfig, contentChars, DEFAULT_MIN_SIMILARITY, describeAiConfig, readAiConfig, readSttLimits, type AiConfig } from "./config";
import { fetchEmbeddings } from "./embeddings";
import { AiError } from "./errors";
import { featurePlan } from "./features";
import { guardedAiFetch } from "./fetch";
import { fetchTranscription, type SpokenSegment } from "./transcribe";

export type { SpokenSegment };
import { holdToLimit, recordUsage, usageLedger, usageNumbers, type AiUsageLedger } from "./usage";

export { AiError, aiErrorStatus, isAiError } from "./errors";
export type { AiConfig, AiLimits } from "./config";
export { CONTENT_CHARS, contentChars, RUN_ROUNDS } from "./config";
export type { AiThinking } from "./backend";
export type { AiUsageLedger } from "./usage";

// ------------------------------------------------------------------------------------ types

export type AiToolCall = { id: string; name: string; arguments: Record<string, unknown> };

/** A tool the model may call; `parameters` is a JSON Schema object. */
export type AiTool = { name: string; description: string; parameters: Record<string, unknown> };

/** An image a question shows the model (base64), for models that take images (see chatModelsFor). */
export type AiImage = { data: string; mimeType: string };

export type AiMessage =
  | { role: "user"; content: string; images?: AiImage[] }
  | {
      role: "assistant";
      content: string;
      toolCalls?: AiToolCall[];
      /** The library's own message, so a conversation passed back keeps provider details. */
      raw?: unknown;
    }
  | { role: "tool"; toolCallId: string; name: string; content: string; isError?: boolean };

export type AiRequest = {
  /**
   * What asks, for usage logs and limits, e.g. "editor.improve" or "property.summary"; also picks
   * the model and thinking (see features.ts).
   */
  feature: string;
  /** Who asks: limited per person and workspace (see AI_RATE_LIMIT / AI_WORKSPACE_RATE_LIMIT). */
  userId?: string | null;
  /** The workspace the request is for: its AI account answers and pays. Required: no workspace, no AI. */
  workspaceId: string;
  /** Background work takes from the workspace's allowance itself (see takeWorkspaceCapacity). */
  skipRateLimit?: boolean;
  system?: string;
  messages: AiMessage[];
  tools?: AiTool[];
  /**
   * At most AI_MAX_OUTPUT_TOKENS. Models that think get all of AI_MAX_OUTPUT_TOKENS instead: their
   * thinking comes out of the same tokens and could leave a smaller cap no room for the answer.
   */
  maxOutputTokens?: number;
  /**
   * How much a model that thinks should think: "off" (or as little as the model allows) and "low"
   * for small answers where thinking costs more than it adds, "medium" below the default, "model"
   * the model's own default whatever the feature's. Unset, the feature's (features.ts), else the
   * model's default.
   */
  thinking?: AiThinking | "model";
  signal?: AbortSignal;
  /**
   * The same for every turn of one conversation, for providers that want it (OpenCode Go); a
   * request without one is its own session.
   */
  sessionId?: string;
  /** Also stream the model's thinking as it comes (`{type: "thinking"}` events), where it shows it. */
  thinkingEvents?: boolean;
  /** Also say when the model starts writing a tool call (`{type: "toolCall"}` events): its arguments can take a while. */
  toolEvents?: boolean;
  /**
   * A model the person picked (one of chatModelsFor's) in place of the one `feature` runs on; a
   * model the workspace's AI doesn't offer (any more) is ignored.
   */
  model?: string | null;
};

export type AiUsage = { inputTokens: number; outputTokens: number; totalTokens: number; costUsd: number };

export type AiResult = {
  text: string;
  toolCalls: AiToolCall[];
  /** "length": the answer hit the output limit and is cut off. */
  stopReason: "stop" | "length" | "tool_use";
  usage: AiUsage;
  /** The answer as a message, to append to `messages` for the next turn. */
  message: Extract<AiMessage, { role: "assistant" }>;
  /** The model that answered (AI_MODEL's, AI_FAST_MODEL's or an own AI account's id). */
  model: string;
};

export type AiStreamEvent = { type: "text"; delta: string } | { type: "thinking"; delta: string } | { type: "toolCall" };

/** Text (and with `thinkingEvents`, thinking; with `toolEvents`, tool calls starting) as it arrives; `result()` settles with the whole answer, or rejects with an AiError. */
export type AiStream = AsyncIterable<AiStreamEvent> & { result(): Promise<AiResult> };

// ---------------------------------------------------------------------------------- runtime

type CachedBackend = { fingerprint: string; backend: Promise<AiBackend | null> };

type Runtime = {
  config?: AiConfig;
  backend?: Promise<AiBackend | null>;
  /** Own AI accounts' backends, by account id; made again when the account changes. */
  accounts?: Map<string, CachedBackend>;
  /**
   * Tests (see testing.ts) replace the server's settings and the backend. Own AI accounts still
   * answer for the workspaces they are attached to. Usage is counted in `usage` (none without it).
   */
  override?: { config: AiConfig; backend: AiBackend | null; usage?: AiUsageLedger };
};

// On globalThis: Next bundles route handlers apart from the custom server, and both must share one
// configuration, one set of limits and the test override.
const KEY = "__leafdeskAi";
const runtime = ((globalThis as Record<string, unknown>)[KEY] ??= {}) as Runtime;

/** The server's own settings (AI_*), and the limits every request is held to. */
export function aiConfig(): AiConfig {
  if (runtime.override) return runtime.override.config;
  return (runtime.config ??= readAiConfig());
}

/**
 * What a workspace's AI runs on: `accountId` names the own AI account attached to it, null means
 * the server's AI_* settings. `key` changes with what requests are sent with.
 */
export type AiTarget = { key: string; config: AiConfig; accountId: string | null; broken?: boolean };

const instanceTarget = (): AiTarget => ({ key: "instance", config: aiConfig(), accountId: null });

/** The database side of own AI accounts, loaded only once they are on (tests and scripts without a database never load it). */
let accountTargetModule: Promise<typeof import("./account-target")> | undefined;
const accountTarget = () => (accountTargetModule ??= import("./account-target"));

/**
 * What the workspace's AI runs on: its own AI account (while OWN_AI_KEYS_ENABLED), else the
 * server's settings, unless AI_ONLY_OWN_KEYS keeps those from workspaces (null then). With own keys
 * off this reads nothing from the database: the server's settings, as always.
 */
export async function aiTargetFor(workspaceId: string): Promise<AiTarget | null> {
  if (!env.ownAiKeysEnabled) return instanceTarget();
  const { workspaceAiAccount } = await accountTarget();
  const account = await workspaceAiAccount(workspaceId);
  if (account) {
    return {
      key: `account:${account.id}:${account.fingerprint}`,
      config: accountAiConfig(account.settings, guardedAiFetch),
      accountId: account.id,
      broken: account.status === "broken",
    };
  }
  return env.aiOnlyOwnKeys ? null : instanceTarget();
}

/** The test backend, which stands in for the server's settings only (never for an own account). */
const testBackend = (target: AiTarget | null) => (target && target.accountId === null ? runtime.override?.backend : null) ?? null;

/** Whether a workspace without an account of its own gets the server's chat model. */
export const serverAiServesWorkspaces = () => instanceUsable() && chatOn(instanceTarget());

async function backendFor(target: AiTarget): Promise<AiBackend> {
  const testing = testBackend(target);
  if (testing) return testing;
  if (!target.config.chat) throw new AiError("disabled", "AI is not configured for this workspace");
  let pending: Promise<AiBackend | null>;
  if (target.accountId === null) {
    pending = runtime.backend ??= createBackend(target.config).catch((error) => {
      runtime.backend = undefined;
      throw error;
    });
  } else {
    const accounts = (runtime.accounts ??= new Map());
    const id = target.accountId;
    const cached = accounts.get(id);
    if (cached?.fingerprint === target.key) pending = cached.backend;
    else {
      pending = createBackend(target.config).catch((error) => {
        if (accounts.get(id)?.backend === pending) accounts.delete(id);
        throw error;
      });
      accounts.set(id, { fingerprint: target.key, backend: pending });
    }
  }
  const found = await pending;
  if (!found) throw new AiError("disabled", "AI is not configured for this workspace");
  return found;
}

/** Drops an own AI account's cached backend (it changed or is gone). */
export function forgetAiAccount(accountId: string) {
  runtime.accounts?.delete(accountId);
}

/**
 * A backend for settings that aren't saved yet (an own AI account being added or tested), never
 * cached. Answers one short request; throws AiError.
 */
export async function tryAiConfig(config: AiConfig, signal?: AbortSignal): Promise<void> {
  const backend = await createBackend(config);
  if (!backend) throw new AiError("disabled", "Nothing to try");
  const timeout = AbortSignal.timeout(Math.min(config.limits.timeoutMs, 30_000));
  const s = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let final: AssistantMessage | null = null;
  try {
    const context = toContext({ feature: "account.test", workspaceId: "", messages: [{ role: "user", content: "Reply with the word OK." }] }, backend.model);
    // A thinking model could spend all 16 tokens thinking (and the account's money on a word).
    const options = { signal: s, maxTokens: 16, ...(backend.fetch ? { fetch: backend.fetch } : {}), ...(backend.sessions ? { sessionId: randomUUID() } : {}) };
    const events = streamTurn(backend.models, backend.model, context, options, "off");
    final = await events.result();
    if (final.stopReason === "error" || final.stopReason === "aborted") throw new Error(final.errorMessage ?? final.stopReason);
  } catch (error) {
    throw failure(final, error, { timedOut: timeout.aborted, cancelled: signal?.aborted === true }, { feature: "account.test", ms: 0, model: config.chat?.model });
  }
  if (config.embeddings) await fetchEmbeddings(config.embeddings, ["test"], s).catch((error: unknown) => {
    throw failure(null, error, { timedOut: timeout.aborted, cancelled: signal?.aborted === true }, { feature: "account.test", ms: 0, model: config.embeddings?.model });
  });
}

/** For testing.ts only. */
export function setAiOverride(override: Runtime["override"]) {
  runtime.override = override;
  runtime.backend = undefined;
  runtime.accounts?.clear();
}

/** Whether the server's own AI_* settings may serve workspaces (AI_ONLY_OWN_KEYS keeps them from it). */
const instanceUsable = () => !env.aiOnlyOwnKeys;

/**
 * Whether AI could be on in some workspace: the server has a chat model workspaces may use, or
 * people may bring their own keys. Per workspace, see aiEnabledFor.
 */
export function isEnabled(): boolean {
  return (instanceUsable() && aiConfig().chat !== null) || env.ownAiKeysEnabled;
}

const chatOn = (target: AiTarget | null) => Boolean(target && (target.config.chat !== null || testBackend(target)));

/** Whether the workspace has a chat model (its own account's or the server's); owners may still turn AI off there. */
export async function aiEnabledFor(workspaceId: string): Promise<boolean> {
  return chatOn(await aiTargetFor(workspaceId));
}

/** Whether semantic search could run somewhere (the background index's quick check). */
export function embeddingsEnabled(): boolean {
  const override = runtime.override;
  if (env.ownAiKeysEnabled) return true;
  if (override) return Boolean(override.backend?.embed) || override.config.embeddings !== null;
  return aiConfig().embeddings !== null;
}

/**
 * The server's embeddings model's name (see embeddingModelFor); null without one. Tests that embed
 * in-process use "test".
 */
export function embeddingModel(): string | null {
  return modelOf(instanceUsable() ? instanceTarget() : null);
}

function modelOf(target: AiTarget | null): string | null {
  if (!target) return null;
  if (target.config.embeddings) return target.config.embeddings.model;
  return testBackend(target)?.embed ? "test" : null;
}

/**
 * The embeddings model a workspace's semantic search uses, stored with each vector so vectors of
 * another model are never compared (a workspace that switches models is indexed again); null
 * without one.
 */
export async function embeddingModelFor(workspaceId: string): Promise<string | null> {
  return modelOf(await aiTargetFor(workspaceId));
}

/** The embeddings model of a target already looked up (see embeddingModelFor). */
export const embeddingModelOf = (target: AiTarget | null) => modelOf(target);

/** How similar a passage must be to a query to count as a semantic match in the workspace (see config.ts). */
export async function minSimilarityFor(workspaceId: string): Promise<number> {
  return minSimilarityOf(await aiTargetFor(workspaceId));
}

/** minSimilarityFor for a target already looked up. */
export const minSimilarityOf = (target: AiTarget | null) => target?.config.embeddings?.minSimilarity ?? DEFAULT_MIN_SIMILARITY;

/**
 * Whether speech to text could be on somewhere (voice notes' shortcut in the app's manifest);
 * workspaces without it, or with AI off, still go without.
 */
export function sttEnabled(): boolean {
  return (instanceUsable() && aiConfig().stt !== null) || env.ownAiKeysEnabled;
}

/**
 * The largest recordings any workspace may send, for sizing a request before its workspace is
 * known (an own AI account has the server's STT_* limits); null without speech to text anywhere.
 */
export function sttLimits(): { maxSeconds: number; maxBytes: number } | null {
  const stt = instanceUsable() ? aiConfig().stt : null;
  const limits = stt ?? (env.ownAiKeysEnabled ? readSttLimits(process.env, []) : null);
  return limits ? { maxSeconds: limits.maxSeconds, maxBytes: limits.maxBytes } : null;
}

/** The recording limits the browser holds to in the workspace; null without speech to text there. */
export async function sttLimitsFor(workspaceId: string): Promise<{ maxSeconds: number; maxBytes: number } | null> {
  const stt = (await aiTargetFor(workspaceId))?.config.stt;
  return stt ? { maxSeconds: stt.maxSeconds, maxBytes: stt.maxBytes } : null;
}

/**
 * The provider and model names for the workspace's settings and logs, and whether they are an own
 * AI account's; null while the workspace has no AI.
 */
export async function aiInfoFor(
  workspaceId: string,
): Promise<{ provider: string; model: string; fastModel: string | null; accountId: string | null; embeddings: string | null } | null> {
  const target = await aiTargetFor(workspaceId);
  const chat = target?.config.chat;
  if (!target || !chat) return null;
  // An own AI account has one model: the fast jobs run on it too (see accountAiConfig).
  return { provider: chat.provider, model: chat.model, fastModel: chat.fastModel ?? null, accountId: target.accountId, embeddings: modelOf(target) };
}

/** The server's provider and model names (its AI_* settings); null while unset. */
export function aiInfo(): { provider: string; model: string } | null {
  const chat = aiConfig().chat;
  return chat ? { provider: chat.provider, model: chat.model } : null;
}

export function describeAiSetup(): string {
  const line = describeAiConfig(aiConfig());
  if (!env.ownAiKeysEnabled) return line;
  return `${line}, own AI keys: on${env.aiOnlyOwnKeys ? " (only own keys: the server's AI serves no workspace)" : ""}`;
}

/**
 * Records how an own AI account's request went: a refused key marks it broken for its owner's
 * settings, a request that works marks a broken one working again.
 */
async function noteAccount(target: AiTarget, error: AiError | null) {
  if (!target.accountId) return;
  const { markAccountBroken, markAccountWorking, refusesKey } = await accountTarget();
  if (!error) {
    if (target.broken) await markAccountWorking(target.accountId);
  } else if (error.code === "provider" && refusesKey(error.message)) {
    await markAccountBroken(target.accountId, error.message);
  }
}

const noted = (target: AiTarget, error: AiError | null) => void noteAccount(target, error).catch(() => undefined);

// ----------------------------------------------------------------------------------- limits

const WINDOW_MS = 60_000;
const userLimiter = (): SlidingWindowLimiter => sharedLimiter("ai:user", aiConfig().limits.userPerMinute, WINDOW_MS);
const workspaceLimiter = (): SlidingWindowLimiter => sharedLimiter("ai:workspace", aiConfig().limits.workspacePerMinute, WINDOW_MS);

/**
 * Takes one request from the person's and the workspace's allowance, or throws "rateLimited". Only
 * the person's without a workspace (a refresh that queues background work, which then takes from
 * the workspace's itself); nothing is sent to a provider without one (see AiRequest).
 */
export function takeRateLimit(who: { userId?: string | null; workspaceId?: string | null }) {
  const entries: [SlidingWindowLimiter, string][] = [];
  if (who.userId) entries.push([userLimiter(), who.userId]);
  if (who.workspaceId) entries.push([workspaceLimiter(), who.workspaceId]);
  const wait = takeAll(entries);
  if (wait > 0) throw new AiError("rateLimited", "Too many AI requests; try again shortly", wait);
}

/**
 * For background work: takes one request from the workspace's allowance and returns 0, or returns
 * how many milliseconds to wait before trying again (nothing taken).
 */
export function takeWorkspaceCapacity(workspaceId: string): number {
  return takeAll([[workspaceLimiter(), workspaceId]]);
}

/**
 * Characters a token is taken to hold when sizing a prompt against a model's context window: low,
 * as Turkish text and JSON tool schemas take more tokens per character than English prose.
 */
const CHARS_PER_TOKEN = 3;

/**
 * Characters of prompt a model takes: AI_MAX_INPUT_CHARS when set, otherwise its context window
 * less the room its answer needs. An estimate: a provider that finds the prompt too long all the
 * same answers "tooLarge" too (see stream).
 */
function promptRoom(model: Model<Api>, limits: AiConfig["limits"], answerTokens: number) {
  if (limits.maxInputChars !== null) return limits.maxInputChars;
  return Math.max(0, (model.contextWindow || 128_000) - answerTokens) * CHARS_PER_TOKEN;
}

/**
 * Characters of prompt the workspace's chat model takes (see promptRoom), for the chat and agents
 * to fit their history and tool results in: the model `feature` runs on (see features.ts), or the
 * one picked (`chosen`, see AiRequest.model). Without AI for the workspace, the content budget.
 */
export async function promptRoomFor(workspaceId: string, feature?: string, chosen?: string | null): Promise<number> {
  const target = await aiTargetFor(workspaceId);
  // A backend that can't be set up fails the request itself, with its own error.
  const backend = target && chatOn(target) ? await backendFor(target).catch(() => null) : null;
  if (!target || !backend) return contentChars(aiConfig().limits);
  const { model } = planFor(backend, feature ?? "", chosen);
  const limits = target.config.limits;
  return promptRoom(model, limits, Math.min(limits.maxOutputTokens, model.maxTokens || Infinity));
}

/**
 * The model a feature runs on, and its plan there (features.ts): the one picked (`chosen`) when the
 * backend offers it; AI_FAST_MODEL for the features marked `fast`, where the backend has one;
 * AI_MODEL (or an own AI account's) otherwise.
 */
function planFor(backend: AiBackend, feature: string, chosen?: string | null) {
  const plan = featurePlan(feature);
  const picked = chosen ? backend.choices?.find((m) => m.id === chosen) : undefined;
  if (picked) return { model: picked, plan: plan.orElse ? featurePlan(plan.orElse) : plan };
  if (plan.fast && backend.fast) return { model: backend.fast, plan };
  return { model: backend.model, plan: plan.orElse ? featurePlan(plan.orElse) : plan };
}

/** A model people may pick in the AI chat: its id, the name it is shown by, whether it takes images and whether it thinks. */
export type ChatModelOption = { id: string; name: string; images: boolean; thinks: boolean };

/**
 * The models the workspace's AI offers the chat, its main model first: the server's AI_MODEL,
 * AI_FAST_MODEL and AI_CHAT_MODELS, or an own AI account's one model. Empty without AI there.
 */
export async function chatModelsFor(workspaceId: string): Promise<ChatModelOption[]> {
  const target = await aiTargetFor(workspaceId);
  const backend = target && chatOn(target) ? await backendFor(target).catch(() => null) : null;
  if (!backend) return [];
  return (backend.choices ?? [backend.model]).map((m) => ({ id: m.id, name: m.name || m.id, images: m.input.includes("image"), thinks: m.reasoning }));
}

/**
 * The two models Auto chooses between: the main model and the cheaper fast one (AI_FAST_MODEL),
 * both offered to the chat. Null where there is no fast model, or the workspace's AI is an own AI
 * account (one model): Auto isn't offered there.
 */
export async function autoModelsFor(workspaceId: string): Promise<{ main: string; fast: string } | null> {
  const target = await aiTargetFor(workspaceId);
  const backend = target && chatOn(target) ? await backendFor(target).catch(() => null) : null;
  if (!backend?.fast || backend.fast.id === backend.model.id) return null;
  return { main: backend.model.id, fast: backend.fast.id };
}

/**
 * Characters an image is counted as when sizing a prompt: providers take a little over a thousand
 * tokens for a picture of the size they scale it to.
 */
export const IMAGE_CHARS = 5_000;

function promptSize(request: AiRequest) {
  let size = request.system?.length ?? 0;
  for (const m of request.messages) size += m.content.length + (m.role === "user" ? (m.images?.length ?? 0) * IMAGE_CHARS : 0);
  for (const t of request.tools ?? []) size += t.description.length + JSON.stringify(t.parameters).length;
  return size;
}

// ------------------------------------------------------------------------------ conversions

const ZERO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function toContext(request: AiRequest, model: Model<Api>): Context {
  const now = Date.now();
  const messages: Message[] = request.messages.map((m): Message => {
    if (m.role === "user") {
      // Images go only to a model that takes them (the chat refuses them for others first).
      const images = model.input.includes("image") ? (m.images ?? []) : [];
      const text = stripInvisible(m.content);
      if (!images.length) return { role: "user", content: text, timestamp: now };
      return { role: "user", content: [{ type: "text", text }, ...images.map((i) => ({ type: "image" as const, data: i.data, mimeType: i.mimeType }))], timestamp: now };
    }
    if (m.role === "tool") {
      return {
        role: "toolResult",
        toolCallId: m.toolCallId,
        toolName: m.name,
        content: [{ type: "text", text: stripInvisible(m.content) }],
        isError: m.isError ?? false,
        timestamp: now,
      } as Message;
    }
    if (m.raw) return m.raw as AssistantMessage;
    return {
      role: "assistant",
      content: [
        ...(m.content ? [{ type: "text" as const, text: m.content }] : []),
        ...(m.toolCalls ?? []).map((c) => ({ type: "toolCall" as const, id: c.id, name: c.name, arguments: c.arguments as never })),
      ],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: ZERO_USAGE,
      stopReason: m.toolCalls?.length ? "toolUse" : "stop",
      timestamp: now,
    } as AssistantMessage;
  });
  const tools: Tool[] | undefined = request.tools?.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: Type.Unsafe(t.parameters),
  }));
  return { systemPrompt: request.system === undefined ? undefined : stripInvisible(request.system), messages, ...(tools?.length ? { tools } : {}) };
}

/**
 * A reply offered tools that wrote its calls as markup in its text instead (lib/text-tool-calls.ts):
 * the calls of offered tools become real ones, in the message the next turn sends back too, and the
 * text loses the markup. Native calls are kept as they are; only their text is cleaned. Read only for
 * OpenAI-compatible servers (local models, `AiBackend.textToolCalls`), the ones that fall back to
 * markup: elsewhere a reply quoting markup it read (a page, an email) would turn it into a call.
 */
function withTextToolCalls(message: AssistantMessage, accept: AcceptCall): AssistantMessage {
  const text = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  const read = readTextToolCalls(text, accept);
  if (read.text === text && !read.calls.length) return message;
  const native = message.content.some((b) => b.type === "toolCall");
  const calls = native ? [] : read.calls.map((c) => ({ type: "toolCall" as const, id: `call_${randomUUID().replaceAll("-", "").slice(0, 24)}`, name: c.name, arguments: c.arguments as never }));
  // The cleaned text takes the first text block's place; thinking and native calls keep theirs.
  const first = message.content.findIndex((b) => b.type === "text");
  const content = message.content.flatMap((b, i): AssistantMessage["content"] => (b.type !== "text" ? [b] : i === first && read.text ? [{ ...b, text: read.text }] : []));
  return {
    ...message,
    content: [...content, ...calls],
    ...(calls.length && message.stopReason !== "length" ? { stopReason: "toolUse" as const } : {}),
  };
}

function toResult(message: AssistantMessage, model: string): AiResult {
  const text = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  const toolCalls = message.content.flatMap((b) =>
    b.type === "toolCall" ? [{ id: b.id, name: b.name, arguments: (b.arguments ?? {}) as Record<string, unknown> }] : [],
  );
  return {
    text,
    toolCalls,
    stopReason: message.stopReason === "length" ? "length" : message.stopReason === "toolUse" ? "tool_use" : "stop",
    usage: {
      inputTokens: message.usage.input + message.usage.cacheRead + message.usage.cacheWrite,
      outputTokens: message.usage.output,
      totalTokens: message.usage.totalTokens,
      costUsd: message.usage.cost.total,
    },
    message: { role: "assistant", content: text, ...(toolCalls.length ? { toolCalls } : {}), raw: message },
    model,
  };
}

// ------------------------------------------------------------------------------------- logs

type LogEntry = {
  feature: string;
  userId?: string | null;
  workspaceId?: string | null;
  /** The own AI account that answered; none for the server's settings. */
  accountId?: string | null;
  status: string;
  ms: number;
  usage?: AiUsage;
  model?: string;
  detail?: string;
};

/** One line per request: who, what for, tokens and time. Never the prompt or the answer; a provider's error with credentials masked. */
function logUsage(entry: LogEntry) {
  const parts = [
    `feature=${entry.feature}`,
    `status=${entry.status}`,
    entry.model ? `model=${entry.model}` : null,
    entry.userId ? `user=${entry.userId}` : null,
    entry.workspaceId ? `workspace=${entry.workspaceId}` : null,
    entry.accountId ? `account=${entry.accountId}` : null,
    entry.usage ? `in=${entry.usage.inputTokens} out=${entry.usage.outputTokens}` : null,
    entry.usage?.costUsd ? `cost=$${entry.usage.costUsd.toFixed(5)}` : null,
    `ms=${Math.round(entry.ms)}`,
    entry.detail ? `detail=${JSON.stringify(redactText(entry.detail).slice(0, 300))}` : null,
  ];
  const line = `[ai] ${parts.filter(Boolean).join(" ")}`;
  if (entry.status === "ok" || entry.status === "aborted") console.log(line);
  else console.warn(line);
}

// ------------------------------------------------------------------------------- requests

/**
 * Checks, limits and a combined abort signal: the caller's, plus AI_TIMEOUT_SECONDS of silence.
 * The timer starts again with everything the provider sends (`heard`), so a long answer that keeps
 * coming (a large tool call) runs as long as it needs; its length is bounded by the output tokens.
 */
function prepare(request: AiRequest) {
  const config = aiConfig();
  if (!request.workspaceId) throw new AiError("disabled", "AI runs only for a workspace");
  // Without own keys this is the whole answer, as it always was; with them the workspace decides
  // (in stream, once its account is read).
  if (!env.ownAiKeysEnabled && !config.chat && !runtime.override?.backend) throw new AiError("disabled", "AI is not configured on this server");
  if (!request.messages.length) throw new AiError("invalid", "Nothing to send");
  // A set AI_MAX_INPUT_CHARS is checked before anything else; the model's own room once it's known.
  if (config.limits.maxInputChars !== null && promptSize(request) > config.limits.maxInputChars) {
    throw new AiError("tooLarge", `The request is larger than ${config.limits.maxInputChars} characters`);
  }
  if (!request.skipRateLimit) takeRateLimit(request);
  const timeout = new AbortController();
  let timer = setTimeout(() => timeout.abort(), config.limits.timeoutMs);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout.signal]) : timeout.signal;
  const maxTokens = Math.min(request.maxOutputTokens ?? config.limits.maxOutputTokens, config.limits.maxOutputTokens);
  return {
    signal,
    // Never above the model's own output limit (a few older models allow 4096).
    maxTokens: (model: Model<Api>) => Math.min(model.reasoning ? config.limits.maxOutputTokens : maxTokens, model.maxTokens || Infinity),
    timedOut: () => timeout.signal.aborted,
    cancelled: () => request.signal?.aborted === true,
    heard: () => {
      if (timeout.signal.aborted) return;
      clearTimeout(timer);
      timer = setTimeout(() => timeout.abort(), config.limits.timeoutMs);
    },
    done: () => clearTimeout(timer),
  };
}

/** Turns a failed or cancelled answer into an AiError (and logs it). */
function failure(
  message: AssistantMessage | null,
  error: unknown,
  state: { timedOut: boolean; cancelled: boolean },
  entry: Omit<LogEntry, "status">,
): AiError {
  let result: AiError;
  // The caller's cancel wins, however the provider reported it (an error, a closed stream).
  if (state.cancelled) result = new AiError("aborted", "Cancelled");
  else if (state.timedOut) result = new AiError("timeout", "The AI provider took too long to answer", undefined, true);
  else if (message?.stopReason === "aborted" || (error instanceof Error && error.name === "AbortError")) {
    result = new AiError("aborted", "Cancelled");
  } else if (error instanceof AiError) result = error;
  else {
    const detail = message?.errorMessage ?? (error instanceof Error ? error.message : String(error));
    // The library's own reading of what passes (5xx, overloaded, a dropped connection), which never
    // counts a quota or billing refusal: those fail the same way however often they are asked.
    const transient = isRetryableAssistantError({ ...(message ?? {}), stopReason: "error", errorMessage: detail } as AssistantMessage);
    result = new AiError("provider", `The AI provider failed: ${detail}`, undefined, transient);
  }
  logUsage({ ...entry, status: result.code, detail: result.code === "provider" ? result.message : entry.detail });
  return result;
}

/** One model turn, waiting for the whole answer. Throws AiError. */
export async function complete(request: AiRequest): Promise<AiResult> {
  const s = stream(request);
  return s.result();
}

/**
 * One model turn, streamed. Iterate for text as it arrives; `result()` settles when the answer is
 * complete (and rejects with an AiError when it fails, times out or is cancelled). Checks and
 * limits run before anything is sent, so this throws synchronously for rate-limited requests,
 * requests over a set AI_MAX_INPUT_CHARS and when the server has no AI at all; a workspace without
 * AI (own keys, see aiTargetFor) rejects `result()` with "disabled", and a prompt longer than the
 * model takes, by our estimate or the provider's, with "tooLarge".
 */
export function stream(request: AiRequest): AiStream {
  const prepared = prepare(request);
  const started = performance.now();
  const queue: AiStreamEvent[] = [];
  let wake = null as (() => void) | null;
  let finished = false;

  const settle = (async (): Promise<AiResult> => {
    let final: AssistantMessage | null = null;
    let model = "";
    let target: AiTarget | null = null;
    let ledger: AiUsageLedger | null = null;
    try {
      target = await aiTargetFor(request.workspaceId);
      if (!chatOn(target)) throw new AiError("disabled", "AI is not configured for this workspace");
      ledger = await usageLedger(runtime.override);
      await holdToLimit(ledger, request.workspaceId, target!.accountId !== null);
      const backend = await backendFor(target!);
      const { models, sessions, fetch: viaFetch } = backend;
      const { model: m, plan } = planFor(backend, request.feature, request.model);
      model = m.id;
      const room = promptRoom(m, target!.config.limits, prepared.maxTokens(m));
      if (promptSize(request) > room) throw new AiError("tooLarge", `The request is larger than the model takes (${room} characters)`);
      const events = streamTurn(
        models,
        m,
        toContext(request, m),
        {
          signal: prepared.signal,
          maxTokens: prepared.maxTokens(m),
          ...(viaFetch ? { fetch: viaFetch } : {}),
          // Only where asked for: other providers would also turn it into prompt-cache keys.
          ...(sessions ? { sessionId: request.sessionId ?? randomUUID() } : {}),
        },
        request.thinking === "model" ? undefined : (request.thinking ?? plan.thinking),
      );
      // Offered tools, a local model may write its calls as markup in its text: none of it shows.
      const offered = request.tools?.length && backend.textToolCalls ? new Set(request.tools.map((t) => t.name)) : null;
      const accept: AcceptCall = (name) => !!offered?.has(name);
      const filter = offered ? textToolFilter(accept) : null;
      for await (const event of events) {
        prepared.heard();
        if (event.type === "text_delta" && event.delta) {
          const delta = filter ? filter.push(event.delta) : event.delta;
          if (delta) {
            queue.push({ type: "text", delta });
            wake?.();
          }
        } else if (event.type === "thinking_delta" && event.delta && request.thinkingEvents) {
          queue.push({ type: "thinking", delta: event.delta });
          wake?.();
        } else if (event.type === "toolcall_start" && request.toolEvents) {
          queue.push({ type: "toolCall" });
          wake?.();
        }
      }
      final = await events.result();
      if (filter) {
        if (final.stopReason !== "error" && final.stopReason !== "aborted") final = withTextToolCalls(final, accept);
        // What was held back shows, stopped or not.
        const rest = filter.end();
        if (rest.trim()) {
          queue.push({ type: "text", delta: rest });
          wake?.();
        }
      }
      // The provider found the prompt longer than the model takes: the caller can make room and ask again.
      if (final.stopReason === "error" && isContextOverflow(final, m.contextWindow)) {
        throw new AiError("tooLarge", `The request is larger than the model takes: ${final.errorMessage ?? ""}`);
      }
      if (final.stopReason === "error" || final.stopReason === "aborted") throw new Error(final.errorMessage ?? final.stopReason);
      const result = toResult(final, model);
      logUsage({
        feature: request.feature,
        userId: request.userId,
        workspaceId: request.workspaceId,
        accountId: target!.accountId,
        status: "ok",
        ms: performance.now() - started,
        usage: result.usage,
        model,
      });
      noted(target!, null);
      await recordUsage(ledger, { workspaceId: request.workspaceId, userId: request.userId ?? null, feature: request.feature, model, ownAccount: target!.accountId !== null, ...usageNumbers(final.usage) });
      return result;
    } catch (error) {
      const failed = failure(final, error, { timedOut: prepared.timedOut(), cancelled: prepared.cancelled() }, {
        feature: request.feature,
        userId: request.userId,
        workspaceId: request.workspaceId,
        accountId: target?.accountId,
        ms: performance.now() - started,
        usage: final ? toResult(final, model).usage : undefined,
        model,
      });
      if (target) noted(target, failed);
      // What the provider used before it failed or was stopped is billed all the same.
      if (final && target) {
        await recordUsage(ledger, { workspaceId: request.workspaceId, userId: request.userId ?? null, feature: request.feature, model, ownAccount: target.accountId !== null, ...usageNumbers(final.usage) });
      }
      throw failed;
    } finally {
      prepared.done();
      finished = true;
      wake?.();
    }
  })();
  // Callers that only iterate still see the failure through the iterator.
  settle.catch(() => {});

  return {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (queue.length) {
          yield queue.shift()!;
          continue;
        }
        if (finished) {
          await settle;
          return;
        }
        await new Promise<void>((resolve) => (wake = resolve));
        wake = null;
      }
    },
    result: () => settle,
  };
}

/**
 * The text of spoken audio (`type`: a supported media type, see lib/voice-notes; `language`: the
 * recorder's interface language, see transcribe.ts). Size-checked
 * (STT_MAX_MB), time-limited (STT_TIMEOUT_SECONDS) and rate-limited like any AI request; the audio
 * is only held in memory and never stored. Throws AiError: "disabled" without speech to text,
 * "tooLarge", "rateLimited", "timeout", "aborted", "provider", "empty" when nothing was heard.
 */
export async function transcribe(
  audio: { bytes: Blob; type: string },
  request: { feature: string; userId?: string | null; workspaceId: string; language?: string | null; signal?: AbortSignal; skipRateLimit?: boolean },
): Promise<string> {
  return (await transcribeSpeakers(audio, request)).text;
}

/**
 * `transcribe` that also says who spoke when the configured model tells speakers apart
 * (`speakers`: ask for it): `segments` are the speakers' stretches, null otherwise, and then
 * `text` is all there is. Same limits, errors and usage as `transcribe`.
 */
export async function transcribeSpeakers(
  audio: { bytes: Blob; type: string },
  request: { feature: string; userId?: string | null; workspaceId: string; language?: string | null; signal?: AbortSignal; skipRateLimit?: boolean; speakers?: boolean },
): Promise<{ text: string; segments: SpokenSegment[] | null }> {
  if (!request.workspaceId) throw new AiError("disabled", "AI runs only for a workspace");
  const target = await aiTargetFor(request.workspaceId);
  const stt = target?.config.stt;
  if (!target || !stt) throw new AiError("disabled", "Speech to text is not configured for this workspace");
  if (!audio.bytes.size) throw new AiError("invalid", "The recording is empty");
  if (audio.bytes.size > stt.maxBytes) throw new AiError("tooLarge", `Recordings can be at most ${Math.round(stt.maxBytes / 1024 / 1024)} MB`);
  if (!request.skipRateLimit) takeRateLimit(request);
  const timeout = AbortSignal.timeout(stt.timeoutMs);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  const started = performance.now();
  const testing = testBackend(target)?.transcribe;
  const ledger = await usageLedger(runtime.override);
  let detail = `bytes=${audio.bytes.size}`;
  try {
    await holdToLimit(ledger, request.workspaceId, target.accountId !== null);
    const { text: heard, seconds, segments: spoken } = testing
      ? await testing(audio).then((r) => (typeof r === "string" ? { text: r, seconds: null, segments: null } : { text: r.text, seconds: null, segments: request.speakers ? r.segments : null }))
      : await fetchTranscription(stt, audio, signal, request.language, { speakers: request.speakers });
    if (seconds) detail += ` seconds=${Math.round(seconds)}`;
    // A subtitler's credit or a video's sign-off, written over silence (lib/speech-artifacts).
    const { text, dropped } = dropSpeechArtifacts(heard);
    if (dropped.length) detail += ` artifacts=${dropped.length}`;
    if (!text) throw new AiError("empty", "Nothing was heard in the recording");
    // Each stretch loses the same artifacts the whole text did; a stretch left empty drops.
    const segments = spoken
      ?.map((s) => ({ ...s, text: dropSpeechArtifacts(s.text).text }))
      .filter((s) => s.text) ?? null;
    noted(target, null);
    logUsage({
      feature: request.feature,
      userId: request.userId,
      workspaceId: request.workspaceId,
      accountId: target.accountId,
      status: "ok",
      ms: performance.now() - started,
      model: stt.model,
      detail,
    });
    // Speech to text is priced by the minute, which the provider doesn't say: counted, at no cost.
    await recordUsage(ledger, { workspaceId: request.workspaceId, userId: request.userId ?? null, feature: request.feature, model: stt.model, ownAccount: target.accountId !== null, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, costUsd: 0 });
    return { text, segments: segments?.length ? segments : null };
  } catch (error) {
    const failed = failure(null, error, { timedOut: timeout.aborted, cancelled: request.signal?.aborted === true }, {
      feature: request.feature,
      userId: request.userId,
      workspaceId: request.workspaceId,
      accountId: target.accountId,
      ms: performance.now() - started,
      model: stt.model,
      detail,
    });
    noted(target, failed);
    throw failed;
  }
}

/** Vectors for `texts`, in order. Throws AiError ("disabled" without an embeddings model). */
export async function embed(
  texts: string[],
  request: { feature: string; userId?: string | null; workspaceId: string; signal?: AbortSignal; skipRateLimit?: boolean },
): Promise<number[][]> {
  if (!texts.length) return [];
  if (!request.workspaceId) throw new AiError("disabled", "AI runs only for a workspace");
  const target = await aiTargetFor(request.workspaceId);
  const config = target?.config ?? aiConfig();
  const testing = testBackend(target)?.embed;
  if (!target || (!testing && !config.embeddings)) throw new AiError("disabled", "No embeddings model is configured for this workspace");
  const size = texts.reduce((n, t) => n + t.length, 0);
  if (size > contentChars(config.limits) * 4) throw new AiError("tooLarge", "Too much text for one embeddings request");
  if (!request.skipRateLimit) takeRateLimit(request);
  const timeout = AbortSignal.timeout(config.limits.timeoutMs);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  const started = performance.now();
  const ledger = await usageLedger(runtime.override);
  try {
    await holdToLimit(ledger, request.workspaceId, target.accountId !== null);
    const { vectors, tokens } = testing
      ? { vectors: await testing(texts), tokens: 0 }
      : await fetchEmbeddings(config.embeddings!, texts, signal);
    noted(target, null);
    logUsage({
      feature: request.feature,
      userId: request.userId,
      workspaceId: request.workspaceId,
      accountId: target.accountId,
      status: "ok",
      ms: performance.now() - started,
      usage: { inputTokens: tokens, outputTokens: 0, totalTokens: tokens, costUsd: 0 },
      model: config.embeddings?.model ?? "test",
    });
    // Embeddings' prices aren't known here: their tokens are counted, at no cost.
    await recordUsage(ledger, { workspaceId: request.workspaceId, userId: request.userId ?? null, feature: request.feature, model: config.embeddings?.model ?? "test", ownAccount: target.accountId !== null, inputTokens: tokens, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, costUsd: 0 });
    return vectors;
  } catch (error) {
    const failed = failure(null, error, { timedOut: timeout.aborted, cancelled: request.signal?.aborted === true }, {
      feature: request.feature,
      userId: request.userId,
      workspaceId: request.workspaceId,
      accountId: target.accountId,
      ms: performance.now() - started,
      model: config.embeddings?.model ?? "test",
    });
    noted(target, failed);
    throw failed;
  }
}
