/**
 * `repositories`: what the session flow needs of storage, one port per section, and the unit of work around them.
 *
 * Interfaces only: they take and return `sessions/records`, so nothing is defined twice. The database layer implements
 * them over SQL; a second backend, or an in-memory one for tests, is another implementation of these.
 *
 * - `SessionTypes`, `Sessions`: the configuration
 * - `Timelines`, `Turns`, `Messages`: the record
 * - `ToolCalls`: what is in flight
 * - `Feedback`: ratings
 * - `Files`: the metadata of attachments
 * - `Summaries`, `Memories`: what is written about the record
 * - `Embeddings`: turn edges, vectors, the embedding queue
 * - `UnitOfWork`: `ISessionUnitOfWork`, one transaction exposing all of them
 */
export type {
  IEmbeddingJobRepository,
  ISessionTurnEdgeRepository,
  ISessionVectorRepository,
  VectorScan,
} from "./Embeddings";
export type { ISessionEventRepository } from "./Events";
export type { ISessionFeedbackRepository } from "./Feedback";
export type { ISessionFiles } from "./Files";
export type { IApiTokens } from "./ApiTokens";
export type { ISessionApprovalAskRepository } from "./ApprovalAsks";
export type { ISessionJobRepository } from "./Jobs";
export type { IIssueRepository, IssueFilter } from "./Issues";
export type { IProjectPersonRepository, IProjectRepository, ISessionProjectRepository } from "./Projects";
export type { ISessionFolderRepository } from "./SessionFolders";
export type { ISessionMemoryRepository, MemoryPageCursor } from "./Memories";
export type { ISessionMessageRepository } from "./Messages";
export type { ISessionOperationRunRepository, OperationRunQuery } from "./OperationRuns";
export type { ISessionQueueLeaseRepository } from "./QueueLeases";
export type { ITurnActionRepository } from "./TurnActions";
export type { ApprovalClaimOutcome, IApprovalClaimRepository } from "./ApprovalClaims";
export type { ISessionRequestRepository } from "./Requests";
export type { ISecretKeys, ISecrets, SecretKey, SecretValuePatch } from "./Secrets";
export type { HistoryEdgeRow, HistoryScan, HistorySummaryRow, ISessionSearchRepository } from "./Search";
export type { ISessionMemoryLabelRepository } from "./MemoryLabels";
export type { IBrowserProfileRepository } from "./BrowserProfiles";
export type { IComputerProfileRepository } from "./ComputerProfiles";
export type { ILineageRepository } from "./Lineage";
export type { IToolGroupRepository } from "./ToolGroups";
export type { IPluginDataRepository, IPluginTableRepository, PluginTableSpec, PluginDataCollectionKey, PluginDataKey, PluginDataPage, PluginDataQuery, PluginWriteMeta } from "./PluginData";
export type { IPluginVectorRepository, PluginUnembedded, PluginVectorCapabilities, PluginVectorHit, PluginVectorNearest, PluginVectorQuery, PluginVectorScope } from "./PluginVectors";
export type { IPluginReactionRepository } from "./PluginReactions";
export type { IDocumentVersionRepository, VersionPrunePolicy, VersionPruneResult } from "./DocumentVersions";
export type { ISessionAgentRepository } from "./SessionAgents";
export type { ISessionViewRepository } from "./SessionViews";
export type { ISessionSettingsRepository } from "./SessionSettings";
export type { ISessionTypeRepository } from "./SessionTypes";
export type { ISessionRepository, SessionListQuery } from "./Sessions";
export type { ISessionSummaryRepository } from "./Summaries";
export type { ISessionTimelineRepository } from "./Timelines";
export type { ISessionToolCallRepository } from "./ToolCalls";
export type { ISessionTraceRepository } from "./Traces";
export { UsageGroup, sessionUsage } from "./Turns";
export type { ISessionTurnRepository, SessionUsage, TurnLiveness, UsageFilter, UsageRow } from "./Turns";
export type { IVectorIndex, Nearest, NearestHit, NearestQuery, VectorWithin } from "./VectorIndex";
export type { ISessionUnitOfWork } from "./UnitOfWork";
export { OperationUsageGroup, usageTotals, usageTotalsComplete } from "./Usage";
export type { ISessionUsageRepository, UsageTotals } from "./Usage";
export * from "./AutomationScripts";
