// Engine primitives for extractors, providers and seams. Plugin implementations
// remain consumers of the SDK and must never be imported here.
export {
  FileExtractionCode, FileExtractionError, FileExtractors, DEFAULT_FILE_LIMITS,
  bareMediaType, registerWorkerExtractors, workerExtractorFor, asExtractionError,
  startExtractWorker,
  OwnerOnly, canConfigureTypes, projectAllowed,
  MemoryEmbeddingSchema,
  LocalFileStore, MemoryFileStore, S3FileStore, LocalTraceStore,
} from "@agent-harness/sessions/Authoring";
export type {
  FileUnitKind, FileLimitName, IExtraction, IExtractorWorkerSpec, IFileExtractor,
  IFileInput, IFileLimits, IFileUnit, IFileExtractorsOptions,
  IAccessPolicy, Visibility, ProjectAction, SessionMembership, Project,
  MemoryEmbedding, IFileStore, IFileRange, IFilePutInput, IStoredBlob,
  LocalFileStoreOptions, S3FileStoreOptions, ITraceStore, TraceSettings,
} from "@agent-harness/sessions/Authoring";

export type {
  IProviderEntry, IAccessService, IEmbeddingService, IExtractorsService,
  IFilesService, IScreenService, ITenantService, ITraceStoreService,
} from "@agent-harness/kernel/Authoring";
export type {
  LocalTranscriber, LocalAvailability, LocalTranscribeOptions, AiCallError, SecretResolver,
} from "@agent-harness/core/Authoring";
export {
  AiCallErrorKind, aiCallError,
  AnthropicAuth, parseAnthropicModels, OpenAiDialect,
  AGENT_START, AGENT_START_MAX,
  AiRole, AiStopReason, BINDING_SHAPE_CHAT,
  ChatFinishReason, ReasoningDetailType, AiFileMedium,
  AiModelSource, AiProviderSchema, AiProviderModelSchema, EMPTY_MODEL_FILES,
} from "@agent-harness/core/Authoring";
export type { DiscoveredAnthropicModel, DiscoveredModelCache } from "@agent-harness/core/Authoring";
