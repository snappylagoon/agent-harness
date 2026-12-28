export { AgentScope } from "./agents/Names";
export { parseAgentYaml, checkAgent } from "./agents/Parse";
export type { AgentParsed } from "./agents/Parse";
export { agentToYaml } from "./agents/Serialize";
export type { AgentDefinition, AgentInlineSkill, AgentSkillEntry } from "./agents/Definition";
export type { AgentFileError } from "./agents/Refusals";
export { OPERATIONS, OPERATION_PROMPT_IDS } from "./operations/Names";
export type { OperationPromptId } from "./operations/Names";
export { AiCallerKind, AiCallerSchema } from "./Caller";
export type { AiCaller } from "./Caller";
export { SkillReferenceSource, SkillReferenceStatus } from "./SkillReferences";
export { AiPromptParameterSchema, AiPromptSchema, renderPrompt } from "./Prompt";
export type { AiPrompt, AiPromptParameter } from "./Prompt";
export * as Prompts from "./operations/Prompts";

// Provider-independent model catalogue, trace and leaf helpers. Each name is
// re-exported from its narrow leaf so this entry never reaches the core barrel,
// the bindings/index barrel (concrete providers), or the Bedrock AWS client.
export { AiClient } from "./Client";
export type { BindingFor } from "./Client";
export type { IAiBinding, ChatRoute, ChatStreamItem, EmbedRequest } from "./Execution";
export type { ChatRequest, ChatResult, ChatStreamChunk } from "./converters/Converter";
export { AiTurnSchema } from "./generation/Result";
export { cacheHitRate } from "./generation/Result";
export type { AiTurn } from "./generation/Result";
export { InMemoryCatalogue } from "./models/InMemory";
export type { Describe, Discover, InMemoryCatalogueOptions } from "./models/InMemory";
export type { IAiCatalogue } from "./models/Lookup";
export type { MetadataRefresh, ModelMetadataDiscovery } from "./models/Metadata";
export { modelSettingsOf } from "./models/Cards";
export { AiModelSource, AiProviderSchema, AiProviderModelSchema, providerModelAddress, strictCapabilities } from "./models/Cards";
export type { AiLab, AiLabModel, AiProvider, AiProviderModel } from "./models/Cards";
export { mergePricing, resolve } from "./models/Resolve";
export type { UserFields } from "./models/Resolve";
export { FLAT_LISTS, mergeUserLayer, normalise, userRowsOf } from "./models/Flat";
export type { FlatCatalogue, FlatList, FlatRow } from "./models/Flat";
export { priceUsage, sumUsd } from "./models/Pricing";
export type { AiPricing } from "./models/Pricing";
export { enabledProviderModels, MODEL_LABS_FILE, MODEL_PROVIDERS_FILE, modelFilePaths, parseModelFiles, readModelFiles } from "./models/File";
export { withLocalSpeech } from "./models/LocalSpeech";
export type { ModelFiles } from "./models/File";
export { ModelCatalogueErrorCode } from "./ModelCatalogueErrors";
export { aiMessageExtensions } from "./Messages";
export { AiParameter, multimodalInEmbeddingOut, multimodalInTextOut, supports, textInEmbeddingOut, textInTextOut } from "./models/Capabilities";
export { envSecretResolver } from "./bindings/Credentials";
export type { BindingDeps } from "./bindings/http/Deps";
import { ConverterProtocol } from "./converters/Registry";
export const OPENAI = ConverterProtocol.OpenAi;
export const OPENROUTER = ConverterProtocol.OpenRouter;
export const ANTHROPIC_MESSAGES = ConverterProtocol.AnthropicMessages;
export const GEMINI_GENERATE_CONTENT = ConverterProtocol.GeminiGenerateContent;
export const BEDROCK_CONVERSE = ConverterProtocol.BedrockConverse;
export const OLLAMA = ConverterProtocol.Ollama;
export type { AiTokenCounter } from "./Tokens";
export { AiToolSchema } from "./ToolDefinition";
export type { AiTool } from "./ToolDefinition";

// Provider and seam authoring leaves. Each name comes from its narrow leaf;
// concrete bindings, default provider tables and protocol factories stay with
// the host instead of this entry.
export { TRANSCRIBE_CPP } from "./bindings/Names";
export type { SecretResolver } from "./bindings/Credentials";
export { AnthropicAuth, parseAnthropicModels } from "./bindings/anthropic/Binding";
export type { DiscoveredAnthropicModel, DiscoveredModelCache } from "./bindings/anthropic/Binding";
export { OPENAI_BASE_URL } from "./bindings/openai/Binding";
export { OpenAiDialect } from "./converters/openai/OpenAiWire";
export { ChatFinishReason, ReasoningDetailType } from "./converters/Converter";
export { BINDING_SHAPE_CHAT } from "./Execution";
export { EMPTY_MODEL_FILES } from "./models/File";
export { AGENT_START, AGENT_START_MAX } from "./AgentTalk";
export type { LocalAvailability, LocalTranscribeOptions, LocalTranscriber } from "./LocalTranscriber";

// Narrow authoring leaves shared with the SDK and its plugins. Each name is
// re-exported from its leaf module so this entry stays free of the core barrel
// and concrete provider registration.
export {
  AiFileSchema,
  AiMessageSchema,
  AiReasoningSchema,
  AiRole,
  AiTextSchema,
  AiToolUseSchema,
  aiMessageForModel,
  aiMessageFromText,
  aiMessageSkills,
  aiMessageToolResults,
  aiMessageToolUses,
  defineExtension,
} from "./Messages";
export type { AiContextReference, AiExtension, AiFile, AiMessage } from "./Messages";
export { AiAnswerInvalid, AiAnswerSchema, checkAnswer } from "./ask/Answers";
export { AiApprovalAskSchema, AiApprovalDurationSchema, AiQuestionAskSchema } from "./ask/Asks";
export { AiAskLimitsSchema, AiAskSubjectSchema, AiAskTooLarge, AiQuestionKind, AiQuestionSchema, askApproval, checkAskLimits } from "./ask/Asks";
export { AiContextMeasurementSchema, AiDispatchedRequestSchema, AiStopReasonSchema, AiUsageSchema } from "./generation/Result";
export { AiResolvedTextSettingsSchema, AiTextGenerationSettingsObject } from "./generation/Settings";
export type { AiResolvedTextSettings } from "./generation/Settings";
export { QuestionKind } from "./decisions/Questions";
export type { DecisionJsonMode } from "./decisions/LlmDecider";
export { ASPECTS, ASPECT_IDS, ENDPOINT_KINDS, operationIdOf, operationsOfAspect } from "./operations/Names";
export type { AspectId, EndpointKind, OperationId, OperationNameOf, OperationOptions } from "./operations/Names";
export { ContextKind } from "./ContextComposition";
export type { AiSystemPart } from "./ContextComposition";
export { AiPromptError } from "./Prompt";
export { COMPUTER_TOOL_NAMES, SKILL_TURN_TOOLS } from "./ComputerTools";
export { dropNulls, JsonValueSchema, repr, sparseObject } from "./Base";
export type { JsonValue, MergeRules } from "./Base";
export { newId } from "./Ids";
export { promptTokens } from "./TextTokens";
export { roughTokenCounter } from "./Tokens";
export type { AiCallError } from "./Errors";
export { TOOL_RESULT_CHARS, messagesOf, saidBlock, transcript } from "./operations/Inputs";
export { COMPACTION_BUDGET, outputTokensFor } from "./operations/Budget";
export { SUMMARIZE_PROMPT } from "./operations/Prompts";
export type { FactRuleOptions } from "./operations/Facts";
export type { AiOperationInput } from "./operations/Inputs";

// Agent harness authoring leaves: the harness contracts and the core values
// the harness loop and the CLI harnesses use. Each name is re-exported from
// its leaf so this entry stays free of the core barrel.
export {
  AiApprovalDuration,
  AiApprovalKind,
  aiApprovalDuration,
} from "./ask/Asks";
export type { AiAnswer, AiReplyInput } from "./ask/Answers";
export { AiAnswerOutcomeSchema } from "./ask/Answers";
export { AiAnswerOutcome } from "./ask/Answers";
export { AiAskUnanswered, AiHoldAnswered, AiHoldBroke, AiHoldExpired, AiHoldStopped, hold } from "./ask/Hold";
export type { AiHeld, AiResponder } from "./ask/Hold";
export { AiCall, acloseQuietly, log } from "./generation/Call";
export type { AiCallRetrying, AiCallStarted } from "./generation/Call";
export { AiCallErrorKind, AiCallErrorSchema } from "./Errors";
export { AiRuntimeUpdateSchema, AiStopReason, aiCallError, isAiCallError, isAiTurn } from "./generation/Result";
export type { AiContextMeasurement, AiRuntimeUpdate, AiUsage } from "./generation/Result";
export {
  AI_CACHE_TTLS,
  AiCacheTtl,
  aiIsNotePart,
  aiMessageModelText,
  aiMessageSentText,
  aiMessageText,
  aiMessageWithId,
  type AiContent,
  type AiText,
  type AiToolResult,
  type AiToolUse,
} from "./Messages";
export { roughContextComponents } from "./ContextComposition";
export {
  carriesStoredFile,
  resolveStoredFiles,
  STORED_FILE_TEXT_CAPABILITIES,
} from "./FileResolver";
export type { AiStoredFileRef, IAiFileResolver } from "./FileResolver";
export { roughContextShares } from "./Tokens";
export { AI_TEXT_KNOBS } from "./generation/Settings";
export { AiTextSelectionSchema, selectionKnobs, textSelection } from "./generation/Selection";
export type { AiTextSelection } from "./generation/Selection";
export { toChatRequest } from "./converters/Chat";
export { AiDeltaSchema } from "./generation/Streaming";
export type { AiDelta, AiReasoningDelta, AiStreamEvent, AiTextDelta, AiToolUseStart } from "./generation/Streaming";
export { aiToolChoiceAny, aiToolChoiceNamed } from "./generation/Settings";
export type { AiToolChoice } from "./generation/Settings";
export { DEFAULT_OPERATION_RETENTION_DAYS, OPERATION_RUN_STATUSES, OperationAttemptSchema, OperationDecidedBy, OperationEventKind, OperationRunSchema, OperationRunStatus, OperationSkipReason, OperationTrigger, TURN_PURPOSE, newRunId, operationEventKindOf, operationPurpose, redactFeatures } from "./operations/Run";
export type { OperationAttempt, OperationRun, OperationUsage } from "./operations/Run";
export { FIRST_SENTENCE, firstSentence } from "./operations/Text";
export { AiFileMedium } from "./Media";
export { CATALOG_TOOLS, MCP_LOADING, SKILL_RESOURCE_KINDS } from "./CatalogNames";
export type { McpLoading, SkillResourceKind } from "./CatalogNames";
export { AiErrorCode } from "./ErrorCodes";
export { assertNever } from "@agent-harness/protocol/Never";
export type { IAiGenerator } from "./Execution";
export type { IdFactory } from "./Ids";
export type { Clock } from "./Clock";
export type { AiResolvedModel } from "./models/Cards";
export { aiConversationIssue, aiMessagesAnswering, aiMessagesCloseOpenToolCalls, aiMessagesOpenToolUseIds } from "./generation/Transcript";
export { AGHA_MCP_SERVER, isMcpNamespace, mcpToolName, ownMcpTool } from "./McpNames";

// Harness availability, reasoning and display helpers used by the harness
// implementations and their status probes.
export { HarnessId, HarnessAvailability, HARNESS_STEER_MODES, PI_HARNESS_ID, SteerMode } from "./Harnesses";
export { CODEX_INPUT_CHARACTERS } from "./Harnesses";
export { compareVersions, parseVersion, type ParsedVersion } from "./Versions";
export { HARNESS_NAME } from "./Identity";
export { aiReasoningEffortFromStandard, aiReasoningEffortToStandard, AI_REASONING_EFFORTS, AiReasoningEffort, AiReasoningEffortSchema } from "./generation/Settings";
export { resolvedAddress } from "./models/Cards";
export { NOT_SHOWN, cutWithin, shown, wellFormedPrefix } from "./Truncate";
export { newShortId, sessionIdOfConversation } from "./Ids";
export { textDeltaPhaseOf } from "./TextDeltaPhase";
export type { TextDeltaPhase } from "./TextDeltaPhase";

// Remaining core values the harness loop reads; all from their narrow leaves.
export { merged } from "./Base";
export { AiCachePointSchema, AiToolResultSchema, aiBytesSize, aiIsDisplayOnlyPart, aiMessageCachePoints, aiMessageWithCaller, aiMessageWithReferences } from "./Messages";
export type { AiApprovalAsk, AiAskLimits, AiQuestionAsk } from "./ask/Asks";
export type { AiModelCapabilities } from "./models/Capabilities";
export { messageInputTokens, toolDefinitionTokens } from "./Tokens";
export { AiReasoningDeltaSchema, AiTextDeltaSchema } from "./generation/Streaming";
export { count, span, traceId } from "./Tracing";

// Additional narrow leaves used by the session services.
export { jsonCopy } from "./JsonCopy";
export { MAX_TAGS, checkedTags, mergedTags, normalTags, repoTag, tagsMatch } from "./MemoryTags";
export { normalStatement } from "./MemoryText";
export { SEARCH_MODES, SearchMode } from "./SearchMode";
export type { IAiMemoryStore } from "./Memory";
export { EmbeddingSkipReason, aiFileWithBytes, embeddingInputsOf } from "./EmbeddingInputs";
export type { SkippedPart } from "./EmbeddingInputs";
export { chunkText } from "./Chunking";
export { AiFactsSchema, AiTitleSchema, AiTurnSummarySchema, aiResolutionVerdict } from "./operations/Results";
export type { AiClassification, AiCommitSummary, AiDecision, AiFact, AiFacts, AiRecallChoice, AiResolution, AiSummary, AiTitle, AiTurnSummary } from "./operations/Results";
export type { SelectableSkill, SelectableTool } from "./operations/Catalog";
export type { KeptFact } from "./operations/Recall";
export { AiEmbeddingPurpose } from "./generation/Settings";
export type { EmbedInput } from "./Client";
