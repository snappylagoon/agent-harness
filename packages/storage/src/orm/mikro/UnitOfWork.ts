/**
 * `MikroSessionUnitOfWork`: `ISessionUnitOfWork` over MikroORM, with the same semantics as `SqlSessionUnitOfWork`: one
 * transaction begun at the first statement, ended by `commit` / `rollback`; a disposed unit rolls back.
 *
 * All 22 repositories are implemented.
 */

import type { IClock } from "@agent-harness/core";
import { MikroAutomationScriptRepository } from "./repositories/AutomationScripts";
import { MikroAutomationRuns, MikroAutomationGrants, MikroAutomationArtifacts } from "./repositories/AutomationRuns";
import { MikroBrowserAutomation } from "./repositories/BrowserAutomation";
import { MikroComputerAutomation } from "./repositories/ComputerAutomation";
import type { IEventLog } from "../../EventLog";
import type { INotificationRepository } from "../../Notifications";
import type { IWebhookStore } from "../../Webhooks";
import type { ISessionApprovalAskRepository } from "@agent-harness/sessions/repositories/ApprovalAsks";
import type { IApprovalClaimRepository } from "@agent-harness/sessions";
import type {
  IEmbeddingJobRepository,
  ISessionTurnEdgeRepository,
  ISessionVectorRepository,
} from "@agent-harness/sessions/repositories/Embeddings";
import type { ISessionEventRepository } from "@agent-harness/sessions/repositories/Events";
import type { ISessionFeedbackRepository } from "@agent-harness/sessions/repositories/Feedback";
import type {
  ISessionUnitOfWork,
  IDocumentVersionRepository,
  IIssueRepository,
  IProjectPersonRepository,
  IProjectRepository,
  ISessionAgentRepository,
  ISessionViewRepository,
  ISessionFolderRepository,
  ISessionProjectRepository,
  ISessionMemoryLabelRepository,
  IBrowserProfileRepository,
  IComputerProfileRepository,
  ILineageRepository,
  IToolGroupRepository,
  ISessionQueueLeaseRepository,
  ITurnActionRepository,
  ISessionSettingsRepository,
  IPluginDataRepository,
  IPluginTableRepository,
  PluginTableSpec,
  IPluginVectorRepository,
  IPluginReactionRepository,
} from "@agent-harness/sessions";
import type { ISessionJobRepository } from "@agent-harness/sessions/repositories/Jobs";
import type { ISessionMemoryRepository } from "@agent-harness/sessions/repositories/Memories";
import type { ISessionMessageRepository } from "@agent-harness/sessions/repositories/Messages";
import type { ISessionRequestRepository } from "@agent-harness/sessions/repositories/Requests";
import type { ISessionTypeRepository } from "@agent-harness/sessions/repositories/SessionTypes";
import type { ISessionRepository } from "@agent-harness/sessions/repositories/Sessions";
import type { ISessionSearchRepository } from "@agent-harness/sessions/repositories/Search";
import type { ISessionSummaryRepository } from "@agent-harness/sessions/repositories/Summaries";
import type { ISessionTimelineRepository } from "@agent-harness/sessions/repositories/Timelines";
import type { ISessionToolCallRepository } from "@agent-harness/sessions/repositories/ToolCalls";
import type { ISessionTraceRepository } from "@agent-harness/sessions/repositories/Traces";
import type { ISessionTurnRepository } from "@agent-harness/sessions/repositories/Turns";
import type { ISessionOperationRunRepository } from "@agent-harness/sessions/repositories/OperationRuns";
import type { ISessionUsageRepository } from "@agent-harness/sessions/repositories/Usage";
import type { IVectorIndex } from "@agent-harness/sessions/repositories/VectorIndex";
import { MikroApiTokens } from "./repositories/ApiTokens";
import { MikroSelfEditJobs } from "./repositories/SelfEditJobs";
import { MikroSessionApprovalAskRepository } from "./repositories/ApprovalAsks";
import { MikroApprovalClaimRepository } from "./repositories/ApprovalClaims";
import { MikroEventLog } from "./repositories/EventLog";
import { MikroNotificationRepository } from "./repositories/Notifications";
import { MikroWebhookStore } from "./repositories/Webhooks";
import { MikroEmbeddingJobRepository, MikroSessionTurnEdgeRepository, MikroSessionVectorRepository } from "./repositories/Embeddings";
import { MikroPgvectorIndex } from "./repositories/PgvectorIndex";
import { MikroBruteForceVectorIndex } from "./repositories/VectorIndex";
import { MikroSessionEventRepository } from "./repositories/Events";
import { MikroSessionFeedbackRepository } from "./repositories/Feedback";
import { MikroSessionFileUnits } from "./repositories/FileUnits";
import { MikroSessionFiles } from "./repositories/Files";
import { MikroSessionMemoryRepository } from "./repositories/Memories";
import { MikroSessionMessageRepository } from "./repositories/Messages";
import { MikroSessionRequestRepository } from "./repositories/Requests";
import { MikroSecretKeys, MikroSecrets } from "./repositories/Secrets";
import { MikroSessionSearchRepository } from "./repositories/Search";
import { MikroSessionSummaryRepository } from "./repositories/Summaries";
import { MikroSessionToolCallRepository } from "./repositories/ToolCalls";
import { MikroSessionTraceRepository } from "./repositories/Traces";
import { MikroSessionOperationRunRepository } from "./repositories/OperationRuns";
import { MikroSessionUsageRepository } from "./repositories/Usage";
import { MikroSessionJobRepository } from "./repositories/Jobs";
import { MikroDocumentVersionRepository } from "./repositories/DocumentVersions";
import { MikroIssueRepository } from "./repositories/Issues";
import { MikroSessionFolderRepository } from "./repositories/SessionFolders";
import { MikroProjectPersonRepository, MikroProjectRepository, MikroSessionProjectRepository } from "./repositories/Projects";
import { MikroSessionAgentRepository } from "./repositories/SessionAgents";
import { MikroSessionViewRepository } from "./repositories/SessionViews";
import { MikroSessionMemoryLabelRepository } from "./repositories/MemoryLabels";
import { MikroBrowserProfileRepository } from "./repositories/BrowserProfiles";
import { MikroComputerProfileRepository } from "./repositories/ComputerProfiles";
import { MikroLineageRepository } from "./repositories/Lineage";
import { MikroToolGroupRepository } from "./repositories/ToolGroups";
import { MikroPluginTableRepository } from "./repositories/PluginTableData";
import { MikroPluginDataRepository } from "./repositories/PluginData";
import { MikroPluginGrantsRepository } from "./repositories/PluginGrants";
import { MikroPluginVectorRepository } from "./repositories/PluginVectors";
import { MikroPluginVectorsPgvector } from "./repositories/PluginVectorsPgvector";
import { MikroPluginReactionRepository } from "./repositories/PluginReactions";
import { MikroSessionQueueLeaseRepository } from "./repositories/QueueLeases";
import { MikroTurnActionRepository } from "./repositories/TurnActions";
import { MikroSessionSettingsRepository } from "./repositories/SessionSettings";
import { MikroSessionTypeRepository } from "./repositories/SessionTypes";
import { MikroSessionRepository } from "./repositories/Sessions";
import { MikroSessionTimelineRepository } from "./repositories/Timelines";
import { MikroSessionTurnRepository } from "./repositories/Turns";
import type { MikroUnit } from "./Unit";

/** Errors that say the connection went away (better-sqlite3 and the file under it, or PostgreSQL's `pg` client): what `lostConnection` answers true to. */
const LOST =
  /(use a )?closed database|database (is )?closed|database connection|connection is not open|disk i\/o error|unable to open database|not a database|connection (terminated|closed)|terminating connection|not queryable|connection error|ECONNRESET|57P01/i;

export class MikroSessionUnitOfWork implements ISessionUnitOfWork {
  readonly selfEditJobs: ISessionUnitOfWork["selfEditJobs"];
  readonly automationScripts: ISessionUnitOfWork["automationScripts"];
  readonly automationRuns: ISessionUnitOfWork["automationRuns"];
  readonly automationGrants: ISessionUnitOfWork["automationGrants"];
  readonly automationArtifacts: ISessionUnitOfWork["automationArtifacts"];
  readonly browserAutomation: ISessionUnitOfWork["browserAutomation"];
  readonly computerAutomation: ISessionUnitOfWork["computerAutomation"];
  readonly sessionTypes: ISessionTypeRepository;
  /** A session's own settings layer, over its type's. */
  readonly sessionSettings: ISessionSettingsRepository;
  /** The edit leases of the sessions' queues. */
  readonly queueLeases: ISessionQueueLeaseRepository;
  /** The actions on turns and who did them. */
  readonly turnActions: ITurnActionRepository;
  /** The tenant's memory label registry. */
  readonly memoryLabels: ISessionMemoryLabelRepository;
  readonly toolGroups: IToolGroupRepository;
  readonly pluginData: IPluginDataRepository;
  /** The plugin capability grants: host only, not part of the session port. */
  readonly pluginGrants: MikroPluginGrantsRepository;
  readonly pluginTable: (spec: PluginTableSpec) => IPluginTableRepository;
  readonly pluginVectors: IPluginVectorRepository;
  readonly pluginReactions: IPluginReactionRepository;
  readonly lineage: ILineageRepository;
  readonly browserProfiles: IBrowserProfileRepository;
  readonly computerProfiles: IComputerProfileRepository;
  readonly sessionAgents: ISessionAgentRepository;
  readonly sessionViews: ISessionViewRepository;
  readonly projects: IProjectRepository;
  readonly sessionProjects: ISessionProjectRepository;
  readonly sessionFolders: ISessionFolderRepository;
  readonly projectPeople: IProjectPersonRepository;
  readonly issues: IIssueRepository;
  readonly documentVersions: IDocumentVersionRepository;

  /** The event log and its consumers (EVENT_BUS_PLAN section 3.3); appends join this unit's transaction. */
  readonly eventLog: IEventLog;

  /** The notification inbox (EVENT_BUS_PLAN section 3.6). */
  readonly notifications: INotificationRepository;
  /** Outbound webhook subscriptions and their delivery log (EVENT_BUS_PLAN section 3.7). */
  readonly webhooks: IWebhookStore;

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

  readonly sessionFiles: ISessionUnitOfWork["sessionFiles"];
  readonly sessionFileUnits: ISessionUnitOfWork["sessionFileUnits"];
  readonly secrets: ISessionUnitOfWork["secrets"];
  readonly secretKeys: ISessionUnitOfWork["secretKeys"];

  readonly apiTokens: ISessionUnitOfWork["apiTokens"];

  constructor(
    private readonly unit: MikroUnit,
    readonly clock?: IClock,
    indexes: { readonly pgvector?: { readonly approximate: boolean } } = {},
  ) {
    this.sessionTypes = new MikroSessionTypeRepository(unit);
    this.selfEditJobs = new MikroSelfEditJobs(unit);
    this.automationScripts = new MikroAutomationScriptRepository(unit);
    this.automationRuns = new MikroAutomationRuns(unit);
    this.automationGrants = new MikroAutomationGrants(unit);
    this.browserAutomation = new MikroBrowserAutomation(unit);
    this.computerAutomation = new MikroComputerAutomation(unit);
    this.automationArtifacts = new MikroAutomationArtifacts(unit);
    this.sessionSettings = new MikroSessionSettingsRepository(unit);
    this.memoryLabels = new MikroSessionMemoryLabelRepository(unit);
    this.toolGroups = new MikroToolGroupRepository(unit);
    this.pluginData = new MikroPluginDataRepository(unit);
    this.pluginGrants = new MikroPluginGrantsRepository(unit);
    this.pluginTable = (spec) => new MikroPluginTableRepository(unit, this.pluginData as MikroPluginDataRepository, spec);
    this.pluginVectors = indexes.pgvector === undefined ? new MikroPluginVectorRepository(unit) : new MikroPluginVectorsPgvector(unit, indexes.pgvector.approximate);
    this.pluginReactions = new MikroPluginReactionRepository(unit);
    this.lineage = new MikroLineageRepository(unit);
    this.browserProfiles = new MikroBrowserProfileRepository(unit);
    this.computerProfiles = new MikroComputerProfileRepository(unit);
    this.sessionAgents = new MikroSessionAgentRepository(unit);
    this.sessionViews = new MikroSessionViewRepository(unit);
    this.projects = new MikroProjectRepository(unit);
    this.sessionProjects = new MikroSessionProjectRepository(unit);
    this.sessionFolders = new MikroSessionFolderRepository(unit);
    this.projectPeople = new MikroProjectPersonRepository(unit);
    this.issues = new MikroIssueRepository(unit);
    this.documentVersions = new MikroDocumentVersionRepository(unit);
    this.eventLog = new MikroEventLog(unit);
    this.notifications = new MikroNotificationRepository(unit);
    this.webhooks = new MikroWebhookStore(unit);
    this.queueLeases = new MikroSessionQueueLeaseRepository(unit);
    this.turnActions = new MikroTurnActionRepository(unit);
    this.sessions = new MikroSessionRepository(unit);
    this.timelines = new MikroSessionTimelineRepository(unit);
    this.turns = new MikroSessionTurnRepository(unit);
    this.messages = new MikroSessionMessageRepository(unit);
    this.toolCalls = new MikroSessionToolCallRepository(unit);
    this.feedback = new MikroSessionFeedbackRepository(unit);
    this.events = new MikroSessionEventRepository(unit);
    this.summaries = new MikroSessionSummaryRepository(unit);
    const pgvector = indexes.pgvector === undefined ? null : new MikroPgvectorIndex(unit, indexes.pgvector.approximate);
    this.vectorIndex = pgvector ?? new MikroBruteForceVectorIndex(unit);
    this.memories = new MikroSessionMemoryRepository(unit, this.vectorIndex);
    this.edges = new MikroSessionTurnEdgeRepository(unit);
    this.vectors = pgvector === null ? new MikroSessionVectorRepository(unit) : pgvector.vectors;
    this.embeddingJobs = new MikroEmbeddingJobRepository(unit);
    this.search = new MikroSessionSearchRepository(unit);
    this.traces = new MikroSessionTraceRepository(unit);
    this.usage = new MikroSessionUsageRepository(unit);
    this.operationRuns = new MikroSessionOperationRunRepository(unit);
    this.requests = new MikroSessionRequestRepository(unit);
    this.jobs = new MikroSessionJobRepository(unit);
    this.approvalAsks = new MikroSessionApprovalAskRepository(unit);
    this.approvalClaims = new MikroApprovalClaimRepository(unit);
    this.sessionFiles = new MikroSessionFiles(unit);
    this.sessionFileUnits = new MikroSessionFileUnits(unit);
    this.secrets = new MikroSecrets(unit);
    this.secretKeys = new MikroSecretKeys(unit);
    this.apiTokens = new MikroApiTokens(unit);
  }

  /** Whether statements ran since the last commit or rollback. */
  get pending(): boolean {
    return this.unit.open;
  }

  /** How many entities MikroORM's own identity map holds: always 0, by design (`Unit.ts`). */
  get managed(): number {
    return this.unit.managed;
  }

  /** Runs `fn` after this unit's next successful commit (what `afterCommitOf` of the event bus looks for). */
  afterCommit(fn: () => void): void {
    this.unit.afterCommit(fn);
  }

  /** Committed event-log access: waits outside the queue for caller work to settle, then owns a short transaction. */
  withEventLog<T>(work: (log: IEventLog) => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.unit.withSettledEventLog(unit => work(new MikroEventLog(unit)), signal);
  }

  async commit(): Promise<void> {
    await this.unit.commit();
  }

  /** The unit holding the connection lease now (this one or another), or null. It never takes the lease. */
  leaseHolder(): ReturnType<MikroUnit["leaseHolder"]> { return this.unit.leaseHolder(); }

  /** True while this unit holds the connection lease: a unit opened inside its flow would wait for itself. */
  holdsLease(): boolean { return this.unit.holdsLease(); }

  async rollback(): Promise<void> {
    await this.unit.rollback();
  }

  /** Roll back what the block wrote and did not commit, at the end of `await using`. */
  async [Symbol.asyncDispose](): Promise<void> {
    await this.unit.rollback();
  }

  /** Whether `error` says the database connection went away: anywhere in the error's `cause` chain. */
  lostConnection(error: unknown): boolean {
    const seen = new Set<unknown>();
    let current: unknown = error;
    while (current instanceof Error && !seen.has(current)) {
      seen.add(current);
      if (LOST.test(current.message)) {
        return true;
      }
      current = current.cause;
    }
    return false;
  }
}
