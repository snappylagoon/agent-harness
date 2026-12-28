// Same engine values, through a provider-free public entry. Factories are host bindings.
export {
  AiClient, InMemoryCatalogue, AiTurnSchema, modelSettingsOf,
  multimodalInEmbeddingOut, multimodalInTextOut, textInEmbeddingOut, textInTextOut,
  OPENAI_BASE_URL, TRANSCRIBE_CPP, OPENAI, OPENROUTER, ANTHROPIC_MESSAGES, GEMINI_GENERATE_CONTENT,
} from "@agent-harness/core/Authoring";
export type {
  BindingDeps, IAiBinding, ChatRoute, ChatStreamItem, EmbedRequest,
  ChatRequest, ChatResult, ChatStreamChunk, AiTurn, Describe, Discover,
  IAiCatalogue, MetadataRefresh, ModelMetadataDiscovery,
} from "@agent-harness/core/Authoring";
export { ASK_USER_QUESTION } from "@agent-harness/agent/Authoring";
import { setDefaultRunningDelegates as hostDelegates, setMaxModelStreams as hostStreams } from "@agent-harness/agent/Authoring";
import { setDefaultRunningDelegates as boundDelegates, setMaxModelStreams as boundStreams } from "./HostLimits";
export { configureHostLimits, type HostLimitBindings } from "./HostLimits";

// Source execution keeps the engine's exact setter identities for plain
// development. A released bundle has its own entry path and must use the
// host-injected binders instead of a private copy of the host limit state.
const sourceModule = /\/plugin-sdk\/src\/Providers\.ts$/.test(import.meta.url.replaceAll("\\", "/"));
export const setDefaultRunningDelegates = sourceModule ? hostDelegates : boundDelegates;
export const setMaxModelStreams = sourceModule ? hostStreams : boundStreams;
export { ModelsRegistry, ProvidersRegistry } from "@agent-harness/kernel/Authoring";
