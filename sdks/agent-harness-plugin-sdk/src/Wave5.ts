// Shared Wave 5 Data and Tools authoring contracts. Type-only: importing the SDK
// constructs no services, repositories, schemas or tool runtimes.
import type { ISessionUnitOfWork } from "@agent-harness/sessions";
import type { IAiToolRuntime } from "@agent-harness/agent/Authoring";
import type { Context } from "@agent-harness/kernel/Authoring";
import type { AiClient } from "@agent-harness/core/Authoring";
import type { IStorage } from "@agent-harness/storage/Storage";
import type { IAccessPolicy } from "@agent-harness/sessions/Authoring";
import type { MemoryEmbedding } from "@agent-harness/sessions/Authoring";
import type { IFileStore } from "@agent-harness/sessions/Authoring";

export type { AiToolDeclaration, AiToolOptions, AiToolContext, AiToolFunction } from "@agent-harness/agent/Authoring";
export type { SessionConflict } from "@agent-harness/sessions/services";
export type { FileStoreError } from "@agent-harness/sessions";
export type {
  PluginCollectionManifest, PluginDataField, PluginDataFile, PluginDataLimits,
  PluginDataVector, PluginDataApi, PluginDataTier, PluginDataState,
  PluginDataEventKind, PluginDataFieldType, PluginDataScope,
  PluginDataVectorMetric, PluginDataVectorState, PluginDataVectorEventKind,
  PluginDataLifecycle, PluginDataLifecycleEvent, PluginDataTransition,
  PluginDataVectorEvent, PluginDataVectorLifecycle, PluginDataVectorSpec,
  PluginDataVectorTransition, PluginDataFilter, PluginDataFilterLeaf,
  PluginDataFilterError, PluginDataFilterParse, PluginDataOrder, PluginDataScalar,
  PluginDataFilterOp, PluginDataOrderDirection, PluginChangeEvent,
  PluginReactionAction, PluginReactionBinding, PluginReactionDelivery,
  PluginReactionDeliveryEvent, PluginReactionFilter, PluginReactionInput,
  PluginReactionPolicy, PluginReactionRetry, PluginReactionDeliveryState,
  PluginReactionDeliveryEventKind, SchemaValidator, PluginDataValidation,
  PluginDataRecordError, PluginDataParseResult, PluginDataManifestError,
} from "@agent-harness/core";
export type { AiApprovalDuration } from "@agent-harness/core";
export type { IDataService } from "@agent-harness/kernel";
export type IPluginDataDeclaration = NonNullable<import("@agent-harness/kernel").IPluginDefinition<never>["data"]>;
export type {
  PluginCollectionRecord, PluginMigrationRecord, PluginRecord, PluginEventRecord,
  PluginFileRecord, PluginVectorRecord, PluginVectorStateRecord,
  PluginReactionRecord, PluginReactionDeliveryRecord,
} from "@agent-harness/sessions";
export type {
  IPluginDataRepository, IPluginTableRepository, PluginTableSpec,
  PluginDataCollectionKey, PluginDataKey, PluginDataQuery, PluginDataPage,
  PluginWriteMeta,
} from "@agent-harness/sessions";
export type {
  IPluginVectorRepository, PluginVectorCapabilities, PluginVectorQuery,
  PluginVectorScope, PluginVectorHit, PluginVectorNearest, PluginUnembedded,
} from "@agent-harness/sessions";
export type { IPluginReactionRepository } from "@agent-harness/sessions";
export type { LookupUnit } from "@agent-harness/sessions";
export type { MemoryScope, MemoryAccessSpec } from "@agent-harness/sessions/Authoring";
export type { EmbeddingCounts, EmbeddingProfile } from "@agent-harness/sessions";
export type { FileToolsInit } from "@agent-harness/sessions";
export type { SearchToolsInit } from "@agent-harness/sessions/Authoring";
export type { IssueToolsInit } from "@agent-harness/sessions";
export type { TimerToolsInit } from "@agent-harness/sessions";
export type { WorktreeToolsInit } from "@agent-harness/sessions";
export type { AssignmentTalkToolsInit } from "@agent-harness/sessions";
export type {
  IAiToolRuntime, AiToolSpec, AiToolError, AiToolErrorKind, AiToolAccess,
  AiToolApproval, AiToolList, AiToolInvocation, AiToolInvocationInput,
  AiToolOutcome, AiToolCompleted, AiToolFailed, AiToolDeferred, AiToolProvenance,
  AiUnaskedCall,
} from "@agent-harness/agent/Authoring";
export type { AgentAssignment, AgentAssignmentHost } from "@agent-harness/agent";
export type { AgentTerminalPort } from "@agent-harness/core";
export type { ProcessListener } from "@agent-harness/agent";
export type { TaskCheckout } from "@agent-harness/agent";
export type { ToolCallContext, WorkspaceFolder } from "@agent-harness/agent";
export type { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
export type { ShellKind, ShellSpec } from "@agent-harness/agent";

/** The data repositories on the existing host unit, including its lease lifecycle. */
export interface IDataUnitOfWork extends Pick<ISessionUnitOfWork,
  "pluginData" | "pluginTable" | "pluginVectors" | "pluginReactions" |
  "afterCommit" | "commit" | "outside" | "rollback" | "lostConnection" | "leaseTimeout"
>, AsyncDisposable {}

/** Exact host values, not bundled implementations or new singleton factories. */
export interface DataHostBindings {
  readonly PluginDataApi: typeof import("@agent-harness/core").PluginDataApi;
  readonly PluginDataTier: typeof import("@agent-harness/core").PluginDataTier;
  readonly PluginDataState: typeof import("@agent-harness/core").PluginDataState;
  readonly PluginDataEventKind: typeof import("@agent-harness/core").PluginDataEventKind;
  readonly PluginDataVectorMetric: typeof import("@agent-harness/core").PluginDataVectorMetric;
  readonly PluginDataVectorState: typeof import("@agent-harness/core").PluginDataVectorState;
  readonly PluginDataVectorEventKind: typeof import("@agent-harness/core").PluginDataVectorEventKind;
  readonly PluginReactionDeliveryState: typeof import("@agent-harness/core").PluginReactionDeliveryState;
  readonly PluginReactionDeliveryEventKind: typeof import("@agent-harness/core").PluginReactionDeliveryEventKind;
  readonly AiApprovalDuration: typeof import("@agent-harness/core").AiApprovalDuration;
  readonly SessionConflict: typeof import("@agent-harness/sessions/services").SessionConflict;
  readonly FileStoreError: typeof import("@agent-harness/sessions").FileStoreError;
  readonly DEFAULT_FILE_MAX_BYTES: typeof import("@agent-harness/sessions").DEFAULT_FILE_MAX_BYTES;
  readonly createSchemaValidator: typeof import("@agent-harness/core").createSchemaValidator;
  readonly parsePluginCollection: typeof import("@agent-harness/core").parsePluginCollection;
  readonly parsePluginFilter: typeof import("@agent-harness/core").parsePluginFilter;
  readonly parsePluginOrder: typeof import("@agent-harness/core").parsePluginOrder;
  readonly transitionCollection: typeof import("@agent-harness/core").transitionCollection;
  readonly transitionVector: typeof import("@agent-harness/core").transitionVector;
  readonly servingGeneration: typeof import("@agent-harness/core").servingGeneration;
  readonly vectorSpecChanged: typeof import("@agent-harness/core").vectorSpecChanged;
  readonly canReact: typeof import("@agent-harness/core").canReact;
  readonly evaluateReactionFilter: typeof import("@agent-harness/core").evaluateReactionFilter;
  readonly nextDepth: typeof import("@agent-harness/core").nextDepth;
  readonly reduceDelivery: typeof import("@agent-harness/core").reduceDelivery;
  readonly newId: typeof import("@agent-harness/core").newId;
  readonly newPluginCollection: typeof import("@agent-harness/sessions").newPluginCollection;
  readonly newPluginMigration: typeof import("@agent-harness/sessions").newPluginMigration;
  readonly newPluginFile: typeof import("@agent-harness/sessions").newPluginFile;
  readonly newPluginVector: typeof import("@agent-harness/sessions").newPluginVector;
  readonly newPluginVectorState: typeof import("@agent-harness/sessions").newPluginVectorState;
  readonly newPluginReactionDelivery: typeof import("@agent-harness/sessions").newPluginReactionDelivery;
  readonly profileOf: typeof import("@agent-harness/sessions").profileOf;
  readonly vectorsOf: typeof import("@agent-harness/sessions").vectorsOf;
  readonly blobKey: typeof import("@agent-harness/sessions").blobKey;
  readonly stageBlobBytes: typeof import("@agent-harness/sessions/services").stageBlobBytes;
  readonly registerBlobWriter: typeof import("@agent-harness/sessions/services").registerBlobWriter;
  readonly publishBlobWriter: typeof import("@agent-harness/sessions/services").publishBlobWriter;
  readonly settleBlobWriterFailure: typeof import("@agent-harness/sessions/services").settleBlobWriterFailure;
  readonly collectOwnedFileBlobs: typeof import("@agent-harness/sessions/services").collectOwnedFileBlobs;
}

/** Factories stay in the host; plugins register the returned runtimes themselves. */
export interface ToolsHostBindings {
  readonly localRuntime: (...declarations: Parameters<typeof import("@agent-harness/agent").LocalRuntime.of>) => IAiToolRuntime;
  readonly assignmentRuntime: (...args: ConstructorParameters<typeof import("@agent-harness/agent").AgentAssignmentRuntime>) => IAiToolRuntime;
  readonly tool: typeof import("@agent-harness/agent").tool;
  readonly aiToolListOf: typeof import("@agent-harness/agent/Authoring").aiToolListOf;
  readonly aiToolListEverything: typeof import("@agent-harness/agent/Authoring").aiToolListEverything;
  readonly AiToolInvocationSchema: Pick<typeof import("@agent-harness/agent/Authoring").AiToolInvocationSchema, "parse">;
  readonly MemoryScopeSchema: Pick<typeof import("@agent-harness/sessions/Authoring").MemoryScopeSchema, "parse">;
  readonly MemoryAccessSpecSchema: Pick<typeof import("@agent-harness/sessions/Authoring").MemoryAccessSpecSchema, "parse">;
  readonly BuiltinTool: typeof import("@agent-harness/agent/tools/BuiltinNames").BuiltinTool;
  readonly DEFAULT_BUILTIN_TOOLS: typeof import("@agent-harness/agent/tools/BuiltinNames").DEFAULT_BUILTIN_TOOLS;
  readonly FOLDER_TOOLS: typeof import("@agent-harness/agent/tools/BuiltinNames").FOLDER_TOOLS;
  readonly WORKSPACES_ENV: typeof import("@agent-harness/agent").WORKSPACES_ENV;
  readonly ShellKind: typeof import("@agent-harness/agent").ShellKind;
  readonly builtinTools: (...args: Parameters<typeof import("@agent-harness/agent").builtinTools>) => IAiToolRuntime;
  readonly fileTools: typeof import("@agent-harness/sessions").fileTools;
  readonly searchTools: typeof import("@agent-harness/sessions/Authoring").searchTools;
  readonly issueTools: typeof import("@agent-harness/sessions").issueTools;
  readonly timerTools: typeof import("@agent-harness/sessions").timerTools;
  readonly worktreeTools: typeof import("@agent-harness/sessions").worktreeTools;
  readonly assignmentTalkTools: typeof import("@agent-harness/sessions").assignmentTalkTools;
  readonly turnUnitOf: typeof import("@agent-harness/sessions").turnUnitOf;
  readonly reviewRequiredFor: typeof import("@agent-harness/sessions").reviewRequiredFor;
  readonly chooseShell: typeof import("@agent-harness/agent").chooseShell;
  readonly describeShell: typeof import("@agent-harness/agent").describeShell;
  readonly isShellKind: typeof import("@agent-harness/agent").isShellKind;
  readonly sessionReach: typeof import("@agent-harness/agent").sessionReach;
  readonly sessionWorkspaces: typeof import("@agent-harness/agent").sessionWorkspaces;
  readonly toolCallContext: typeof import("@agent-harness/agent").toolCallContext;
  readonly inFullFolder: typeof import("@agent-harness/agent").inFullFolder;
  readonly bashUnasked: typeof import("@agent-harness/agent").bashUnasked;
  readonly terminalRunUnasked: typeof import("@agent-harness/agent").terminalRunUnasked;
  readonly terminalSendUnasked: typeof import("@agent-harness/agent").terminalSendUnasked;
}

/** Cross-plugin service lookups and redaction remain host-owned and live. */
export interface PluginServiceBindings {
  readonly registryClient: (ctx: Context) => AiClient;
  readonly storageOf: (ctx: Context) => Pick<IStorage, "unitOfWork" | "readOnlyUnit" | "capabilities">;
  readonly liveAccess: (ctx: Context) => IAccessPolicy;
  readonly liveTenant: (ctx: Context) => () => string;
  readonly liveEmbedding: (ctx: Context) => () => MemoryEmbedding | null;
  readonly embeddingFor: (ctx: Context, model?: string, dimensions?: number) => MemoryEmbedding | null;
  readonly liveFiles: (ctx: Context) => IFileStore | null;
  readonly scrubText: (text: string) => string;
}
