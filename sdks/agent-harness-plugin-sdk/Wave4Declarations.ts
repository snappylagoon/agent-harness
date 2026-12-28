/** Self-contained declarations of the Wave 4 engine primitives. */
export const WAVE4_DECLARATIONS = `
// Wave 4: extractor libraries, provider helpers and host seams.
export declare class AiRole {
  static readonly SYSTEM: AiRole; static readonly USER: AiRole; static readonly ASSISTANT: AiRole; static readonly TOOL: AiRole;
  readonly value: string; readonly sent: boolean;
  private constructor();
  static register(value: string): AiRole;
  static of(value: string): AiRole;
  static all(): readonly AiRole[];
  static [Symbol.iterator](): Iterator<AiRole>;
  toString(): string;
  toJSON(): string;
}
export declare const BINDING_SHAPE_CHAT: "chat";
export declare const AiProviderSchema: IZodParse<AiProvider>;
export declare const AiProviderModelSchema: IZodParse<AiProviderModel>;
export declare const EMPTY_MODEL_FILES: ModelFiles;

export type FileUnitKind = "page" | "slide" | "sheet" | "section" | "text";
export interface IFileUnit { readonly index: number; readonly kind: FileUnitKind; readonly label: string; readonly text: string; }
export interface IExtraction { readonly units: readonly IFileUnit[]; readonly truncated: boolean; readonly warnings: readonly string[]; readonly extractor: { readonly name: string; readonly version: string }; }
export interface IFileInput { readonly bytes: Uint8Array; readonly mediaType: string; readonly name?: string; }
export interface IFileLimits { readonly maxBytes: number; readonly maxUnits: number; readonly maxChars: number; readonly maxUnitChars: number; readonly maxUnzippedBytes: number; readonly maxCompressionRatio: number; readonly timeoutMs: number; }
export type FileLimitName = keyof IFileLimits;
export declare const DEFAULT_FILE_LIMITS: IFileLimits;
export declare const FileExtractionCode: { readonly Unsupported: "unsupported"; readonly TooLarge: "too_large"; readonly Corrupt: "corrupt"; readonly Timeout: "timeout"; readonly LimitExceeded: "limit_exceeded"; };
export type FileExtractionCode = (typeof FileExtractionCode)[keyof typeof FileExtractionCode];
export declare class FileExtractionError extends Error { readonly code: FileExtractionCode; readonly limit?: FileLimitName; constructor(code: FileExtractionCode, message: string, limit?: FileLimitName); }
export interface IExtractorWorkerSpec { readonly module: string; readonly export: string; readonly extractor?: string; }
export interface IFileExtractor { readonly name: string; readonly version: string; handles(mediaType: string): boolean; readonly worker?: IExtractorWorkerSpec; extract(input: IFileInput, limits: IFileLimits): Promise<IExtraction>; }
export interface IFileExtractorsOptions { readonly limits?: Partial<IFileLimits>; readonly workerUrl?: string | URL; }
export declare class FileExtractors {
  constructor(options?: IFileExtractorsOptions);
  register(extractor: IFileExtractor): this;
  find(mediaType: string): IFileExtractor | undefined;
  extract(input: IFileInput, limits?: Partial<IFileLimits>): Promise<IExtraction>;
}
export declare function bareMediaType(mediaType: string): string;
export declare function registerWorkerExtractors(extractors: readonly IFileExtractor[]): void;
export declare function workerExtractorFor(spec: IExtractorWorkerSpec): IFileExtractor | undefined;
export declare function asExtractionError(error: unknown): FileExtractionError;
export declare function startExtractWorker(): void;

export interface IEmbeddingService { readonly model: string | null; }
export interface IAccessService { readonly policy: object; }
export interface IScreenService { readonly text: (text: string) => string; }
export interface ITraceStoreService { readonly settings: object; }
export interface IFilesService { readonly kind: string; readonly store: object; }
export interface IExtractorsService { readonly kind: string; readonly registry: object; }

declare module "@deepseek-ai/cordis" {
  interface Context {
    readonly access: IAccessService;
    readonly embedding: IEmbeddingService;
    readonly screen: IScreenService;
    readonly traceStore: ITraceStoreService;
    readonly files: IFilesService;
    readonly extractors: IExtractorsService;
    readonly localTranscriber: LocalTranscriber;
  }
}

export type LocalAvailability = { available: true } | { available: false; reason: string };
export type LocalTranscribeOptions = { readonly model?: string | undefined; readonly prompt?: string | undefined; };
export interface LocalTranscriber {
  availability(model?: string): LocalAvailability;
  transcribe(pcm: Float32Array, language: string | null, signal?: AbortSignal, options?: LocalTranscribeOptions): Promise<string>;
  warm?(model?: string): Promise<void>;
}
export declare const AiCallErrorKind: { readonly Transport: "transport"; readonly Throttle: "throttle"; readonly Request: "request"; readonly ContentFilter: "content_filter"; readonly Canceled: "canceled"; };
export type AiCallErrorKind = (typeof AiCallErrorKind)[keyof typeof AiCallErrorKind];
export declare function aiCallError(fields: { readonly kind: AiCallErrorKind; readonly code: string; readonly message: string; readonly retryable: boolean; readonly partial?: AiMessage | null; readonly status?: number; readonly errorType?: string; }): AiCallError;
export declare const AnthropicAuth: { readonly XApiKey: "x-api-key"; readonly Bearer: "bearer"; };
export type AnthropicAuth = (typeof AnthropicAuth)[keyof typeof AnthropicAuth];
type ProbeVerdict = "supported" | "ignored" | "rejected" | "unknown";
export type DiscoveredAnthropicModel = { readonly id: string; readonly displayName?: string; readonly maxInputTokens?: number; readonly maxOutputTokens?: number; readonly capabilities?: { readonly reasoning: ProbeVerdict; readonly tools: ProbeVerdict; readonly image: ProbeVerdict; }; };
export interface DiscoveredModelCache { read(providerId: string): readonly DiscoveredAnthropicModel[]; write(providerId: string, models: readonly DiscoveredAnthropicModel[]): void; }
export declare function parseAnthropicModels(payload: unknown): DiscoveredAnthropicModel[];
export declare const OpenAiDialect: { readonly DeepSeek: "deepseek"; };
export type OpenAiDialect = (typeof OpenAiDialect)[keyof typeof OpenAiDialect];
export declare const AGENT_START: "agent_start";
export declare const AGENT_START_MAX: 10;

export type Project = { id: string; tenant: string; ownerId: string | null; name: string; slug: string; kind: "folder" | "coding"; rootPath: string; createdAt: Date; updatedAt: Date; };
type ProjectRole = "owner" | "editor" | "viewer";
export type ProjectAction = "view" | "admin";
export type SessionMembership = { readonly projectId: string; readonly role: ProjectRole | null; };
export type Visibility = { readonly everything: boolean; readonly ownerIds: ReadonlySet<string>; readonly labels: Readonly<Record<string, ReadonlySet<string>>>; readonly projects: ReadonlyMap<string, ProjectRole>; readonly tenant: string | null; };
export interface IAccessPolicy {
  canView(caller: AiCaller, session: Session): boolean;
  canRun(caller: AiCaller, session: Session): boolean;
  canAdmin(caller: AiCaller, session: Session): boolean;
  canViewIn?(caller: AiCaller, session: Session, membership: SessionMembership | null): boolean;
  canRunIn?(caller: AiCaller, session: Session, membership: SessionMembership | null): boolean;
  canAdminIn?(caller: AiCaller, session: Session, membership: SessionMembership | null): boolean;
  canSearchMemory(caller: AiCaller): boolean;
  canSearchHistory(caller: AiCaller): boolean;
  canReadFull(caller: AiCaller): boolean;
  canConfigureTypes?(caller: AiCaller): boolean;
  canProject?(caller: AiCaller, project: Project, action: ProjectAction): boolean;
  visibility(caller: AiCaller): Visibility;
}
export declare class OwnerOnly implements IAccessPolicy {
  constructor(tenant?: string | (() => string | null) | null);
  protected tenantOf(): string | null;
  canView(caller: AiCaller, session: Session): boolean;
  canRun(caller: AiCaller, session: Session): boolean;
  canAdmin(caller: AiCaller, session: Session): boolean;
  canSearchMemory(): boolean;
  canSearchHistory(): boolean;
  canReadFull(): boolean;
  canProject(caller: AiCaller, project: Project): boolean;
  canConfigureTypes(caller: AiCaller): boolean;
  visibility(caller: AiCaller): Visibility;
}
export declare function canConfigureTypes(policy: IAccessPolicy, caller: AiCaller): boolean;
export declare function projectAllowed(policy: IAccessPolicy, caller: AiCaller, project: Project, action: ProjectAction): boolean;
export type MemoryEmbedding = { readonly model: string; readonly dimensions?: number; readonly batch: number; readonly maxAttempts: number; };
export declare const MemoryEmbeddingSchema: IZodParse<MemoryEmbedding>;

export interface IFileRange { readonly start: number; readonly end?: number; }
export interface IFilePutInput { readonly tenant: string; readonly data: Uint8Array | ReadableStream<Uint8Array>; readonly sha256?: string; readonly maxBytes?: number; }
export interface IStoredBlob { readonly key: string; readonly sha256: string; readonly bytes: number; readonly existed: boolean; }
export interface IFileStore {
  readonly kind: string;
  put(input: IFilePutInput): Promise<IStoredBlob>;
  get(tenant: string, key: string, range?: IFileRange): Promise<ReadableStream<Uint8Array> | null>;
  head(tenant: string, key: string): Promise<{ readonly bytes: number } | null>;
  delete(tenant: string, key: string): Promise<boolean>;
  presign(tenant: string, key: string, options: { readonly expiresSeconds: number }): Promise<string | null>;
}
export interface LocalFileStoreOptions { readonly directory: string; }
export interface S3FileStoreOptions {
  readonly bucket: string; readonly endpoint?: string; readonly region?: string; readonly accessKeyId?: string; readonly secretAccessKey?: string;
  readonly credentials?: () => Promise<{ readonly accessKeyId?: string; readonly secretAccessKey?: string }>;
  readonly prefix?: string;
}
export declare class MemoryFileStore implements IFileStore {
  readonly kind: "memory";
  put(input: IFilePutInput): Promise<IStoredBlob>;
  get(tenant: string, key: string, range?: IFileRange): Promise<ReadableStream<Uint8Array> | null>;
  head(tenant: string, key: string): Promise<{ readonly bytes: number } | null>;
  delete(tenant: string, key: string): Promise<boolean>;
  presign(tenant: string, key: string, options: { readonly expiresSeconds: number }): Promise<string | null>;
}
export declare class LocalFileStore implements IFileStore {
  readonly kind: "local"; readonly options: LocalFileStoreOptions;
  constructor(options: LocalFileStoreOptions);
  put(input: IFilePutInput): Promise<IStoredBlob>;
  get(tenant: string, key: string, range?: IFileRange): Promise<ReadableStream<Uint8Array> | null>;
  head(tenant: string, key: string): Promise<{ readonly bytes: number } | null>;
  delete(tenant: string, key: string): Promise<boolean>;
  presign(tenant: string, key: string, options: { readonly expiresSeconds: number }): Promise<string | null>;
}
export declare class S3FileStore implements IFileStore {
  readonly kind: "s3"; readonly options: S3FileStoreOptions;
  constructor(options: S3FileStoreOptions);
  put(input: IFilePutInput): Promise<IStoredBlob>;
  get(tenant: string, key: string, range?: IFileRange): Promise<ReadableStream<Uint8Array> | null>;
  head(tenant: string, key: string): Promise<{ readonly bytes: number } | null>;
  delete(tenant: string, key: string): Promise<boolean>;
  presign(tenant: string, key: string, options: { readonly expiresSeconds: number }): Promise<string | null>;
}
export interface ITraceStore {
  put(key: string, data: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array>;
  list(prefix: string): Promise<string[]>;
  deletePrefix(prefix: string): Promise<number>;
  append(key: string, data: Uint8Array, offset: number): Promise<void>;
  size(key: string): Promise<number | null>;
}
export type TraceSettings = { readonly store: ITraceStore; readonly writer?: string; readonly flushBytes?: number; readonly flushSeconds?: number; readonly maxBufferBytes?: number; readonly putTimeout?: number; readonly redact?: ((line: string) => string) | null; readonly write?: boolean; readonly singleObject?: boolean; };
export declare class LocalTraceStore implements ITraceStore {
  readonly root: string;
  constructor(root: string);
  put(key: string, data: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array>;
  list(prefix: string): Promise<string[]>;
  deletePrefix(prefix: string): Promise<number>;
  append(key: string, data: Uint8Array, offset: number): Promise<void>;
  size(key: string): Promise<number | null>;
}
`;
