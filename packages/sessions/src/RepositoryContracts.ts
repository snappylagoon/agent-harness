/**
 * Type-only repository contract entry for storage adapters: the repository
 * ports and their supporting types that implement `ISessionUnitOfWork`.
 * Repository implementations and runtime helpers stay private to sessions;
 * expose those from a dedicated public contract when they become needed.
 */
export type { ClaimLease, IEmbeddingJobRepository, ISessionTurnEdgeRepository, ISessionVectorRepository, SummarySource, VectorScan } from "./repositories/Embeddings";
export type { ISessionMemoryRepository, MemoryPageCursor, MemorySearchPage, Neighbours } from "./repositories/Memories";
export type { ISessionOperationRunRepository, OperationRunQuery } from "./repositories/OperationRuns";
export type { ISessionRequestRepository, QueuedAttemptQuery } from "./repositories/Requests";
export type { HistoryCandidates, HistoryEdgeRow, HistoryFileUnitRow, HistoryScan, HistorySummaryRow, ISessionSearchRepository } from "./repositories/Search";
export type { ISessionRepository, SessionListQuery } from "./repositories/Sessions";
export type { ISessionTurnRepository, SessionUsage, TurnLiveness, UsageFilter, UsageRow, WorkingTurn } from "./repositories/Turns";
export type { ISessionUsageRepository, UsageTotals } from "./repositories/Usage";
export type { IVectorIndex, Nearest, NearestHit, NearestQuery, VectorWithin } from "./repositories/VectorIndex";
export type { MemoryBoundary } from "./MemoryBoundary";
