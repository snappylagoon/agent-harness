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

/**
 * `ISessionUnitOfWork`: one transaction, with every repository inside it.
 *
 *     await using uow = await openUnit();      // a failure inside rolls back
 *     const session = await uow.sessions.get(sessionId, { lock: true });
 *     ...
 *     await uow.commit();
 *
 * The caller owns it. Services use the repositories and never commit, so a request is one transaction its controller
 * ends; `generate`, which outlives a request, commits through the journal as the loop reaches each point worth keeping.
 * A repository's `add` and `save` are visible to the others in the same unit at once, committed or not.
 *
 * Python's `async with uow` is `await using` here: `[Symbol.asyncDispose]` rolls back when the block ended without a
 * commit, and ends nothing else, so the caller's database session stays the caller's. The repositories are read-only
 * properties: a unit's repositories are never replaced, so an implementation may hold narrower types.
 */
export interface ISessionUnitOfWork extends AsyncDisposable {
  afterCommit?(fn: () => void): void;
  readonly selfEditJobs: import("./SelfEditJobs").ISelfEditJobs;
  readonly automationScripts: import("./AutomationScripts").IAutomationScriptRepository;
  readonly automationRuns: import("./AutomationRuns").IAutomationRunRepository;
  readonly automationGrants: import("./AutomationRuns").IAutomationGrantRepository;
  readonly automationArtifacts: import("./AutomationRuns").IAutomationArtifactRepository;
  readonly browserAutomation: import("./BrowserAutomation").IBrowserAutomationRepository;
  readonly computerAutomation: import("./ComputerAutomation").IComputerAutomationRepository;
  readonly sessionTypes: ISessionTypeRepository;
  /** A session's own settings layer, over its type's. */
  readonly sessionSettings: ISessionSettingsRepository;
  /** The edit leases of the sessions' queues. */
  readonly queueLeases: ISessionQueueLeaseRepository;
  readonly turnActions: ITurnActionRepository;
  /** The bindings of sessions to agents (`session_agents`), kept as history. */
  readonly sessionAgents: ISessionAgentRepository;
  readonly sessionViews: ISessionViewRepository;
  /** Projects and their repos (`projects`, `project_repos`). */
  readonly projects: IProjectRepository;
  /** Which project a session works in (`session_projects`). */
  readonly sessionProjects: ISessionProjectRepository;
  readonly sessionFolders: ISessionFolderRepository;
  /** The people of a project (`project_people`). */
  readonly projectPeople: IProjectPersonRepository;
  /** Issues, their labels and log (`issues`, `issue_labels`, `issue_links`, `issue_events`). */
  readonly issues: IIssueRepository;
  /** The history of the file-backed documents (`document_versions`), host-wide. */
  readonly documentVersions: IDocumentVersionRepository;
  /** The tenant's memory label registry. */
  readonly memoryLabels: ISessionMemoryLabelRepository;
  /** The custom tool groups (`tool_groups`), host-wide. */
  readonly toolGroups: IToolGroupRepository;
  readonly pluginData: IPluginDataRepository;
  /** The table tier of one collection (`plg_<plugin>__<collection>`); the document tier is `pluginData`. */
  pluginTable(spec: PluginTableSpec): IPluginTableRepository;
  /** The vectors of plugin collections and their lifecycle row (`plugin_vectors`, `plugin_vector_states`). */
  readonly pluginVectors: IPluginVectorRepository;
  readonly pluginReactions: IPluginReactionRepository;
  /** The lineage of task folders (`task_lineage`). */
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
  /** How vectors are ranked (`IVectorIndex`): brute force over the vector rows by default. */
  readonly vectorIndex: IVectorIndex;
  readonly embeddingJobs: IEmbeddingJobRepository;
  /** The scans a search of session history reads from; each joins the session and applies the caller's visibility in SQL. */
  readonly search: ISessionSearchRepository;
  readonly traces: ISessionTraceRepository;
  readonly usage: ISessionUsageRepository;

  readonly operationRuns: ISessionOperationRunRepository;
  readonly requests: ISessionRequestRepository;
  readonly jobs: ISessionJobRepository;
  readonly approvalAsks: ISessionApprovalAskRepository;
  readonly approvalClaims: IApprovalClaimRepository;
  /** The metadata of attachments: leaf rows, written after the session and removed before it. */
  readonly sessionFiles: ISessionFiles;
  /** The text units of extracted files: derived data, removed with their file, their session, and when the file is extracted again. */
  readonly sessionFileUnits: ISessionFileUnits;
  /** The encrypted values of the secret store (`secret:db:`); only `getForUse` returns one. */
  readonly secrets: ISecrets;
  /** The tenants' data keys, wrapped by the master key. */
  readonly secretKeys: ISecretKeys;
  /** The API tokens of the `auth` seam (`api_tokens`): not a session concept, kept with the session tables. */
  readonly apiTokens: IApiTokens;

  commit(): Promise<void>;

  rollback(): Promise<void>;

  /**
   * Whether `error` says this unit's database connection went away (a failover, a dropped socket, a terminated backend):
   * what it wrote since its last commit is gone, and after `rollback` it can go on, on a new connection.
   */
  lostConnection(error: unknown): boolean;
}
