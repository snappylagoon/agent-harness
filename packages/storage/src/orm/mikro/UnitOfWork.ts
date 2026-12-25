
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
  ITimerRepository,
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
import { MikroLabelRepository } from "./repositories/Labels";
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
import { MikroTimerRepository } from "./repositories/Timers";
import { MikroSessionQueueLeaseRepository } from "./repositories/QueueLeases";
import { MikroTurnActionRepository } from "./repositories/TurnActions";
import { MikroSessionSettingsRepository } from "./repositories/SessionSettings";
import { MikroSessionTypeRepository } from "./repositories/SessionTypes";
import { MikroSessionRepository } from "./repositories/Sessions";
import { MikroSessionTimelineRepository } from "./repositories/Timelines";
import { MikroSessionTurnRepository } from "./repositories/Turns";
import { LeaseTimeoutError, NestedLeaseError, type MikroUnit } from "./Unit";

const LOST =
  /(use a )?closed database|database (is )?closed|database connection|connection is not open|disk i\/o error|unable to open database|not a database|connection (terminated|closed)|terminating connection|not queryable|connection error|ECONNRESET|57P01/i;

export class MikroSessionUnitOfWork implements ISessionUnitOfWork {
  constructor(
    private readonly unit: MikroUnit,
    readonly clock?: IClock,
    private readonly indexes: { readonly pgvector?: { readonly approximate: boolean } } = {},
  ) {}

  private repository<T>(name: string, value: T): T {
    Object.defineProperty(this, name, { value, enumerable: true, configurable: true, writable: true });
    return value;
  }

  private get pgvector(): MikroPgvectorIndex | null {
    return this.repository("pgvector", this.indexes.pgvector === undefined ? null : new MikroPgvectorIndex(this.unit, this.indexes.pgvector.approximate));
  }

  get labels(): ISessionUnitOfWork["labels"] {
    return this.repository("labels", new MikroLabelRepository(this.unit));
  }

  get selfEditJobs(): ISessionUnitOfWork["selfEditJobs"] {
    return this.repository("selfEditJobs", new MikroSelfEditJobs(this.unit));
  }

  get automationScripts(): ISessionUnitOfWork["automationScripts"] {
    return this.repository("automationScripts", new MikroAutomationScriptRepository(this.unit));
  }

  get automationRuns(): ISessionUnitOfWork["automationRuns"] {
    return this.repository("automationRuns", new MikroAutomationRuns(this.unit));
  }

  get automationGrants(): ISessionUnitOfWork["automationGrants"] {
    return this.repository("automationGrants", new MikroAutomationGrants(this.unit));
  }

  get automationArtifacts(): ISessionUnitOfWork["automationArtifacts"] {
    return this.repository("automationArtifacts", new MikroAutomationArtifacts(this.unit));
  }

  get browserAutomation(): ISessionUnitOfWork["browserAutomation"] {
    return this.repository("browserAutomation", new MikroBrowserAutomation(this.unit));
  }

  get computerAutomation(): ISessionUnitOfWork["computerAutomation"] {
    return this.repository("computerAutomation", new MikroComputerAutomation(this.unit));
  }

  get sessionTypes(): ISessionTypeRepository {
    return this.repository("sessionTypes", new MikroSessionTypeRepository(this.unit));
  }

  get sessionSettings(): ISessionSettingsRepository {
    return this.repository("sessionSettings", new MikroSessionSettingsRepository(this.unit));
  }

  get queueLeases(): ISessionQueueLeaseRepository {
    return this.repository("queueLeases", new MikroSessionQueueLeaseRepository(this.unit));
  }

  get turnActions(): ITurnActionRepository {
    return this.repository("turnActions", new MikroTurnActionRepository(this.unit));
  }

  get memoryLabels(): ISessionMemoryLabelRepository {
    return this.repository("memoryLabels", new MikroSessionMemoryLabelRepository(this.unit));
  }

  get toolGroups(): IToolGroupRepository {
    return this.repository("toolGroups", new MikroToolGroupRepository(this.unit));
  }

  get pluginData(): IPluginDataRepository {
    return this.repository("pluginData", new MikroPluginDataRepository(this.unit));
  }

  get pluginGrants(): MikroPluginGrantsRepository {
    return this.repository("pluginGrants", new MikroPluginGrantsRepository(this.unit));
  }

  get pluginTable(): (spec: PluginTableSpec) => IPluginTableRepository {
    return this.repository<(spec: PluginTableSpec) => IPluginTableRepository>("pluginTable", (spec) => new MikroPluginTableRepository(this.unit, this.pluginData as MikroPluginDataRepository, spec));
  }

  get pluginVectors(): IPluginVectorRepository {
    return this.repository("pluginVectors", this.indexes.pgvector === undefined ? new MikroPluginVectorRepository(this.unit) : new MikroPluginVectorsPgvector(this.unit, this.indexes.pgvector.approximate));
  }

  get timers(): ITimerRepository {
    return this.repository("timers", new MikroTimerRepository(this.unit));
  }

  get pluginReactions(): IPluginReactionRepository {
    return this.repository("pluginReactions", new MikroPluginReactionRepository(this.unit));
  }

  get lineage(): ILineageRepository {
    return this.repository("lineage", new MikroLineageRepository(this.unit));
  }

  get browserProfiles(): IBrowserProfileRepository {
    return this.repository("browserProfiles", new MikroBrowserProfileRepository(this.unit));
  }

  get computerProfiles(): IComputerProfileRepository {
    return this.repository("computerProfiles", new MikroComputerProfileRepository(this.unit));
  }

  get sessionAgents(): ISessionAgentRepository {
    return this.repository("sessionAgents", new MikroSessionAgentRepository(this.unit));
  }

  get sessionViews(): ISessionViewRepository {
    return this.repository("sessionViews", new MikroSessionViewRepository(this.unit));
  }

  get projects(): IProjectRepository {
    return this.repository("projects", new MikroProjectRepository(this.unit));
  }

  get sessionProjects(): ISessionProjectRepository {
    return this.repository("sessionProjects", new MikroSessionProjectRepository(this.unit));
  }

  get sessionFolders(): ISessionFolderRepository {
    return this.repository("sessionFolders", new MikroSessionFolderRepository(this.unit));
  }

  get projectPeople(): IProjectPersonRepository {
    return this.repository("projectPeople", new MikroProjectPersonRepository(this.unit));
  }

  get issues(): IIssueRepository {
    return this.repository("issues", new MikroIssueRepository(this.unit));
  }

  get documentVersions(): IDocumentVersionRepository {
    return this.repository("documentVersions", new MikroDocumentVersionRepository(this.unit));
  }

  get eventLog(): IEventLog {
    return this.repository("eventLog", new MikroEventLog(this.unit));
  }

  get notifications(): INotificationRepository {
    return this.repository("notifications", new MikroNotificationRepository(this.unit));
  }

  get webhooks(): IWebhookStore {
    return this.repository("webhooks", new MikroWebhookStore(this.unit));
  }

  get sessions(): ISessionRepository {
    return this.repository("sessions", new MikroSessionRepository(this.unit));
  }

  get timelines(): ISessionTimelineRepository {
    return this.repository("timelines", new MikroSessionTimelineRepository(this.unit));
  }

  get turns(): ISessionTurnRepository {
    return this.repository("turns", new MikroSessionTurnRepository(this.unit));
  }

  get messages(): ISessionMessageRepository {
    return this.repository("messages", new MikroSessionMessageRepository(this.unit));
  }

  get toolCalls(): ISessionToolCallRepository {
    return this.repository("toolCalls", new MikroSessionToolCallRepository(this.unit));
  }

  get feedback(): ISessionFeedbackRepository {
    return this.repository("feedback", new MikroSessionFeedbackRepository(this.unit));
  }

  get events(): ISessionEventRepository {
    return this.repository("events", new MikroSessionEventRepository(this.unit));
  }

  get summaries(): ISessionSummaryRepository {
    return this.repository("summaries", new MikroSessionSummaryRepository(this.unit));
  }

  get memories(): ISessionMemoryRepository {
    return this.repository("memories", new MikroSessionMemoryRepository(this.unit, this.vectorIndex));
  }

  get edges(): ISessionTurnEdgeRepository {
    return this.repository("edges", new MikroSessionTurnEdgeRepository(this.unit));
  }

  get vectors(): ISessionVectorRepository {
    return this.repository("vectors", this.pgvector?.vectors ?? new MikroSessionVectorRepository(this.unit));
  }

  get vectorIndex(): IVectorIndex {
    return this.repository("vectorIndex", this.pgvector ?? new MikroBruteForceVectorIndex(this.unit));
  }

  get embeddingJobs(): IEmbeddingJobRepository {
    return this.repository("embeddingJobs", new MikroEmbeddingJobRepository(this.unit));
  }

  get search(): ISessionSearchRepository {
    return this.repository("search", new MikroSessionSearchRepository(this.unit));
  }

  get traces(): ISessionTraceRepository {
    return this.repository("traces", new MikroSessionTraceRepository(this.unit));
  }

  get usage(): ISessionUsageRepository {
    return this.repository("usage", new MikroSessionUsageRepository(this.unit));
  }

  get operationRuns(): ISessionOperationRunRepository {
    return this.repository("operationRuns", new MikroSessionOperationRunRepository(this.unit));
  }

  get requests(): ISessionRequestRepository {
    return this.repository("requests", new MikroSessionRequestRepository(this.unit));
  }

  get jobs(): ISessionJobRepository {
    return this.repository("jobs", new MikroSessionJobRepository(this.unit));
  }

  get approvalAsks(): ISessionApprovalAskRepository {
    return this.repository("approvalAsks", new MikroSessionApprovalAskRepository(this.unit));
  }

  get approvalClaims(): IApprovalClaimRepository {
    return this.repository("approvalClaims", new MikroApprovalClaimRepository(this.unit));
  }

  get sessionFiles(): ISessionUnitOfWork["sessionFiles"] {
    return this.repository("sessionFiles", new MikroSessionFiles(this.unit));
  }

  get sessionFileUnits(): ISessionUnitOfWork["sessionFileUnits"] {
    return this.repository("sessionFileUnits", new MikroSessionFileUnits(this.unit));
  }

  get secrets(): ISessionUnitOfWork["secrets"] {
    return this.repository("secrets", new MikroSecrets(this.unit));
  }

  get secretKeys(): ISessionUnitOfWork["secretKeys"] {
    return this.repository("secretKeys", new MikroSecretKeys(this.unit));
  }

  get apiTokens(): ISessionUnitOfWork["apiTokens"] {
    return this.repository("apiTokens", new MikroApiTokens(this.unit));
  }

  get pending(): boolean {
    return this.unit.open;
  }

  get managed(): number {
    return this.unit.managed;
  }

  afterCommit(fn: () => void): void {
    this.unit.afterCommit(fn);
  }

  withEventLog<T>(work: (log: IEventLog) => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.unit.withSettledEventLog(unit => work(new MikroEventLog(unit)), signal);
  }

  async commit(): Promise<void> {
    await this.unit.commit();
  }

  /** Commits, then runs `fn` with the lease free (see MikroUnit.outside). */
  outside<T>(fn: () => Promise<T>): Promise<T> { return this.unit.outside(fn); }

  leaseHolder(): ReturnType<MikroUnit["leaseHolder"]> { return this.unit.leaseHolder(); }

  holdsLease(): boolean { return this.unit.holdsLease(); }

  async rollback(): Promise<void> {
    await this.unit.rollback();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.unit.rollback();
  }

  /** True when the error, or a link of its cause chain, is a lease timeout or a nested lease request: the connection is alive but busy. */
  leaseTimeout(error: unknown): boolean {
    const seen = new Set<unknown>();
    let current: unknown = error;
    while (current instanceof Error && !seen.has(current)) {
      seen.add(current);
      if (current instanceof LeaseTimeoutError || current.name === "LeaseTimeoutError" || current instanceof NestedLeaseError || current.name === "NestedLeaseError") {
        return true;
      }
      current = current.cause;
    }
    return false;
  }

  /** A lease timeout is never a lost connection, even when its text looks like one. */
  lostConnection(error: unknown): boolean {
    if (this.leaseTimeout(error)) {
      return false;
    }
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
