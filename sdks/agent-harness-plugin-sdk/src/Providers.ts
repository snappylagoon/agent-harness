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

declare const SDK_MODULES_ONLY: boolean;
// Source execution keeps the engine's exact setter identities for plain
// development. The release build defines SDK_MODULES_ONLY, so released copies
// use the host-injected binders instead of a private copy of the host limit state.
export const setDefaultRunningDelegates = typeof SDK_MODULES_ONLY !== "undefined" && SDK_MODULES_ONLY ? boundDelegates : hostDelegates;
export const setMaxModelStreams = typeof SDK_MODULES_ONLY !== "undefined" && SDK_MODULES_ONLY ? boundStreams : hostStreams;
export { ModelsRegistry, ProvidersRegistry } from "@agent-harness/kernel/Authoring";
