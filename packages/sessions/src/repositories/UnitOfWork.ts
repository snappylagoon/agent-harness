import type { IApiTokens } from "./ApiTokens";
import type { ISessionApprovalAskRepository } from "./ApprovalAsks";
import type { IEmbeddingJobRepository, ISessionTurnEdgeRepository, ISessionVectorRepository } from "./Embeddings";
import type { ISessionEventRepository } from "./Events";
import type { ISessionFeedbackRepository } from "./Feedback";
import type { ISessionFileUnits } from "./FileUnits";
import type { ISessionFiles } from "./Files";
import type { ISessionJobRepository } from "./Jobs";
import type { IIssueRepository } from "./Issues";
import type { IProjectPersonRepository, IProjectRepository, ISessionProjectRepository } from "./Projects";
import type { ISessionFolderRepository } from "./SessionFolders";
import type { ISessionMemoryRepository } from "./Memories";
import type { ISessionMessageRepository } from "./Messages";
import type { ISessionQueueLeaseRepository } from "./QueueLeases";
import type { ITurnActionRepository } from "./TurnActions";
import type { IApprovalClaimRepository } from "./ApprovalClaims";
import type { ISessionRequestRepository } from "./Requests";
import type { ISecretKeys, ISecrets } from "./Secrets";
import type { ISessionSearchRepository } from "./Search";
import type { ISessionMemoryLabelRepository } from "./MemoryLabels";
import type { IBrowserProfileRepository } from "./BrowserProfiles";
import type { IComputerProfileRepository } from "./ComputerProfiles";
import type { ILineageRepository } from "./Lineage";
import type { IToolGroupRepository } from "./ToolGroups";
import type { IPluginDataRepository, IPluginTableRepository, PluginTableSpec } from "./PluginData";
import type { IPluginVectorRepository } from "./PluginVectors";
import type { IPluginReactionRepository } from "./PluginReactions";
import type { ITimerRepository } from "./Timers";
import type { IDocumentVersionRepository } from "./DocumentVersions";
import type { ISessionAgentRepository } from "./SessionAgents";
import type { ISessionViewRepository } from "./SessionViews";
import type { ISessionSettingsRepository } from "./SessionSettings";
import type { ISessionTypeRepository } from "./SessionTypes";
import type { ISessionRepository } from "./Sessions";
import type { ISessionSummaryRepository } from "./Summaries";
import type { ISessionTimelineRepository } from "./Timelines";
import type { ISessionToolCallRepository } from "./ToolCalls";
import type { ISessionTraceRepository } from "./Traces";
import type { ISessionTurnRepository } from "./Turns";
import type { ISessionOperationRunRepository } from "./OperationRuns";
import type { ISessionUsageRepository } from "./Usage";
import type { IVectorIndex } from "./VectorIndex";

export const TransactionOwnership = { Owned: "owned", Borrowed: "borrowed" } as const;
export type TransactionOwnership = (typeof TransactionOwnership)[keyof typeof TransactionOwnership];
export type UnitTransactionCapabilities = { readonly ownership: TransactionOwnership; readonly afterCommit: boolean };

export interface ISessionUnitOfWork extends AsyncDisposable {
  /** Safe metadata: borrowed units expose this without exposing settlement hooks. */
  transactionCapabilities?(): UnitTransactionCapabilities | Promise<UnitTransactionCapabilities | undefined> | undefined;
  afterCommit?(fn: () => void): void;
  readonly selfEditJobs: import("./SelfEditJobs").ISelfEditJobs;
  readonly automationScripts: import("./AutomationScripts").IAutomationScriptRepository;
  readonly automationRuns: import("./AutomationRuns").IAutomationRunRepository;
  readonly automationGrants: import("./AutomationRuns").IAutomationGrantRepository;
  readonly automationArtifacts: import("./AutomationRuns").IAutomationArtifactRepository;
  readonly browserAutomation: import("./BrowserAutomation").IBrowserAutomationRepository;
  readonly computerAutomation: import("./ComputerAutomation").IComputerAutomationRepository;
  readonly sessionTypes: ISessionTypeRepository;
  readonly sessionSettings: ISessionSettingsRepository;
  readonly queueLeases: ISessionQueueLeaseRepository;
  readonly turnActions: ITurnActionRepository;
  readonly sessionAgents: ISessionAgentRepository;
  readonly sessionViews: ISessionViewRepository;
  readonly harnessSessions: import("./HarnessSessions").IHarnessSessionRepository;
  readonly projects: IProjectRepository;
  readonly sessionProjects: ISessionProjectRepository;
  readonly sessionFolders: ISessionFolderRepository;
  readonly projectPeople: IProjectPersonRepository;
  readonly labels: import("./Labels").ILabelRepository;
  readonly issues: IIssueRepository;
  readonly documentVersions: IDocumentVersionRepository;
  readonly memoryLabels: ISessionMemoryLabelRepository;
  readonly toolGroups: IToolGroupRepository;
  readonly pluginData: IPluginDataRepository;
  pluginTable(spec: PluginTableSpec): IPluginTableRepository;
  readonly pluginVectors: IPluginVectorRepository;
  readonly pluginReactions: IPluginReactionRepository;
  readonly timers: ITimerRepository;
  readonly lineage: ILineageRepository;
  readonly browserProfiles: IBrowserProfileRepository;
  readonly computerProfiles: IComputerProfileRepository;
  readonly sessions: ISessionRepository;
  readonly timelines: ISessionTimelineRepository;
  readonly turns: ISessionTurnRepository;
  readonly messages: ISessionMessageRepository;
  readonly toolCalls: ISessionToolCallRepository;
  readonly feedback: ISessionFeedbackRepository;
  readonly events: ISessionEventRepository;
  readonly summaries: ISessionSummaryRepository;
  readonly memories: ISessionMemoryRepository;
  readonly edges: ISessionTurnEdgeRepository;
  readonly vectors: ISessionVectorRepository;
  readonly vectorIndex: IVectorIndex;
  readonly embeddingJobs: IEmbeddingJobRepository;
  readonly search: ISessionSearchRepository;
  readonly traces: ISessionTraceRepository;
  readonly usage: ISessionUsageRepository;

  readonly operationRuns: ISessionOperationRunRepository;
  readonly requests: ISessionRequestRepository;
  readonly jobs: ISessionJobRepository;
  readonly approvalAsks: ISessionApprovalAskRepository;
  readonly approvalClaims: IApprovalClaimRepository;
  readonly sessionFiles: ISessionFiles;
  readonly sessionFileUnits: ISessionFileUnits;
  readonly secrets: ISecrets;
  readonly secretKeys: ISecretKeys;
  readonly apiTokens: IApiTokens;

  commit(): Promise<void>;

  /** Commits the unit, runs `fn` with the lease free, then lets the unit begin again at its next statement. */
  outside<T>(fn: () => Promise<T>): Promise<T>;

  rollback(): Promise<void>;

  lostConnection(error: unknown): boolean;

  /** True when the error is a lease timeout: the database was busy, the connection was not lost. */
  leaseTimeout(error: unknown): boolean;
}
