export { AI_PREFIX, HARNESS_PREFIX, SHUTDOWN_PATH, WEB_BUNDLE_PATH_PREFIX, WEB_BUNDLE_VERSION_PATH, WS_PATH, WebhookDeliveryStatus, WireErrorCode, assertNever, ignoreUnknown } from "@agent-harness/protocol";
export { ATTENTION_DECAY_SECONDS, ATTENTION_TIER_ORDER, AttentionTier, attentionTier, compareAttention, type AttentionSortKey } from "@agent-harness/protocol";
export { AssignmentState, AssignmentStateCause, assignmentState, type AssignmentMoment, type AssignmentStateInput, type AssignmentStateResult } from "@agent-harness/protocol";
export { AssignmentResult, AssignmentResultStatus, ASSIGNMENT_RESULT_STATUSES, SubagentSession, parseAssignmentResults } from "@agent-harness/protocol";
export { REQUEST_ORIGIN_KINDS, RequestOriginKind } from "@agent-harness/protocol";
export { DelegateState, DelegateStateCause, STALE_LIMIT_SECONDS, WireTurnState, delegateState, type DelegateStateInput, type DelegateStateResult } from "@agent-harness/protocol";
export { DELEGATE_RESULT_STATUSES, TURN_TRIGGERS, isBackgroundJobHandle, parseDelegateResults, parseJobHandle } from "@agent-harness/protocol";
export { DOCUMENT_KINDS, VERSION_SOURCES, diffDocuments, isDocumentKind, isVersionSource, lineDiff } from "@agent-harness/protocol";
export { AUTOMATION_SOURCE_MAX_BYTES, CONFIG_DOCUMENT_KINDS, isConfigDocumentKind } from "@agent-harness/protocol";
export type { ConfigDocumentKind } from "@agent-harness/protocol";
export type { AutomationScriptDocument, AutomationScriptSummary } from "./Types";
export type { AutomationRun, AutomationGrant, AutomationArtifact } from "./Types";
export type { DiffChange, DiffHunk, DiffLine, DocumentDiff, DocumentKind, TextDiff, VersionSource } from "@agent-harness/protocol";
export * from "./AgentError";
export { createLocalClient } from "./Local";
export type { Dispatch, DispatchRequest, LocalClientOptions, LocalSubscribe, LocalSubscribeRequest } from "./Local";
export type { PluginBatchOp, PluginBatchResult, PluginCollection, PluginFileMeta, PluginListOptions, PluginPage, PluginRecord, PluginScope, PluginSearchOptions, PluginSearchResult } from "./PluginData";
export { createEndpointRef } from "./Endpoint";
export type { Endpoint, EndpointRef } from "./Endpoint";
export { asGap } from "./Client";
export type { GapMarker } from "./Client";
export { createClient } from "./Rest";
export type { ClientOptions, FetchLike } from "./Rest";
export type { ReconnectOptions, WebSocketConstructor, WebSocketLike } from "./Socket";
export type {
  AgentClient,
  CallOptions,
  Camelize,
  ClientFn,
  EventStream,
  FileDownload,
  LocalCaller,
  MethodEvent,
  MethodParams,
  MethodResult,
  Operations,
  RawNotification,
  SessionListItem,
  StorageInventorySummary,
  StorageInventoryCategory,
  StorageInventorySource,
  UploadBody,
  UploadOptions,
  VersionDiff,
  VersionDocument,
  VersionKey,
  VersionSummary,
} from "./Types";
export { HEADER_GENERATION_ID, TERMINAL_JOB_STATUSES, createAiClient } from "./Ai";
export type {
  AiBytes,
  AiCallOptions,
  AiCapabilities,
  AiCapability,
  AiClient,
  AiClientOptions,
  AiJob,
  AiResponse,
  AiStream,
  ImagesRequest,
  ImagesResult,
  ModelsListQuery,
  SpeechRequest,
  TranscriptionRequest,
  TranscriptionResult,
  TranscriptionUpload,
  VideosRequest,
  WaitOptions,
} from "./Ai";
export type {
  ChatRequest,
  ChatResult,
  ChatStreamChunk,
  DecisionsRequest,
  DecisionsResult,
  EmbeddingsRequest,
  EmbeddingsResult,
  ExtractionsRequest,
  ExtractionsResult,
  MessagesRequest,
  MessagesResult,
  RerankRequest,
  RerankResult,
  ResponsesRequest,
  ResponsesResult,
} from "@agent-harness/openrouter";
export { DEFAULT_PROJECT_AGENT, LEGACY_PROJECT_AGENT, agentDisplayName, canonicalAgentId } from "@agent-harness/protocol";
