/**
 * The pi-ai side of the AI layer: builds one provider for the configured AI_PROVIDER (only the API
 * implementation it needs; SDKs load lazily on the first request) and a Models collection holding
 * it. Nothing outside src/server/ai imports pi-ai, so the library can be swapped here.
 */
import {
  clampThinkingLevel,
  createModels,
  createProvider,
  type Api,
  type Context,
  type Model,
  type Models,
  type ProviderStreams,
  type StreamOptions,
} from "@earendil-works/pi-ai";
import type { AiChatConfig, AiConfig } from "./config";

/** What the service sends requests through: a Models collection and the model to use. */
export type AiBackend = {
  models: Models;
  model: Model<Api>;
  /** The cheaper model for simple jobs (AI_FAST_MODEL, see features.ts), at the same provider. */
  fast?: Model<Api>;
  /**
   * The models people may pick in the AI chat, the main one first (then the fast one and
   * AI_CHAT_MODELS); just the main one when there is no choice.
   */
  choices?: Model<Api>[];
  /** Embeddings without HTTP (tests); the service uses the OpenAI-compatible endpoint otherwise. */
  embed?: (texts: string[]) => Promise<number[][]>;
  /** Speech to text without HTTP (tests); the service uses the OpenAI-compatible endpoint otherwise. */
  transcribe?: (audio: { bytes: Blob; type: string }) => Promise<string | { text: string; segments: { speaker: string; start: number; end: number; text: string }[] | null }>;
  /** The provider wants a session id per conversation (OpenCode's `x-opencode-session`). */
  sessions?: boolean;
  /** Requests go through this fetch (a person's own server, see fetch.ts). */
  fetch?: typeof fetch;
  /**
   * Its models may write tool calls as markup in their text (OpenAI-compatible servers, local
   * models: lib/text-tool-calls.ts), which index.ts then reads as calls; never for the others.
   */
  textToolCalls?: boolean;
};

/** How much a model that thinks should think (see AiRequest.thinking). */
export type AiThinking = "off" | "low" | "medium";

/**
 * Sends one model turn. Without `thinking` the model thinks as its provider sets it up (Claude 5.5:
 * adaptive thinking at high effort). With it, the request goes through the library's
 * provider-neutral thinking levels, moved to the nearest one the model has: Claude Sonnet and Opus
 * 5.5 can't stop thinking, so "off" is low effort for them.
 */
export function streamTurn(models: Models, model: Model<Api>, context: Context, options: StreamOptions, thinking?: AiThinking) {
  if (!thinking) return models.stream(model, context, options);
  const level = clampThinkingLevel(model, thinking);
  return models.streamSimple(model, context, level === "off" ? options : { ...options, reasoning: level });
}

/** One implementation for all the provider's models, or one per wire API for mixed providers. */
type ApiLoader = () => Promise<ProviderStreams | Partial<Record<Api, ProviderStreams>>>;

const ZAI_BASE_URL = "https://api.z.ai/api/paas/v4";

/**
 * Per provider kind: its wire API (for models the catalog doesn't know), default endpoint, catalog
 * (for known models' API, endpoint and limits), whether requests carry a session id, and headers
 * every request sends.
 */
const KINDS: Record<
  AiChatConfig["provider"],
  { api: Api; baseUrl: string; streams: ApiLoader; catalog?: () => Promise<readonly Model<Api>[]>; sessions?: boolean; headers?: Record<string, string> }
> = {
  anthropic: {
    api: "anthropic-messages",
    baseUrl: "https://api.anthropic.com",
    streams: async () => (await import("@earendil-works/pi-ai/api/anthropic-messages.lazy")).anthropicMessagesApi(),
    catalog: async () => (await import("@earendil-works/pi-ai/providers/anthropic")).anthropicProvider().getModels(),
  },
  openai: {
    api: "openai-responses",
    baseUrl: "https://api.openai.com/v1",
    streams: async () => (await import("@earendil-works/pi-ai/api/openai-responses.lazy")).openAIResponsesApi(),
    catalog: async () => (await import("@earendil-works/pi-ai/providers/openai")).openaiProvider().getModels(),
  },
  google: {
    api: "google-generative-ai",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    streams: async () => (await import("@earendil-works/pi-ai/api/google-generative-ai.lazy")).googleGenerativeAIApi(),
    catalog: async () => (await import("@earendil-works/pi-ai/providers/google")).googleProvider().getModels(),
  },
  // OpenCode Go serves each model over its own API (chat completions, Responses, Anthropic's
  // Messages or Gemini's) and asks clients to name themselves and send a stable id per conversation.
  "opencode-go": {
    api: "openai-completions",
    baseUrl: "https://opencode.ai/inference/go/v1",
    streams: async () => {
      const [{ withOpenCodeSessionHeader }, completions, responses, messages, gemini] = await Promise.all([
        import("@earendil-works/pi-ai/providers/opencode-headers"),
        openAICompletions(),
        import("@earendil-works/pi-ai/api/openai-responses.lazy").then((m) => m.openAIResponsesApi()),
        import("@earendil-works/pi-ai/api/anthropic-messages.lazy").then((m) => m.anthropicMessagesApi()),
        import("@earendil-works/pi-ai/api/google-generative-ai.lazy").then((m) => m.googleGenerativeAIApi()),
      ]);
      return {
        "openai-completions": withOpenCodeSessionHeader(completions),
        "openai-responses": withOpenCodeSessionHeader(responses),
        "anthropic-messages": withOpenCodeSessionHeader(messages),
        "google-generative-ai": withOpenCodeSessionHeader(gemini),
      };
    },
    catalog: async () => (await import("@earendil-works/pi-ai/providers/opencode-go")).opencodeGoProvider().getModels(),
    sessions: true,
    headers: { "User-Agent": "Leafdesk" },
  },
  // OpenRouter serves Anthropic's models over the Messages API and the rest over chat completions;
  // its catalog also lists image and classifier models, which the chat can't use.
  openrouter: {
    api: "openai-completions",
    baseUrl: "https://openrouter.ai/api/v1",
    streams: async () => {
      const [completions, messages] = await Promise.all([
        openAICompletions(),
        import("@earendil-works/pi-ai/api/anthropic-messages.lazy").then((m) => m.anthropicMessagesApi()),
      ]);
      return { "openai-completions": completions, "anthropic-messages": messages };
    },
    catalog: async () =>
      (await import("@earendil-works/pi-ai/providers/openrouter"))
        .openrouterProvider()
        .getModels()
        .filter((m) => m.api === "openai-completions" || m.api === "anthropic-messages"),
  },
  xai: {
    api: "openai-responses",
    baseUrl: "https://api.x.ai/v1",
    streams: async () => (await import("@earendil-works/pi-ai/api/openai-responses.lazy")).openAIResponsesApi(),
    catalog: async () => (await import("@earendil-works/pi-ai/providers/xai")).xaiProvider().getModels(),
  },
  moonshotai: {
    api: "openai-completions",
    baseUrl: "https://api.moonshot.ai/v1",
    streams: openAICompletions,
    catalog: async () => (await import("@earendil-works/pi-ai/providers/moonshotai")).moonshotaiProvider().getModels(),
  },
  minimax: {
    api: "anthropic-messages",
    baseUrl: "https://api.minimax.io/anthropic",
    streams: async () => (await import("@earendil-works/pi-ai/api/anthropic-messages.lazy")).anthropicMessagesApi(),
    catalog: async () => (await import("@earendil-works/pi-ai/providers/minimax")).minimaxProvider().getModels(),
  },
  // The library's Z.AI models point at the GLM Coding Plan's endpoint, a subscription meant for
  // coding tools; an API key from the Z.AI platform is billed at the general one.
  zai: {
    api: "openai-completions",
    baseUrl: ZAI_BASE_URL,
    streams: openAICompletions,
    catalog: async () =>
      (await import("@earendil-works/pi-ai/providers/zai"))
        .zaiProvider()
        .getModels()
        .map((m) => ({ ...m, baseUrl: ZAI_BASE_URL })),
  },
  "openai-compatible": { api: "openai-completions", baseUrl: "", streams: openAICompletions },
  ollama: { api: "openai-completions", baseUrl: "http://localhost:11434/v1", streams: openAICompletions },
  lmstudio: { api: "openai-completions", baseUrl: "http://localhost:1234/v1", streams: openAICompletions },
};

async function openAICompletions() {
  return (await import("@earendil-works/pi-ai/api/openai-completions.lazy")).openAICompletionsApi();
}

/**
 * The model to call: the catalog's entry when pi-ai knows it (limits, costs, compatibility flags),
 * otherwise one described from the settings, so new model ids work without a library update.
 */
async function resolveModel(chat: AiChatConfig, config: AiConfig): Promise<Model<Api>> {
  const kind = KINDS[chat.provider];
  const baseUrl = chat.baseUrl ?? kind.baseUrl;
  const headers = kind.headers ? { headers: kind.headers } : {};
  const known = (await kind.catalog?.())?.find((m) => m.id === chat.model);
  if (known) return { ...known, provider: chat.provider, baseUrl: knownBaseUrl(known, kind.api, chat.baseUrl), ...headers };
  const local = kind.api === "openai-completions";
  return {
    id: chat.model,
    name: chat.model,
    api: kind.api,
    provider: chat.provider,
    baseUrl,
    reasoning: false,
    input: chat.imageInput ? ["text", "image"] : ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: local ? config.limits.contextWindow : 128_000,
    maxTokens: config.limits.maxOutputTokens,
    // Ollama, LM Studio, vLLM and similar servers speak an older dialect of the chat API.
    ...(local
      ? { compat: { supportsDeveloperRole: false, supportsReasoningEffort: false, supportsStore: false, maxTokensField: "max_tokens" } }
      : {}),
    ...headers,
  } as Model<Api>;
}

/**
 * A catalog model's endpoint: the catalog's own, or AI_BASE_URL when set. AI_BASE_URL is the `/v1`
 * root, which Anthropic's client adds itself, so it is dropped for a mixed provider's Messages models.
 */
function knownBaseUrl(known: Model<Api>, kindApi: Api, override: string | null) {
  if (!override) return known.baseUrl;
  return known.api === "anthropic-messages" && kindApi !== "anthropic-messages" ? override.replace(/\/v1$/, "") : override;
}

/** A Models collection with one provider: the configured one, authenticated with our key only. */
export async function createBackend(config: AiConfig): Promise<AiBackend | null> {
  const chat = config.chat;
  if (!chat) return null;
  const kind = KINDS[chat.provider];
  const model = await resolveModel(chat, config);
  const fast = chat.fastModel ? await resolveModel({ ...chat, model: chat.fastModel }, config) : null;
  const extra = await Promise.all((chat.chatModels ?? []).map((id) => resolveModel({ ...chat, model: id }, config)));
  const choices = [model, ...(fast ? [fast] : []), ...extra];
  const streams = await kind.streams();
  const provider = createProvider({
    id: chat.provider,
    name: chat.provider,
    baseUrl: model.baseUrl,
    // The key comes from our settings, never from the provider's own environment variables or a
    // credential store: what docs/ai.md documents is what gets used.
    auth: {
      apiKey: {
        name: "AI_API_KEY",
        // Keyless local servers (Ollama, LM Studio) ignore the header, but the client needs a value.
        resolve: async () => ({ auth: { apiKey: chat.apiKey ?? (kind.api === "openai-completions" ? "none" : "") }, source: "AI_API_KEY" }),
      },
    },
    models: choices,
    api: streams,
  });
  const models = createModels();
  models.setProvider(provider);
  return { models, model, ...(fast ? { fast } : {}), choices, sessions: kind.sessions, textToolCalls: kind.api === "openai-completions", ...(chat.fetch ? { fetch: chat.fetch } : {}) };
}
