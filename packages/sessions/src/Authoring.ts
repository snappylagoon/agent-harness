export { newApiTokenRecord } from "./records/ApiToken";
export { SessionEventKind } from "./Events";
export { describeSeparator } from "./Separators";
export { streamTurnTrace } from "./services/SessionTrace";
export { loadSession } from "./services/SessionAccess";
export { SecretScope, newSecretRow, newSecretKeyRow } from "./records/Secret";
export { canAdminTenant } from "./Access";
export { SessionForbidden, SessionNotFound, SessionRefused } from "./Errors";
export type { SessionMessageContext, SessionMessageUsage } from "./records/Usage";
export type { TurnSeparator } from "./Separators";
export type { Session } from "./records/Session";
export type { SessionTurn } from "./records/Turn";
export { SessionTurnState } from "./records/Turn";
export type { SessionEnv } from "./services/Support";

// Wave 4: extractor protocol, seam contracts and host-injectable access/embedding/trace primitives.
export {
  DEFAULT_FILE_LIMITS,
  FileExtractionCode,
  FileExtractionError,
  FileExtractors,
  asExtractionError,
  bareMediaType,
  registerWorkerExtractors,
  workerExtractorFor,
} from "./files/Extractor";
export type {
  FileLimitName,
  FileUnitKind,
  IExtraction,
  IExtractorWorkerSpec,
  IFileExtractor,
  IFileExtractorsOptions,
  IFileInput,
  IFileLimits,
  IFileUnit,
} from "./files/Extractor";
export { startExtractWorker } from "./files/ExtractWorkerRuntime";
export { OwnerOnly, canConfigureTypes, projectAllowed } from "./Access";
export type { IAccessPolicy, ProjectAction, SessionMembership, Visibility } from "./Access";
export type { Project } from "./records/Project";
export { MemoryEmbeddingSchema } from "./records/Embedding";
export type { MemoryEmbedding } from "./records/Embedding";
export type { ITraceStore, TraceSettings } from "./Trace";
export type { BlobCleanupProof, OwnedBlobDeleteResult, IFilePutInput, IFileRange, IFileStore, IStoredBlob } from "./files/FileStore";
export type { LocalFileStoreOptions } from "./files/Local";
export type { S3FileStoreOptions } from "./files/S3";

// Host-injected store implementations; S3 uses Bun's native client and imports no AWS package.
export { LocalFileStore } from "./files/Local";
export { MemoryFileStore } from "./files/Memory";
export { S3FileStore } from "./files/S3";
export { LocalTraceStore } from "./Trace";

// Wave 5 type-only memory/search leaves; runtime exports stay unchanged.
export type { MemoryAccessSpec, MemoryScope, MemoryScopeSchema, MemoryAccessSpecSchema } from "./MemoryQuery";
export type { SearchToolsInit, searchTools } from "./SearchTools";
