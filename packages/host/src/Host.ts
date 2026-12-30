import "./PluginBindings";
import { readHostStorageInventory } from "./StorageInventoryOwners";
import type { StorageInventorySummary } from "./StorageInventorySettings";
import { hostListLabels, hostCreateLabel, hostUpdateLabel, hostDeleteLabel, hostListLabelAssignments, hostSetLabelAssignments, hostCreateLabelCategory, hostRenameLabelCategory, hostDeleteLabelCategory } from "./methods/Labels";
import type { LabelContext, LabelCreateInput, LabelUpdateInput, LabelAssignmentsInput, LabelAssignmentsSetInput, LabelCategoryIdentity, LabelCategoryCreateInput, LabelCategoryRenameInput } from "@agent-harness/sessions/services";
import type { Milestone } from "@agent-harness/sessions";
import { existsSync, mkdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { runGitAsync, samePath } from "@agent-harness/project-git";
import type { GitRunnerLike } from "@agent-harness/project-git";
import type { CommentPage, IPr, IPrCheck, IPrThread, IssueDetail, PrCurrent, PrDetail } from "@agent-harness/project-git";
import { AsyncLocalStorage } from "node:async_hooks";
import { hostname } from "node:os";
import { createManagedExecutor } from "@agent-harness/playwright-runner";
import { AutomationRunDriver } from "./automation/Driver";
import { automationCatalogueTools } from "./automation/CatalogueTools";
import { HostBrowserAutomationRelay } from "./browser/Relay";
import { BrowserAutomationService, noteBrowserTurn } from "./browser/Port";
import { HostComputerAutomationRelay } from "./computer/Relay";
import { ComputerAutomationService, computerStatusReason, noteComputerTurn, type ComputerWindowDirectory } from "./computer/Port";
import { decideAction, type ComputerDeciderConfig } from "./computer/Decider";
import { AiAgentConfigSchema, AiSkillSchema, aiAgentConfigOverriddenBy, AiToolUnion, aiToolListEverything, operationSettings } from "@agent-harness/agent";
import * as automationCatalogue from "@agent-harness/sessions/services";
import { type AutomationScriptDocument, type AutomationScriptSummary } from "@agent-harness/sessions";
import { ensureProjectOrchestrator, runCheckpointJob, runFactsJob, runTitleJob } from "@agent-harness/sessions/services";
import type { EnsureProjectOrchestratorOutput } from "@agent-harness/sessions/services";

import { HookDispatcher, operationsWithModelDefaults } from "@agent-harness/agent";
import type { OperationsSettings } from "@agent-harness/agent";
import type { AiAgentConfigInput } from "@agent-harness/agent";
import { acquireStart, defaultRunningSubagents, logStartWait, maxConcurrentStarts, maxLiveSubagentsPerTree, setMaxConcurrentStarts, setMaxLiveSubagentsPerTree, startSlots } from "@agent-harness/agent";
import type { HookInput } from "@agent-harness/agent";
import { SessionHookActions } from "./SessionHookActions";
import { AsyncLock } from "@agent-harness/core/Async";
import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";
import { linkedSignal } from "@agent-harness/core/LinkedSignal";
import type { LinkedSignal } from "@agent-harness/core/LinkedSignal";
import { HookEvent, TurnHooks } from "@agent-harness/agent";
import { type Timer, AiCallerKind, AiCallerSchema, AiErrorCode, DEFAULT_TIMER_OPTIONS, HostLoop, PluginReactionActionKind, LineageKind, LineageOrigin, ProjectRepoKind, TerminalOpener, type McpLoading, type ProjectRole, type AgentDefinition, type AiCaller, type AiClient, type LocalTranscriber, type AgentTerminalPort, type ComputerActionReceipt, type ComputerTargetReason, type ComputerControllerRequest } from "@agent-harness/core";
import { SEAM_KEYS, SAFE_MODE_ENV, Service, bootHarness, liveClock, loadPluginsConfig } from "@agent-harness/kernel";
import type { Context, IAssignmentOptions, IDictationPort, IDictationUtterance, IKernel, IPluginRowInput } from "@agent-harness/kernel";
import { registryAgent, registryPromptSource, type IRegistryAgentSpec } from "@agent-harness/plugin-agent";
import { AuthError } from "@agent-harness/plugin-auth";
import type { AuthAuditEvent, AuthPluginOptions, AuthService } from "@agent-harness/plugin-auth";
import type { ModelsFiles } from "@agent-harness/plugin-models/ModelsFiles";
import { registryClient, secretResolverOf } from "@agent-harness/plugin-providers";
import type { CouncilPort } from "@agent-harness/plugin-council";
import { councilPort } from "./CouncilPort";
import { reconcileMemberOf } from "./CouncilMembers";
import { initializePersonalities } from "./Personalities";
import { councilTurnWorkflow } from "./CouncilTurns";
import { AccountUsageState } from "./methods/AccountUsage";
import type { AccountUsageRow } from "@agent-harness/protocol";
import type { AccessOptions } from "@agent-harness/plugin-seams/Access";
import { ProjectTeam } from "@agent-harness/sessions/services";
import { ProjectRoleIndex } from "./methods/SessionAccess";
import type { IMarketplaceDone, IMarketplaceInspected, IMarketplaceListed, IMarketplaceUploaded, MarketplaceKind, Scope } from "@agent-harness/plugin-marketplace";
import type { EmbeddingOptions } from "@agent-harness/plugin-seams/Embedding";
import type { ExtractorsService } from "@agent-harness/plugin-seams/Extractors";
import type { FilesPluginOptions, FilesService } from "@agent-harness/plugin-seams/Files";
import { forwardRegistryChanges } from "./ConfigHooks";
import { HarnessesState, hostHarnessesInstall, hostHarnessesModels, hostHarnessesSignIn, hostHarnessesStatus } from "./methods/Harnesses";
import type { HarnessModelList } from "@agent-harness/harnesses";
import type { HarnessStatusView, HarnessesOptions, InstallResult, SignInResult } from "./methods/Harnesses";
import { hostLookupSource } from "./HookLookups";
import { mountPluginHooks } from "./PluginHooks";
import { pluginAssignmentOptions } from "./PluginAssignments";
import { pluginTurnTools } from "./PluginTurnTools";
import type { PluggedTools } from "./PluginTurnTools";
import { SpeechError, SpeechState, hostSpeechAudio, hostSpeechConsent, hostSpeechDownload, hostSpeechDownloadCancel, hostSpeechFollow, hostSpeechModelRemove, hostSpeechStart, hostSpeechStatus, hostSpeechStop, transcribeWith } from "./methods/Speech";
import type { ModelStatus, SpeechOptions, SpeechSessionOptions, SpeechStatusView, SpeechStreamItem } from "./methods/Speech";
import { getPrompt, listPrompts, promptsApplier, resetPrompt, setPrompt } from "./methods/Prompts";
import { getSystemPrompt, resetSystemPrompt, setSystemPrompt } from "./methods/SystemPrompt";
import type { SetSystemPromptInput, SystemPromptView } from "./methods/SystemPrompt";
import type { PromptDetailed, PromptListed, PromptWrittenView } from "./methods/Prompts";
import { countTokens } from "./methods/Tokens";
import type { TokensCounted } from "./methods/Tokens";
import { modelCatalogueApply, modelCatalogueRead, modelCatalogueTest } from "./methods/ModelCatalogue";
import type { ModelCatalogueRowView, ModelCatalogueTestView, ModelCatalogueView } from "./methods/ModelCatalogue";
import { agentsApplier, deleteAgent, exportAgentOf, exportSkillOf, getAgent, importAgent, listAgents, saveAgent } from "./methods/Agents";
import type { AgentDetailed, AgentListed, ExportAgentOutput, ExportSkillOutput, ImportAgentInput, ImportAgentOutput, SaveAgentInput, SaveAgentOutput } from "./methods/Agents";
import { HostVersions, diffVersionsOf, getVersionOf, listVersionsOf, purgeVersionOf, restoreVersionOf, versionKeysOf, versionsOf } from "./methods/Versions";
import type { RestoreVersionHostInput, VersionKeysPage, VersionListPage } from "./methods/Versions";
import { deleteUserPrompt, exportUserPrompt, getUserPrompt, importUserPrompt, listUserPrompts, saveUserPrompt } from "./methods/UserPrompts";
import type { ImportUserPromptOutput, ListUserPromptsInput, SaveUserPromptInput, UserPromptCallerInput, UserPromptDetailed, UserPromptListed } from "./methods/UserPrompts";
import { commandGate, getSkill, getTool, listCommands, listPlugins, listSkills, listTools, putSkill, runCommand, skillHashOf, skillsApplier } from "./methods/Commands";
import type { SkillDetailed, ToolDetailed } from "./methods/Commands";
import type { CommandListed, CommandRunOutput, ListCommandsInput, PluginListed, RunCommandInput, SkillListed, ToolListed } from "./methods/Commands";
import { exportSessionOf } from "./methods/Export";
import { attachSessionMcpServers, connectMcpServer, detachSessionMcpServers, disconnectMcpServer, listMcpServers, mcpVersionRegistration, removeMcpServer, setMcpServerLoading } from "./methods/Mcp";
import type { ConnectMcpInput, McpServerListed, SessionMcpServerInput } from "./methods/Mcp";
import { CommunityRuntime, addCommunityUrl, checkCommunityUpdate, communityGateGet, communityGateSet, inspectCommunity, installCommunity, marketplaceRows, pluginsCatalogueList, uninstallCommunity, updateCommunity } from "./methods/Community";
import type { ICommunityCatalogue, ICommunityDone, ICommunityGateSet, ICommunityInspected, ICommunityUpdateChecked } from "./methods/Community";
import { marketplaceAdd, marketplaceInspect, marketplaceList, marketplaceRemove, marketplaceSetEnabled, marketplaceUpdate, marketplaceUpload } from "./methods/Marketplace";
import type { MarketplaceCall } from "./methods/Marketplace";
import { listUi, listUiSlots } from "./methods/Ui";
import type { SessionTaskFolder } from "./methods/FilesTaskFolder";
import { filesTree } from "./methods/FilesTree";
import { taskFolderMissing } from "@agent-harness/sessions/services";
import { filesView } from "./methods/FilesView";
import { filesFind } from "./methods/FilesFind";
import { AttentionStamps, followAttention, type AttentionItem } from "./AttentionStamps";
import { listAttentionOf, type ListAttentionInput } from "./methods/Attention";
import { listActivityOf, type ListActivityInput } from "./methods/Activity";
import type { SessionActivityEntry } from "@agent-harness/sessions/services";
import { RunningProcesses } from "./RunningProcesses";
import { branchChangesDiff, branchChangesList } from "./methods/BranchChanges";
import { branchesHistory, branchesList, branchesSwitch, projectBranchesHistory, projectBranchesList, projectBranchesSwitch } from "./methods/Branches";
import type { BranchHistory, BranchesInput, BranchesListOutput, BranchesSwitchInput, ProjectBranchesInput, ProjectBranchesSwitchInput, RepoBranches } from "./methods/Branches";
import type { BranchChangesDiffOutput, BranchChangesListOutput } from "./methods/BranchChanges";
import { gitCommit, gitCommitMessage, gitCreateBranch, gitDiff, gitDiscard, gitStage, gitStatus, gitSync, gitUnstage } from "./methods/Git";
import type { GitCommitInput, GitCommitMessageInput, GitCreateBranchInput, GitDiffInput, GitDiffOutput, GitDiscardInput, GitPathsInput, GitRepoStatusOutput, GitStatusInput, GitSyncInput } from "./methods/Git";
import { gitPrChecks, gitPrComment, gitPrComments, gitPrCreate, gitPrCurrent, gitPrDetail, gitPrMerge, gitPrResolveThread, gitPrUnwatch, gitPrUpdateBranch, gitPrWatch, disposeForgePrWatch } from "./methods/PullRequests";
import { gitIssuesComments, gitIssuesGet, gitIssuesList } from "./methods/ForgeIssues";
import type { GitIssuesCommentsInput, GitIssuesGetInput, GitIssuesListInput, GitIssuesListOutput } from "./methods/ForgeIssues";
import type { GitPrBase, GitPrCommentInput, GitPrCreateInput, GitPrMergeInput, GitPrNumberInput, GitPrOk, GitPrResolveInput, GitPrWatchInput, GitPrWatchOk } from "./methods/PullRequests";
import { RepoMode } from "./methods/TurnCheckpoints";
import type { TrackedRepos } from "./methods/TurnCheckpoints";
import { startTurnSnapshots, turnChangesDiff, turnChangesList, turnChangesUndo } from "./methods/TurnChanges";
import type { TurnChangesDiffInput, TurnChangesDiffOutput, TurnChangesInput, TurnChangesListOutput, TurnChangesUndoInput, TurnChangesUndoOutput } from "./methods/TurnChanges";
import { createTurnSnapshots } from "./Snapshots";
import type { TurnSnapshots } from "./Snapshots";
import type { FilesTreeInput, FilesTreeOutput } from "./methods/FilesTree";
import type { FilesViewInput, FilesViewOutput } from "./methods/FilesView";
import type { FilesFindInput, FilesFindOutput } from "./methods/FilesFind";
import { PLUGIN_OVERRIDES_ENV, PluginOverrides, readPluginOverrides, rowsWithPluginOverrides } from "./methods/PluginOverrides";
import { resetPlugin, setPluginEnabled } from "./methods/PluginsManage";
import { EmbeddingChoiceRuntime, embeddingChoicePath, embeddingOptionsWith, getEmbedding, readEmbeddingChoice, rowsWithEmbeddingChoice, setEmbedding } from "./methods/EmbeddingChoice";
import type { EmbeddingState, SetEmbeddingInput, SetEmbeddingOutput } from "./methods/EmbeddingChoice";
import { PluginGrants } from "./PluginGrants";
import { PluginAudit } from "./PluginAudit";
import { listPluginAudit } from "./methods/PluginAuditList";
import { killPlugin, killPluginNow, readSafeModeFlag, setGlobalKillFlag, setGlobalKillNow, setSafeMode, setSafeModeNow } from "./methods/PluginKill";
import type { IKillAllSet, IKilledPlugin, ISafeModeSet } from "./methods/PluginKill";
import { PluginEventsService } from "./PluginEvents";
import type { IGrantStore } from "./PluginGrants";
import { approvePluginGrant, denyPluginGrant, revokePluginGrant } from "./methods/PluginGrants";
import { installUiPlugin, listUiPlugins, removeUiPlugin, restoreUiPlugin, setUiPluginStatus, uiPluginVersionRegistration, validateUiPlugin } from "./methods/UiPlugins";
import { UI_PLUGINS_DIR_ENV } from "@agent-harness/plugin-ui/Store";
import type { HoldsScope, UiList, UiListOptions } from "./methods/Ui";
import type { ExportSessionInput, ExportSessionOutput } from "./methods/Export";
import { BUILTIN_HOOKS } from "./BuiltinHooks";
import { createGitReader } from "./GitReader";
import { workspaceProbe } from "./WorkspaceProbe";
import { secretsToolRedactor } from "./ToolScreen";
import { NOTE_SOURCES, composeNotes } from "./Notes";
import { runningChildren } from "@agent-harness/sessions";
import { ProjectBindings, loadBinding, projectHarnessCwd, repoPathOf } from "./ProjectBinding";
import { createTtlValue, memoByScan, renderProjectContextInstructions, selectProjectContext, scanProjectContext, scanProjectContextCached, scanRootsForSession, summarizeProjectContext } from "./ProjectContext";
import type { ProjectContextScan, ProjectContextSummaryView } from "./ProjectContext";
import { hostCommentIssue, hostCreateIssue, hostGetIssue, hostListIssueEvents, hostListIssues, hostUpdateIssue, hostCreateMilestone, hostListMilestones, hostUpdateMilestone } from "./methods/Issues";
import * as pluginData from "./methods/PluginData";
import type { PluginDataBatchOpInput, PluginDataSchemaView } from "./methods/PluginData";
import type { PluginCollectionSummary } from "@agent-harness/plugin-data";
import type { PluginRecord, HarnessSession } from "@agent-harness/sessions";
import { hostCreateSelfEditJob, hostGetSelfEditJob, hostCancelSelfEditJob, hostRetrySelfEditJob } from "./methods/SelfEdit";
import type { SelfEditCallerInput } from "./methods/SelfEdit";
import type { FolderScope } from "@agent-harness/core";
import { WorkspaceAccess, sessionReach, workspaceFolderStore } from "@agent-harness/agent";
import type { WorkspaceFolder } from "@agent-harness/agent";
import { HARNESS_NAME, HarnessId, OPERATIONS } from "@agent-harness/core";
import type { CreateSelfEditInput } from "@agent-harness/core";
import type { SelfEditJob } from "@agent-harness/core";
import type { SelfEditCommandInput } from "@agent-harness/sessions/services";
import type { CallerInput as IssueCaller } from "./methods/Issues";
import type { CreateIssueInput, CreateMilestoneInput, IssueView, ListIssuesInput, MilestoneView, UpdateIssueInput, UpdateMilestoneInput, RepoInspection } from "@agent-harness/sessions/services";
import { sweepToolOutput } from "./ToolOutput";
import { runPostCommitSessionCleanup } from "./SessionTraceCleanup";
import { awaitSessionCleanupShutdown, beginSessionCleanupActivity, beginSessionCleanupShutdown, SessionCleanupShutdownPending, withSessionDeletionAdmission } from "./SessionDeletionCleanup";
import type { SessionDeletionEffect } from "./SessionTraceCleanup";
import { rowsWithFolders, rowsWithProcessListener, rowsWithPrompts, rowsWithSessionHooks, rowsWithToolOutput, rowsWithUserPrompts, rowsWithWorkspaces, sessionShell, sessionWorkspace, workspaceSkill } from "./Workspace";
import {
  hostAddProject,
  hostAddProjectPerson,
  hostAddProjectRepo,
  hostCreateProject,
  hostCreateProjectWorkspace,
  hostGetProject,
  hostGetProjectContext,
  hostGetSessionProject,
  hostApproveProjectWorkspaceSetup,
  hostRecreateProjectWorkspace,
  hostUnbindSessionProject,
  hostListProjectPeople,
  hostListProjectRepos,
  hostInspectProjectRepo,
  hostListProjectExternalWorktrees,
  hostListProjectWorkspaces,
  hostListWorkspaceLineage,
  hostListProjectSummaries,
  hostListSharedFolders,
  hostListProjects,
  hostRedetectProjectRepo,
  hostRemoveProject,
  hostRemoveProjectPerson,
  hostRemoveProjectRepo,
  hostProjectWorkspaceStatus,
  hostRemoveProjectWorkspace,
  hostUpdateProject,
  projectsBaseOf,
} from "./methods/Projects";
import type { CallerInput as ProjectCaller, HostProjectView, SessionProjectView } from "./methods/Projects";
import type { LineageRecord } from "@agent-harness/sessions";
import type { CreateWorkspaceInput, GetSessionProjectInput, ExternalWorktree, WorkspaceCreated, WorkspaceRemoved, WorkspaceState } from "@agent-harness/sessions/services";
import { disposeStatusService } from "./methods/ProjectWorkspaceStatus";
import { disposeWorktreeWatch } from "./methods/ProjectWorktreeWatch";
import type { WorkspaceStatusView } from "./methods/ProjectWorkspaceStatus";
import { addWorkspaceFolder, cleanWorkspaceFolderLibrary, listWorkspaceFolders, removeWorkspaceFolder } from "./methods/WorkspaceFolders";
import type { AddWorkspaceFolderInput } from "./methods/WorkspaceFolders";
import { addSessionFolder, listSessionFolders, removeSessionFolder, setSessionFolderAccess, setSessionProjectFolders } from "./methods/SessionFolders";
import type { SessionFolderList, SessionFolderRow } from "./methods/SessionFolders";
import { liveTenant } from "@agent-harness/plugin-seams/Tenant";
import { envOnlyStore, liveAllowsPlaintext, scanRows } from "@agent-harness/plugin-secrets";
import type { SecretsPluginOptions } from "@agent-harness/plugin-secrets";
import type { IAiRedactor } from "@agent-harness/agent";
import type { ISecretStore } from "@agent-harness/sessions/secrets/SecretStore";
import type { TraceStoreOptions } from "@agent-harness/plugin-seams/TraceStore";
import { storageOf } from "@agent-harness/plugin-storage/Storage";
import type { StorageService } from "@agent-harness/plugin-storage/Storage";
import { MemoryTurnFeed, graphKind, type ITurnFeed, type MemoryTurnFeedOptions } from "@agent-harness/sessions";
import {
  builtAgent,
  type IAgentSource,
  type ISessionUnitOfWork,
  agentLayerOf,
  effectiveConfig,
  narrowedAgentLayer,
  type SessionAgent,
  canAdminTenant,
  withLayerPermissions,
  withTypeLimits,
  type ApiTokenInfo,
  type Session,
  type SessionFeedbackTrust,
  type SessionFile,
  type Project,
  type IssueEvent,
  type ProjectPerson,
  type ProjectRepo,
  type SessionJob,
  type SessionType,
  referencePathsOf,
  setHostEnv,
} from "@agent-harness/sessions";
import { DEFAULT_PROJECT_AGENT, LEGACY_PROJECT_AGENT, boundAgentOverlay, catalogAssignments, delegateSelection, type DelegateModels, catalogLeadOf, leadAssignableAgentIds, missingOf, toolsOfOverlay } from "./BoundAgent";
import { canonicalAgentId } from "@agent-harness/core";
import type { AgentOverlayFor } from "./BoundAgent";
import {
  type MemoryEmbedding,
  generate,
  searchSessionHistory,
  addSessionMemory,
  getSessionSettings,
  releaseExpiredLeases,
  SessionRefused,
  type AddSessionMemoryInput,
  type AddSessionMemoryOutput,
  attachFile,
  collectFileBlobs,
  releaseFileBlobs,
  drainBackground,
  deleteSession,
  deleteSessionFile,
  listSessionFiles,
  readSessionFile,
  type AttachFileInput,
  type BackgroundDrain,
  type FileBlobReport,
  type ListSessionFilesInput,
  type ReadSessionFileInput,
  type ReadSessionFileOutput,
  type SessionFileInput,
  createSession,
  type BranchFromMessageInput,
  type BranchFromMessageOutput,
  type GetSessionInput,
  type GetSessionOutput,
  type GetTranscriptInput,
  type ListTurnMessagesInput,
  type GetTranscriptOutput,
  type ListAllSessionsInput,
  type ListSessionSummariesInput,
  type ListSessionSummariesOutput,
  type ListSessionsOutput,
  type ListSubAgentSessionsInput,
  type SubAgentSession,
  type SubagentSession,
  type ListSubagentsInput as ListSubagentSessionsInput,
  type MarkSeenInput,
  type MarkSeenOutput,
  type ListTimelinesInput,
  type GetOperationRunInput,
  type ListOperationRunsInput,
  type ListOperationRunsOutput,
  type OperationRunView,
  type RunSessionOperationInput,
  type RunSessionOperationOutput,
  type MeasureSessionContextInput,
  type InspectSessionInput,
  type InspectSessionOutput,
  type GetPromptSnapshotInput,
  type GetPromptSnapshotOutput,
  type MeasureSessionContextOutput,
  type ListTimelinesOutput,
  type UpdateSessionInput,
  type UpdateSessionOutput,
  type CountActiveTurnsInput,
  type CountActiveTurnsOutput,
  type DiffSessionSettingsInput,
  type DiffSessionSettingsOutput,
  type DiffSessionTypeSettingsInput,
  type DiffSessionTypeSettingsOutput,
  type GetSessionTypeSettingsOutput,
  type ListSessionSettingsVersionsOutput,
  type RestoreSessionTypeSettingsInput,
  type RestoreSessionTypeSettingsOutput,
  type GetSessionUsageInput,
  type ListTurnCallsInput,
  type ListSessionTypeSettingsVersionsOutput,
  type UpdateSessionSettingsInput,
  type UpdateSessionTypeSettingsInput,
  type UpdateSessionTypeSettingsOutput,
  type UsageReportInput,
  type UsageReportOutput,
  type AnswerApprovalInput,
  type AnswerApprovalOutput,
  type ApprovalInboxPage,
  type ClaimApprovalInput,
  type ClaimApprovalOutput,
  type ListApprovalInboxInput,
  type ReleaseApprovalInput,
  type AnswerTurnOutput,
  type EditMessageFeedbackOutput,
  type EditTurnFeedbackOutput,
  type FeedLine,
  type GetFeedbackInput,
  type GetTurnInput,
  type GetToolResultsInput,
  type ToolResultItem,
  type ListPendingApprovalsInput,
  type ListQueueInput,
  type ListQueueOutput,
  type ListTurnsInput,
  type ListTurnsOutput,
  type ListWaitingInput,
  type ListWaitingOutput,
  type PendingApproval,
  type RateMessageOutput,
  type RateTurnOutput,
  type RemoveMessageFeedbackOutput,
  type RemoveTurnFeedbackOutput,
  type RequestCancelOutput,
  type SendMessageOutput,
  type TranscriptTurn,
  type BeginQueueEditInput,
  type BeginQueueEditOutput,
  type CancelQueueEditInput,
  type CancelQueueEditOutput,
  type CommitQueueEditInput,
  type CommitQueueEditOutput,
  type MoveQueuedInput,
  type MoveQueuedOutput,
  type PromoteRequestInput,
  type PromoteRequestOutput,
  type WithdrawRequestInput,
  type WithdrawRequestOutput,
  seedMemoryLabels,
  executeTurn,
  type SessionEnv,
  type EditSessionMemoryInput,
  type EditSessionMemoryOutput,
  type GetSessionMemoryInput,
  type GetSessionMemoryOutput,
  type ImportSessionMemoriesInput,
  type ImportSessionMemoriesOutput,
  type ListSessionMemoryInput,
  type ListSessionMemoryOutput,
  type RemoveSessionMemoryInput,
  type RemoveSessionMemoryOutput,
  type SessionMemoryMembersInput,
  type SessionMemoryMembersOutput,
  type ExportMemoriesOutput,
  type LiftMemoryTombstoneOutput,
  type ListMemoryLabelsOutput,
  type ListMemoryTombstonesOutput,
  type MemoryEmbeddingStatusOutput,
  type MemoryLabelUsage,
  type ReadSessionMemoryOutput,
  type TagSessionMemoriesOutput,
  type ProjectSummary,
  type SharedFolder,
  type ProjectView,
  type UpdateProjectInput,
  type CancelJobInput,
  type CancelJobOutput,
  type GetJobInput,
  type GetTurnTraceInput,
  type GetTurnTraceOutput,
  type ListJobsInput,
  type StreamTurnTraceInput,
  type TraceLine,
} from "@agent-harness/sessions/services";
import type { FileExtractors } from "@agent-harness/sessions/files/Extractor";
import { executeNextTurn, readSessionHistory, recoverStaleTurns, seedSessionTypes, type ReadSessionHistoryInput, type ReadSessionHistoryResult } from "@agent-harness/sessions/services";
import { localWorkerGone } from "./LocalWorkers";
import { type CreateTimerInput, type CreateTimerOutput, type ListTimersInput, fireDueTimers } from "@agent-harness/sessions/services";
import * as timerMethods from "./methods/Timers";
import { DEFAULT_SUBAGENT_TTL_SECONDS } from "@agent-harness/sessions";
import { archiveExpiredSubAgents } from "@agent-harness/sessions/services";
import { agentBindingHistory, bindAgent, getAgentBinding, unbindAgent } from "./methods/SessionAgents";
import type { BindSessionAgentInput, BindSessionAgentOutput, GetSessionAgentInput, GetSessionAgentOutput, UnbindSessionAgentOutput } from "./methods/SessionAgents";
import type { IAuthCredential, IAuthRefusal, IAuthResult, ITokenLimits } from "@agent-harness/sessions/auth/Authenticator";
import { TurnWakeups } from "@agent-harness/sessions/services";
import { editMemory, getMemory, importMemories, listMemory, memoryMembers, readMemory, removeMemory, searchMemory } from "./methods/Memory";
import type { HostMemorySearch, MemorySearched, ReadMemoryInput } from "./methods/Memory";
import { createLabel, deleteLabel, listLabels, updateLabel } from "./methods/MemoryLabels";
import { browserProfilesApplier, deleteBrowserProfile, getBrowserProfile, listBrowserProfiles, putBrowserProfile, sessionBrowserRestriction } from "./methods/BrowserProfiles";
import type { BrowserProfileView, PutBrowserProfileInput } from "./methods/BrowserProfiles";
import { computerProfilesApplier, deleteComputerProfile, getComputerProfile, listComputerProfiles, putComputerProfile, sessionComputerRestriction } from "./methods/ComputerProfiles";
import type { ComputerProfileView, PutComputerProfileInput } from "./methods/ComputerProfiles";
import { deleteToolGroup, listToolGroups, putToolGroup } from "./methods/ToolGroups";
import type { PutToolGroupInput, ToolGroupListed } from "./methods/ToolGroups";
import type { CreateLabelInput, DeleteLabelInput, ListLabelsInput, UpdateLabelInput } from "./methods/MemoryLabels";
import { exportMemoriesOf, liftTombstone, listTombstones, memoryEmbeddingStatusOf, tagMemories } from "./methods/MemoryAdmin";
import type { ExportMemoriesHostInput, LiftTombstoneInput, ListTombstonesInput, MemoryEmbeddingStatusHostInput, TagMemoriesInput } from "./methods/MemoryAdmin";
import { lazyUnit, NestedLeaseError, runDetached as runWithoutLease } from "@agent-harness/storage";
import type { ReadingSink } from "@agent-harness/sessions";
import { createDbSecretProvider, defaultMasterKey, deleteSecret, listSecrets, rotateDataKey, rotateMasterKey, setSecret } from "@agent-harness/plugin-secrets/Db";
import type { DeleteSecretInput, ListSecretsInput, MasterKeyFn, RotateDataKeyOutput, RotateMasterKeyInput, RotateMasterKeyOutput, SecretListing, SetSecretInput } from "@agent-harness/plugin-secrets/Db";

import { buildReport } from "./Doctor";
import type { MethodsContext } from "./methods/Context";
import { editFeedbackOf, getFeedbackOf, rateFeedbackOf, removeFeedbackOf } from "./methods/Feedback";
import type { HostEditFeedbackInput, HostFeedbackRemoved, HostFeedbackWritten, HostGetFeedbackInput, HostRateFeedbackInput, HostRemoveFeedbackInput, GetFeedbackOutput } from "./methods/Feedback";
import { meterReaderOf } from "./methods/MeterReader";
import type { MeterReading } from "./MeterNote";
import { branchFromMessageOf, getPromptSnapshotOf, inspectSessionOf, getSessionOf, getTranscriptOf, listSubagentSessionsOf, markSessionSeenOf, listSessionsOf, listSubAgentSessionsOf, listSummariesOf, listTimelinesOf, measureContextOf, startEditOf, startRegenerateOf, updateSessionOf } from "./methods/Sessions";
import type { HostStartAnswerAgainOutput, HostStartEditInput, HostStartRegenerateInput } from "./methods/Sessions";
import type { IDoctorInput, IDoctorSecrets, IHostReport } from "./Doctor";
import { liveSessionEnv } from "./Env";
import { hostCouncil } from "./CouncilBindings";
import type { HostPrompts } from "./HostPrompts";
import { hostPrompts } from "./PromptsBindings";
import { hostModelCatalogue } from "./ModelCatalogueBindings";
import type { HostModelCatalogue } from "./HostModelCatalogue";
import type { HostPluginData } from "./HostPluginData";
import { hostPluginData } from "./PluginDataBindings";
import type { HostProviders } from "./HostProviders";
import { hostProviders } from "./ProvidersBindings";
import type { HostAgentRuntime } from "./HostAgentRuntime";
import { hostAgentRuntime } from "./AgentRuntimeBindings";
import type { HostTrace } from "./HostTrace";
import { hostTrace } from "./TraceBindings";
import type { HostUiPlugins } from "./HostUiPlugins";
import { hostUiPlugins } from "./UiPluginsBindings";
import { hostAgents } from "./AgentsBindings";
import type { HostAgents } from "./HostAgents";
import { hostMcp } from "./McpBindings";
import type { HostMcp } from "./HostMcp";
import { hostSkills } from "./SkillsBindings";
import type { HostSkills } from "./HostSkills";
import { hostCommands } from "./CommandsBindings";
import type { HostCommands } from "./HostCommands";
import { hostMarketplace } from "./MarketplaceBindings";
import type { HostMarketplace } from "./HostMarketplace";
import type { HostCouncil } from "./HostCouncil";
import type { HostSeams } from "./HostSeams";
import type { HostSecrets } from "./HostSecrets";
import { hostSecrets } from "./SecretBindings";
import { hostSeams } from "./SeamBindings";
import { diffSettings, getSettingsView, listSettingsVersions, restoreSettings, updateSettings } from "./methods/SessionSettings";
import type { SessionSettingsView } from "./methods/SessionSettings";
import { explainSetting } from "./Explain";
import type { IExplainInput, IExplained, IExplainScope, SettingLayer } from "./Explain";
import type { EnvFixed } from "./Env";
import { diffTypeSettings, getType, getTypeSettings, isOperator, isTenantAdmin, listSettingKeys, listTypeSettingsVersions, listTypes, restoreTypeSettings, updateTypeSettings } from "./methods/Config";
import type { SettingKeys } from "./methods/Config";
import { getFile, readFileRanged } from "./methods/Files";
import type { HostReadFileOutput } from "./methods/Files";
import { whoami } from "./methods/Meta";
import type { Whoami } from "./methods/Meta";
import { getOperationRunOf, listOperationRunsOf, runSessionOperationOf } from "./methods/Operations";
import { operationCatalogue } from "./OperationCatalogue";
import type { OperationCatalogue } from "./OperationCatalogue";
import { ModelApi } from "./ModelApi";
import { getActiveTurns, getModel, getTurnCalls, getUsageOfSession, getUsageReport, listModels } from "./methods/Models";
import type { ModelOffering } from "./methods/Models";
import { Runner } from "./Runner";
import { agentRefFor } from "./SessionAgents";
import { readSystemPrompt } from "./SystemPrompt";
import type { SystemPromptSource } from "./SystemPrompt";
import type { SessionAgents } from "./SessionAgents";
import type { HostEvent } from "./Runner";
import type { ISessionTrace } from "@agent-harness/plugin-trace";
import { hostAdminCollectFiles, hostAdminDrain } from "./methods/Admin";
import { DrainGate, hostDrain, realTiming } from "./methods/HostDrain";
import { TerminalsState, hostAckTerminal, hostAttachTerminal, hostCloseTerminal, hostAgentTerminals, hostCreateTerminal, hostGetTerminal, hostListTerminals, hostResizeTerminal, hostTerminalInput, hostTerminalShells, hostUpdateTerminal, hostWatchTerminals, workspacesBaseOf } from "./methods/Terminals";
import type { CreateTerminalInput, TerminalsOptions } from "./methods/Terminals";
import type { TerminalChangeItem, TerminalStreamItem, TerminalView } from "./terminals/Registry";
import type { DetectedShell } from "./terminals/Shells";
import type { DrainTiming, HostDrainInput, HostDrainOutput } from "./methods/HostDrain";
import type { AdminCollectFilesInput, AdminDrainInput } from "./methods/Admin";
import { HostDisposedError, hostAllows, hostStep } from "./HostPhase";
import type { HostDoor, HostEvent as HostPhaseEvent, HostPhase } from "./HostPhase";
import { changesView, publishHostEvent } from "./methods/Changes";
import type { ChangeGap, ChangesOptions, DomainChange } from "./methods/Changes";
import { eventsView, readEventsOf } from "./methods/Events";
import { logClientEvents } from "./methods/ClientLog";
import type { ClientLogInput } from "./methods/ClientLog";
import { NOTIFICATION_PREFERENCES_ENV, answerSelfEditFor, dismissOf, filePreferences, listNotificationsOf, markSeenOf, markSessionNoticesSeenOf, mergePreferences, startNotificationService, watchPresenceFor } from "./methods/Notifications";
import type { AnswerSelfEditInput, DismissNotificationsInput, ListNotificationsInput, ListNotificationsOutput, MarkNotificationsSeenInput, PresenceInput, PresenceWatchItem, WatchPresenceInput } from "./methods/Notifications";
import { Presence } from "@agent-harness/notifications";
import type { NotificationPreferences, NotificationService, PreferencesStore } from "@agent-harness/notifications";
import type { EventsOptions, ReadEventsInput, ReadEventsOutput } from "./methods/Events";
import * as webhookMethods from "./methods/Webhooks";
import type { CreateInboundHookInput, CreateInboundHookOutput, InboundHookWire, ReceiveWebhookInput, ReceiveWebhookOutput } from "./methods/Webhooks";
import type { CreateWebhookInput, CreateWebhookOutput, UpdateWebhookInput, WebhookDeliveriesInput, WebhookDeliveriesOutput, WebhookSubscriptionWire, WebhookDeliveryWire } from "./methods/Webhooks";
import * as pluginReactionMethods from "./methods/PluginReactions";
import type { CreatePluginReactionInput, CreatePluginReactionOutput, PluginReactionDeliveriesInput, PluginReactionDeliveryWire, PluginReactionWire, UpdatePluginReactionInput } from "./methods/PluginReactions";
import { createPluginReactionActions, reactionCaller, wakeMetadata } from "./PluginReactionActions";
import { ReactionDispatcher } from "@agent-harness/plugin-data";
import { PLUGIN_DATA_EVENT_PREFIX } from "@agent-harness/event-bus";
import { InboundWebhooks, WebhookService, guardedFetch } from "@agent-harness/webhooks";
import type { FetchLike, Resolver, WebhookServiceOptions } from "@agent-harness/webhooks";
import type { IWebhookStore } from "@agent-harness/storage";
import { EventType } from "@agent-harness/event-bus";
import type { Bus, BusEvent, BusGap, ConsumerHandle } from "@agent-harness/event-bus";
import { createStoredBus } from "@agent-harness/storage";
import type { StoredBus } from "@agent-harness/storage";
import { hostCancelJob, hostGetJob, hostListJobs } from "./methods/Jobs";
import { hostBuildSessionTrace, hostGetTurnTrace, hostStreamTurnTrace } from "./methods/Traces";
import type { BuildSessionTraceInput } from "./methods/Traces";
import * as approvals from "./methods/Approvals";
import * as turns from "./methods/Turns";
import type { HostResolveSteerDeliveryInput, HostResolveSteerDeliveryOutput, TurnMethodsHost } from "./methods/Turns";
import { readSystemInfo } from "./SystemInfo";

const SEAMS = "@agent-harness/plugin-seams";
const AUTH_PLUGINS = "@agent-harness/plugin-auth";

const DEFAULT_FILES_SECONDS = 600;

const DEFAULT_FILES_BATCH = 100;
const DETACHED_GRACE_MS = 10_000;
const TURN_UNIT_LABEL = "turn.execute";
const TURNS_PENDING_LABEL = "turns.pending";
const TURNS_CLAIM_LABEL = "turns.claim";
const EMBEDDING_DRAIN_LABEL = "embedding.drain";
const TURNS_IDLE_MAX_SECONDS = 30;
const EMBEDDING_MIN_NUDGE_SECONDS = 5;
type LeaseAware = ISessionUnitOfWork & { readonly holdsLease?: () => boolean; readonly leaseHolder?: () => { readonly label: string } | null };

export type HostAgent = Omit<IRegistryAgentSpec, "commit" | "name"> & { readonly name?: string };

type ProjectGitRunner = GitRunnerLike;

export type HostLoops = {
  readonly embedding?: false | { readonly everySeconds?: number };
  readonly recovery?: false | { readonly everySeconds?: number; readonly idleSeconds?: number; readonly subAgentTtlSeconds?: number; readonly workerGone?: (workerId: string) => boolean | Promise<boolean> };
  readonly files?: false | { readonly everySeconds?: number; readonly batch?: number };
  readonly turns?: false | { readonly everySeconds?: number; readonly perTick?: number };
  /** The timers loop: starts a wake for each timer that is due ([TIMERS.md](../../../docs/TIMERS.md)). Off unless given, like `turns`. */
  readonly timers?: false | { readonly everySeconds?: number; readonly perTick?: number; readonly graceSeconds?: number; readonly maxFailures?: number };
};

export type HostLaunchLimits = {
  /** Live sub-agents in one task tree (the root session and all its descendants); 128 when unset. */
  readonly maxLiveSubagentsPerTree?: number;
  /** Detached turns that boot at the same time in this host; 8 when unset. */
  readonly maxConcurrentStarts?: number;
};

export type HostOptions = {
  readonly limits?: HostLaunchLimits;
  readonly kernel?: IKernel;
  readonly plugins?: string | readonly IPluginRowInput[];
  readonly pluginOverrides?: string;
  readonly communityCatalogue?: string;
  readonly safeMode?: boolean;
  readonly notificationPreferences?: string;
  readonly sessionHookScripts?: string;
  readonly baseUrl?: string;
  readonly modules?: Readonly<Record<string, object>>;
  readonly worker?: string;
  readonly previousWorker?: string;
  readonly drainTiming?: DrainTiming;
  readonly terminals?: TerminalsOptions;
  readonly tenant?: string;
  readonly embedding?: "none" | EmbeddingOptions;
  readonly files?: FilesPluginOptions;
  readonly auth?: AuthPluginOptions;
  readonly extractors?: FileExtractors | true | HostExtractorsRow;
  readonly secrets?: SecretsPluginOptions;
  readonly allowPlaintextSecrets?: boolean;
  readonly access?: AccessOptions["policy"];
  readonly projectRoles?: boolean;
  readonly screen?: (text: string) => string;
  readonly localTranscriber?: LocalTranscriber;
  readonly speech?: SpeechOptions;
  readonly harnesses?: HarnessesOptions;
  readonly hooks?: HookDispatcher | readonly HookInput[];
  readonly pluginHooks?: boolean;
  readonly trace?: TraceStoreOptions;
  readonly workspaces?: string;
  readonly workspaceFolders?: string;
  readonly toolOutputDir?: string;
  /** App-private root for vendor-owned persistent native harness sessions. */
  readonly harnessSessionsDir?: string;
  readonly snapshotsDir?: string;
  readonly projects?: string;
  readonly projectsGit?: ProjectGitRunner;
  readonly systemPrompt?: SystemPromptSource;
  readonly commands?: string;
  readonly userPromptsDir?: string;
  readonly promptsDir?: string;
  readonly agent?: HostAgent;
  /** Profile default model per operation id (`operation_models`): the default executor when the settings set none for that operation. */
  readonly operationModels?: Readonly<Record<string, string>>;
  readonly catalogAssignments?: boolean;
  /** @deprecated Use catalogAssignments. */
  readonly catalogDelegates?: boolean;
  /** Offer each catalog delegate as its own `agent_<id>` tool, not through agent_list and agent_start. Self-edit needs it: it names the builder's tool. */
  readonly assignmentToolPerAgent?: boolean;
  /** @deprecated Use assignmentToolPerAgent. */
  readonly delegateToolPerAgent?: boolean;
  readonly agents?: IAgentSource;
  readonly versions?: false;
  readonly computerDecider?: ComputerDeciderConfig;
  readonly computerWindows?: ComputerWindowDirectory;
  readonly computerBindWaitMs?: number;
  readonly sessionAgents?: SessionAgents;
  readonly polling?: { readonly cancelSeconds?: number; readonly heartbeatSeconds?: number };
  readonly feed?: ITurnFeed | null;
  readonly following?: true | { readonly feed?: MemoryTurnFeedOptions; readonly trace?: TraceStoreOptions };
  readonly wakeups?: TurnWakeups | null;
  readonly onRequestExpired?: SessionEnv["onRequestExpired"];
  readonly onQueueEvent?: SessionEnv["onQueueEvent"];
  readonly searchTimeoutSeconds?: number;
  readonly seedSessionTypes?: boolean;
  readonly loops?: HostLoops;
  readonly secretMasterKey?: MasterKeyFn;
  readonly webhooks?: {
    readonly allowHttpLoopback?: boolean;
    readonly fetch?: FetchLike;
    readonly resolver?: Resolver;
    readonly now?: () => number;
    readonly random?: WebhookServiceOptions["random"];
    readonly consumerOptions?: WebhookServiceOptions["consumerOptions"];
  };
  readonly onEvent?: (event: HostEvent) => void;
};

export type HostSetSecretInput = Omit<SetSecretInput, "tenant"> & { readonly tenant?: string };
export type HostDeleteSecretInput = Omit<DeleteSecretInput, "tenant"> & { readonly tenant?: string };
export type HostListSecretsInput = Omit<ListSecretsInput, "tenant"> & { readonly tenant?: string };
export type HostRotateSecretKeysInput = {
  readonly actor: SetSecretInput["actor"];
  readonly tenant?: string;
  readonly masterKey?: Pick<RotateMasterKeyInput, "oldKey" | "newKey">;
  readonly dataKey?: true;
};
export type HostRotateSecretKeysOutput = { readonly master?: RotateMasterKeyOutput; readonly data?: RotateDataKeyOutput };

export interface IHostDescription {
  readonly worker: string;
  readonly storage: string;
  readonly concurrentUnits: boolean;
  readonly embedding: string;
  readonly tenant: string;
  readonly files: string;
  readonly extractors: string;
  readonly auth: string;
  readonly seams: Readonly<Record<string, string>>;
  readonly loops: readonly string[];
  readonly terminals: boolean;
}

export interface IHost {
  readonly councilPort: CouncilPort;
  readonly browserAutomationRelay: HostBrowserAutomationRelay;
  readonly computerAutomationRelay: HostComputerAutomationRelay;
  bindComputerController(input: { caller: AiCaller; controllerInstanceId: string; controllerEpoch: number }): Promise<Record<string, never>>;
  unbindComputerController(input: { caller: AiCaller; controllerInstanceId: string }): Promise<Record<string, never>>;
  pendingComputerActions(input: { caller: AiCaller; sessionId: string; limit?: number }): ReturnType<typeof automationCatalogue.pendingComputerActions>;
  claimComputerAction(input: { caller: AiCaller; actionId: string; controllerInstanceId: string; controllerEpoch: number }): Promise<ComputerControllerRequest | null>;
  uploadComputerCapture(input: { caller: AiCaller; actionId: string; controllerInstanceId: string; controllerEpoch: number; artifactId: string; dataBase64: string }): Promise<Record<string, never>>;
  setComputerScreenshotConsent(input: { caller: AiCaller; enabled: boolean }): Promise<Record<string, never>>;
  submitComputerReceipt(input: { caller: AiCaller; actionId: string; receipt: ComputerActionReceipt }): Promise<Record<string, never>>;
  revokeComputerGrant(input: { caller: AiCaller; grantId: string; expectedRevision: number }): Promise<ReturnType<typeof automationCatalogue.computerGrantView>>;
  resumeComputerTarget(input: { caller: AiCaller; targetId: string }): Promise<ReturnType<typeof automationCatalogue.computerTargetView>>;
  reportComputerTakeover(input: { caller: AiCaller; targetId: string; reason: typeof ComputerTargetReason.UserTakeover | typeof ComputerTargetReason.ElevatedWindow; targetEpoch?: number }): Promise<ReturnType<typeof automationCatalogue.computerTargetView>>;
  computerStatus(input: { caller: AiCaller; sessionId?: string }): ReturnType<typeof automationCatalogue.computerStatus>;
  pendingBrowserActions(input: { caller: AiCaller; sessionId: string; limit?: number }): ReturnType<typeof automationCatalogue.pendingBrowserActions>;
  listBrowserGrants(input: { caller: AiCaller; sessionId: string }): ReturnType<typeof automationCatalogue.listBrowserGrants>;
  createBrowserGrant(input: { caller: AiCaller; sessionId: string; requestId: string; origins: readonly string[]; screenshots?: boolean; expiresAt: number }): Promise<ReturnType<typeof automationCatalogue.browserConsentView>>;
  revokeBrowserGrant(input: { caller: AiCaller; grantId: string; expectedRevision: number }): ReturnType<typeof automationCatalogue.revokePublicBrowserGrant>;
  getBrowserCapture(input: { caller: AiCaller; captureId: string }): Promise<ReturnType<typeof automationCatalogue.browserCaptureView>>;
  listBrowserCaptures(input: { caller: AiCaller; sessionId: string }): ReturnType<typeof automationCatalogue.listBrowserCaptures>;
  readBrowserCapture(input: { caller: AiCaller; captureId: string }): ReturnType<typeof automationCatalogue.readBrowserCapture>;
  promoteBrowserCapture(input: { caller: AiCaller; captureId: string }): ReturnType<typeof automationCatalogue.promoteBrowserCapture>;
  readonly kernel: IKernel;
  /** Narrow seam contract wired once at host composition. */
  readonly seams: HostSeams;
  /** Narrow Council contract wired once at host composition. */
  readonly council: HostCouncil;
  /** Narrow secrets contract wired once at host composition. */
  readonly secrets: HostSecrets;
  /** Narrow prompts contract wired once at host composition. */
  readonly prompts: HostPrompts;
  /** Narrow model catalogue contract wired once at host composition. */
  readonly modelCatalogue: HostModelCatalogue;
  /** Narrow UI plugins contract wired once at host composition. */
  readonly uiPlugins: HostUiPlugins;
  /** Narrow providers contract wired once at host composition. */
  readonly providers: HostProviders;
  /** Narrow trace contract wired once at host composition. */
  readonly trace: HostTrace;
  /** Narrow plugin-data contract wired once at host composition. */
  readonly pluginData: HostPluginData;
  /** Narrow agent runtime contract wired once at host composition. */
  readonly agentRuntime: HostAgentRuntime;
  /** Narrow agents plugin contract wired once at host composition. */
  readonly agents: HostAgents;
  /** Narrow MCP plugin contract wired once at host composition. */
  readonly mcp: HostMcp;
  /** Narrow skills plugin contract wired once at host composition. */
  readonly skills: HostSkills;
  /** Narrow commands plugin contract wired once at host composition. */
  readonly commands: HostCommands;
  /** Narrow marketplace plugin contract wired once at host composition. */
  readonly marketplace: HostMarketplace;
  readonly worker: string;
  readonly tenant: string;
  readonly client: AiClient;
  readonly modelApi: ModelApi;
  env(overrides?: Partial<SessionEnv>): Promise<SessionEnv>;
  withEnv<T>(work: (env: SessionEnv) => PromiseLike<T>, overrides?: Partial<SessionEnv>, label?: string): Promise<T>;
  withCurrentEnv<T>(work: (env: SessionEnv) => PromiseLike<T>, label?: string): Promise<T>;
  withReadEnv<T>(work: (env: SessionEnv) => PromiseLike<T>, label?: string): Promise<T>;
  createAutomationScript(input: automationCatalogue.CreateAutomationScriptInput): Promise<AutomationScriptDocument>;
  updateAutomationScript(input: automationCatalogue.UpdateAutomationScriptInput): Promise<AutomationScriptDocument>;
  getAutomationScript(input: automationCatalogue.GetAutomationScriptInput): Promise<AutomationScriptDocument>;
  listAutomationScripts(input: automationCatalogue.ListAutomationScriptsInput): Promise<{ items: AutomationScriptSummary[]; nextCursor: string | null }>;
  deleteAutomationScript(input: automationCatalogue.DeleteAutomationScriptInput): Promise<{ deleted: boolean }>;
  requestAutomationGrant(input: automationCatalogue.RequestAutomationGrantInput): Promise<ReturnType<typeof automationCatalogue.automationGrantView>>;
  getAutomationGrant(input: automationCatalogue.AutomationGrantInput): Promise<ReturnType<typeof automationCatalogue.automationGrantView>>;
  listAutomationGrants(input: automationCatalogue.ListAutomationGrantsInput): Promise<{ items: ReturnType<typeof automationCatalogue.automationGrantView>[] }>;
  decideAutomationGrant(input: automationCatalogue.DecideAutomationGrantInput): Promise<ReturnType<typeof automationCatalogue.automationGrantView>>;
  revokeAutomationGrant(input: automationCatalogue.RevokeAutomationGrantInput): Promise<ReturnType<typeof automationCatalogue.automationGrantView>>;
  startAutomationRun(input: automationCatalogue.StartAutomationRunInput): Promise<ReturnType<typeof automationCatalogue.automationRunView>>;
  getAutomationRun(input: automationCatalogue.AutomationRunInput): Promise<ReturnType<typeof automationCatalogue.automationRunView>>;
  listAutomationRuns(input: automationCatalogue.ListAutomationRunsInput): Promise<{ items: ReturnType<typeof automationCatalogue.automationRunView>[]; nextCursor: string | null }>;
  cancelAutomationRun(input: automationCatalogue.CancelAutomationRunInput): Promise<ReturnType<typeof automationCatalogue.automationRunView>>;
  retryAutomationRun(input: automationCatalogue.RetryAutomationRunInput): Promise<ReturnType<typeof automationCatalogue.automationRunView>>;
  listAutomationArtifacts(input: automationCatalogue.AutomationRunInput): ReturnType<typeof automationCatalogue.listAutomationArtifacts>;
  readAutomationArtifact(input: automationCatalogue.AutomationArtifactInput): ReturnType<typeof automationCatalogue.readAutomationArtifact>;
  getAutomationArtifact(input: automationCatalogue.AutomationArtifactInput): ReturnType<typeof automationCatalogue.getAutomationArtifact>;
  promoteAutomationArtifact(input: automationCatalogue.AutomationArtifactInput): ReturnType<typeof automationCatalogue.promoteAutomationArtifact>;
  agentRefFor(sessionType?: string): string;
  createSession(input: Omit<CreateSessionInput, "agentRef"> & { readonly agentRef?: string }): Promise<CreateSessionOutput>;
  generate(input: GenerateInput): Promise<GenerateOutput>;
  attach(input: AttachFileInput): Promise<SessionFile>;
  listFiles(input: ListSessionFilesInput): Promise<SessionFile[]>;
  readFile(input: ReadSessionFileInput): Promise<HostReadFileOutput>;
  deleteFile(input: SessionFileInput): Promise<void>;
  deleteSession(input: DeleteSessionInput): Promise<DeleteSessionOutput>;
  collectFiles(limit?: number): Promise<FileBlobReport | null>;
  authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal>;
  createApiToken(input: CreateApiTokenInput): Promise<CreatedApiToken>;
  listApiTokens(input: { readonly actor: ApiTokenActor }): Promise<ApiTokenInfo[]>;
  revokeApiToken(input: { readonly actor: ApiTokenActor; readonly tokenId: string }): Promise<void>;
  addMemory(input: AddSessionMemoryInput): Promise<AddSessionMemoryOutput>;
  searchHistory(input: Omit<SearchSessionHistoryInput, "tenant" | "embedding">): Promise<SessionHistoryResult>;
  searchMemory(input: HostMemorySearch): Promise<MemorySearched>;
  readHistory(input: Omit<ReadSessionHistoryInput, "tenant">): Promise<ReadSessionHistoryResult>;
  embedding(): MemoryEmbedding | null;
  /** The host-wide embedding model with its progress; see `embedding.get`. */
  embeddingState(): Promise<EmbeddingState>;
  /** Choose the host-wide embedding model and keep the choice; see `embedding.set`. */
  setEmbedding(input: SetEmbeddingInput): Promise<SetEmbeddingOutput>;
  drain(): Promise<BackgroundDrain | null>;
  setSecret(input: HostSetSecretInput): Promise<SecretListing>;
  deleteSecret(input: HostDeleteSecretInput): Promise<void>;
  listSecrets(input: HostListSecretsInput): Promise<SecretListing[]>;
  rotateSecretKeys(input: HostRotateSecretKeysInput): Promise<HostRotateSecretKeysOutput>;
  start(): Promise<void>;
  onEvent(listener: (event: HostEvent) => void): () => void;
  describe(): IHostDescription;
  explain(key: string, scope?: IExplainScope): Promise<IExplained>;
  explainer(scope?: IExplainScope): Promise<(key: string) => IExplained>;
  doctor(): Promise<IHostReport>;
  getStorageInventory(input: { readonly caller: AiCaller; readonly signal?: AbortSignal }): Promise<StorageInventorySummary>;
  dispose(): Promise<void>;

  listMemory(input: ListSessionMemoryInput): Promise<ListSessionMemoryOutput>;
  getMemory(input: GetSessionMemoryInput): Promise<GetSessionMemoryOutput>;
  editMemory(input: EditSessionMemoryInput): Promise<EditSessionMemoryOutput>;
  removeMemory(input: RemoveSessionMemoryInput): Promise<RemoveSessionMemoryOutput>;
  readMemory(input: ReadMemoryInput): Promise<ReadSessionMemoryOutput>;
  memoryMembers(input: SessionMemoryMembersInput): Promise<SessionMemoryMembersOutput>;
  importMemories(input: ImportSessionMemoriesInput): Promise<ImportSessionMemoriesOutput>;
  listMemoryLabels(input: ListLabelsInput): Promise<ListMemoryLabelsOutput>;
  createMemoryLabel(input: CreateLabelInput): Promise<{ readonly label: MemoryLabelUsage }>;
  updateMemoryLabel(input: UpdateLabelInput): Promise<{ readonly label: MemoryLabelUsage; readonly rewritten: number }>;
  deleteMemoryLabel(input: DeleteLabelInput): Promise<{ readonly removed: boolean; readonly rewritten: number }>;
  listTombstones(input: ListTombstonesInput): Promise<ListMemoryTombstonesOutput>;
  liftTombstone(input: LiftTombstoneInput): Promise<LiftMemoryTombstoneOutput>;
  memoryEmbeddingStatus(input: MemoryEmbeddingStatusHostInput): Promise<MemoryEmbeddingStatusOutput>;
  exportMemories(input: ExportMemoriesHostInput): Promise<ExportMemoriesOutput>;
  tagMemories(input: TagMemoriesInput): Promise<TagSessionMemoriesOutput>;
  models(input?: { readonly providerId?: string }): Promise<readonly ModelOffering[]>;
  model(input: { readonly address: string }): Promise<ModelOffering>;
  usageReport(input: UsageReportInput): Promise<UsageReportOutput>;
  accountUsage(input?: { readonly refresh?: boolean | undefined }): Promise<{ readonly accounts: readonly AccountUsageRow[] }>;
  countActiveTurns(input: CountActiveTurnsInput): Promise<CountActiveTurnsOutput>;
  sessionUsage(input: GetSessionUsageInput): Promise<Awaited<ReturnType<typeof getUsageOfSession>>>;
  turnCalls(input: ListTurnCallsInput): Promise<Awaited<ReturnType<typeof getTurnCalls>>>;
  settingKeys(): SettingKeys;
  listSessionTypes(input: { readonly caller: AiCaller; readonly activeOnly?: boolean }): Promise<{ readonly items: readonly SessionType[] }>;
  getSessionType(input: { readonly caller: AiCaller; readonly code: string }): Promise<{ readonly sessionType: SessionType }>;
  getSessionTypeSettings(input: { readonly caller: AiCaller; readonly code: string; readonly version?: number | null }): Promise<GetSessionTypeSettingsOutput>;
  listSessionTypeSettingsVersions(input: { readonly caller: AiCaller; readonly code: string }): Promise<ListSessionTypeSettingsVersionsOutput>;
  getSessionSettings(input: { readonly caller: AiCaller; readonly sessionId: string; readonly version?: number | null }): Promise<SessionSettingsView>;
  listSessionSettingsVersions(input: { readonly caller: AiCaller; readonly sessionId: string }): Promise<ListSessionSettingsVersionsOutput>;
  restoreSessionSettings(input: { readonly caller: AiCaller; readonly sessionId: string; readonly version: number; readonly expectedVersion?: number | null }): Promise<{ readonly settings: SessionSettingsView; readonly changed: boolean }>;
  diffSessionSettings(input: DiffSessionSettingsInput): Promise<DiffSessionSettingsOutput>;
  restoreSessionTypeSettings(input: RestoreSessionTypeSettingsInput): Promise<RestoreSessionTypeSettingsOutput>;
  diffSessionTypeSettings(input: DiffSessionTypeSettingsInput): Promise<DiffSessionTypeSettingsOutput>;
  getSessionAgent(input: GetSessionAgentInput): Promise<GetSessionAgentOutput>;
  bindSessionAgent(input: BindSessionAgentInput): Promise<BindSessionAgentOutput>;
  unbindSessionAgent(input: GetSessionAgentInput): Promise<UnbindSessionAgentOutput>;
  listSessionAgentHistory(input: GetSessionAgentInput): Promise<{ readonly items: readonly SessionAgent[] }>;
  updateSessionSettings(input: UpdateSessionSettingsInput): Promise<{ readonly settings: SessionSettingsView; readonly changed: boolean }>;
  updateSessionTypeSettings(input: UpdateSessionTypeSettingsInput): Promise<UpdateSessionTypeSettingsOutput>;
  isTenantAdmin(caller: AiCaller, tenant?: string): boolean;
  isOperator(caller: AiCaller): boolean;
  getFile(input: SessionFileInput): Promise<SessionFile>;
  whoami(caller: AiCaller): Whoami;
  getSession(input: GetSessionInput): Promise<GetSessionOutput>;
  listSessions(input: ListAllSessionsInput): Promise<ListSessionsOutput>;
  updateSession(input: UpdateSessionInput): Promise<UpdateSessionOutput>;
  branchFromMessage(input: BranchFromMessageInput): Promise<BranchFromMessageOutput>;
  listTimelines(input: ListTimelinesInput): Promise<ListTimelinesOutput>;
  measureContext(input: MeasureSessionContextInput): Promise<MeasureSessionContextOutput>;
  inspectSession(input: InspectSessionInput): Promise<InspectSessionOutput>;
  getPromptSnapshot(input: GetPromptSnapshotInput): Promise<GetPromptSnapshotOutput>;
  sessionWorkspace(input: GetSessionInput): Promise<{ readonly path: string | null; readonly exists: boolean; readonly projectContext?: ProjectContextSummaryView }>;
  toolOwner(sessionId: string, name: string): string | undefined;
  sessionTaskFolder(input: GetSessionInput): Promise<SessionTaskFolder | null>;
  sessionGitFolders(sessionId: string, uow?: ISessionUnitOfWork): Promise<readonly string[]>;
  getSessionProject(input: GetSessionProjectInput): Promise<SessionProjectView>;
  unbindSessionProject(input: GetSessionProjectInput): Promise<SessionProjectView>;
  readonly workspaceFoldersFile: string | null;
  sessionReach(sessionId: string, uow?: ISessionUnitOfWork): Promise<readonly WorkspaceFolder[]>;
  readonly projectsBase: string;
  readonly projectsGit: ProjectGitRunner;
  readonly promptsDir: string | null;
  modelCatalogueRead(input: { readonly kind?: "lab" | "model" | "provider" | "link" | undefined; readonly id?: string | undefined }): Promise<ModelCatalogueView>;
  modelCatalogueApply(input: {
    readonly ops: readonly {
      readonly kind: "lab" | "model" | "provider" | "link";
      readonly op: "upsert" | "unset" | "hide" | "reset";
      readonly id: string;
      readonly patch?: Readonly<Record<string, unknown>> | undefined;
    }[];
  }): Promise<{ readonly rows: readonly ModelCatalogueRowView[] }>;
  modelCatalogueTest(input: { readonly provider?: string | undefined; readonly link?: string | undefined }): Promise<ModelCatalogueTestView>;
  countTokens(input: { readonly texts: readonly string[] }): TokensCounted;
  listPrompts(): { readonly items: readonly PromptListed[] };
  getPrompt(id: string): PromptDetailed;
  setPrompt(input: { readonly id: string; readonly text: string; readonly expectedRevision?: string; readonly note?: string; readonly caller?: { readonly id: string } }): Promise<PromptWrittenView>;
  resetPrompt(id: string, caller?: { readonly id: string }): Promise<PromptWrittenView>;
  /** The system prompt in force and the two files of the system prompt folder; see `system_prompt.get`. */
  getSystemPrompt(): SystemPromptView;
  /** Write or remove the replacement and the addition file; see `system_prompt.set`. */
  setSystemPrompt(input: SetSystemPromptInput): Promise<SystemPromptView>;
  /** Remove the replacement file; see `system_prompt.reset`. */
  resetSystemPrompt(): Promise<SystemPromptView>;
  readonly commandsDir: string | null;
  readonly userPromptsDir: string | null;
  listUserPrompts(input: ListUserPromptsInput): Promise<{ readonly items: readonly UserPromptListed[] }>;
  getUserPrompt(input: UserPromptCallerInput & { readonly promptId: string }): Promise<UserPromptDetailed>;
  saveUserPrompt(input: SaveUserPromptInput): Promise<UserPromptDetailed>;
  deleteUserPrompt(promptId: string): Record<string, never>;
  importUserPrompt(input: UserPromptCallerInput & { readonly text: string; readonly save?: boolean }): Promise<ImportUserPromptOutput>;
  exportUserPrompt(promptId: string): { readonly text: string; readonly fileName: string };
  listWorkspaceFolders(): { readonly items: readonly { readonly path: string; readonly access: "ask" | "full" }[] };
  addWorkspaceFolder(input: AddWorkspaceFolderInput): Promise<{ readonly path: string; readonly access: "ask" | "full" }>;
  removeWorkspaceFolder(input: { readonly caller: AiCaller; readonly path: string }): Record<string, never>;
  listSessionFolders(input: { readonly caller: AiCaller; readonly sessionId: string }): Promise<SessionFolderList>;
  addSessionFolder(input: { readonly caller: AiCaller; readonly sessionId: string; readonly scope: FolderScope; readonly path: string; readonly access: WorkspaceAccess }): Promise<SessionFolderRow>;
  removeSessionFolder(input: { readonly caller: AiCaller; readonly sessionId: string; readonly scope: FolderScope; readonly path: string }): Promise<Record<string, never>>;
  setSessionFolderAccess(input: { readonly caller: AiCaller; readonly sessionId: string; readonly scope: FolderScope; readonly path: string; readonly access: WorkspaceAccess }): Promise<SessionFolderRow>;
  setSessionProjectFolders(input: { readonly caller: AiCaller; readonly sessionId: string; readonly enabled: boolean }): Promise<{ readonly project_folders_enabled: boolean }>;
  createProject(input: ProjectCaller & { readonly name: string; readonly repos?: readonly string[] }): Promise<HostProjectView>;
  addProject(input: ProjectCaller & { readonly path: string }): Promise<HostProjectView>;
  getProject(input: ProjectCaller & { readonly projectId: string }): Promise<HostProjectView>;
  getProjectContext(input: Parameters<typeof hostGetProjectContext>[1]): ReturnType<typeof hostGetProjectContext>;
  ensureProjectOrchestrator(input: ProjectCaller & { readonly projectId: string }): Promise<EnsureProjectOrchestratorOutput>;
  listProjects(input: ProjectCaller): Promise<Project[]>;
  listProjectSummaries(input: ProjectCaller): Promise<ProjectSummary[]>;
  listSharedFolders(input: ProjectCaller & { readonly excludeProjectId?: string }): Promise<SharedFolder[]>;
  updateProject(input: ProjectCaller & UpdateProjectInput & { readonly projectId: string }): Promise<HostProjectView>;
  createIssue(input: IssueCaller & CreateIssueInput): Promise<IssueView>;
  createSelfEditJob(input: SelfEditCallerInput & CreateSelfEditInput): Promise<SelfEditJob>;
  getSelfEditJob(input: SelfEditCallerInput & { readonly jobId: string }): Promise<SelfEditJob>;
  cancelSelfEditJob(input: SelfEditCallerInput & SelfEditCommandInput): Promise<SelfEditJob>;
  retrySelfEditJob(input: SelfEditCallerInput & SelfEditCommandInput): Promise<SelfEditJob>;
  listLabels(input: LabelContext): ReturnType<typeof hostListLabels>;
  createLabel(input: LabelCreateInput): ReturnType<typeof hostCreateLabel>;
  updateLabel(input: LabelUpdateInput): ReturnType<typeof hostUpdateLabel>;
  deleteLabel(input: LabelContext & { readonly labelId: string }): ReturnType<typeof hostDeleteLabel>;
  listLabelAssignments(input: LabelAssignmentsInput): ReturnType<typeof hostListLabelAssignments>;
  setLabelAssignments(input: LabelAssignmentsSetInput): ReturnType<typeof hostSetLabelAssignments>;
  createLabelCategory(input: LabelCategoryCreateInput): ReturnType<typeof hostCreateLabelCategory>;
  renameLabelCategory(input: LabelCategoryRenameInput): ReturnType<typeof hostRenameLabelCategory>;
  deleteLabelCategory(input: LabelCategoryIdentity): ReturnType<typeof hostDeleteLabelCategory>;
  getIssue(input: IssueCaller & { readonly issueId: string }): Promise<IssueView>;
  listIssues(input: IssueCaller & ListIssuesInput): Promise<IssueView[]>;
  updateIssue(input: IssueCaller & UpdateIssueInput & { readonly issueId: string }): Promise<IssueView>;
  commentIssue(input: IssueCaller & { readonly issueId: string; readonly text: string }): Promise<IssueEvent>;
  listIssueEvents(input: IssueCaller & { readonly issueId: string }): Promise<IssueEvent[]>;
  createMilestone(input: IssueCaller & CreateMilestoneInput): Promise<Milestone>;
  listMilestones(input: IssueCaller & { readonly projectId: string }): Promise<readonly MilestoneView[]>;
  updateMilestone(input: IssueCaller & UpdateMilestoneInput): Promise<Milestone>;
  pluginDataCollections(input: { readonly caller: AiCaller; readonly plugin?: string | undefined }): readonly PluginCollectionSummary[];
  pluginDataSchema(input: { readonly caller: AiCaller; readonly plugin: string; readonly collection: string }): PluginDataSchemaView;
  pluginDataList(input: Parameters<typeof pluginData.hostPluginDataList>[1]): ReturnType<typeof pluginData.hostPluginDataList>;
  pluginDataGet(input: Parameters<typeof pluginData.hostPluginDataGet>[1]): Promise<PluginRecord>;
  pluginDataSubscribe(input: pluginData.PluginDataSubscribeInput): AsyncGenerator<pluginData.PluginDataStreamItem, void, undefined>;
  pluginDataCreate(input: Parameters<typeof pluginData.hostPluginDataCreate>[1]): Promise<PluginRecord>;
  pluginDataUpdate(input: Parameters<typeof pluginData.hostPluginDataUpdate>[1]): Promise<PluginRecord>;
  pluginDataDelete(input: Parameters<typeof pluginData.hostPluginDataDelete>[1]): Promise<boolean>;
  pluginDataBatch(input: { readonly caller: AiCaller; readonly plugin: string; readonly collection: string; readonly ops: readonly PluginDataBatchOpInput[] }): Promise<readonly (PluginRecord | boolean)[]>;
  pluginDataFilePut(input: Parameters<typeof pluginData.hostPluginDataFilePut>[1]): ReturnType<typeof pluginData.hostPluginDataFilePut>;
  pluginDataFileGet(input: Parameters<typeof pluginData.hostPluginDataFileGet>[1]): ReturnType<typeof pluginData.hostPluginDataFileGet>;
  pluginDataFileDelete(input: Parameters<typeof pluginData.hostPluginDataFileDelete>[1]): Promise<boolean>;
  pluginDataVectorSearch(input: Parameters<typeof pluginData.hostPluginDataVectorSearch>[1]): ReturnType<typeof pluginData.hostPluginDataVectorSearch>;
  removeProject(input: ProjectCaller & { readonly projectId: string }): Promise<Record<string, never>>;
  listProjectRepos(input: ProjectCaller & { readonly projectId: string }): Promise<ProjectRepo[]>;
  inspectProjectRepo(input: ProjectCaller & { readonly projectId: string; readonly path: string }): Promise<RepoInspection>;
  addProjectRepo(input: ProjectCaller & { readonly projectId: string; readonly path?: string; readonly url?: string; readonly name?: string }): Promise<ProjectRepo>;
  removeProjectRepo(input: ProjectCaller & { readonly projectId: string; readonly repoId: string; readonly force?: boolean }): Promise<Record<string, never>>;
  redetectProjectRepo(input: ProjectCaller & { readonly projectId: string; readonly repoId: string }): Promise<ProjectRepo>;
  listProjectPeople(input: ProjectCaller & { readonly projectId: string }): Promise<ProjectPerson[]>;
  addProjectPerson(input: ProjectCaller & { readonly projectId: string; readonly person: string; readonly role?: ProjectRole }): Promise<ProjectPerson>;
  removeProjectPerson(input: ProjectCaller & { readonly projectId: string; readonly person: string }): Promise<Record<string, never>>;
  createProjectWorkspace(input: ProjectCaller & { readonly projectId: string } & CreateWorkspaceInput): Promise<WorkspaceCreated>;
  listProjectWorkspaces(input: ProjectCaller & { readonly projectId: string }): Promise<WorkspaceState[]>;
  listProjectExternalWorktrees(input: ProjectCaller & { readonly projectId: string }): Promise<{ external: ExternalWorktree[]; warnings: string[] }>;
  listWorkspaceLineage(input: ProjectCaller & { readonly projectId: string }): Promise<LineageRecord[]>;
  approveProjectWorkspaceSetup(input: ProjectCaller & { readonly projectId: string; readonly repo: string; readonly command: string }): Promise<{ readonly repo: string; readonly hash: string }>;
  recreateProjectWorkspace(input: ProjectCaller & { readonly projectId: string; readonly name: string }): Promise<WorkspaceCreated>;
  removeProjectWorkspace(input: ProjectCaller & { readonly projectId: string; readonly name: string; readonly force?: boolean }): Promise<WorkspaceRemoved>;
  projectWorkspaceStatus(input: ProjectCaller & { readonly projectId: string; readonly name?: string | undefined; readonly refresh?: boolean | undefined }): Promise<WorkspaceStatusView[]>;
  operationCatalogue(): OperationCatalogue;
  listOperationRuns(input: ListOperationRunsInput): Promise<ListOperationRunsOutput>;
  getOperationRun(input: GetOperationRunInput): Promise<OperationRunView>;
  runSessionOperation(input: RunSessionOperationInput): Promise<RunSessionOperationOutput>;
  exportSession(input: ExportSessionInput): Promise<ExportSessionOutput>;
  listSubAgentSessions(input: ListSubAgentSessionsInput): Promise<SubAgentSession[]>;
  listSubagentSessions(input: ListSubagentSessionsInput): Promise<SubagentSession[]>;
  /** @deprecated Use listSubagentSessions. */
  listDelegateSessions(input: ListSubagentSessionsInput): Promise<SubagentSession[]>;
  markSessionSeen(input: MarkSeenInput): Promise<MarkSeenOutput>;
  listSessionAttention(input: ListAttentionInput): Promise<readonly AttentionItem[]>;
  /** The sessions with a turn or background work now that the caller may view. */
  listSessionActivity(input: ListActivityInput): Promise<readonly SessionActivityEntry[]>;
  listSummaries(input: ListSessionSummariesInput): Promise<ListSessionSummariesOutput>;
  getTranscript(input: GetTranscriptInput): Promise<GetTranscriptOutput>;
  startRegenerate(input: HostStartRegenerateInput): Promise<HostStartAnswerAgainOutput>;
  startEdit(input: HostStartEditInput): Promise<HostStartAnswerAgainOutput>;
  getFeedback(input: HostGetFeedbackInput): Promise<GetFeedbackOutput>;
  rateFeedback(input: HostRateFeedbackInput, trust: SessionFeedbackTrust): Promise<HostFeedbackWritten>;
  editFeedback(input: HostEditFeedbackInput, trust: SessionFeedbackTrust): Promise<HostFeedbackWritten>;
  removeFeedback(input: HostRemoveFeedbackInput, trust: SessionFeedbackTrust): Promise<HostFeedbackRemoved>;
  getTurnTrace(input: GetTurnTraceInput): Promise<GetTurnTraceOutput>;
  streamTurnTrace(input: StreamTurnTraceInput): AsyncGenerator<TraceLine, void, undefined>;
  buildSessionTrace(input: BuildSessionTraceInput): Promise<ISessionTrace>;
  listJobs(input: ListJobsInput): Promise<SessionJob[]>;
  getJob(input: GetJobInput): Promise<SessionJob>;
  cancelJob(input: CancelJobInput): Promise<CancelJobOutput>;
  adminCollectFiles(input: AdminCollectFilesInput): Promise<FileBlobReport>;
  adminDrain(input: AdminDrainInput): Promise<BackgroundDrain | null>;
  hostDrain(input: HostDrainInput): Promise<HostDrainOutput>;
  readonly draining: boolean;
  readonly terminalsEnabled: boolean;
  createTerminal(input: CreateTerminalInput): Promise<TerminalView>;
  updateTerminal(input: { readonly caller: AiCaller; readonly id: string; readonly shared?: boolean | undefined; readonly title?: string | undefined }): TerminalView;
  agentTerminals(input: { readonly caller: AiCaller; readonly sessionId: string }): AgentTerminalPort;
  listTerminals(input: { readonly caller: AiCaller; readonly sessionId?: string; readonly projectId?: string; readonly status?: TerminalView["status"] }): TerminalView[];
  getTerminal(input: { readonly caller: AiCaller; readonly id: string }): TerminalView;
  closeTerminal(input: { readonly caller: AiCaller; readonly id: string }): Promise<{ readonly closed: boolean }>;
  resizeTerminal(input: { readonly caller: AiCaller; readonly id: string; readonly cols: number; readonly rows: number; readonly intent?: "claim" | "update" }): { readonly cols: number; readonly rows: number; readonly owner: boolean };
  terminalInput(input: { readonly caller: AiCaller; readonly id: string; readonly dataB64: string }): { readonly bytes: number };
  ackTerminal(input: { readonly caller: AiCaller; readonly id: string; readonly chars: number }): Record<string, never>;
  attachTerminal(input: { readonly caller: AiCaller; readonly id: string; readonly after?: number; readonly restore?: "tail" | "none"; readonly signal?: AbortSignal }): AsyncGenerator<TerminalStreamItem, void, undefined>;
  watchTerminals(input: { readonly caller: AiCaller; readonly sessionId?: string; readonly after?: number; readonly signal?: AbortSignal }): AsyncGenerator<TerminalChangeItem, void, undefined>;
  terminalShells(input: { readonly caller: AiCaller }): Promise<readonly DetectedShell[]>;
  closeAllTerminals(notice?: string): Promise<number>;
  bus(): Promise<Bus>;
  changes(options?: ChangesOptions): AsyncIterable<DomainChange | ChangeGap>;
  readEvents(input: ReadEventsInput): Promise<ReadEventsOutput>;
  events(options: EventsOptions): AsyncIterable<BusEvent | BusGap>;
  listNotifications(input: ListNotificationsInput): Promise<ListNotificationsOutput>;
  markNotificationsSeen(input: MarkNotificationsSeenInput): Promise<number>;
  dismissNotifications(input: DismissNotificationsInput): Promise<number>;
  answerSelfEditApproval(input: AnswerSelfEditInput): Promise<void>;
  getNotificationSettings(caller: AiCaller): Promise<NotificationPreferences>;
  readonly sessionHookActions: Pick<SessionHookActions, "view" | "set">;
  setNotificationSettings(caller: AiCaller, change: Readonly<Record<string, Readonly<Record<string, boolean>>>>): Promise<NotificationPreferences>;
  setPresence(report: PresenceInput): void;
  logClientEvents(input: ClientLogInput): number;
  watchPresence(input: WatchPresenceInput): AsyncGenerator<PresenceWatchItem, void, undefined>;
  removePresence(clientId: string): void;
  createWebhook(input: CreateWebhookInput): Promise<CreateWebhookOutput>;
  listWebhooks(): Promise<{ subscriptions: WebhookSubscriptionWire[] }>;
  updateWebhook(input: UpdateWebhookInput): Promise<{ subscription: WebhookSubscriptionWire }>;
  deleteWebhook(input: { readonly id: string }): Promise<Record<string, never>>;
  testWebhook(input: { readonly id: string }): Promise<{ delivery: WebhookDeliveryWire }>;
  createInboundHook(input: CreateInboundHookInput): Promise<CreateInboundHookOutput>;
  listInboundHooks(): Promise<{ hooks: InboundHookWire[] }>;
  deleteInboundHook(input: { readonly name: string }): Promise<Record<string, never>>;
  receiveWebhook(input: ReceiveWebhookInput): Promise<ReceiveWebhookOutput>;
  webhookDeliveries(input: WebhookDeliveriesInput): Promise<WebhookDeliveriesOutput>;

  createPluginReaction(input: CreatePluginReactionInput, options?: { readonly caller?: AiCaller }): Promise<CreatePluginReactionOutput>;
  listPluginReactions(input?: { readonly plugin?: string; readonly collection?: string; readonly enabled?: boolean }): Promise<{ reactions: PluginReactionWire[] }>;
  getPluginReaction(input: { readonly id: string }): Promise<{ reaction: PluginReactionWire }>;
  updatePluginReaction(input: UpdatePluginReactionInput): Promise<{ reaction: PluginReactionWire }>;
  deletePluginReaction(input: { readonly id: string }): Promise<Record<string, never>>;
  retryPluginReactionDelivery(input: { readonly id: string; readonly eventId: string }): Promise<{ retried: boolean }>;
  listPluginReactionDeliveries(input: PluginReactionDeliveriesInput): Promise<{ deliveries: PluginReactionDeliveryWire[] }>;
  sweepPluginReactions(): Promise<void>;
  startTurn(input: turns.HostStartTurnInput): Promise<SendMessageOutput>;
  steer(input: turns.HostSteerInput): Promise<SendMessageOutput>;
  cancelTurn(input: turns.HostCancelInput): Promise<RequestCancelOutput>;
  answerTurn(input: turns.HostAnswerTurnInput): Promise<AnswerTurnOutput>;
  followTurn(input: turns.HostFollowTurnInput): AsyncIterable<FeedLine>;
  listTurns(input: ListTurnsInput): Promise<ListTurnsOutput>;
  getTurn(input: GetTurnInput): Promise<TranscriptTurn>;
  getToolResults(input: GetToolResultsInput): Promise<readonly ToolResultItem[]>;
  listTurnMessages(input: ListTurnMessagesInput): Promise<TranscriptTurn>;
  listQueue(input: ListQueueInput): Promise<ListQueueOutput>;
  withdrawRequest(input: WithdrawRequestInput): Promise<WithdrawRequestOutput>;
  promoteRequest(input: PromoteRequestInput): Promise<PromoteRequestOutput>;
  moveQueued(input: MoveQueuedInput): Promise<MoveQueuedOutput>;
  beginQueueEdit(input: BeginQueueEditInput): Promise<BeginQueueEditOutput>;
  commitQueueEdit(input: CommitQueueEditInput): Promise<CommitQueueEditOutput>;
  cancelQueueEdit(input: CancelQueueEditInput): Promise<CancelQueueEditOutput>;
  resolveSteerDelivery(input: HostResolveSteerDeliveryInput): Promise<HostResolveSteerDeliveryOutput>;
  listPendingApprovals(input: ListPendingApprovalsInput): Promise<readonly PendingApproval[]>;
  answerApproval(input: AnswerApprovalInput): Promise<AnswerApprovalOutput>;
  listWaiting(input: ListWaitingInput): Promise<ListWaitingOutput>;
  /** Timers ([TIMERS.md](../../../docs/TIMERS.md)): a stored schedule that wakes a session with the variables of an `agent_wake`. */
  createTimer(input: CreateTimerInput): Promise<CreateTimerOutput>;
  listTimers(input: ListTimersInput): Promise<readonly Timer[]>;
  getTimer(input: timerMethods.TimerRef): Promise<Timer>;
  pauseTimer(input: timerMethods.TimerRef): Promise<Timer>;
  resumeTimer(input: timerMethods.TimerRef): Promise<Timer>;
  cancelTimer(input: timerMethods.TimerRef): Promise<Timer>;
  listApprovalInbox(input: ListApprovalInboxInput): Promise<ApprovalInboxPage>;
  claimApproval(input: ClaimApprovalInput): Promise<ClaimApprovalOutput>;
  releaseApproval(input: ReleaseApprovalInput): Promise<{ readonly released: boolean }>;
  listCommands(input: ListCommandsInput): Promise<{ readonly items: readonly CommandListed[] }>;
  runCommand(input: RunCommandInput): Promise<CommandRunOutput>;
  listAgents(): { readonly items: readonly AgentListed[] };
  getAgent(id: string): AgentDetailed;
  saveAgent(input: SaveAgentInput): Promise<SaveAgentOutput>;
  deleteAgent(id: string, caller?: { readonly id: string }): Promise<{ readonly version: number | null }>;
  importAgent(input: ImportAgentInput): Promise<ImportAgentOutput>;
  versionKeys(input: Parameters<typeof versionKeysOf>[1]): Promise<VersionKeysPage>;
  listVersions(input: Parameters<typeof listVersionsOf>[1]): Promise<VersionListPage>;
  getVersion(input: Parameters<typeof getVersionOf>[1]): ReturnType<typeof getVersionOf>;
  diffVersions(input: Parameters<typeof diffVersionsOf>[1]): ReturnType<typeof diffVersionsOf>;
  restoreVersion(input: RestoreVersionHostInput): ReturnType<typeof restoreVersionOf>;
  purgeVersion(input: Parameters<typeof purgeVersionOf>[1]): ReturnType<typeof purgeVersionOf>;
  exportAgent(id: string, includeSkills: boolean): ExportAgentOutput;
  exportSkill(name: string, format: "zip" | "inline"): ExportSkillOutput;
  sessionScanRoots(sessionId: string): readonly { readonly label: string | null; readonly path: string }[];
  listSkills(input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<{ readonly items: readonly SkillListed[] }>;
  getSkill(name: string, input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<SkillDetailed>;
  putSkill(input: Parameters<typeof putSkill>[1]): ReturnType<typeof putSkill>;
  getTool(name: string): Promise<ToolDetailed>;
  listTools(input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<{ readonly items: readonly ToolListed[] }>;
  listToolGroups(input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<{ readonly items: readonly ToolGroupListed[] }>;
  putToolGroup(input: PutToolGroupInput): Promise<{ readonly group: ToolGroupListed }>;
  deleteToolGroup(groupId: string): Promise<{ readonly removed: boolean }>;
  speechStatus(input: { readonly caller: AiCaller; readonly model?: string | undefined }): SpeechStatusView;
  harnessesStatus(input: { readonly caller: AiCaller; readonly refresh?: boolean | undefined; readonly harnessId?: HarnessId | undefined }): Promise<{ readonly harnesses: readonly HarnessStatusView[] }>;
  harnessesSignIn(input: { readonly caller: AiCaller; readonly harnessId: HarnessId; readonly cols?: number | undefined; readonly rows?: number | undefined }): Promise<SignInResult>;
  harnessesInstall(input: { readonly caller: AiCaller; readonly harnessId: HarnessId; readonly cols?: number | undefined; readonly rows?: number | undefined }): Promise<InstallResult>;
  harnessesModels(input: { readonly caller: AiCaller; readonly refresh?: boolean | undefined; readonly harnessId?: HarnessId | undefined }): Promise<{ readonly harnesses: readonly HarnessModelList[] }>;
  speechDownload(input: { readonly caller: AiCaller; readonly consent: boolean; readonly modelId?: string | undefined }): ModelStatus;
  speechDownloadCancel(input: { readonly caller: AiCaller; readonly modelId?: string | undefined }): ModelStatus;
  speechModelRemove(input: { readonly caller: AiCaller; readonly modelId: string }): Promise<ModelStatus>;
  speechStart(input: { readonly caller: AiCaller; readonly language?: string | undefined; readonly run?: number | undefined; readonly model?: string | undefined } & SpeechSessionOptions): { readonly sessionId: string; readonly run: number };
  speechAudio(input: { readonly caller: AiCaller; readonly sessionId: string; readonly run: number; readonly seq: number; readonly pcmB64: string }): { readonly acceptedSeq: number };
  speechStop(input: { readonly caller: AiCaller; readonly sessionId: string; readonly run: number; readonly cancel?: boolean | undefined }): Promise<{ readonly stopped: boolean }>;
  speechFollow(input: { readonly caller: AiCaller; readonly sessionId: string; readonly after?: number | undefined; readonly signal?: AbortSignal | undefined }): AsyncGenerator<SpeechStreamItem, void, undefined>;
  speechConsent(input: { readonly caller: AiCaller; readonly model: string; readonly granted: boolean }): { readonly model: string; readonly granted: boolean };
  listBrowserProfiles(): Promise<{ readonly items: readonly BrowserProfileView[] }>;
  getBrowserProfile(idOrName: string): Promise<{ readonly profile: BrowserProfileView }>;
  putBrowserProfile(input: PutBrowserProfileInput): Promise<{ readonly profile: BrowserProfileView }>;
  deleteBrowserProfile(profileId: string, caller?: AiCaller): Promise<{ readonly removed: boolean }>;
  listComputerProfiles(): Promise<{ readonly items: readonly ComputerProfileView[] }>;
  getComputerProfile(idOrName: string): Promise<{ readonly profile: ComputerProfileView }>;
  putComputerProfile(input: PutComputerProfileInput): Promise<{ readonly profile: ComputerProfileView }>;
  deleteComputerProfile(profileId: string, caller?: AiCaller): Promise<{ readonly removed: boolean }>;
  listPlugins(): { readonly items: readonly PluginListed[] };
  listUi(holds?: HoldsScope, options?: UiListOptions): UiList;
  readonly pluginOverrides: PluginOverrides;
  setPluginEnabled(input: { readonly id: string; readonly enabled: boolean }): ReturnType<typeof setPluginEnabled>;
  resetPlugin(input: { readonly id: string }): ReturnType<typeof resetPlugin>;
  readonly pluginGrants: PluginGrants;
  readonly pluginAudit: PluginAudit;
  killPlugin(id: string, actor: string): Promise<IKilledPlugin>;
  setSafeMode(enabled: boolean, actor: string): ISafeModeSet;
  setGlobalKill(enabled: boolean, actor: string): Promise<IKillAllSet>;
  killPluginFor(input: Parameters<typeof killPlugin>[1]): ReturnType<typeof killPlugin>;
  listPluginAudit(input: Parameters<typeof listPluginAudit>[1]): ReturnType<typeof listPluginAudit>;
  setSafeModeFor(input: Parameters<typeof setSafeMode>[1]): ReturnType<typeof setSafeMode>;
  setGlobalKillFor(input: Parameters<typeof setGlobalKillFlag>[1]): ReturnType<typeof setGlobalKillFlag>;
  approvePluginGrant(input: Parameters<typeof approvePluginGrant>[1]): ReturnType<typeof approvePluginGrant>;
  denyPluginGrant(input: Parameters<typeof denyPluginGrant>[1]): ReturnType<typeof denyPluginGrant>;
  revokePluginGrant(input: Parameters<typeof revokePluginGrant>[1]): ReturnType<typeof revokePluginGrant>;
  removeUiPlugin(input: Parameters<typeof removeUiPlugin>[1], caller: Parameters<typeof removeUiPlugin>[2]): ReturnType<typeof removeUiPlugin>;
  listUiPlugins(): ReturnType<typeof listUiPlugins>;
  validateUiPlugin(source: Parameters<typeof validateUiPlugin>[0]): ReturnType<typeof validateUiPlugin>;
  installUiPlugin(input: Parameters<typeof installUiPlugin>[1], caller: Parameters<typeof installUiPlugin>[2]): ReturnType<typeof installUiPlugin>;
  setUiPluginStatus(input: Parameters<typeof setUiPluginStatus>[1], caller: Parameters<typeof setUiPluginStatus>[2]): ReturnType<typeof setUiPluginStatus>;
  restoreUiPlugin(input: Parameters<typeof restoreUiPlugin>[1], caller: Parameters<typeof restoreUiPlugin>[2]): ReturnType<typeof restoreUiPlugin>;
  listUiSlots(): ReturnType<typeof listUiSlots>;
  filesTree(input: FilesTreeInput): Promise<FilesTreeOutput>;
  filesView(input: FilesViewInput): Promise<FilesViewOutput>;
  filesFind(input: FilesFindInput): Promise<FilesFindOutput>;
  turnChangesList(input: TurnChangesInput): Promise<TurnChangesListOutput>;
  turnChangesDiff(input: TurnChangesDiffInput): Promise<TurnChangesDiffOutput>;
  turnChangesUndo(input: TurnChangesUndoInput): Promise<TurnChangesUndoOutput>;
  branchChangesList(input: TurnChangesInput): Promise<BranchChangesListOutput>;
  branchChangesDiff(input: TurnChangesInput & { readonly path: string; readonly repo?: string | undefined }): Promise<BranchChangesDiffOutput>;
  branchesList(input: BranchesInput): Promise<BranchesListOutput>;
  branchesHistory(input: BranchesInput): Promise<BranchHistory>;
  branchesSwitch(input: BranchesSwitchInput): Promise<RepoBranches>;
  projectBranchesList(input: ProjectBranchesInput): Promise<BranchesListOutput>;
  projectBranchesHistory(input: ProjectBranchesInput): Promise<BranchHistory>;
  projectBranchesSwitch(input: ProjectBranchesSwitchInput): Promise<RepoBranches>;
  gitStatus(input: GitStatusInput): Promise<{ readonly repos: readonly GitRepoStatusOutput[] }>;
  gitDiff(input: GitDiffInput): Promise<GitDiffOutput>;
  gitStage(input: GitPathsInput): Promise<GitRepoStatusOutput>;
  gitUnstage(input: GitPathsInput): Promise<GitRepoStatusOutput>;
  gitDiscard(input: GitDiscardInput): Promise<GitRepoStatusOutput>;
  gitCommit(input: GitCommitInput): Promise<{ readonly sha: string; readonly subject: string; readonly status: GitRepoStatusOutput }>;
  gitSync(input: GitSyncInput): Promise<GitRepoStatusOutput>;
  gitCreateBranch(input: GitCreateBranchInput): Promise<GitRepoStatusOutput>;
  gitCommitMessage(input: GitCommitMessageInput): Promise<{ readonly message: string }>;
  gitPrCurrent(input: GitPrBase): Promise<PrCurrent>;
  gitPrChecks(input: GitPrNumberInput): Promise<{ readonly checks: readonly IPrCheck[] }>;
  gitPrDetail(input: GitPrNumberInput): Promise<PrDetail>;
  gitPrWatch(input: GitPrWatchInput): Promise<GitPrWatchOk>;
  gitPrUnwatch(input: GitPrWatchInput): Promise<GitPrOk>;
  gitPrComments(input: GitPrNumberInput): Promise<{ readonly threads: readonly IPrThread[] }>;
  gitPrCreate(input: GitPrCreateInput): Promise<IPr>;
  gitPrUpdateBranch(input: GitPrNumberInput): Promise<GitPrOk>;
  gitPrMerge(input: GitPrMergeInput): Promise<GitPrOk>;
  gitPrComment(input: GitPrCommentInput): Promise<GitPrOk>;
  gitPrResolveThread(input: GitPrResolveInput): Promise<GitPrOk>;
  gitIssuesList(input: GitIssuesListInput): Promise<GitIssuesListOutput>;
  gitIssuesGet(input: GitIssuesGetInput): Promise<IssueDetail>;
  gitIssuesComments(input: GitIssuesCommentsInput): Promise<CommentPage>;
  listMcpServers(): { readonly items: readonly McpServerListed[] };
  connectMcpServer(input: ConnectMcpInput): Promise<McpServerListed>;
  disconnectMcpServer(serverId: string): Promise<McpServerListed>;
  setMcpServerLoading(serverId: string, loading: McpLoading): Promise<McpServerListed>;
  removeMcpServer(serverId: string): Promise<{ readonly version: number | null }>;
  attachSessionMcpServers(input: { readonly caller: AiCaller; readonly sessionId: string; readonly servers: readonly SessionMcpServerInput[] }): Promise<{ readonly items: readonly McpServerListed[] }>;
  detachSessionMcpServers(input: { readonly caller: AiCaller; readonly sessionId: string }): Promise<{ readonly removed: readonly string[] }>;
  marketplaceList(): IMarketplaceListed;
  marketplaceInspect(input: { readonly kind: MarketplaceKind; readonly ref: string }): Promise<IMarketplaceInspected>;
  marketplaceAdd(input: MarketplaceCall): Promise<IMarketplaceDone>;
  marketplaceUpdate(input: MarketplaceCall): Promise<IMarketplaceDone>;
  marketplaceRemove(input: Omit<MarketplaceCall, "trusted">): IMarketplaceDone;
  marketplaceSetEnabled(input: { readonly ref: string; readonly enabled: boolean; readonly scope?: Scope }): IMarketplaceDone | Promise<IMarketplaceDone>;
  readonly community: CommunityRuntime;
  communityCatalogueList(input: { readonly query?: string }): Promise<ICommunityCatalogue>;
  communityInspect(input: { readonly id: string; readonly version?: string }): Promise<ICommunityInspected>;
  communityInstall(input: { readonly id: string; readonly version?: string; readonly sha256?: string; readonly trusted?: boolean }): Promise<ICommunityDone>;
  communityUpdateCheck(input: { readonly id: string }): Promise<ICommunityUpdateChecked>;
  communityUpdate(input: { readonly id: string; readonly trusted?: boolean }): Promise<ICommunityDone>;
  communityAddUrl(input: { readonly url: string; readonly version?: string; readonly sha256?: string; readonly trusted?: boolean }): Promise<ICommunityDone>;
  communityUninstall(input: { readonly id: string }): Promise<ICommunityDone>;
  communityGateGet(): ICommunityGateSet;
  communityGateSet(input: Parameters<typeof communityGateSet>[1]): ReturnType<typeof communityGateSet>;
  marketplaceUpload(input: { readonly name: string; readonly data: Uint8Array }): IMarketplaceUploaded;
}

export type ApiTokenActor = { readonly caller: AiCaller; readonly tenant: string };

export type CreateApiTokenInput = {
  readonly actor: ApiTokenActor;
  readonly name: string;
  readonly callerId: string;
  readonly callerKind?: AiCaller["kind"];
  readonly callerName?: string;
  readonly scopes: readonly string[];
  readonly expiresAt?: Date;
  readonly limits?: Partial<ITokenLimits>;
};
export type CreatedApiToken = {
  readonly token: string;
  readonly record: ApiTokenInfo;
};


type GenerateInput = Parameters<typeof generate>[1];
type GenerateOutput = Awaited<ReturnType<typeof generate>>;
type SearchSessionHistoryInput = Parameters<typeof searchSessionHistory>[1];
type SessionHistoryResult = Awaited<ReturnType<typeof searchSessionHistory>>;
type CreateSessionInput = Parameters<typeof createSession>[1];
type CreateSessionOutput = Awaited<ReturnType<typeof createSession>>;
type DeleteSessionInput = Parameters<typeof deleteSession>[1];
type DeleteSessionOutput = Awaited<ReturnType<typeof deleteSession>>;

const HOST_CALLER = AiCallerSchema.parse({ id: "host", kind: AiCallerKind.Service });

/** A turn of the loop between the steps of one agent build (no unit of work is open there), so a batch of builds does not hold the loop for one long stretch. */
const yieldBetweenBuildSteps = (): Promise<void> => new Promise((done) => setImmediate(done));
/** The folder skills of a scan, validated once per scan (the children of one batch share the scan) and the system info read once per TTL. */
const folderSkillsOfScan = memoByScan((scan) => scan.skills.map((item) => AiSkillSchema.parse({ ...item.skill, loading: "on_demand" })));
const systemInfoCached = createTtlValue(readSystemInfo);

function sameHarness(a: string, b: string): boolean {
  return a.replaceAll("-", "_") === b.replaceAll("-", "_");
}


export function registryAgentSource(
  root: IKernel["root"],
  agent: HostAgent,
  systemPrompt?: SystemPromptSource,
  overlay?: AgentOverlayFor,
  offerCatalog = false,
  bindings?: ProjectBindings,
  onNoteSkipped?: (name: string, error: unknown) => void,
  meterOf?: (session: Session) => () => Promise<MeterReading | null>,
  pluginTools?: (session: Session, turnId: string | undefined, reserved: ReadonlySet<string>, toolsEnabled: readonly string[] | null) => Promise<PluggedTools>,
  onToolOwners?: (session: Session, owners: ReadonlyMap<string, string>) => void,
  assignmentOptions?: (scope: { readonly sessionId: string; readonly projectId: string | null; readonly leadId: string | null }, agentIds: readonly string[]) => Promise<(agentId: string) => IAssignmentOptions>,
  assignmentToolPerAgent = false,
  delegateModels: DelegateModels = async () => undefined,
  secrets: HostSecrets = hostSecrets,
  providers: HostProviders = hostProviders,
  agentRuntime: HostAgentRuntime = hostAgentRuntime,
  skills: HostSkills = hostSkills,
): IAgentSource {
  const git = createGitReader();
  return {
    agentFor: async (session, config, options) => {
      const reading = (options.commit as Partial<ReadingSink>).reading;
      const project = bindings === undefined ? null : reading === undefined
        ? await bindings.refresh(session)
        : await reading(async (uow) => await loadBinding(uow, session)) as Awaited<ReturnType<typeof loadBinding>>;
      bindings?.set(session.id, project);
      bindings?.setReferences(session.id, referencePathsOf(config));
      if (bindings !== undefined) {
        if (project !== null) {
          bindings.chats.drop(session.id);
        } else if (reading === undefined) {
          await bindings.chats.refresh(session);
        } else {
          await reading(async (uow) => await bindings.chats.refresh(session, uow));
        }
      }
      const bound = overlay === undefined ? null : await overlay(session, options);
      const kind = options.runtime === null ? null : graphKind(options.runtime.graph);
      const harness = config.harness ?? options.runtime?.harness ?? agent.harness;
      const runsOwnGraph = harness === undefined || root.harnessRouter.route(harness).capabilities.graph;
      const graph = runsOwnGraph && agent.graph === undefined && kind !== null ? kind.graphFor?.(config) ?? null : null;
      const extraTools = bound?.extraTools ?? [];
      const effectiveConfig =
        extraTools.length > 0 && Array.isArray((config.agent as { readonly tools?: { readonly enabled?: readonly string[] | null } } | undefined)?.tools?.enabled)
          ? {
              ...config,
              agent: {
                ...config.agent,
                tools: {
                  ...(config.agent as { readonly tools?: Record<string, unknown> }).tools,
                  enabled: [...new Set([...((config.agent as { readonly tools: { readonly enabled: readonly string[] } }).tools.enabled), ...extraTools])],
                },
              },
            }
          : config;
      const enabled = (effectiveConfig.agent as { readonly tools?: { readonly enabled?: readonly string[] | null } } | undefined)?.tools?.enabled;
      const folder = sessionWorkspace(root, session.id, agent.tools, enabled);
      const shell = folder === null ? null : sessionShell(root, agent.tools, enabled);
      const redact = (text: string): string => secrets.scrub(secrets.redactor(root)?.scrub(text) ?? text).text;
      const chatFolders = folder === null ? null : bindings?.chats.get(session.id) ?? [];
      const scannedContext = selectProjectContext(scanProjectContextCached({
        roots: scanRootsForSession({ project, folders: chatFolders, workspace: folder }),
        redact,
      }, skills), session.labels);
      await yieldBetweenBuildSteps();
      const prompt = readSystemPrompt(systemPrompt);
      const sessionText = bound === null ? null : config.instructions?.text;
      const projectContextText = renderProjectContextInstructions(scannedContext.contextFiles);
      const instructions = [prompt, agent.instructions, bound?.instructions, sessionText, projectContextText]
        .filter((part): part is string => part !== null && part !== undefined && part !== "")
        .join("\n\n");
      const tools = bound === null ? agent.tools : toolsOfOverlay(root, bound, agent.tools);
      let assignments = agent.assignments ?? agent.delegates;
      if ((offerCatalog || project !== null || bound !== null) && session.parentSessionId === null && root.agents.list().length > 0) {
        const placeholder = await registryAgent(root, { ...agent, name: "agent", tools: [], assignments: [], delegates: [], commit: options.commit, provenance: false });
        const lead = catalogLeadOf(bound);
        const limits: { readonly maxRunningSubagents?: number; readonly maxRunningDelegates?: number } | undefined = config.limits;
        const assignmentScope = { sessionId: session.id, projectId: project === null ? null : project.projectId, leadId: lead.id };
        const optionsOf = assignmentOptions === undefined ? (): IAssignmentOptions => ({}) : await assignmentOptions(assignmentScope, leadAssignableAgentIds(root, lead));
        assignments = [...(agent.assignments ?? agent.delegates ?? []), ...catalogAssignments(root, placeholder, new Set((agent.assignments ?? agent.delegates ?? []).map((assignment) => assignment.name)), lead, limits?.maxRunningSubagents ?? limits?.maxRunningDelegates ?? defaultRunningSubagents(), optionsOf, !assignmentToolPerAgent, delegateSelection(harness ?? HARNESS_NAME, delegateModels), providers)];
      }
      const readChildren = reading !== undefined && (options.binding?.agentId === DEFAULT_PROJECT_AGENT || canonicalAgentId(session.agentRef) === DEFAULT_PROJECT_AGENT || (assignments?.length ?? 0) > 0)
        ? async () => await reading((uow) => runningChildren(uow, session.id)) as Awaited<ReturnType<typeof runningChildren>>
        : undefined;
      const notes = await composeNotes(
        NOTE_SOURCES,
        { session, settings: config, folders: chatFolders, project, shell, now: () => new Date(), git, workspace: folder, redact, system: systemInfoCached(), ...(meterOf === undefined ? {} : { meter: meterOf(session) }), ...(readChildren === undefined ? {} : { runningChildren: readChildren }) },
        { onSkip: onNoteSkipped },
      );
      await yieldBetweenBuildSteps();
      if (options.services !== undefined) { noteBrowserTurn(session, options.services); noteComputerTurn(session, options.services); }
      const catalogue = options.services === undefined ? undefined : await automationCatalogueTools(session, options.services, tools, agentRuntime);
      const reserved = new Set<string>();
      if (pluginTools !== undefined) {
        for (const runtime of [agent.turnTools, catalogue]) {
          for (const spec of runtime === undefined ? [] : await runtime.tools(aiToolListEverything()).catch(() => [])) {
            reserved.add(spec.tool.name);
          }
        }
      }
      const pluggedTools = pluginTools === undefined ? undefined : await pluginTools(session, options.services?.turnId, reserved, enabled ?? null);
      const plugged = pluggedTools?.runtime;
      if (pluggedTools !== undefined) {
        onToolOwners?.(session, pluggedTools.owners);
      }
      const sources = [agent.turnTools, catalogue, plugged].filter((runtime): runtime is NonNullable<typeof runtime> => runtime !== undefined);
      const turnTools = sources.length === 0 ? undefined : sources.length === 1 ? sources[0] : new AiToolUnion(sources);
      const harnessCwd = project !== null ? projectHarnessCwd(project) : folder;
      const effectiveHarness = harness ?? HARNESS_NAME;
      const routedHarness = root.harnessRouter.route(effectiveHarness);
      const harnessId = routedHarness.id;
      const effectiveHarnessCwd = resolve(harnessCwd ?? folder ?? process.cwd());
      const externalHarness = routedHarness.capabilities?.graph === false;
      const timelineId = options.timelineId ?? session.activeTimelineId ?? "";
      const harnessSessionKey = { tenant: session.tenant, sessionId: session.id, timelineId, harnessId };
      const associatedHarnessSession = externalHarness && reading !== undefined && timelineId !== ""
        ? await reading(async (uow) => await uow.harnessSessions.find(harnessSessionKey)) as HarnessSession | null
        : null;
      const associationMatchesCwd = associatedHarnessSession !== null && resolve(associatedHarnessSession.cwd) === effectiveHarnessCwd;
      const previousCwdMatches = options.previousHarnessCwd == null || resolve(options.previousHarnessCwd) === effectiveHarnessCwd;
      const restartResume = options.resume !== undefined && sameHarness(harnessId, options.resume.harness) && previousCwdMatches ? options.resume.sessionId : null;
      const legacyResume = associatedHarnessSession === null && options.previousNativeSessionId !== null && options.previousNativeSessionId !== undefined
        && options.previousHarness !== null && options.previousHarness !== undefined && options.previousHarnessCwd !== null && options.previousHarnessCwd !== undefined
        && sameHarness(harnessId, options.previousHarness) && previousCwdMatches
        ? options.previousNativeSessionId
        : null;
      const associatedResume = associationMatchesCwd ? associatedHarnessSession.nativeSessionId : null;
      const nativeResume = associationMatchesCwd ? (restartResume ?? associatedResume) : (associatedHarnessSession === null ? restartResume ?? legacyResume : null);
      const harnessChanged = options.hasPreviousTurn === true && (options.previousHarness == null || !sameHarness(harnessId, options.previousHarness));
      const cwdChanged = (associatedHarnessSession !== null && !associationMatchesCwd) || (options.resume !== undefined && !previousCwdMatches);
      const replayEnabled = operationSettings(config.operations, OPERATIONS["compaction.context"].id).options.replay_history === true;
      const replayHistory = externalHarness && (harnessChanged || cwdChanged || (options.hasPreviousTurn === true && associatedHarnessSession === null && nativeResume === null) || (replayEnabled && nativeResume === null));
      const replayFromMessageId = replayHistory && nativeResume !== null && associationMatchesCwd
        ? associatedHarnessSession.coveredThroughMessageId
        : null;
      if (!runsOwnGraph && project === null && harnessCwd !== null && !existsSync(harnessCwd)) {
        mkdirSync(harnessCwd, { recursive: true });
      }
      const allowScannedSkills = bound === null || bound.bootstrapSkill !== undefined || bound.skillNames === null;
      const folderSkills = allowScannedSkills
        ? folderSkillsOfScan(scannedContext)
        : [];
      await yieldBetweenBuildSteps();
      const baseSkills = [...(agent.skills ?? []), ...(bound?.inlineSkills ?? []), ...folderSkills];
      const made = await Promise.resolve().then(() => registryAgent(root, {
        name: "agent",
        redactToolResults: secretsToolRedactor(root, secrets),
        ...agent,
        ...(harness === undefined ? {} : { harness }),
        ...(assignments === undefined ? {} : { assignments }),
        ...(instructions === "" ? {} : { instructions }),
        ...(tools === undefined ? {} : { tools }),
        ...(turnTools === undefined ? {} : { turnTools }),
        ...(bound === null ? {} : {
          skillNames: bound.skillNames,
          ...(bound.bootstrapSkill === undefined ? {} : { bootstrapSkill: bound.bootstrapSkill }),
        }),
        ...(baseSkills.length > 0 && folder === null ? { skills: baseSkills } : {}),
        ...(folder === null ? {} : { skills: [...baseSkills, workspaceSkill(folder, project !== null, shell)], workspace: folder }),
        ...(harnessCwd === null ? {} : { harnessCwd }),
        ...(externalHarness ? {
          harnessSessionId: session.id,
          harnessTimelineId: timelineId,
          harnessResume: nativeResume,
          harnessResumeCwd: associationMatchesCwd ? associatedHarnessSession.cwd : nativeResume !== null && options.previousHarnessCwd ? options.previousHarnessCwd : effectiveHarnessCwd,
          harnessReplayHistory: replayHistory,
          ...(replayHistory ? { harnessReplayFromMessageId: replayFromMessageId } : {}),
        } : {}),
        ...(notes.length === 0 ? {} : { note: notes }),
        settings: withLayerPermissions(withTypeLimits(options.wake === undefined ? agent.settings : aiAgentConfigOverriddenBy(AiAgentConfigSchema.parse(agent.settings ?? {}), AiAgentConfigSchema.parse({ approvals: { autoApprove: options.wake.access } })), effectiveConfig), effectiveConfig),
        ...(graph === null ? {} : { graph }),
        commit: options.commit,
      })).catch(async error => { await catalogue?.aclose(); await plugged?.aclose?.(); throw error; });
      return builtAgent(made, {
        workspaceCwd: harnessCwd,
        harnessCwd: effectiveHarnessCwd,
        ...(bound === null ? {} : { revision: bound.revision, definition: bound.definition, extraTools: bound.extraTools }),
      });
    },
  };
}

function withOperationModels(agent: HostAgent, models: HostOptions["operationModels"]): HostAgent {
  if (models === undefined || Object.keys(models).length === 0) return agent;
  const operations = operationsWithModelDefaults((agent.settings as { readonly operations?: OperationsSettings } | undefined)?.operations, models);
  return { ...agent, settings: { ...agent.settings, operations } as AiAgentConfigInput };
}

export function boundAgentSource(root: IKernel["root"], agent: HostAgent, systemPrompt?: SystemPromptSource, offerCatalog = false, bindings?: ProjectBindings, onNoteSkipped?: (name: string, error: unknown) => void, meterOf?: (session: Session) => () => Promise<MeterReading | null>, pluginTools?: Parameters<typeof registryAgentSource>[8], onToolOwners?: Parameters<typeof registryAgentSource>[9], assignmentOptions?: Parameters<typeof registryAgentSource>[10], assignmentToolPerAgent = false, delegateModels?: DelegateModels, council: HostCouncil = hostCouncil, secrets: HostSecrets = hostSecrets, providers: HostProviders = hostProviders, agentRuntime: HostAgentRuntime = hostAgentRuntime, skills: HostSkills = hostSkills): IAgentSource {
  return registryAgentSource(root, agent, systemPrompt, boundAgentOverlay(root, council), offerCatalog, bindings, onNoteSkipped, meterOf, pluginTools, onToolOwners, assignmentOptions, assignmentToolPerAgent, delegateModels, secrets, providers, agentRuntime, skills);
}

function dispatcherOf(hooks: HostOptions["hooks"], hostHooks: readonly HookInput[] = []): HookDispatcher {
  const dispatcher = hooks instanceof HookDispatcher ? hooks : new HookDispatcher();
  for (const hook of [...BUILTIN_HOOKS, ...hostHooks]) {
    if (!dispatcher.hooks().some((one) => one.id === hook.id)) {
      dispatcher.register(hook);
    }
  }
  if (hooks !== undefined && !(hooks instanceof HookDispatcher)) {
    for (const hook of hooks) {
      dispatcher.register(hook);
    }
  }
  return dispatcher;
}

function filesRow(files: HostOptions["files"]): Record<string, unknown> {
  if (files === undefined) {
    return {};
  }
  return "put" in files && typeof files.put === "function" ? { source: () => files } : (files as Record<string, unknown>);
}

function authRow(auth: HostOptions["auth"]): Record<string, unknown> {
  if (auth === undefined) {
    return {};
  }
  return "authenticate" in auth && typeof auth.authenticate === "function" ? { source: () => auth } : (auth as Record<string, unknown>);
}

export type HostExtractorsRow = { readonly defaults?: boolean; readonly workerUrl?: string; readonly limits?: Readonly<Record<string, number>> };

function extractorsRow(extractors: HostOptions["extractors"]): Record<string, unknown> {
  if (extractors === undefined) {
    return {};
  }
  if (extractors === true) {
    return { defaults: true };
  }
  return "register" in extractors ? { source: () => extractors } : { ...extractors };
}

function secretsRow(secrets: HostOptions["secrets"], allowPlaintext: boolean): Record<string, unknown> {
  const given = secrets as Partial<ISecretStore> | undefined;
  const isStore = given !== undefined && typeof given.resolve === "function" && typeof given.schemes === "function";
  if (isStore) {
    return { source: () => secrets, ...(allowPlaintext ? { allowPlaintext } : {}) };
  }
  return { ...(secrets as Record<string, unknown> | undefined), ...(allowPlaintext ? { allowPlaintext } : {}) };
}

async function rowsOf(plugins: HostOptions["plugins"]): Promise<readonly IPluginRowInput[]> {
  return typeof plugins === "string" ? loadPluginsConfig(plugins).plugins : (plugins ?? []);
}

function rowsOfOptions(rows: readonly IPluginRowInput[], options: HostOptions, bindings: ProjectBindings, processes: RunningProcesses): readonly IPluginRowInput[] {
  const withHooks = rowsWithProcessListener(rowsWithSessionHooks(rows, bindings), processes.listener);
  const withWorkspaces = options.workspaces === undefined ? withHooks : rowsWithWorkspaces(withHooks, options.workspaces);
  const withFolders = options.workspaceFolders === undefined ? withWorkspaces : rowsWithFolders(withWorkspaces, options.workspaceFolders);
  const withOutput = options.toolOutputDir === undefined ? withFolders : rowsWithToolOutput(withFolders, options.toolOutputDir);
  const userPromptsFolder = options.userPromptsDir ?? options.commands;
  const withUserPrompts = userPromptsFolder === undefined ? withOutput : rowsWithUserPrompts(withOutput, userPromptsFolder, options.commands);
  return options.promptsDir === undefined ? withUserPrompts : rowsWithPrompts(withUserPrompts, options.promptsDir);
}

export async function createHost(options: HostOptions = {}): Promise<IHost> {
  if (options.kernel !== undefined && options.plugins !== undefined) {
    throw new Error("createHost takes a kernel or the plugins to boot one, not both");
  }
  const owned = options.kernel === undefined;
  const bindings = new ProjectBindings();
  const processes = new RunningProcesses();
  if (options.promptsDir !== undefined) {
    mkdirSync(options.promptsDir, { recursive: true });
  }
  const overridesPath = options.pluginOverrides ?? process.env[PLUGIN_OVERRIDES_ENV];
  const shippedRows = options.kernel === undefined ? rowsOfOptions(await rowsOf(options.plugins), options, bindings, processes) : [];
  const pluginOverrides = new PluginOverrides(overridesPath, shippedRows);
  const allow = typeof options.plugins === "string" ? loadPluginsConfig(options.plugins).allow : {};
  let kernelRef: IKernel | undefined;
  let hostRef: Host | undefined;
  const now = (): number => (kernelRef === undefined ? new Date() : liveClock(kernelRef.root).now()).getTime();
  const pluginAudit = new PluginAudit({
    publish: async (data) => {
      if (hostRef !== undefined) {
        await publishHostEvent(hostRef, EventType.PluginAudit, data.plugin === "" ? null : data.plugin, { ...data });
      }
    },
    now,
    plugins: () => kernelRef?.snapshot().plugins ?? [],
  });
  const pluginGrants = new PluginGrants({
    withStore: async (work) => await hostRef?.withGrantStore(work),
    plugins: () => kernelRef?.snapshot().plugins ?? [],
    now,
    allow,
    audit: pluginAudit,
  });
  const safeMode = options.safeMode ?? (process.env[SAFE_MODE_ENV] === "1" || readSafeModeFlag(overridesPath));
  const community = new CommunityRuntime(overridesPath, options.communityCatalogue);
  const communityRows = marketplaceRows(shippedRows, community.gate, safeMode, hostMarketplace);
  const kernel =
    options.kernel ??
    (await bootHarness({ grants: pluginGrants, onCapabilityDenied: pluginAudit.denied, allow, safeMode, plugins: [...rowsWithEmbeddingChoice(rowsWithPluginOverrides(shippedRows, readPluginOverrides(overridesPath)), readEmbeddingChoice(embeddingChoicePath(overridesPath))), ...communityRows], ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }), ...(options.modules === undefined ? {} : { modules: options.modules }) }));
  kernelRef = kernel;
  const host = new Host(kernel, owned, options, bindings, pluginOverrides, pluginGrants, pluginAudit, community, processes);
  hostRef = host;
  try {
    await host.open();
    await initializePersonalities(kernel.root, host.council);
    for (const id of await pluginGrants.hydrate()) {
      await kernel.replace(id).catch(() => undefined);
    }
  } catch (error) {
    await host.dispose();
    throw error;
  }
  host.announce("created");
  return host;
}

/** The two process limits are set only for the values given; a number that is not a positive integer is refused. */
function applyLaunchLimits(limits: HostLaunchLimits): void {
  for (const [name, value] of Object.entries(limits)) {
    if (value !== undefined && !(Number.isInteger(value) && value >= 1)) {
      throw new TypeError(`limits.${name} must be a positive whole number`);
    }
  }
  setMaxLiveSubagentsPerTree(limits.maxLiveSubagentsPerTree ?? maxLiveSubagentsPerTree());
  setMaxConcurrentStarts(limits.maxConcurrentStarts ?? maxConcurrentStarts());
}

class Host implements IHost {
  readonly seams: HostSeams = hostSeams;
  readonly council: HostCouncil = hostCouncil;
  readonly secrets: HostSecrets = hostSecrets;
  readonly prompts: HostPrompts = hostPrompts;
  readonly modelCatalogue: HostModelCatalogue = hostModelCatalogue;
  readonly uiPlugins: HostUiPlugins = hostUiPlugins;
  readonly providers: HostProviders = hostProviders;
  readonly trace: HostTrace = hostTrace;
  readonly pluginData: HostPluginData = hostPluginData;
  readonly agentRuntime: HostAgentRuntime = hostAgentRuntime;
  readonly agents: HostAgents = hostAgents;
  readonly mcp: HostMcp = hostMcp;
  readonly skills: HostSkills = hostSkills;
  readonly commands: HostCommands = hostCommands;
  readonly marketplace: HostMarketplace = hostMarketplace;
  get councilPort(): CouncilPort {
    return councilPort(this, this.options.agent?.model);
  }
  readonly browserAutomationRelay = new HostBrowserAutomationRelay(work => this.withEnv(work), () => this.tenant);
  readonly computerAutomationRelay = new HostComputerAutomationRelay(work => this.withEnv(work), () => this.tenant);
  async pendingBrowserActions(input: { caller: AiCaller; sessionId: string; limit?: number }) { return this.withEnv(env => automationCatalogue.pendingBrowserActions(env, input, this.browserAutomationRelay.authority())); }
  private computerOperation(reference: { controllerInstanceId: string; controllerEpoch: number }) {
    const controller = new AbortController();
    const current = () => { const bound = this.computerAutomationRelay.authority().controller; return bound?.controllerInstanceId === reference.controllerInstanceId && bound.controllerEpoch === reference.controllerEpoch; };
    return { signal: controller.signal, assertCurrent: async () => { if (!current()) { controller.abort(); throw new automationCatalogue.SessionConflict(AiErrorCode.VersionConflict, "native computer controller changed"); } } };
  }
  private async computerRelay<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); }
    catch (error) {
      if (error instanceof Error && error.constructor === Error) throw new SessionRefused(AiErrorCode.InvalidInput, error.message);
      throw error;
    }
  }
  async bindComputerController(input: { caller: AiCaller; controllerInstanceId: string; controllerEpoch: number }) {
    try { this.computerAutomationRelay.bindController({ controllerInstanceId: input.controllerInstanceId, controllerEpoch: input.controllerEpoch }); }
    catch (error) { console.warn(`computer controller bind refused: instance=${input.controllerInstanceId} epoch=${input.controllerEpoch}: ${error instanceof Error ? error.message : "controller replacement refused"}`); throw new automationCatalogue.SessionConflict(AiErrorCode.VersionConflict, error instanceof Error ? error.message : "controller replacement refused"); }
    console.warn(`computer controller bound: instance=${input.controllerInstanceId} epoch=${input.controllerEpoch}`);
    return {};
  }
  async unbindComputerController(input: { caller: AiCaller; controllerInstanceId: string }) {
    const cleared = this.computerAutomationRelay.unbindController(input.controllerInstanceId);
    console.warn(`computer controller unbind: instance=${input.controllerInstanceId} ${cleared ? "cleared" : "ignored (not the bound instance)"}`);
    return {};
  }
  async pendingComputerActions(input: { caller: AiCaller; sessionId: string; limit?: number }) { return this.withEnv(env => automationCatalogue.pendingComputerActions(env, input, this.computerAutomationRelay.authority())); }
  async claimComputerAction(input: { caller: AiCaller; actionId: string; controllerInstanceId: string; controllerEpoch: number }) {
    const reference = { controllerInstanceId: input.controllerInstanceId, controllerEpoch: input.controllerEpoch };
    const operation = this.computerOperation(reference);
    return this.computerRelay(async () => { await operation.assertCurrent(); return this.computerAutomationRelay.claim(reference, input.actionId, operation); });
  }
  async uploadComputerCapture(input: { caller: AiCaller; actionId: string; controllerInstanceId: string; controllerEpoch: number; artifactId: string; dataBase64: string }) {
    const reference = { controllerInstanceId: input.controllerInstanceId, controllerEpoch: input.controllerEpoch };
    const operation = this.computerOperation(reference);
    const data = new Uint8Array(Buffer.from(input.dataBase64, "base64"));
    await this.computerRelay(async () => {
      await operation.assertCurrent();
      await this.computerAutomationRelay.capture({ ...reference, actionId: input.actionId, artifactId: input.artifactId }, data, operation);
      await this.computerAutomationRelay.release({ ...reference, actionId: input.actionId, kind: "released" }, operation);
    });
    return {};
  }
  async setComputerScreenshotConsent(input: { caller: AiCaller; enabled: boolean }) { this.computerAutomationRelay.setScreenshotsToModel(input.enabled); return {}; }
  async submitComputerReceipt(input: { caller: AiCaller; actionId: string; receipt: ComputerActionReceipt }) {
    if (input.receipt.actionId !== input.actionId) throw new SessionRefused(AiErrorCode.InvalidInput, "the receipt names another action");
    const operation = this.computerOperation(input.receipt.identity);
    await this.computerRelay(async () => { await operation.assertCurrent(); await this.computerAutomationRelay.receipt(input.receipt, operation); });
    return {};
  }
  async revokeComputerGrant(input: { caller: AiCaller; grantId: string; expectedRevision: number }) {
    const scope = this.computerAutomationRelay.authority();
    const grant = await this.withEnv(env => automationCatalogue.revokeComputerGrant(env, input, scope));
    await this.computerAutomationRelay.reconcile();
    return automationCatalogue.computerGrantView(grant, scope, Date.now());
  }
  async resumeComputerTarget(input: { caller: AiCaller; targetId: string }) { return automationCatalogue.computerTargetView(await this.withEnv(env => automationCatalogue.resumeComputerTarget(env, input, this.computerAutomationRelay.authority()))); }
  async reportComputerTakeover(input: { caller: AiCaller; targetId: string; reason: typeof ComputerTargetReason.UserTakeover | typeof ComputerTargetReason.ElevatedWindow; targetEpoch?: number }) { return automationCatalogue.computerTargetView(await this.withEnv(env => automationCatalogue.reportComputerTakeover(env, input, this.computerAutomationRelay.authority()))); }
  async computerStatus(input: { caller: AiCaller; sessionId?: string }) {
    const scope = this.computerAutomationRelay.authority();
    const unavailable = computerStatusReason({ os: process.platform === "win32", elevated: this.options.computerWindows?.elevated?.() === true, controller: scope.controller !== null });
    return this.withReadEnv(env => automationCatalogue.computerStatus(env, { ...input, ...(unavailable === undefined ? {} : { unavailable }) }, scope), "computer.status");
  }
  async listBrowserGrants(input: { caller: AiCaller; sessionId: string }) { return this.withReadEnv(env => automationCatalogue.listBrowserGrants(env, input, this.browserAutomationRelay.authority()), "browser.grants.list"); }
  async createBrowserGrant(input: { caller: AiCaller; sessionId: string; requestId: string; origins: readonly string[]; screenshots?: boolean; expiresAt: number }) {
    const detached = { caller: AiCallerSchema.parse(input.caller), sessionId: input.sessionId, requestId: input.requestId, navigation: { kind: "approved_origins" as const, origins: [...input.origins] }, screenshots: input.screenshots ?? false, expiresAt: input.expiresAt };
    const scope = this.browserAutomationRelay.authority();
    return this.withEnv(async env => {
      const grant = await automationCatalogue.authorizeBrowser(env, detached, scope);
      const current = this.browserAutomationRelay.authority();
      if (current.controller === null || current.controller.controllerInstanceId !== scope.controller?.controllerInstanceId || current.controller.controllerEpoch !== scope.controller.controllerEpoch) throw new SessionRefused(AiErrorCode.InvalidInput, "native browser controller changed during consent");
      return automationCatalogue.browserConsentView(grant, current, env.clock.now().getTime());
    });
  }
  async revokeBrowserGrant(input: { caller: AiCaller; grantId: string; expectedRevision: number }) { return this.withEnv(env => automationCatalogue.revokePublicBrowserGrant(env, input, this.browserAutomationRelay.authority())); }
  async getBrowserCapture(input: { caller: AiCaller; captureId: string }) { return this.withEnv(async env => automationCatalogue.browserCaptureView(await automationCatalogue.getBrowserCapture(env, input, this.browserAutomationRelay.authority()))); }
  async listBrowserCaptures(input: { caller: AiCaller; sessionId: string }) { return this.withReadEnv(env => automationCatalogue.listBrowserCaptures(env, input, this.browserAutomationRelay.authority()), "browser.captures.list"); }
  async readBrowserCapture(input: { caller: AiCaller; captureId: string }) { return this.withEnv(env => automationCatalogue.readBrowserCapture(env, input, this.browserAutomationRelay.authority())); }
  async promoteBrowserCapture(input: { caller: AiCaller; captureId: string }) { return this.withEnv(env => automationCatalogue.promoteBrowserCapture(env, input, this.browserAutomationRelay.authority())); }
  private automationDriver: AutomationRunDriver | undefined;
  private automationConsumer: ConsumerHandle | undefined;
  private councilMemberConsumer: ConsumerHandle | undefined;
  private async openCouncilMembers(): Promise<void> {
    const bus = await this.bus() as StoredBus;
    this.councilMemberConsumer ??= await bus.consumer(`council-members-${this.worker}`, [EventType.TurnStarted, EventType.TurnEnded, EventType.TurnFailed, EventType.TurnCancelled], async event => {
      await reconcileMemberOf(this, event).catch((error: unknown) => console.warn("Council member could not be followed", error));
    });
  }
  private async openAutomation(): Promise<void> {
    this.automationDriver ??= new AutomationRunDriver({ transaction: work => this.withEnv(work), executor: createManagedExecutor(), activatedBundleSha256: null, workerId: this.worker, tenant: this.tenant, report: () => this.report({ kind: "failed", loop: HostLoop.Recovery, error: new Error("Automation effect reconciliation failed; inspect the session run status") }) });
    const driver = this.automationDriver;
    const bus = await this.bus() as StoredBus;
    this.automationConsumer ??= await bus.consumer(`automation-${this.worker}`, [EventType.AutomationRunChanged, EventType.AutomationGrantChanged, EventType.BrowserGrantChanged, EventType.SessionDeleted], async event => {
      if (event.type === EventType.BrowserGrantChanged || event.type === EventType.SessionDeleted) { await this.browserAutomationRelay.reconcileFixtures(); return; }
      const runId = event.data["run_id"];
      if (typeof runId === "string") return driver.sync(runId);
      return driver.reconcile();
    }, { startAt: "start" });
    await driver.reconcile();
  }
  readonly worker: string;

  readonly client: AiClient;
  readonly modelApi: ModelApi;

  private readonly mounted: string[] = [];

  private readonly listeners = new Set<(event: HostEvent) => void>();

  private readonly wakeups: TurnWakeups | null;
  private readonly runner = new Runner((event) => this.report(event));

  private kept: { readonly service: StorageService; readonly unit: ISessionUnitOfWork } | undefined;

  private phase: HostPhase = "created";

  private disposal: Promise<void> | null = null;

  private readonly running: HostLoop[] = [];

  private readonly drains = new Set<Promise<unknown>>();

  readonly embeddingChoice: EmbeddingChoiceRuntime;

  private readonly hooks: HookDispatcher | null;

  private readonly stopConfigHooks: () => void;
  readonly sessionHookActions: SessionHookActions;
  private readonly stopPluginHooks: () => void;
  private readonly toolOwners = new Map<string, ReadonlyMap<string, string>>();

  toolOwner(sessionId: string, name: string): string | undefined {
    return this.toolOwners.get(sessionId)?.get(name);
  }

  private readonly stopUiWatch: () => void;
  private readonly stopScriptToolsWatch: () => void;

  private readonly feed: ITurnFeed | null;

  private projectWorkspaceTail: Promise<unknown> = Promise.resolve();
  private projectWorkspaceCommand<T>(work: () => Promise<T>): Promise<T> {
    const next = this.projectWorkspaceTail.then(work, work);
    this.projectWorkspaceTail = next.catch(() => undefined);
    return next;
  }

  private readonly detached = new Set<Promise<void>>();

  private readonly closing = new AbortController();

  constructor(
    readonly kernel: IKernel,
    private readonly owned: boolean,
    private readonly options: HostOptions,
    private readonly bindings: ProjectBindings,
    readonly pluginOverrides: PluginOverrides,
    readonly pluginGrants: PluginGrants,
    readonly pluginAudit: PluginAudit,
    readonly community: CommunityRuntime = new CommunityRuntime(undefined),
    private readonly processes: RunningProcesses = new RunningProcesses(),
  ) {
    processes.attach((type, sessionId, processId) => void publishHostEvent(this, type, sessionId, { session_id: sessionId, process_id: processId }));
    if (options.limits !== undefined) {
      applyLaunchLimits(options.limits);
    }
    this.wakeups = options.wakeups === undefined ? new TurnWakeups() : options.wakeups;
    this.snapshots = options.snapshotsDir === undefined ? null : createTurnSnapshots({ snapshotsDir: options.snapshotsDir });
    this.bindings.attachTerminals((who) => (this.terminalsEnabled ? this.agentTerminals(who) : null));
    this.bindings.attach(async (session) => await this.withEnv(async (env) => await loadBinding(env.uow, session)));
    this.bindings.chats.attach(
      () => (this.workspaceFoldersFile === null ? [] : workspaceFolderStore(this.workspaceFoldersFile).list()),
      async (work) => await this.withEnv(async (env) => await work(env.uow)),
    );
    this.embeddingChoice = new EmbeddingChoiceRuntime(embeddingChoicePath(pluginOverrides.path));
    this.worker = options.worker ?? `${hostname()}-${process.pid}`;
    this.preferences = filePreferences(options.notificationPreferences ?? process.env[NOTIFICATION_PREFERENCES_ENV]);
    setHostEnv((uow) => liveSessionEnv(this.kernel.root, uow, this.fixed()));
    this.client = registryClient(kernel.root);
    this.modelApi = new ModelApi({ client: this.client, offerings: async () => await listModels(this) });
    this.hooks = dispatcherOf(options.hooks);
    this.sessionHookActions = new SessionHookActions(options.sessionHookScripts, this.hooks, () => this.bus(), () => this.tenant);
    const following = options.following === undefined || options.following === true ? {} : options.following;
    this.feed = options.feed ?? (options.following === undefined ? null : new MemoryTurnFeed(following.feed));
    this.stopConfigHooks = forwardRegistryChanges(kernel, this.hooks, { clock: liveClock(kernel.root), tenant: () => this.tenant });
    this.stopPluginHooks = this.hooks === null ? () => undefined : mountPluginHooks(kernel, this.hooks, () => options.pluginHooks !== false, hostLookupSource((work) => this.withCurrentEnv(work, "host.hook_lookup"), () => this.tenant));
    this.stopUiWatch = this.forwardUiChanges();
    this.stopScriptToolsWatch = this.forwardScriptToolChanges();
    if (options.onEvent !== undefined) {
      this.listeners.add(options.onEvent);
    }
  }

  get tenant(): string {
    return liveTenant(this.kernel.root)();
  }

  private roleIndex: ProjectRoleIndex | null = null;

  private projectTeam(): ProjectTeam {
    const index = (this.roleIndex ??= new ProjectRoleIndex());
    return new ProjectTeam(() => this.tenant, (caller) => index.of(caller));
  }

  private get storage(): StorageService {
    if (this.kernel.root.get("storage") === undefined) {
      throw new Error("the host reads the `storage` seam, and no storage plugin is mounted: add a `storage` row to the plugins");
    }
    return storageOf(this.kernel.root);
  }

  async open(): Promise<void> {
    const given = this.options;
    const embedding = embeddingOptionsWith(given.embedding === undefined ? {} : given.embedding === "none" ? { model: "none" } : given.embedding, this.embeddingChoice.current());
    await this.seam("embedding", "Embedding", embedding, given.embedding !== undefined, true);
    await this.seam("tenant", "Tenant", { tenant: given.tenant ?? "default" }, given.tenant !== undefined, true);
    await this.seam("files", "Files", filesRow(given.files), given.files !== undefined, given.files !== undefined);
    await this.seam("auth", "Auth", authRow(given.auth), given.auth !== undefined, given.auth !== undefined, AUTH_PLUGINS);
    await this.seam("extractors", "Extractors", extractorsRow(given.extractors), given.extractors !== undefined, given.extractors !== undefined);
    const plaintext = given.allowPlaintextSecrets === true;
    await this.seam("secrets", "@agent-harness/plugin-secrets", secretsRow(given.secrets, plaintext), given.secrets !== undefined || plaintext, given.secrets !== undefined || plaintext);
    const accessPolicy = given.access ?? (given.projectRoles === true ? this.projectTeam() : undefined);
    await this.seam("access", "Access", { source: () => accessPolicy }, given.access !== undefined, accessPolicy !== undefined);
    await this.seam("screen", "Screen", { text: given.screen }, given.screen !== undefined, given.screen !== undefined);
    await this.seam("localTranscriber", "LocalTranscriber", { source: () => given.localTranscriber }, given.localTranscriber !== undefined, given.localTranscriber !== undefined);
    const followingTrace = given.following === undefined || given.following === true ? undefined : given.following.trace;
    if (given.trace !== undefined && followingTrace !== undefined) {
      throw new Error("the trace store is set by the `trace` option and by `following.trace`: set it in one place");
    }
    const traceOptions = given.trace ?? followingTrace;
    await this.seam("traceStore", "TraceStore", { ...traceOptions }, traceOptions !== undefined, traceOptions !== undefined);
    if (this.kernel.root.get("pluginEvents") === undefined) {
      new PluginEventsService(this.kernel.root, {
        bus: async () => await this.bus(),
        tenant: () => this.tenant,
        grantedTopics: (plugin) => this.pluginGrants.grantedTopics(plugin),
        isMounted: (plugin) => this.kernel.snapshot().plugins.some((row) => row.id === plugin),
      });
    }
    if (this.kernel.root.get("browserAutomation") === undefined) {
      new BrowserAutomationService(this.kernel.root, {
        relay: { authority: () => this.browserAutomationRelay.authority() },
        bus: async () => await this.bus(),
        restriction: (turn, signal) => turn.services.run(
          { sessionId: turn.session.id, turnId: turn.services.turnId, signal },
          (env) => sessionBrowserRestriction(env, turn.session, (name, error) => this.report({ kind: "note_skipped", name: `browser_profile:${name}`, error })),
        ).then((resolved) => resolved.restriction, (error: unknown) => { this.report({ kind: "note_skipped", name: "browser_profile", error }); return undefined; }),
      });
    }
    if (this.kernel.root.get("computerAutomation") === undefined) {
      new ComputerAutomationService(this.kernel.root, {
        relay: { authority: () => this.computerAutomationRelay.authority(), waitForController: (timeoutMs, signal) => this.computerAutomationRelay.waitForController(timeoutMs, signal) },
        bus: async () => await this.bus(),
        ...(this.options.computerBindWaitMs === undefined ? {} : { bindWaitMs: this.options.computerBindWaitMs }),
        log: (line) => console.warn(line),
        ...(this.options.computerWindows?.elevated === undefined ? {} : { elevated: this.options.computerWindows.elevated }),
        describeWindow: this.options.computerWindows?.describeWindow ?? ((windowId) => this.computerAutomationRelay.describeWindow(windowId)),
        resolveWindow: this.options.computerWindows?.resolveWindow ?? ((windowId) => this.computerAutomationRelay.resolveWindow(windowId)),
        restriction: (turn, signal) => turn.services.run(
          { sessionId: turn.session.id, turnId: turn.services.turnId, signal },
          (env) => sessionComputerRestriction(env, turn.session, (name, error) => this.report({ kind: "note_skipped", name: `computer_profile:${name}`, error })),
        ).then((resolved) => resolved.restriction, (error: unknown) => { this.report({ kind: "note_skipped", name: "computer_profile", error }); return undefined; }),
        screenshots: () => this.computerAutomationRelay.screenshotsToModel,
        ...(this.options.computerDecider?.model === undefined ? {} : { decider: (input, signal) => decideAction(input, { client: this.client, config: this.options.computerDecider! }, signal) }),
      });
    }
    if (this.kernel.root.get("dictationPort") === undefined) {
      new HostDictationPortService(this.kernel.root, {
        subscribe: (listener) => {
          this.dictationListeners.add(listener);
          return () => { this.dictationListeners.delete(listener); };
        },
        isListening: () => this.speechState?.service.phase === "listening",
        stop: async () => { await this.speechState?.service.stopActive(); },
      });
    }
    void this.storage;
    this.addDbSecrets();
    await this.authService()?.assertReady();
    await this.openVersions();
    if (given.seedSessionTypes !== false) {
      await this.withEnv(async (env) => {
        await seedSessionTypes(env, { caller: HOST_CALLER });
        await seedSessionTypes(env, { caller: HOST_CALLER, definitions: [{
          code: this.council.sessionType, name: "Council", description: "A conversation with a roster of agents and a chair.",
          runtime: { graph: "operation", harness: null }, config: {}, supersedes: [],
        }] });
        await seedMemoryLabels(env.uow, this.tenant);
      });
    }
    await cleanWorkspaceFolderLibrary(this);
  }

  private async openVersions(): Promise<void> {
    const enabled = this.options.versions !== false;
    const found = versionsOf(this);
    const provider = found ?? new HostVersions(this.kernel.root, this, enabled);
    if (found !== null) {
      found.bind(this, enabled);
    }
    provider.register("agent", { applier: agentsApplier(this) });
    if (this.kernel.root.get("mcp") !== undefined) {
      provider.register("mcp_server", mcpVersionRegistration(this));
    }
    provider.register("prompt", { applier: promptsApplier(this) });
    if ((process.env[UI_PLUGINS_DIR_ENV] ?? "") !== "") {
      provider.register("ui_plugin", uiPluginVersionRegistration(this.uiPlugins));
    }
    provider.register("skill", { applier: skillsApplier(this), hashOf: skillHashOf });
    provider.register("browser_profile", { applier: browserProfilesApplier(this) });
    provider.register("computer_profile", { applier: computerProfilesApplier(this) });
    try {
      await provider.prime("prompt");
      await provider.prime("agent");
      await provider.prime("skill");
      await provider.prime("browser_profile");
      await provider.prime("computer_profile");
    } catch (error) {
      console.warn(`the agents' version history could not be read: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async seam(key: string, module: string, options: Record<string, unknown>, given: boolean, mount: boolean, plugins: string = SEAMS): Promise<void> {
    const provided = this.kernel.root.get(key as never) !== undefined;
    if (provided && given) {
      throw new Error(`the \`${key}\` seam is set by a plugins row and by the host options: set it in one place`);
    }
    if (provided || !mount) {
      return;
    }
    const id = `host-${key}`;
    await this.kernel.mount({ id, module: module.startsWith("@") ? module : `${plugins}/${module}`, options });
    this.mounted.push(id);
    const failed = this.kernel.snapshot().plugins.find((plugin) => plugin.id === id)?.error;
    if (failed !== undefined) {
      throw new Error(`the \`${key}\` seam did not mount: ${failed}`);
    }
  }

  private advance(event: HostPhaseEvent): void {
    this.phase = hostStep(this.phase, event);
  }

  private assertOpen(door: HostDoor): void {
    if (!hostAllows(this.phase, door)) {
      throw new HostDisposedError(door);
    }
  }

  private async unit(): Promise<ISessionUnitOfWork> {
    this.assertOpen("work");
    const service = this.storage;
    if (this.kept === undefined || this.kept.service !== service) {
      this.kept = { service, unit: await service.unitOfWork("host.kept") };
    }
    return this.kept.unit;
  }

  private fixed(): EnvFixed {
    const options = this.options;
    const storage = (): StorageService => this.storage;
    return {
      worker: this.worker,
      beginCleanupActivity: () => this.beginCleanupActivity(),
      codexQuotaObserver: this.accountUsageState.codex.observe,
      projectTitleForSession: this.council.isConversation,
      turnWorkflow: councilTurnWorkflow(this),
      agents: options.agents ?? (options.agent === undefined ? null : boundAgentSource(this.kernel.root, withOperationModels(options.agent, options.operationModels), options.systemPrompt, (options.catalogAssignments ?? options.catalogDelegates) === true, this.bindings, (name, error) => this.report({ kind: "note_skipped", name, error }), (session) => meterReaderOf({ withEnv: (work) => this.withCurrentEnv(work, "host.meter") }, session), (session, turnId, reserved, toolsEnabled) => pluginTurnTools(this.kernel, session, { ...(turnId === undefined ? {} : { turnId }), reserved, toolsEnabled, enabled: () => options.pluginHooks !== false, log: (source, reason) => this.report({ kind: "note_skipped", name: source, error: reason }) }), (session, owners) => this.toolOwners.set(session.id, owners), (scope, agentIds) => pluginAssignmentOptions(this.kernel, agentIds, scope, { enabled: () => options.pluginHooks !== false, log: (source, reason) => this.report({ kind: "note_skipped", name: source, error: reason }) }), (options.assignmentToolPerAgent ?? options.delegateToolPerAgent) === true, async (id) => {
        if (!this.kernel.root.harnessRouter.ids().some(name => name.replaceAll("-", "_") === id)) return undefined;
        return (await this.harnesses().modelLists([id], true))[0];
      }, this.council, this.secrets, this.providers, this.agentRuntime, this.skills)),
      cancelPollSeconds: options.polling?.cancelSeconds ?? 2,
      heartbeatSeconds: options.polling?.heartbeatSeconds ?? 15,
      feed: this.feed,
      wakeups: this.wakeups,
      onRequestExpired: options.onRequestExpired ?? null,
      onQueueEvent: options.onQueueEvent ?? null,
      onTurnPending: (turnId) => this.runDetached(turnId),
      startCheckpoint: (input) => this.startCheckpoint(input),
      startFacts: (input) => this.startFacts(input),
      startTitle: (input) => this.startTitle(input),
      commands: commandGate(this),
      hooks: this.hooks,
      workspaceProbe: workspaceProbe((id, uow) => this.sessionGitFolders(id, uow)),
      taskFolders: {
        create: (caller, projectId, name, parentSessionId) =>
          hostCreateProjectWorkspace(this, { caller, projectId, name, parent: { kind: LineageKind.Session, id: parentSessionId }, origin: LineageOrigin.Orchestrator }),
      },
      searchTimeoutSeconds: options.searchTimeoutSeconds ?? null,
      client: this.client,
      openAssignmentUnit: () => lazyUnit(storage().unitOfWork("host.assignment")),
      openUnitNow: () => (storage().capabilities.concurrentUnits ? () => lazyUnit(storage().unitOfWork("host.open_unit_now")) : null),
      seams: this.seams,
      secrets: this.secrets,
      agentRuntime: this.agentRuntime,
    };
  }

  private trackBackgroundJob(work: () => Promise<unknown>): void {
    // runWithoutLease: the timer inherits the caller flow lease context; this job may start while that unit is still active and legitimately waits for it to end.
    const running = this.flowUnit.exit(() =>
      runWithoutLease(
        () =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            if (!hostAllows(this.phase, "detach")) {
              resolve();
              return;
            }
            void work().then(
              () => resolve(),
              () => resolve(),
            );
          }, 0);
        }),
      ),
    );
    this.detached.add(running);
    void running.finally(() => this.detached.delete(running));
  }

  /** Starts a checkpoint job apart from the caller: later (after the unit that closed the turn has ended), with no unit held while the model runs. It never throws. */
  private startCheckpoint(input: { readonly caller: AiCaller; readonly sessionId: string }): void {
    this.trackBackgroundJob(() => runCheckpointJob((work) => this.withEnv(work, {}, "host.checkpoint"), input));
  }

  /** Starts the post-turn operations job of a saved turn apart from the caller: later, in units of its own, with no unit held while the model runs. It never throws. */
  private startFacts(input: Parameters<NonNullable<SessionEnv["startFacts"]>>[0]): void {
    this.trackBackgroundJob(() => runFactsJob((work) => this.withEnv(work, {}, "host.facts"), input, (work) => this.withReadEnv(work, "host.facts.read")));
  }

  /** Starts the automatic session title job apart from the turn, in parallel with model generation and holding no unit while the model runs. It never throws. */
  private startTitle(input: Parameters<NonNullable<SessionEnv["startTitle"]>>[0]): void {
    this.trackBackgroundJob(() => runTitleJob((work) => this.withEnv(work, {}, "host.title"), input));
  }

  async env(overrides: Partial<SessionEnv> = {}): Promise<SessionEnv> {
    return liveSessionEnv(this.kernel.root, await this.unit(), this.fixed(), overrides);
  }

  private readonly flowUnit = new AsyncLocalStorage<{ readonly unit: LeaseAware; readonly label: string; cleanupFinish?: () => void }>();

  private beginCleanupActivity(): () => void {
    const scope = this.flowUnit.getStore();
    if (scope !== undefined && scope.cleanupFinish === undefined) scope.cleanupFinish = beginSessionCleanupActivity(this);
    return beginSessionCleanupActivity(this);
  }

  async withEnv<T>(work: (env: SessionEnv) => PromiseLike<T>, overrides: Partial<SessionEnv> = {}, label: string = "host.withEnv"): Promise<T> {
    return this.runEnv(work, overrides, label, "write");
  }

  /** For a hook or a lookup that may run inside a unit: inside a flow that holds a unit, it runs on that unit and opens none; outside any unit, it opens its own. */
  async withCurrentEnv<T>(work: (env: SessionEnv) => PromiseLike<T>, label = "host.withCurrentEnv"): Promise<T> {
    const outer = this.flowUnit.getStore();
    if (outer !== undefined && outer.unit.holdsLease?.() === true) {
      this.assertOpen("work");
      return await work(liveSessionEnv(this.kernel.root, outer.unit, this.fixed(), {}));
    }
    return await this.withEnv(work, {}, label);
  }

  async withReadEnv<T>(work: (env: SessionEnv) => PromiseLike<T>, label = "host.withReadEnv"): Promise<T> {
    return this.runEnv(work, {}, label, "read");
  }

  private async runEnv<T>(
    work: (env: SessionEnv) => PromiseLike<T>, overrides: Partial<SessionEnv>, label: string, mode: "read" | "write",
  ): Promise<T> {
    this.assertOpen("work");
    const outer = this.flowUnit.getStore();
    if (outer !== undefined && outer.unit.holdsLease?.() === true) {
      throw new NestedLeaseError(outer.unit.leaseHolder?.()?.label ?? outer.label, label);
    }
    const service = this.storage;
    const readUnit = mode === "read" ? service.readOnlyUnit?.(label) : undefined;
    const unit = await (readUnit ?? service.unitOfWork(label));
    const scope: { unit: LeaseAware; label: string; cleanupFinish?: () => void } = { unit: unit as LeaseAware, label };
    let result: T;
    try {
      if (this.roleIndex !== null) {
        await this.roleIndex.refresh(unit, this.tenant);
      }
      result = await this.flowUnit.run(scope, async () => await work(liveSessionEnv(this.kernel.root, unit, this.fixed(), overrides)));
      await unit.commit();
    } catch (error) {
      await unit.rollback();
      throw error;
    } finally {
      try { await unit[Symbol.asyncDispose](); } finally { scope.cleanupFinish?.(); }
    }
    if (mode === "write") this.nudgeLoopsAfterWrite(label);
    return result;
  }

  /** A write commit may queue a turn or add embedding work. The loops own units never wake themselves or each other. */
  private nudgeLoopsAfterWrite(label: string): void {
    if (label === EMBEDDING_DRAIN_LABEL) {
      return;
    }
    if (label !== TURNS_CLAIM_LABEL) {
      this.runner.nudge(HostLoop.Turns);
    }
    this.runner.nudge(HostLoop.Embedding);
  }

  private report(event: HostEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
      }
    }
  }

  onEvent(listener: (event: HostEvent) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  agentRefFor(sessionType?: string): string {
    return agentRefFor(this.options.sessionAgents, sessionType);
  }

  async createSession(input: Omit<CreateSessionInput, "agentRef"> & { readonly agentRef?: string }): Promise<CreateSessionOutput> {
    const agentRef = input.agentRef ?? this.agentRefFor(input.sessionType);
    const generalChat = (input.sessionType ?? "chat") === "chat"
      && !this.council.isConversation({ sessionType: "chat", labels: input.labels ?? {} });
    const defaultAgent = generalChat ? [DEFAULT_PROJECT_AGENT, LEGACY_PROJECT_AGENT].find((id) => {
      const entry = this.kernel.root.agents.get(id);
      if (entry === undefined) return false;
      const missing = missingOf(this.kernel.root, entry.definition as AgentDefinition);
      return missing.skills.length + missing.mcp.length + missing.tools.length === 0;
    }) : undefined;
    const agent = input.agent ?? defaultAgent;
    const made = await this.withEnv((env) => createSession(env, { ...input, ...(agent === undefined ? {} : { agent }), agentRef, tenant: input.tenant ?? this.tenant }));
    if (input.project !== undefined) {
      await this.bindings.refresh(made.session);
    } else {
      await this.bindings.chats.refresh(made.session);
    }
    return made;
  }

  async generate(input: GenerateInput): Promise<GenerateOutput> {
    return await this.withEnv((env) => generate(env, input));
  }

  async attach(input: AttachFileInput): Promise<SessionFile> {
    return await this.withEnv((env) => attachFile(env, input));
  }

  async listFiles(input: ListSessionFilesInput): Promise<SessionFile[]> {
    return await this.withEnv((env) => listSessionFiles(env, input));
  }

  async createAutomationScript(input: automationCatalogue.CreateAutomationScriptInput): Promise<AutomationScriptDocument> { return this.withEnv((env) => automationCatalogue.createAutomationScript(env, input)); }
  async updateAutomationScript(input: automationCatalogue.UpdateAutomationScriptInput): Promise<AutomationScriptDocument> { return this.withEnv((env) => automationCatalogue.updateAutomationScript(env, input)); }
  async getAutomationScript(input: automationCatalogue.GetAutomationScriptInput): Promise<AutomationScriptDocument> { return this.withEnv((env) => automationCatalogue.getAutomationScript(env, input)); }
  async listAutomationScripts(input: automationCatalogue.ListAutomationScriptsInput): Promise<{ items: AutomationScriptSummary[]; nextCursor: string | null }> { return this.withEnv((env) => automationCatalogue.listAutomationScripts(env, input)); }
  async deleteAutomationScript(input: automationCatalogue.DeleteAutomationScriptInput): Promise<{ deleted: boolean }> { return this.withEnv((env) => automationCatalogue.deleteAutomationScript(env, input)); }
  async requestAutomationGrant(input: automationCatalogue.RequestAutomationGrantInput) { return this.withEnv(async env => automationCatalogue.automationGrantView(await automationCatalogue.requestAutomationGrant(env, input))); }
  async getAutomationGrant(input: automationCatalogue.AutomationGrantInput) { return this.withEnv(async env => automationCatalogue.automationGrantView(await automationCatalogue.getAutomationGrant(env, input))); }
  async listAutomationGrants(input: automationCatalogue.ListAutomationGrantsInput) { return this.withEnv(async env => ({ items: (await automationCatalogue.listAutomationGrants(env, input)).items.map(automationCatalogue.automationGrantView) })); }
  async decideAutomationGrant(input: automationCatalogue.DecideAutomationGrantInput) { return this.withEnv(async env => automationCatalogue.automationGrantView(await automationCatalogue.decideAutomationGrant(env, input))); }
  async revokeAutomationGrant(input: automationCatalogue.RevokeAutomationGrantInput) { return this.withEnv(async env => automationCatalogue.automationGrantView(await automationCatalogue.revokeAutomationGrant(env, input))); }
  async startAutomationRun(input: automationCatalogue.StartAutomationRunInput) { return this.withEnv(async env => automationCatalogue.automationRunView(await automationCatalogue.startAutomationRun(env, input, { runtimeBundleSha256: null }))); }
  async getAutomationRun(input: automationCatalogue.AutomationRunInput) { return this.withEnv(async env => automationCatalogue.automationRunView(await automationCatalogue.getAutomationRun(env, input))); }
  async listAutomationRuns(input: automationCatalogue.ListAutomationRunsInput) { return this.withEnv(async env => { const result = await automationCatalogue.listAutomationRuns(env, input); return { ...result, items: result.items.map(automationCatalogue.automationRunView) }; }); }
  async cancelAutomationRun(input: automationCatalogue.CancelAutomationRunInput) { return this.withEnv(async env => automationCatalogue.automationRunView(await automationCatalogue.cancelAutomationRun(env, input))); }
  async retryAutomationRun(input: automationCatalogue.RetryAutomationRunInput) { return this.withEnv(async env => automationCatalogue.automationRunView(await automationCatalogue.retryAutomationRun(env, input, { runtimeBundleSha256: null }))); }
  async listAutomationArtifacts(input: automationCatalogue.AutomationRunInput) { return this.withEnv(env => automationCatalogue.listAutomationArtifacts(env, input)); }
  async readAutomationArtifact(input: automationCatalogue.AutomationArtifactInput) { return this.withEnv(env => automationCatalogue.readAutomationArtifact(env, input)); }
  async getAutomationArtifact(input: automationCatalogue.AutomationArtifactInput) { return this.withEnv(env => automationCatalogue.getAutomationArtifact(env, input)); }
  async promoteAutomationArtifact(input: automationCatalogue.AutomationArtifactInput) { return this.withEnv(env => automationCatalogue.promoteAutomationArtifact(env, input)); }

  async setSecret(input: HostSetSecretInput): Promise<SecretListing> {
    return await this.withEnv((env) => setSecret(env, this.secretDeps(), { ...input, tenant: input.tenant ?? this.tenant }));
  }

  async deleteSecret(input: HostDeleteSecretInput): Promise<void> {
    await this.withEnv((env) => deleteSecret(env, { ...input, tenant: input.tenant ?? this.tenant }));
  }

  async listSecrets(input: HostListSecretsInput): Promise<SecretListing[]> {
    return await this.withEnv((env) => listSecrets(env, { ...input, tenant: input.tenant ?? this.tenant }));
  }

  async rotateSecretKeys(input: HostRotateSecretKeysInput): Promise<HostRotateSecretKeysOutput> {
    const tenant = input.tenant ?? this.tenant;
    return await this.withEnv(async (env) => {
      const master = input.masterKey === undefined ? undefined : await rotateMasterKey(env, this.secretDeps(), { actor: input.actor, tenant, ...input.masterKey });
      const data = input.dataKey === undefined ? undefined : await rotateDataKey(env, this.secretDeps(), { actor: input.actor, tenant });
      return { ...(master === undefined ? {} : { master }), ...(data === undefined ? {} : { data }) };
    });
  }

  private addDbSecrets(): void {
    const store = this.secrets.store(this.kernel.root);
    if (store === null || store.schemes().includes("db") || !("addProvider" in store)) {
      return;
    }
    const provider: ReturnType<typeof createDbSecretProvider> = createDbSecretProvider({
      withUnit: async (work) => await this.withEnv(async (env) => await work(env.uow)),
      masterKey: this.secretDeps().masterKey,
      clock: liveClock(this.kernel.root),
    });
    (store as unknown as { addProvider(provider: ReturnType<typeof createDbSecretProvider>): unknown }).addProvider(provider);
  }

  private secretDeps(): { readonly masterKey: MasterKeyFn } {
    return { masterKey: this.options.secretMasterKey ?? defaultMasterKey() };
  }

  async readFile(input: ReadSessionFileInput): Promise<HostReadFileOutput> {
    return await readFileRanged(this, input);
  }

  async deleteFile(input: SessionFileInput): Promise<void> {
    await this.withEnv((env) => deleteSessionFile(env, input));
  }

  async deleteSession(input: DeleteSessionInput): Promise<DeleteSessionOutput> {
    return await withSessionDeletionAdmission(this, () => this.deleteSessionAndCleanup(input));
  }

  private async deleteSessionAndCleanup(input: DeleteSessionInput): Promise<DeleteSessionOutput> {
    const output = await this.withEnv((env) => deleteSession(env, input));
    const effects: SessionDeletionEffect[] = output.deletedSessionIds.flatMap<SessionDeletionEffect>(sessionId => [
      { action: "close_agent_terminals", sessionId, priority: 0, work: () => this.closeAgentTerminals(sessionId) },
      { action: "drop_tool_owners", sessionId, priority: 2, work: () => this.toolOwners.delete(sessionId) },
      { action: "detach_session_mcp", sessionId, priority: 1, work: () => this.kernel.root.get("mcp")?.detachSession(sessionId) },
      { action: "drop_chat_binding", sessionId, priority: 2, work: () => this.bindings.chats.drop(sessionId) },
    ]);
    // Native, spill, snapshot and checkpoint-cache names do not prove exclusive
    // ownership, especially for legacy aliases. Retain their on-disk data.
    if (output.fileBlobs.length > 0 && this.seams.files(this.kernel.root) !== null) effects.push({
      action: "release_file_blobs", sessionId: input.sessionId, priority: 10,
      durable: { handoff: () => this.runner.nudge(HostLoop.Files) },
      work: async () => { await this.withEnv(env => releaseFileBlobs(env, output.fileBlobs)); },
    });
    await runPostCommitSessionCleanup(this, effects, { lifetime: this.closing.signal }).then(report => {
      if (report.stopped !== null || report.skipped > 0) hostLog(HostLogLevel.Warn, HostLogKind.Notice, { sessionId: input.sessionId, action: "session_cleanup_deferred", ...report });
    }).catch((error: unknown) => {
      hostLog(HostLogLevel.Warn, HostLogKind.Notice, { sessionId: input.sessionId, action: "session_cleanup_deferred", error: error instanceof Error ? error.message : String(error) });
    });
    return output;
  }

  async collectFiles(limit: number = DEFAULT_FILES_BATCH): Promise<FileBlobReport | null> {
    return this.seams.files(this.kernel.root) === null ? null : await withSessionDeletionAdmission(this, () => this.withEnv((env) => collectFileBlobs(env, { limit })));
  }

  private authService(): AuthService | null {
    const service = this.kernel.root.get("auth") as Partial<AuthService> | undefined;
    if (service === undefined || typeof service.connect !== "function") {
      return null;
    }
    service.connect({
      withUnit: async (work) => await this.withEnv(async (env) => await work(env.uow)),
      emit: (event) => this.report({ kind: "audit", event }),
    });
    return service as AuthService;
  }

  async authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal> {
    const auth = this.kernel.root.get("auth") as { readonly auth?: { authenticate(c: IAuthCredential): Promise<IAuthResult | IAuthRefusal> } } | undefined;
    this.authService();
    if (auth?.auth === undefined) {
      throw new AuthError(AiErrorCode.AuthNotConfigured, "the host has no `auth` seam: add an `auth` row to the plugins or the `auth` option");
    }
    return await auth.auth.authenticate(credential);
  }

  private tokenAdmin(actor: ApiTokenActor): AuthService {
    const service = this.authService();
    if (service === null || !service.hasDatabase) {
      throw new AuthError(AiErrorCode.AuthNotConfigured, "the host has no database authenticator: API tokens cannot be made");
    }
    if (!canAdminTenant(this.seams.access(this.kernel.root), actor.caller, actor.tenant)) {
      throw new AuthError(AiErrorCode.TokenAdminRequired, "only an administrator of the tenant may manage its API tokens");
    }
    return service;
  }

  async createApiToken(input: CreateApiTokenInput): Promise<CreatedApiToken> {
    const service = this.tokenAdmin(input.actor);
    const made = await this.withEnv(
      async (env) =>
        await service.issueToken(env.uow, {
          tenant: input.actor.tenant,
          callerId: input.callerId,
          ...(input.callerKind === undefined ? {} : { callerKind: input.callerKind }),
          ...(input.callerName === undefined ? {} : { callerName: input.callerName }),
          name: input.name,
          scopes: input.scopes,
          createdBy: input.actor.caller.id,
          ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
          ...(input.limits === undefined ? {} : { limits: input.limits }),
        }),
    );
    service.audit(made.event);
    return { token: made.token, record: made.record };
  }

  async listApiTokens(input: { readonly actor: ApiTokenActor }): Promise<ApiTokenInfo[]> {
    this.tokenAdmin(input.actor);
    return await this.withEnv(async (env) => await env.uow.apiTokens.list(input.actor.tenant));
  }

  async revokeApiToken(input: { readonly actor: ApiTokenActor; readonly tokenId: string }): Promise<void> {
    const service = this.tokenAdmin(input.actor);
    const event: AuthAuditEvent = await this.withEnv(
      async (env) => await service.revokeToken(env.uow, { tenant: input.actor.tenant, tokenId: input.tokenId, revokedBy: input.actor.caller.id }),
    );
    service.audit(event);
  }

  async addMemory(input: AddSessionMemoryInput): Promise<AddSessionMemoryOutput> {
    return await this.withEnv((env) => addSessionMemory(env, input));
  }

  async searchHistory(input: Omit<SearchSessionHistoryInput, "tenant" | "embedding">): Promise<SessionHistoryResult> {
    return await this.withReadEnv((env) => searchSessionHistory(env, { ...input, tenant: this.tenant, embedding: this.embedding() }));
  }

  async searchMemory(input: HostMemorySearch): Promise<MemorySearched> {
    return await searchMemory(this, input);
  }

  async readHistory(input: Omit<ReadSessionHistoryInput, "tenant">): Promise<ReadSessionHistoryResult> {
    return await this.withReadEnv((env) => readSessionHistory(env, { ...input, tenant: this.tenant }));
  }

  embedding(): MemoryEmbedding | null {
    return this.seams.embedding(this.kernel.root)();
  }

  async drain(): Promise<BackgroundDrain | null> {
    const model = this.embedding();
    if (model === null && this.seams.extractors(this.kernel.root) === null) {
      return null;
    }
    const pass = this.withEnv((env) => drainBackground(env, model), {}, EMBEDDING_DRAIN_LABEL);
    this.drains.add(pass);
    try {
      return await pass;
    } finally {
      this.drains.delete(pass);
    }
  }

  embeddingState = (): Promise<EmbeddingState> => getEmbedding(this);
  setEmbedding = (input: SetEmbeddingInput): Promise<SetEmbeddingOutput> => setEmbedding(this, input);

  async settleDrains(): Promise<void> {
    await Promise.allSettled([...this.drains]);
  }

  wakeEmbeddingLoop(): void {
    this.startEmbeddingLoop();
    this.runner.nudge(HostLoop.Embedding, true);
  }

  private startEmbeddingLoop(): void {
    const loops = this.options.loops ?? {};
    if ((this.phase !== "starting" && this.phase !== "started") || this.runner.has(HostLoop.Embedding) || loops.embedding === false || (this.embedding() === null && this.seams.extractors(this.kernel.root) === null)) {
      return;
    }
    this.runner.start({ name: HostLoop.Embedding, everySeconds: loops.embedding?.everySeconds ?? 30, minNudgeSeconds: EMBEDDING_MIN_NUDGE_SECONDS, tick: () => this.drain() });
    this.running.push(HostLoop.Embedding);
  }

  async start(): Promise<void> {
    this.assertOpen("start");
    if (this.phase !== "created") {
      return;
    }
    if (this.options.toolOutputDir !== undefined) {
      sweepToolOutput(this.options.toolOutputDir);
    }
    if (this.snapshots !== null) {
      await this.bus().catch(() => undefined);
    }
    const loops = this.options.loops ?? {};
    const heartbeat = this.options.polling?.heartbeatSeconds ?? 15;
    const idle = loops.recovery === false ? 0 : (loops.recovery?.idleSeconds ?? 300);
    if (loops.recovery !== false && (heartbeat <= 0 || heartbeat >= idle)) {
      throw new Error(
        `the recovery sweep closes turns quiet for ${idle} s, so a turn must note it is alive more often than that (heartbeat ${heartbeat} s): set polling.heartbeatSeconds below it, or loops.recovery to false`,
      );
    }
    this.advance("start");
    await this.openAutomation();
    await this.openCouncilMembers();
    this.startEmbeddingLoop();
    if (loops.files !== false && this.seams.files(this.kernel.root) !== null) {
      const batch = loops.files?.batch ?? DEFAULT_FILES_BATCH;
      this.runner.start({ name: HostLoop.Files, everySeconds: loops.files?.everySeconds ?? DEFAULT_FILES_SECONDS, tick: () => this.collectFiles(batch) });
      this.running.push(HostLoop.Files);
    }
    const previous = this.options.previousWorker;
    if (previous !== undefined) {
      await this.withEnv((env) => recoverStaleTurns(env, { idleForSeconds: 0, workerGone: (workerId) => workerId === previous, continueCutShort: true })).catch((error: unknown) =>
        console.warn("the recovery sweep for the previous worker failed", error),
      );
    }
    if (loops.recovery !== false) {
      const given = loops.recovery?.workerGone ?? null;
      const subAgentTtl = loops.recovery?.subAgentTtlSeconds ?? DEFAULT_SUBAGENT_TTL_SECONDS;
      const local = localWorkerGone(this.worker);
      const workerGone = async (workerId: string): Promise<boolean> => workerId === previous || local(workerId) || (given !== null && (await given(workerId)));
      // At start only, a turn whose own-host process is provably dead (or the previous worker) is continued; a turn closed for being quiet is not.
      await this.withEnv((env) => recoverStaleTurns(env, { idleForSeconds: idle, workerGone, continueCutShort: true, continueWorkerGone: (workerId) => workerId === previous || local(workerId) })).catch((error: unknown) =>
        console.warn("the recovery sweep at start failed", error),
      );
      this.runner.start({
        name: HostLoop.Recovery,
        everySeconds: loops.recovery?.everySeconds ?? 60,
        tick: async () => {
          const result = await this.withEnv(async (env) => {
            const recovered = await recoverStaleTurns(env, { idleForSeconds: idle, workerGone });
            await releaseExpiredLeases(env);
            if (subAgentTtl > 0) {
              await archiveExpiredSubAgents(env, { ttlSeconds: subAgentTtl });
            }
            return recovered;
          });
          await this.automationDriver?.reconcile();
          await this.browserAutomationRelay.reconcileFixtures();
          return result;
        },
      });
      this.running.push(HostLoop.Recovery);
    }
    if (loops.turns !== undefined && loops.turns !== false) {
      const perTick = loops.turns.perTick ?? 20;
      this.runner.start({
        name: HostLoop.Turns,
        everySeconds: loops.turns.everySeconds ?? 1,
        idleMaxSeconds: TURNS_IDLE_MAX_SECONDS,
        isIdle: (result) => (result as { readonly ran: number }).ran === 0,
        tick: async () => {
          if (!(await this.withReadEnv((env) => env.uow.turns.anyPending(), TURNS_PENDING_LABEL))) {
            return { ran: 0 };
          }
          return await this.withEnv(async (env) => {
            let ran = 0;
            while (ran < perTick && (await executeNextTurn(env, { worker: this.worker })) !== null) {
              ran += 1;
            }
            return { ran };
          }, {}, TURNS_CLAIM_LABEL);
        },
      });
      this.running.push(HostLoop.Turns);
    }
    if (loops.timers !== undefined && loops.timers !== false) {
      const given = loops.timers;
      const timers = { graceSeconds: given.graceSeconds ?? DEFAULT_TIMER_OPTIONS.graceSeconds, maxFailures: given.maxFailures ?? DEFAULT_TIMER_OPTIONS.maxFailures };
      this.runner.start({
        name: HostLoop.Timers,
        everySeconds: given.everySeconds ?? 15,
        tick: () =>
          fireDueTimers((work) => this.withEnv(work), {
            limit: given.perTick ?? 50,
            timers,
            wake: async ({ timer, message, idempotencyKey }) => {
              await turns.startTurnTrusted(this.turnHost, {
                caller: reactionCaller({ createdBy: timer.createdBy }),
                sessionId: timer.sessionId,
                message,
                idempotencyKey,
                metadata: wakeMetadata({ kind: PluginReactionActionKind.AgentWake, session_id: timer.sessionId, template: timer.template, tools: timer.tools, access: timer.access }),
              });
            },
          }),
      });
      this.running.push(HostLoop.Timers);
    }
    await this.webhooks().catch((error: unknown) => console.warn("webhooks did not start", error));
    await this.pluginReactions().catch((error: unknown) => console.warn("plugin reactions did not start", error));
    this.advance("started");
    this.announce("started");
  }

  announce(phase: "created" | "started"): void {
    if (this.hooks === null) {
      return;
    }
    try {
      const services = this.kernel.snapshot().services;
      const hooks = new TurnHooks({ dispatcher: this.hooks, context: { sessionId: null, tenant: this.tenant, turnId: null }, now: () => liveClock(this.kernel.root).now() });
      hooks.emit(HookEvent.Setup, {
        phase,
        storage: this.storage.kind,
        seams: SEAM_KEYS.filter((key) => services[key] !== undefined),
        embedding: this.embedding() !== null,
        loops: [...this.running],
      });
    } catch (error) {
      console.warn("hook emit of setup failed", error);
    }
  }

  describe(): IHostDescription {
    const storage = this.storage;
    const services = this.kernel.snapshot().services;
    return {
      worker: this.worker,
      storage: storage.kind,
      concurrentUnits: storage.capabilities.concurrentUnits,
      embedding: this.seams.embedding(this.kernel.root)()?.model ?? "none",
      tenant: this.tenant,
      files: this.seams.files(this.kernel.root)?.kind ?? "none",
      extractors: (this.kernel.root.get("extractors") as ExtractorsService | undefined)?.kind ?? "none",
      auth: this.authenticatorNames(),
      seams: Object.fromEntries(SEAM_KEYS.map((key) => [key, services[key] ?? "default"])),
      loops: [...this.running],
      terminals: this.terminalsEnabled,
    };
  }

  private hostFacts(): IExplainInput["host"] {
    const services = this.kernel.snapshot().services;
    const layerOf = (seam: string): { layer: SettingLayer; origin: string } => {
      const provider = services[seam];
      if (provider === undefined) {
        return { layer: "code", origin: "default in the source" };
      }
      return provider.startsWith("host-") ? { layer: "code", origin: "host option" } : { layer: "file", origin: `plugins row ${provider}` };
    };
    const storage = this.kernel.root.get("storage") === undefined ? null : this.storage;
    return {
      embedding: { value: this.seams.embedding(this.kernel.root)()?.model ?? "none", ...layerOf("embedding") },
      tenant: { value: this.tenant, ...layerOf("tenant") },
      secrets: { value: this.secrets.store(this.kernel.root)?.schemes().join(", ") ?? "none", ...layerOf("secrets") },
      storage: { value: storage?.kind ?? null, ...layerOf("storage") },
      auth: { value: this.authenticatorNames(), ...layerOf("auth") },
      worker: { value: this.worker, layer: "code", origin: this.options.worker === undefined ? "default <host name>-<pid>" : "host option" },
    };
  }

  private async typeLayers(): Promise<ReadonlyMap<string, { readonly version: number; readonly config: object }>> {
    if (this.kernel.root.get("storage") === undefined) {
      return new Map();
    }
    return await this.withEnv(async (env) => await env.uow.sessionTypes.latestSettingsOfAll());
  }

  async explain(key: string, scope: IExplainScope = {}): Promise<IExplained> {
    return (await this.explainer(scope))(key);
  }

  async explainer(scope: IExplainScope = {}): Promise<(key: string) => IExplained> {
    let code = scope.sessionType ?? "chat";
    let session: IExplainInput["session"] = null;
    let layer: { readonly version: number; readonly config: object } | undefined;
    let agent: IExplainInput["agent"] = null;
    if (scope.sessionId !== undefined) {
      if (scope.caller === undefined) {
        throw new SessionRefused("invalid_input", "a session's settings are explained for a caller: it must be one who may view the session");
      }
      const read = await this.withEnv((env) => getSessionSettings(env, { caller: scope.caller as AiCaller, sessionId: scope.sessionId as string }));
      code = read.sessionType;
      layer = read.typeSettings ?? undefined;
      session = read.settings === null || scope.skipSession === true ? null : { id: read.sessionId, version: read.settings.version, config: read.settings.config };
      const layerOfAgent = agentLayerOf(read.binding);
      if (read.binding !== null && layerOfAgent !== null) {
        const config = narrowedAgentLayer(effectiveConfig(read.typeSettings), layerOfAgent);
        agent = { id: read.binding.agentId, revision: read.binding.agentRevision, config };
      }
    } else {
      layer = (await this.typeLayers()).get(code);
    }
    const prompts = this.kernel.snapshot().registries.prompts;
    const input: IExplainInput = {
      host: this.hostFacts(),
      type: layer === undefined ? null : { code, version: layer.version, config: layer.config },
      session,
      agent,
      prompts: registryPromptSource(this.kernel.root),
      promptOwner: (id) => prompts.find((row) => row.id === id)?.owner,
    };
    return (key) => explainSetting(key, input, scope, this.prompts);
  }

  private filesFact(): { readonly kind: string; readonly missingEnv: readonly string[] } | null {
    const store = this.seams.files(this.kernel.root);
    const service = this.kernel.root.get("files") as FilesService | undefined;
    return store === null ? null : { kind: store.kind, missingEnv: service?.missingEnv ?? [] };
  }

  private async ingestFact(present: boolean): Promise<{ readonly extractors: string; readonly counts: Awaited<ReturnType<ISessionUnitOfWork["sessionFiles"]["ingestCounts"]>> | null }> {
    const extractors = (this.kernel.root.get("extractors") as ExtractorsService | undefined)?.kind ?? "none";
    return { extractors, counts: present ? await this.withEnv(async (env) => await env.uow.sessionFiles.ingestCounts(this.tenant)) : null };
  }

  private async secretsFact(): Promise<IDoctorSecrets> {
    const store = this.secrets.store(this.kernel.root);
    const rows = this.kernel.pluginRows().filter((row) => row.enabled).map((row) => ({ id: row.id, options: row.options }));
    const found = scanRows(rows);
    const checker = store ?? envOnlyStore();
    const references = [];
    for (const item of found.references) {
      let resolves = false;
      try {
        resolves = (await checker.tryResolve(item.reference, { tenant: this.tenant, callerId: null })) !== null;
      } catch {
        resolves = false;
      }
      references.push({ ...item, resolves });
    }
    const provider = this.kernel.snapshot().services["secrets"];
    return {
      mounted: store !== null,
      provider: provider === undefined ? "default" : provider.startsWith("host-") ? "host option" : provider,
      schemes: store?.schemes() ?? [],
      references,
      plaintext: found.plaintext,
      allowPlaintext: liveAllowsPlaintext(this.kernel.root),
    };
  }

  private authenticatorNames(): string {
    const service = this.kernel.root.get("auth") as { readonly authenticators?: readonly string[] } | undefined;
    return service?.authenticators?.join(",") || "none";
  }

  private async authFact(present: boolean): Promise<IDoctorInput["auth"]> {
    const service = this.authService();
    if (service === null) {
      return null;
    }
    const facts = await service.facts();
    if (!present || !facts.database) {
      return { facts, tokens: null };
    }
    const now = liveClock(this.kernel.root).now().getTime();
    const counts = { active: 0, expired: 0, revoked: 0 };
    for (const token of await this.withEnv(async (env) => await env.uow.apiTokens.list(this.tenant))) {
      counts[token.revokedAt !== null ? "revoked" : token.expiresAt !== null && token.expiresAt.getTime() <= now ? "expired" : "active"] += 1;
    }
    return { facts, tokens: { [this.tenant]: counts } };
  }

  getStorageInventory(input: { readonly caller: AiCaller; readonly signal?: AbortSignal }): Promise<StorageInventorySummary> {
    if (!this.isOperator(input.caller)) {
      throw new SessionRefused(AiErrorCode.ForbiddenScope, "Storage inventory requires a host operator");
    }
    return readHostStorageInventory(this, this.options, input.caller, input.signal);
  }

  async doctor(): Promise<IHostReport> {
    const given = this.options;
    const present = this.kernel.root.get("storage") !== undefined;
    return buildReport({
      kernel: this.kernel,
      embedding: this.embedding(),
      files: this.filesFact(),
      ingest: await this.ingestFact(present),
      secrets: await this.secretsFact(),
      storage: present ? { kind: this.storage.kind, concurrentUnits: this.storage.capabilities.concurrentUnits } : null,
      types: await this.typeLayers(),
      agentModel: given.agent?.model ?? null,
      hasAgentSource: given.agents !== undefined || given.agent !== undefined,
      embeddingLoopOff: given.loops?.embedding === false,
      auth: await this.authFact(present),
      filesCollectorEverySeconds: given.loops?.files === false ? null : (given.loops?.files?.everySeconds ?? DEFAULT_FILES_SECONDS),
    }, this.prompts);
  }

  dispose(): Promise<void> {
    beginSessionCleanupShutdown(this);
    this.dataCleanupOwner()?.beginCleanupShutdown();
    if (this.disposal === null) {
      const browser = this.browserAutomationRelay.cleanupStatus();
      if (browser.retainedListeners > 0 || browser.retainedNativePages > 0 || browser.retainedNativeCaptures > 0) return this.browserAutomationRelay.closeInputs().then(() => {
        const remaining = this.browserAutomationRelay.cleanupStatus();
        if (remaining.retainedListeners > 0 || remaining.retainedNativePages > 0 || remaining.retainedNativeCaptures > 0) throw new Error("browser cleanup unconfirmed; host disposal refused while exact native pages, captures or fixture listeners remain");
        return this.dispose();
      });
    }
    this.disposal ??= this.tearDown().catch((error: unknown) => {
      if (error instanceof SessionCleanupShutdownPending) this.disposal = null;
      throw error;
    });
    return this.disposal;
  }

  private dataCleanupOwner(): { beginCleanupShutdown(): void; closeCleanup(): Promise<{ phase: "closing" | "closed"; pending: number }> } | undefined {
    const data = this.kernel.root.get("data") as unknown as { beginCleanupShutdown?: unknown; closeCleanup?: unknown } | undefined;
    return typeof data?.beginCleanupShutdown === "function" && typeof data.closeCleanup === "function" ? data as { beginCleanupShutdown(): void; closeCleanup(): Promise<{ phase: "closing" | "closed"; pending: number }> } : undefined;
  }

  private async tearDown(): Promise<void> {
    const [data, cleanup] = await Promise.all([
      this.dataCleanupOwner()?.closeCleanup(),
      awaitSessionCleanupShutdown(this).then(() => null, (error: unknown) => error),
    ]);
    if (cleanup instanceof SessionCleanupShutdownPending) throw new SessionCleanupShutdownPending(cleanup.pending + (data?.pending ?? 0), cleanup.queued);
    if (cleanup !== null) throw cleanup;
    if (data?.phase === "closing") throw new SessionCleanupShutdownPending(data.pending, 0);
    await this.browserAutomationRelay.closeInputs();
    await this.computerAutomationRelay.closeInputs();
    await this.automationConsumer?.stop();
    await this.councilMemberConsumer?.stop();
    await this.automationDriver?.stopOwned();
    this.advance("dispose");
    this.stopConfigHooks();
    this.sessionHookActions.close();
    this.stopPluginHooks();
    this.stopUiWatch();
    this.stopScriptToolsWatch();
    disposeStatusService(this);
    disposeWorktreeWatch(this);
    disposeForgePrWatch(this);
    await this.harnessesState?.stop();
    await this.closeAllTerminals();
    await this.runner.stop();
    this.speechState?.service.close();
    await (this.options.localTranscriber as { dispose?: () => Promise<void> } | undefined)?.dispose?.().catch(() => undefined);
    this.closing.abort();
    await this.keptBus?.attention.then((stop) => stop()).catch(() => undefined);
    await this.keptBus?.snapshots.then((stop) => stop()).catch(() => undefined);
    await this.keptBus?.service.then((service) => service.stop()).catch(() => undefined);
    await Promise.race([Promise.allSettled([...this.detached]), new Promise((resolve) => setTimeout(resolve, DETACHED_GRACE_MS).unref())]);
    this.advance("drained");
    if (this.reactionsOpening !== undefined) {
      const opened = this.reactionsOpening;
      this.reactionsOpening = undefined;
      await opened.then(({ dispatcher }) => dispatcher.stop()).catch(() => undefined);
    }
    if (this.webhooksOpening !== undefined) {
      const opened = this.webhooksOpening;
      this.webhooksOpening = undefined;
      await opened.then(({ service }) => service.stop()).catch(() => undefined);
    }
    if (this.keptBus !== undefined) {
      const kept = this.keptBus;
      this.keptBus = undefined;
      await this.closeBus(kept);
    }
    if (this.kept !== undefined) {
      const { unit } = this.kept;
      this.kept = undefined;
      await unit.rollback().catch(() => undefined);
    }
    if (this.owned) {
      await this.kernel.dispose();
      return;
    }
    for (const id of this.mounted.reverse()) {
      await this.kernel.unmount(id).catch(() => undefined);
    }
  }

  async listMemory(input: ListSessionMemoryInput): Promise<ListSessionMemoryOutput> {
    return await listMemory(this, input);
  }

  async getMemory(input: GetSessionMemoryInput): Promise<GetSessionMemoryOutput> {
    return await getMemory(this, input);
  }

  async editMemory(input: EditSessionMemoryInput): Promise<EditSessionMemoryOutput> {
    return await editMemory(this, input);
  }

  async removeMemory(input: RemoveSessionMemoryInput): Promise<RemoveSessionMemoryOutput> {
    return await removeMemory(this, input);
  }

  async readMemory(input: ReadMemoryInput): Promise<ReadSessionMemoryOutput> {
    return await readMemory(this, input);
  }

  async memoryMembers(input: SessionMemoryMembersInput): Promise<SessionMemoryMembersOutput> {
    return await memoryMembers(this, input);
  }

  async importMemories(input: ImportSessionMemoriesInput): Promise<ImportSessionMemoriesOutput> {
    return await importMemories(this, input);
  }

  async listTombstones(input: ListTombstonesInput): Promise<ListMemoryTombstonesOutput> {
    return await listTombstones(this, input);
  }

  async liftTombstone(input: LiftTombstoneInput): Promise<LiftMemoryTombstoneOutput> {
    return await liftTombstone(this, input);
  }

  async memoryEmbeddingStatus(input: MemoryEmbeddingStatusHostInput): Promise<MemoryEmbeddingStatusOutput> {
    return await memoryEmbeddingStatusOf(this, input);
  }

  async exportMemories(input: ExportMemoriesHostInput): Promise<ExportMemoriesOutput> {
    return await exportMemoriesOf(this, input);
  }

  async tagMemories(input: TagMemoriesInput): Promise<TagSessionMemoriesOutput> {
    return await tagMemories(this, input);
  }

  async listMemoryLabels(input: ListLabelsInput): Promise<ListMemoryLabelsOutput> {
    return await listLabels(this, input);
  }

  async createMemoryLabel(input: CreateLabelInput): Promise<{ readonly label: MemoryLabelUsage }> {
    return await createLabel(this, input);
  }

  async updateMemoryLabel(input: UpdateLabelInput): Promise<{ readonly label: MemoryLabelUsage; readonly rewritten: number }> {
    return await updateLabel(this, input);
  }

  async deleteMemoryLabel(input: DeleteLabelInput): Promise<{ readonly removed: boolean; readonly rewritten: number }> {
    return await deleteLabel(this, input);
  }
  models = (input?: { readonly providerId?: string }) => listModels(this, input);
  model = (input: { readonly address: string }) => getModel(this, input);
  usageReport = (input: UsageReportInput) => getUsageReport(this, input);
  private readonly accountUsageState = new AccountUsageState({
    providers: () => (this.kernel.root.get("modelsFiles" as never) as ModelsFiles | undefined)?.current().providers,
    resolveSecret: reference => secretResolverOf(this.kernel.root)(reference),
    codexChanged: () => { void publishHostEvent(this, EventType.HarnessAccountUsageChanged, HarnessId.Codex, {}); },
  });
  accountUsage = (input: { readonly refresh?: boolean | undefined } = {}) => this.accountUsageState.read(input.refresh);
  countActiveTurns = (input: CountActiveTurnsInput) => getActiveTurns(this, input);
  sessionUsage = (input: GetSessionUsageInput) => getUsageOfSession(this, input);
  turnCalls = (input: ListTurnCallsInput) => getTurnCalls(this, input);
  settingKeys = () => listSettingKeys();
  listSessionTypes = (input: Parameters<IHost["listSessionTypes"]>[0]) => listTypes(this, input);
  getSessionType = (input: Parameters<IHost["getSessionType"]>[0]) => getType(this, input);
  getSessionTypeSettings = (input: Parameters<IHost["getSessionTypeSettings"]>[0]) => getTypeSettings(this, input);
  listSessionTypeSettingsVersions = (input: Parameters<IHost["listSessionTypeSettingsVersions"]>[0]) => listTypeSettingsVersions(this, input);
  updateSessionTypeSettings = (input: UpdateSessionTypeSettingsInput) => updateTypeSettings(this, input);
  getSessionSettings = (input: Parameters<IHost["getSessionSettings"]>[0]) => getSettingsView(this, input);
  updateSessionSettings = (input: UpdateSessionSettingsInput) => updateSettings(this, input);
  listSessionSettingsVersions = (input: Parameters<IHost["listSessionSettingsVersions"]>[0]) => listSettingsVersions(this, input);
  restoreSessionSettings = (input: Parameters<IHost["restoreSessionSettings"]>[0]) => restoreSettings(this, input);
  diffSessionSettings = (input: DiffSessionSettingsInput) => diffSettings(this, input);
  restoreSessionTypeSettings = (input: RestoreSessionTypeSettingsInput) => restoreTypeSettings(this, input);
  diffSessionTypeSettings = (input: DiffSessionTypeSettingsInput) => diffTypeSettings(this, input);
  getSessionAgent = (input: GetSessionAgentInput) => getAgentBinding(this, input);
  bindSessionAgent = (input: BindSessionAgentInput) => bindAgent(this, input);
  unbindSessionAgent = (input: GetSessionAgentInput) => unbindAgent(this, input);
  listSessionAgentHistory = (input: GetSessionAgentInput) => agentBindingHistory(this, input);
  isTenantAdmin = (caller: AiCaller, tenant?: string) => isTenantAdmin(this, caller, tenant);
  isOperator = (caller: AiCaller) => isOperator(this, caller);
  getFile = (input: SessionFileInput) => getFile(this, input);
  whoami = (caller: AiCaller) => whoami(this, caller);

  private methods(): MethodsContext {
    return {
      worker: this.worker,
      withEnv: (work) => this.withEnv(work),
      withReadEnv: (work, label) => this.withReadEnv(work, label),
      detach: (name, work) => {
        this.assertOpen("detach");
        const running: Promise<void> = work().then(
          () => undefined,
          (error: unknown) => this.report({ kind: "failed", loop: name, error }),
        );
        this.detached.add(running);
        void running.finally(() => this.detached.delete(running));
      },
    };
  }

  getSession(input: GetSessionInput): Promise<GetSessionOutput> {
    return getSessionOf(this.methods(), input);
  }

  listSessions(input: ListAllSessionsInput): Promise<ListSessionsOutput> {
    return listSessionsOf(this.methods(), input);
  }

  updateSession(input: UpdateSessionInput): Promise<UpdateSessionOutput> {
    return updateSessionOf(this.methods(), input);
  }

  branchFromMessage(input: BranchFromMessageInput): Promise<BranchFromMessageOutput> {
    return branchFromMessageOf(this.methods(), input);
  }

  listTimelines(input: ListTimelinesInput): Promise<ListTimelinesOutput> {
    return listTimelinesOf(this.methods(), input);
  }

  measureContext(input: MeasureSessionContextInput): Promise<MeasureSessionContextOutput> {
    return measureContextOf(this.methods(), input);
  }

  inspectSession(input: InspectSessionInput): Promise<InspectSessionOutput> {
    return inspectSessionOf(this.methods(), input);
  }

  getPromptSnapshot(input: GetPromptSnapshotInput): Promise<GetPromptSnapshotOutput> {
    return getPromptSnapshotOf(this.methods(), input);
  }

  async sessionWorkspace(input: GetSessionInput): Promise<{ readonly path: string | null; readonly exists: boolean; readonly projectContext?: ProjectContextSummaryView }> {
    const { session } = await this.getSession(input);
    const project = await this.bindings.refresh(session);
    const folders = project !== null ? null : await this.bindings.chats.refresh(session);
    const path = sessionWorkspace(this.kernel.root, session.id);
    const roots = scanRootsForSession({ project, folders, workspace: path });
    const projectContext = summarizeProjectContext(selectProjectContext(scanProjectContext({ roots }, this.skills), session.labels));
    return { path, exists: path !== null && existsSync(path), projectContext };
  }

  async sessionTaskFolder(input: GetSessionInput): Promise<SessionTaskFolder | null> {
    const { session } = await this.getSession(input);
    const bound = await this.bindings.refresh(session);
    if (bound === null || bound.workspace === null) {
      return null;
    }
    const project = await this.withEnv((env) => env.uow.projects.get(session.tenant, bound.projectId));
    const missing = project === null || taskFolderMissing(project.rootPath, bound.workspace, bound.repos.map((repo) => repo.name));
    const repos = bound.repos.flatMap((repo) => (repo.worktree === null || repo.worktree === undefined ? [] : [{ name: repo.name, path: repo.worktree, branch: repo.branch }]));
    return { projectId: bound.projectId, name: bound.workspace, folder: bound.folder, missing, repos };
  }

  getSessionProject(input: GetSessionProjectInput): Promise<SessionProjectView> {
    return hostGetSessionProject(this, input);
  }

  async unbindSessionProject(input: GetSessionProjectInput): Promise<SessionProjectView> {
    const out = await hostUnbindSessionProject(this, input);
    const { session } = await this.getSession({ caller: input.caller, sessionId: input.sessionId });
    await this.bindings.refresh(session);
    return out;
  }

  get systemPromptSource(): SystemPromptSource | undefined {
    return this.options.systemPrompt;
  }

  getSystemPrompt(): SystemPromptView {
    return getSystemPrompt(this);
  }

  setSystemPrompt(input: SetSystemPromptInput): Promise<SystemPromptView> {
    return setSystemPrompt(this, input);
  }

  resetSystemPrompt(): Promise<SystemPromptView> {
    return resetSystemPrompt(this);
  }

  get promptsDir(): string | null {
    return this.options.promptsDir ?? null;
  }

  listPrompts(): { readonly items: readonly PromptListed[] } {
    return listPrompts(this);
  }

  countTokens: IHost["countTokens"] = (input) => countTokens(input);

  modelCatalogueRead: IHost["modelCatalogueRead"] = (input) => modelCatalogueRead(this, input);

  modelCatalogueApply: IHost["modelCatalogueApply"] = (input) => modelCatalogueApply(this, input);

  modelCatalogueTest: IHost["modelCatalogueTest"] = (input) => modelCatalogueTest(this, input);

  getPrompt(id: string): PromptDetailed {
    return getPrompt(this, id);
  }

  setPrompt(input: { readonly id: string; readonly text: string; readonly expectedRevision?: string; readonly note?: string; readonly caller?: { readonly id: string } }): Promise<PromptWrittenView> {
    return setPrompt(this, input);
  }

  resetPrompt(id: string, caller?: { readonly id: string }): Promise<PromptWrittenView> {
    return resetPrompt(this, id, caller);
  }

  get commandsDir(): string | null {
    return this.options.commands ?? null;
  }

  get userPromptsDir(): string | null {
    return this.options.userPromptsDir ?? this.options.commands ?? null;
  }

  listUserPrompts(input: ListUserPromptsInput): Promise<{ readonly items: readonly UserPromptListed[] }> {
    return listUserPrompts(this, input);
  }

  getUserPrompt(input: UserPromptCallerInput & { readonly promptId: string }): Promise<UserPromptDetailed> {
    return getUserPrompt(this, input);
  }

  saveUserPrompt(input: SaveUserPromptInput): Promise<UserPromptDetailed> {
    return saveUserPrompt(this, input);
  }

  deleteUserPrompt(promptId: string): Record<string, never> {
    return deleteUserPrompt(this, promptId);
  }

  importUserPrompt(input: UserPromptCallerInput & { readonly text: string; readonly save?: boolean }): Promise<ImportUserPromptOutput> {
    return importUserPrompt(this, input);
  }

  exportUserPrompt(promptId: string): { readonly text: string; readonly fileName: string } {
    return exportUserPrompt(this, promptId);
  }

  get workspaceFoldersFile(): string | null {
    return this.options.workspaceFolders ?? null;
  }

  get projectsGit(): ProjectGitRunner {
    return this.options.projectsGit ?? runGitAsync;
  }

  get projectsBase(): string {
    return projectsBaseOf(this.options.projects);
  }

  createIssue(input: IssueCaller & CreateIssueInput): Promise<IssueView> {
    return hostCreateIssue(this, input);
  }

  createSelfEditJob(input: SelfEditCallerInput & CreateSelfEditInput): Promise<SelfEditJob> { return hostCreateSelfEditJob(this, input); }
  getSelfEditJob(input: SelfEditCallerInput & { readonly jobId: string }): Promise<SelfEditJob> { return hostGetSelfEditJob(this, input); }
  cancelSelfEditJob(input: SelfEditCallerInput & SelfEditCommandInput): Promise<SelfEditJob> { return hostCancelSelfEditJob(this, input); }
  retrySelfEditJob(input: SelfEditCallerInput & SelfEditCommandInput): Promise<SelfEditJob> { return hostRetrySelfEditJob(this, input); }

  listLabels(input: LabelContext): ReturnType<typeof hostListLabels> { return hostListLabels(this, input); }
  createLabel(input: LabelCreateInput): ReturnType<typeof hostCreateLabel> { return hostCreateLabel(this, input); }
  updateLabel(input: LabelUpdateInput): ReturnType<typeof hostUpdateLabel> { return hostUpdateLabel(this, input); }
  deleteLabel(input: LabelContext & { readonly labelId: string }): ReturnType<typeof hostDeleteLabel> { return hostDeleteLabel(this, input); }
  listLabelAssignments(input: LabelAssignmentsInput): ReturnType<typeof hostListLabelAssignments> { return hostListLabelAssignments(this, input); }
  setLabelAssignments(input: LabelAssignmentsSetInput): ReturnType<typeof hostSetLabelAssignments> { return hostSetLabelAssignments(this, input); }
  createLabelCategory(input: LabelCategoryCreateInput): ReturnType<typeof hostCreateLabelCategory> { return hostCreateLabelCategory(this, input); }
  renameLabelCategory(input: LabelCategoryRenameInput): ReturnType<typeof hostRenameLabelCategory> { return hostRenameLabelCategory(this, input); }
  deleteLabelCategory(input: LabelCategoryIdentity): ReturnType<typeof hostDeleteLabelCategory> { return hostDeleteLabelCategory(this, input); }

  getIssue(input: IssueCaller & { readonly issueId: string }): Promise<IssueView> {
    return hostGetIssue(this, input);
  }

  listIssues(input: IssueCaller & ListIssuesInput): Promise<IssueView[]> {
    return hostListIssues(this, input);
  }

  updateIssue(input: IssueCaller & UpdateIssueInput & { readonly issueId: string }): Promise<IssueView> {
    return hostUpdateIssue(this, input);
  }

  commentIssue(input: IssueCaller & { readonly issueId: string; readonly text: string }): Promise<IssueEvent> {
    return hostCommentIssue(this, input);
  }

  listIssueEvents(input: IssueCaller & { readonly issueId: string }): Promise<IssueEvent[]> {
    return hostListIssueEvents(this, input);
  }

  createMilestone(input: IssueCaller & CreateMilestoneInput): Promise<Milestone> {
    return hostCreateMilestone(this, input);
  }

  listMilestones(input: IssueCaller & { readonly projectId: string }): Promise<readonly MilestoneView[]> {
    return hostListMilestones(this, input);
  }

  updateMilestone(input: IssueCaller & UpdateMilestoneInput): Promise<Milestone> {
    return hostUpdateMilestone(this, input);
  }

  pluginDataCollections(input: { readonly caller: AiCaller; readonly plugin?: string | undefined }): readonly PluginCollectionSummary[] {
    return pluginData.hostPluginDataCollections(this, input);
  }

  pluginDataSchema(input: { readonly caller: AiCaller; readonly plugin: string; readonly collection: string }): PluginDataSchemaView {
    return pluginData.hostPluginDataSchema(this, input);
  }

  pluginDataList(input: Parameters<typeof pluginData.hostPluginDataList>[1]): ReturnType<typeof pluginData.hostPluginDataList> {
    return pluginData.hostPluginDataList(this, input);
  }

  pluginDataGet(input: Parameters<typeof pluginData.hostPluginDataGet>[1]): Promise<PluginRecord> {
    return pluginData.hostPluginDataGet(this, input);
  }

  pluginDataSubscribe(input: pluginData.PluginDataSubscribeInput): AsyncGenerator<pluginData.PluginDataStreamItem, void, undefined> {
    this.assertOpen("subscribe");
    return pluginData.hostPluginDataSubscribe(this, input);
  }

  pluginDataCreate(input: Parameters<typeof pluginData.hostPluginDataCreate>[1]): Promise<PluginRecord> {
    return pluginData.hostPluginDataCreate(this, input);
  }

  pluginDataUpdate(input: Parameters<typeof pluginData.hostPluginDataUpdate>[1]): Promise<PluginRecord> {
    return pluginData.hostPluginDataUpdate(this, input);
  }

  pluginDataDelete(input: Parameters<typeof pluginData.hostPluginDataDelete>[1]): Promise<boolean> {
    return pluginData.hostPluginDataDelete(this, input);
  }

  pluginDataBatch(input: { readonly caller: AiCaller; readonly plugin: string; readonly collection: string; readonly ops: readonly PluginDataBatchOpInput[] }): Promise<readonly (PluginRecord | boolean)[]> {
    return pluginData.hostPluginDataBatch(this, input);
  }

  pluginDataFilePut(input: Parameters<typeof pluginData.hostPluginDataFilePut>[1]): ReturnType<typeof pluginData.hostPluginDataFilePut> {
    return pluginData.hostPluginDataFilePut(this, input);
  }

  pluginDataFileGet(input: Parameters<typeof pluginData.hostPluginDataFileGet>[1]): ReturnType<typeof pluginData.hostPluginDataFileGet> {
    return pluginData.hostPluginDataFileGet(this, input);
  }

  pluginDataFileDelete(input: Parameters<typeof pluginData.hostPluginDataFileDelete>[1]): Promise<boolean> {
    return pluginData.hostPluginDataFileDelete(this, input);
  }

  pluginDataVectorSearch(input: Parameters<typeof pluginData.hostPluginDataVectorSearch>[1]): ReturnType<typeof pluginData.hostPluginDataVectorSearch> {
    return pluginData.hostPluginDataVectorSearch(this, input);
  }

  createProject(input: ProjectCaller & { readonly name: string; readonly repos?: readonly string[] }): Promise<HostProjectView> {
    return hostCreateProject(this, input).finally(() => this.roleIndex?.invalidate());
  }

  addProject(input: ProjectCaller & { readonly path: string }): Promise<HostProjectView> {
    return hostAddProject(this, input);
  }

  getProject(input: ProjectCaller & { readonly projectId: string }): Promise<HostProjectView> {
    return hostGetProject(this, input);
  }

  getProjectContext(input: Parameters<typeof hostGetProjectContext>[1]): ReturnType<typeof hostGetProjectContext> {
    return hostGetProjectContext(this, input);
  }

  async ensureProjectOrchestrator(input: ProjectCaller & { readonly projectId: string }): Promise<EnsureProjectOrchestratorOutput> {
    return await this.projectWorkspaceCommand(async () => {
      const made = await this.withEnv((env) => ensureProjectOrchestrator(env, { ...input, tenant: this.tenant, agentRef: this.agentRefFor() }));
      await this.bindings.refresh(made.session);
      return made;
    });
  }

  listProjects(input: ProjectCaller): Promise<Project[]> {
    return hostListProjects(this, input);
  }

  listProjectSummaries(input: ProjectCaller): Promise<ProjectSummary[]> {
    return hostListProjectSummaries(this, input);
  }

  listSharedFolders(input: ProjectCaller & { readonly excludeProjectId?: string }): Promise<SharedFolder[]> {
    return hostListSharedFolders(this, input);
  }

  updateProject(input: ProjectCaller & UpdateProjectInput & { readonly projectId: string }): Promise<HostProjectView> {
    return hostUpdateProject(this, input);
  }

  removeProject(input: ProjectCaller & { readonly projectId: string }): Promise<Record<string, never>> {
    return this.projectWorkspaceCommand(() => hostRemoveProject(this, input)).finally(() => this.roleIndex?.invalidate());
  }

  listProjectRepos(input: ProjectCaller & { readonly projectId: string }): Promise<ProjectRepo[]> {
    return hostListProjectRepos(this, input);
  }

  inspectProjectRepo(input: ProjectCaller & { readonly projectId: string; readonly path: string }): Promise<RepoInspection> {
    return hostInspectProjectRepo(this, input);
  }

  addProjectRepo(input: ProjectCaller & { readonly projectId: string; readonly path?: string; readonly url?: string; readonly name?: string }): Promise<ProjectRepo> {
    return hostAddProjectRepo(this, input);
  }

  removeProjectRepo(input: ProjectCaller & { readonly projectId: string; readonly repoId: string; readonly force?: boolean }): Promise<Record<string, never>> {
    return hostRemoveProjectRepo(this, input);
  }

  redetectProjectRepo(input: ProjectCaller & { readonly projectId: string; readonly repoId: string }): Promise<ProjectRepo> {
    return hostRedetectProjectRepo(this, input);
  }

  listProjectPeople(input: ProjectCaller & { readonly projectId: string }): Promise<ProjectPerson[]> {
    return hostListProjectPeople(this, input);
  }

  addProjectPerson(input: ProjectCaller & { readonly projectId: string; readonly person: string; readonly role?: ProjectRole }): Promise<ProjectPerson> {
    this.roleIndex?.invalidate();
    return hostAddProjectPerson(this, input).finally(() => this.roleIndex?.invalidate());
  }

  removeProjectPerson(input: ProjectCaller & { readonly projectId: string; readonly person: string }): Promise<Record<string, never>> {
    this.roleIndex?.invalidate();
    return hostRemoveProjectPerson(this, input).finally(() => this.roleIndex?.invalidate());
  }

  createProjectWorkspace(input: ProjectCaller & { readonly projectId: string } & CreateWorkspaceInput): Promise<WorkspaceCreated> {
    return hostCreateProjectWorkspace(this, input);
  }

  listProjectWorkspaces(input: ProjectCaller & { readonly projectId: string }): Promise<WorkspaceState[]> {
    return hostListProjectWorkspaces(this, input);
  }

  listProjectExternalWorktrees(input: ProjectCaller & { readonly projectId: string }): Promise<{ external: ExternalWorktree[]; warnings: string[] }> {
    return hostListProjectExternalWorktrees(this, input);
  }

  approveProjectWorkspaceSetup(input: ProjectCaller & { readonly projectId: string; readonly repo: string; readonly command: string }): Promise<{ readonly repo: string; readonly hash: string }> {
    return hostApproveProjectWorkspaceSetup(this, input);
  }

  recreateProjectWorkspace(input: ProjectCaller & { readonly projectId: string; readonly name: string }): Promise<WorkspaceCreated> {
    return hostRecreateProjectWorkspace(this, input);
  }

  listWorkspaceLineage(input: ProjectCaller & { readonly projectId: string }): Promise<LineageRecord[]> {
    return hostListWorkspaceLineage(this, input);
  }

  projectWorkspaceStatus(input: ProjectCaller & { readonly projectId: string; readonly name?: string | undefined; readonly refresh?: boolean | undefined }): Promise<WorkspaceStatusView[]> {
    return hostProjectWorkspaceStatus(this, input);
  }

  removeProjectWorkspace(input: ProjectCaller & { readonly projectId: string; readonly name: string; readonly force?: boolean }): Promise<WorkspaceRemoved> {
    return hostRemoveProjectWorkspace(this, input);
  }

  listSessionFolders = (input: { readonly caller: AiCaller; readonly sessionId: string }) => listSessionFolders(this, input);
  addSessionFolder = (input: Parameters<IHost["addSessionFolder"]>[0]) => addSessionFolder(this, input);
  removeSessionFolder = (input: Parameters<IHost["removeSessionFolder"]>[0]) => removeSessionFolder(this, input);
  setSessionFolderAccess = (input: Parameters<IHost["setSessionFolderAccess"]>[0]) => setSessionFolderAccess(this, input);
  setSessionProjectFolders = (input: Parameters<IHost["setSessionProjectFolders"]>[0]) => setSessionProjectFolders(this, input);

  listWorkspaceFolders(): { readonly items: readonly { readonly path: string; readonly access: "ask" | "full" }[] } {
    return listWorkspaceFolders(this);
  }

  async addWorkspaceFolder(input: AddWorkspaceFolderInput): Promise<{ readonly path: string; readonly access: "ask" | "full" }> {
    return addWorkspaceFolder(this, input);
  }

  removeWorkspaceFolder(input: { readonly caller: AiCaller; readonly path: string }): Record<string, never> {
    return removeWorkspaceFolder(this, input);
  }

  operationCatalogue(): OperationCatalogue {
    return operationCatalogue();
  }

  listOperationRuns(input: ListOperationRunsInput): Promise<ListOperationRunsOutput> {
    return listOperationRunsOf(this.methods(), input);
  }

  getOperationRun(input: GetOperationRunInput): Promise<OperationRunView> {
    return getOperationRunOf(this.methods(), input);
  }

  runSessionOperation(input: RunSessionOperationInput): Promise<RunSessionOperationOutput> {
    return runSessionOperationOf(this.methods(), input);
  }

  exportSession(input: ExportSessionInput): Promise<ExportSessionOutput> {
    return exportSessionOf(this, input);
  }

  listSubAgentSessions(input: ListSubAgentSessionsInput): Promise<SubAgentSession[]> {
    return listSubAgentSessionsOf(this.methods(), input);
  }

  listSubagentSessions(input: ListSubagentSessionsInput): Promise<SubagentSession[]> {
    return listSubagentSessionsOf(this.methods(), input);
  }

  listDelegateSessions(input: ListSubagentSessionsInput): Promise<SubagentSession[]> {
    return this.listSubagentSessions(input);
  }

  async markSessionSeen(input: MarkSeenInput): Promise<MarkSeenOutput> {
    const seen = await markSessionSeenOf(this.methods(), input);
    await markSessionNoticesSeenOf(await this.notifications(), input.caller.id, seen.sessionId);
    return seen;
  }

  async listSessionActivity(input: ListActivityInput): Promise<readonly SessionActivityEntry[]> {
    return await listActivityOf(this.methods(), this.tenant, this.processes.sessionIds(), input);
  }

  async listSessionAttention(input: ListAttentionInput): Promise<readonly AttentionItem[]> {
    await this.bus();
    return await listAttentionOf(this.methods(), this.attention, input);
  }

  listSummaries(input: ListSessionSummariesInput): Promise<ListSessionSummariesOutput> {
    return listSummariesOf(this.methods(), input);
  }

  getTranscript(input: GetTranscriptInput): Promise<GetTranscriptOutput> {
    return getTranscriptOf(this.methods(), input);
  }

  startRegenerate(input: HostStartRegenerateInput): Promise<HostStartAnswerAgainOutput> {
    return startRegenerateOf(this.methods(), input);
  }

  startEdit(input: HostStartEditInput): Promise<HostStartAnswerAgainOutput> {
    return startEditOf(this.methods(), input);
  }

  getFeedback(input: HostGetFeedbackInput): Promise<GetFeedbackOutput> {
    return getFeedbackOf(this.methods(), input);
  }

  rateFeedback(input: HostRateFeedbackInput, trust: SessionFeedbackTrust): Promise<HostFeedbackWritten> {
    return rateFeedbackOf(this.methods(), input, trust);
  }

  editFeedback(input: HostEditFeedbackInput, trust: SessionFeedbackTrust): Promise<HostFeedbackWritten> {
    return editFeedbackOf(this.methods(), input, trust);
  }

  removeFeedback(input: HostRemoveFeedbackInput, trust: SessionFeedbackTrust): Promise<HostFeedbackRemoved> {
    return removeFeedbackOf(this.methods(), input, trust);
  }

  private keptBus: { readonly storage: StorageService["storage"]; readonly bus: Promise<StoredBus>; readonly service: Promise<NotificationService>; readonly snapshots: Promise<() => Promise<void>>; readonly attention: Promise<() => Promise<void>> } | undefined;
  private readonly attention = new AttentionStamps();
  private readonly presence = new Presence();
  private readonly preferences: PreferencesStore;
  private readonly notificationSettingsLock = new AsyncLock();

  async bus(): Promise<Bus> {
    this.assertOpen("work");
    const { storage } = this.storage;
    if (this.keptBus === undefined || this.keptBus.storage !== storage) {
      const old = this.keptBus;
      const opened = createStoredBus(storage);
      this.keptBus = { storage, bus: opened, service: opened.then((bus) => startNotificationService(this, bus, this.presence, this.preferences)), snapshots: opened.then((bus) => startTurnSnapshots(this, bus)), attention: opened.then((bus) => followAttention(this.attention, bus)) };
      this.attention.clear();
      this.keptBus.attention.catch(() => undefined);
      this.keptBus.service.catch(() => undefined);
      this.keptBus.snapshots.catch(() => undefined);
      await this.closeBus(old);
    }
    await Promise.all([this.keptBus.service, this.keptBus.snapshots]);
    return await this.keptBus.bus;
  }

  private async closeBus(kept: Host["keptBus"]): Promise<void> {
    await kept?.attention.then((stop) => stop()).catch(() => undefined);
    await kept?.snapshots.then((stop) => stop()).catch(() => undefined);
    await kept?.service.then((service) => service.stop()).catch(() => undefined);
    await kept?.bus.then((bus) => bus.close()).catch(() => undefined);
  }

  private async notifications(): Promise<NotificationService> {
    await this.bus();
    return await this.keptBus!.service;
  }

  async listNotifications(input: ListNotificationsInput): Promise<ListNotificationsOutput> {
    return await listNotificationsOf(this, await this.notifications(), input);
  }

  async markNotificationsSeen(input: MarkNotificationsSeenInput): Promise<number> {
    return await markSeenOf(this, await this.notifications(), input);
  }

  async dismissNotifications(input: DismissNotificationsInput): Promise<number> {
    return await dismissOf(this, await this.notifications(), input);
  }

  async answerSelfEditApproval(input: AnswerSelfEditInput): Promise<void> {
    await answerSelfEditFor(this, await this.bus(), input);
  }

  async getNotificationSettings(caller: AiCaller): Promise<NotificationPreferences> {
    return await (await this.notifications()).getPreferences(caller.id);
  }

  async setNotificationSettings(caller: AiCaller, change: Readonly<Record<string, Readonly<Record<string, boolean>>>>): Promise<NotificationPreferences> {
    const service = await this.notifications();
    return await this.notificationSettingsLock.run(async () =>
      await service.setPreferences(mergePreferences(await service.getPreferences(caller.id), change), caller.id),
    );
  }

  logClientEvents(input: ClientLogInput): number {
    return logClientEvents(input);
  }

  setPresence({ caller, ...report }: PresenceInput): void {
    this.presence.set(caller.id, report);
  }

  watchPresence(input: WatchPresenceInput): AsyncGenerator<PresenceWatchItem, void, undefined> {
    this.assertOpen("subscribe");
    const link = this.streamSignal(input.signal);
    return (async function* (host: Host) {
      try {
        yield* watchPresenceFor(host, host.presence, { ...input, signal: link.signal });
      } finally {
        link.dispose();
      }
    })(this);
  }

  /** The stop signal of one stream: the host's closing signal alone, or linked with the caller's (listeners removed by `dispose`). */
  private streamSignal(caller: AbortSignal | undefined): LinkedSignal {
    return caller === undefined ? { signal: this.closing.signal, dispose: () => undefined } : linkedSignal(this.closing.signal, caller);
  }

  removePresence(clientId: string): void {
    this.presence.remove(clientId);
  }

  changes(options: ChangesOptions = {}): AsyncIterable<DomainChange | ChangeGap> {
    this.assertOpen("subscribe");
    const link = this.streamSignal(options.signal);
    const after = options.after;
    return (async function* (host: Host) {
      try {
        const bus = await host.bus();
        yield* changesView(host, bus, () => listUi(host).revision, { ...(after === undefined ? {} : { after }), signal: link.signal });
      } finally {
        link.dispose();
      }
    })(this);
  }

  private webhooksOpening: Promise<{ readonly store: IWebhookStore; readonly service: WebhookService; readonly inbound: InboundWebhooks }> | undefined;

  private webhooks(): Promise<{ readonly store: IWebhookStore; readonly service: WebhookService; readonly inbound: InboundWebhooks }> {
    this.assertOpen("work");
    this.webhooksOpening ??= (async () => {
      const bus = (await this.bus()) as StoredBus;
      const open = this.storage.storage as unknown as { webhooks?: () => Promise<IWebhookStore> };
      if (open.webhooks === undefined) {
        throw new Error("the storage in use keeps no webhooks");
      }
      const store = webhookMethods.hostWebhookStore(this);
      const given = this.options.webhooks ?? {};
      const secrets = webhookMethods.webhookSecretPort(this, this.secretDeps().masterKey);
      const inbound = new InboundWebhooks({ store, bus, secrets, ...(given.now === undefined ? {} : { now: given.now }) });
      const service = new WebhookService({
        store,
        bus,
        consumer: bus.consumer.bind(bus),
        secrets,
        ...(given.allowHttpLoopback === undefined ? {} : { allowHttpLoopback: given.allowHttpLoopback }),
        ...(given.fetch === undefined ? {} : { fetch: given.fetch }),
        ...(given.resolver === undefined ? {} : { resolver: given.resolver }),
        ...(given.now === undefined ? {} : { now: given.now }),
        ...(given.random === undefined ? {} : { random: given.random }),
        ...(given.consumerOptions === undefined ? {} : { consumerOptions: given.consumerOptions }),
      });
      await service.start();
      return { store, service, inbound };
    })();
    this.webhooksOpening.catch(() => {
      this.webhooksOpening = undefined;
    });
    return this.webhooksOpening;
  }

  private reactionsOpening: Promise<{ readonly dispatcher: ReactionDispatcher; readonly ports: ReturnType<typeof pluginReactionMethods.hostReactionPorts> }> | undefined;

  private pluginReactions(): Promise<{ readonly dispatcher: ReactionDispatcher; readonly ports: ReturnType<typeof pluginReactionMethods.hostReactionPorts> }> {
    this.assertOpen("work");
    this.reactionsOpening ??= (async () => {
      const bus = (await this.bus()) as StoredBus;
      const ports = pluginReactionMethods.hostReactionPorts(this);
      const given = this.options.webhooks ?? {};
      const secrets = webhookMethods.webhookSecretPort(this, this.secretDeps().masterKey);
      const send = guardedFetch(given.fetch ?? ((input, init) => fetch(input, init)), { allowHttpLoopback: given.allowHttpLoopback, resolver: given.resolver });
      const actions = createPluginReactionActions({
        secrets,
        fetch: send,
        now: given.now ?? Date.now,
        getAutomationGrant: (input) => this.getAutomationGrant(input) as never,
        startAutomationRun: (input) => this.startAutomationRun(input),
        startWake: (input) => turns.startTurnTrusted(this.turnHost, input),
      }, this.pluginData);
      const dispatcher = new ReactionDispatcher({
        tenant: this.tenant,
        reactions: ports.reactions,
        data: ports.data,
        actions,
        subscribe: (onWake) => bus.consumer("plugin-reactions", [`${PLUGIN_DATA_EVENT_PREFIX}**`], () => onWake()),
        log: (line) => console.warn(line),
      });
      await dispatcher.start();
      return { dispatcher, ports };
    })();
    this.reactionsOpening.catch(() => {
      this.reactionsOpening = undefined;
    });
    return this.reactionsOpening;
  }

  private async reactionDeps(caller?: AiCaller): Promise<pluginReactionMethods.PluginReactionMethodsDeps> {
    const { dispatcher, ports } = await this.pluginReactions();
    const given = this.options.webhooks ?? {};
    return {
      tenant: this.tenant,
      reactions: ports.reactions,
      data: ports.data,
      secrets: webhookMethods.webhookSecretPort(this, this.secretDeps().masterKey),
      urlGuard: { allowHttpLoopback: given.allowHttpLoopback, resolver: given.resolver },
      dispatcher,
      caller: (caller ?? HOST_CALLER).id,
    };
  }

  async createPluginReaction(input: CreatePluginReactionInput, options: { readonly caller?: AiCaller } = {}): Promise<CreatePluginReactionOutput> {
    return await pluginReactionMethods.createPluginReactionOf(await this.reactionDeps(options.caller), input);
  }

  async listPluginReactions(input: { readonly plugin?: string; readonly collection?: string; readonly enabled?: boolean } = {}): Promise<{ reactions: PluginReactionWire[] }> {
    return await pluginReactionMethods.listPluginReactionsOf(await this.reactionDeps(), input);
  }

  async getPluginReaction(input: { readonly id: string }): Promise<{ reaction: PluginReactionWire }> {
    return await pluginReactionMethods.getPluginReactionOf(await this.reactionDeps(), input.id);
  }

  async updatePluginReaction(input: UpdatePluginReactionInput): Promise<{ reaction: PluginReactionWire }> {
    return await pluginReactionMethods.updatePluginReactionOf(await this.reactionDeps(), input);
  }

  async deletePluginReaction(input: { readonly id: string }): Promise<Record<string, never>> {
    return await pluginReactionMethods.deletePluginReactionOf(await this.reactionDeps(), input.id);
  }

  async retryPluginReactionDelivery(input: { readonly id: string; readonly eventId: string }): Promise<{ retried: boolean }> {
    return await pluginReactionMethods.retryPluginReactionDeliveryOf(await this.reactionDeps(), input);
  }

  async listPluginReactionDeliveries(input: PluginReactionDeliveriesInput): Promise<{ deliveries: PluginReactionDeliveryWire[] }> {
    return await pluginReactionMethods.listPluginReactionDeliveriesOf(await this.reactionDeps(), input);
  }

  async sweepPluginReactions(): Promise<void> {
    await (await this.pluginReactions()).dispatcher.pass();
  }

  async createWebhook(input: CreateWebhookInput): Promise<CreateWebhookOutput> {
    return await webhookMethods.createWebhookOf((await this.webhooks()).service, input);
  }

  async listWebhooks(): Promise<{ subscriptions: WebhookSubscriptionWire[] }> {
    return await webhookMethods.listWebhooksOf((await this.webhooks()).service);
  }

  async updateWebhook(input: UpdateWebhookInput): Promise<{ subscription: WebhookSubscriptionWire }> {
    return await webhookMethods.updateWebhookOf((await this.webhooks()).service, input);
  }

  async deleteWebhook(input: { readonly id: string }): Promise<Record<string, never>> {
    return await webhookMethods.deleteWebhookOf((await this.webhooks()).service, input.id);
  }

  async testWebhook(input: { readonly id: string }): Promise<{ delivery: WebhookDeliveryWire }> {
    return await webhookMethods.testWebhookOf((await this.webhooks()).service, input.id);
  }

  async createInboundHook(input: CreateInboundHookInput): Promise<CreateInboundHookOutput> {
    return await webhookMethods.createInboundHookOf((await this.webhooks()).inbound, input);
  }

  async listInboundHooks(): Promise<{ hooks: InboundHookWire[] }> {
    return await webhookMethods.listInboundHooksOf((await this.webhooks()).inbound);
  }

  async deleteInboundHook(input: { readonly name: string }): Promise<Record<string, never>> {
    return await webhookMethods.deleteInboundHookOf((await this.webhooks()).inbound, input.name);
  }

  async receiveWebhook(input: ReceiveWebhookInput): Promise<ReceiveWebhookOutput> {
    return await webhookMethods.receiveWebhookOf((await this.webhooks()).inbound, input);
  }

  async webhookDeliveries(input: WebhookDeliveriesInput): Promise<WebhookDeliveriesOutput> {
    const { service, store } = await this.webhooks();
    return await webhookMethods.webhookDeliveriesOf(service, store, input);
  }

  async readEvents(input: ReadEventsInput): Promise<ReadEventsOutput> {
    return await readEventsOf(this, await this.bus(), input);
  }

  events(options: EventsOptions): AsyncIterable<BusEvent | BusGap> {
    this.assertOpen("subscribe");
    const link = this.streamSignal(options.signal);
    return (async function* (host: Host) {
      try {
        yield* eventsView(host, await host.bus(), { ...options, signal: link.signal });
      } finally {
        link.dispose();
      }
    })(this);
  }

  private forwardUiChanges(): () => void {
    let queued = false;
    return this.kernel.root.on("registry/changed", (change) => {
      if (change.registry !== "ui" || queued) {
        return;
      }
      queued = true;
      queueMicrotask(() => {
        queued = false;
        void publishHostEvent(this, EventType.UiPluginChanged, null, { revision: listUi(this).revision });
      });
    });
  }

  private forwardScriptToolChanges(): () => void {
    const root = this.kernel.root as unknown as { on(name: string, handler: (change: never) => void): () => void };
    let pending: { name: string | null; scope: string | null; op: string } | null = null;
    const flush = (next: { name: string | null; scope: string | null; op: string }): void => {
      const queued = pending !== null;
      pending = pending === null || next.name !== null ? next : pending;
      if (queued) {
        return;
      }
      queueMicrotask(() => {
        const data = pending;
        pending = null;
        if (data !== null) {
          void publishHostEvent(this, EventType.ScriptToolsChanged, null, { name: data.name, scope: data.scope, op: data.op });
        }
      });
    };
    const stopTools = root.on("script-tools/changed", (change: { readonly op?: unknown; readonly name?: unknown; readonly scope?: unknown }) => {
      flush({ name: typeof change?.name === "string" ? change.name : null, scope: typeof change?.scope === "string" ? change.scope : null, op: typeof change?.op === "string" ? change.op : "changed" });
    });
    const stopSkills = root.on("registry/changed", (change: { readonly registry?: unknown }) => {
      if (change?.registry === "skills") {
        flush({ name: null, scope: null, op: "skills" });
      }
    });
    return () => {
      stopTools();
      stopSkills();
    };
  }

  getTurnTrace(input: GetTurnTraceInput): Promise<GetTurnTraceOutput> {
    return hostGetTurnTrace(this, input);
  }

  streamTurnTrace(input: StreamTurnTraceInput): AsyncGenerator<TraceLine, void, undefined> {
    return hostStreamTurnTrace(this, input);
  }

  buildSessionTrace(input: BuildSessionTraceInput): Promise<ISessionTrace> {
    return hostBuildSessionTrace(this, input);
  }

  listJobs(input: ListJobsInput): Promise<SessionJob[]> {
    return hostListJobs(this, input);
  }

  getJob(input: GetJobInput): Promise<SessionJob> {
    return hostGetJob(this, input);
  }

  cancelJob(input: CancelJobInput): Promise<CancelJobOutput> {
    return hostCancelJob(this, input);
  }

  adminCollectFiles(input: AdminCollectFilesInput): Promise<FileBlobReport> {
    return hostAdminCollectFiles(this, input);
  }

  adminDrain(input: AdminDrainInput): Promise<BackgroundDrain | null> {
    return hostAdminDrain(this, input);
  }

  private readonly drainGate = new DrainGate();

  private terminalsState: TerminalsState | null = null;

  get terminalsEnabled(): boolean {
    return this.options.terminals?.enabled === true;
  }

  private terminals(): TerminalsState | null {
    if (!this.terminalsEnabled) {
      return null;
    }
    this.terminalsState ??= new TerminalsState(this.options.terminals ?? {}, workspacesBaseOf(this.options.workspaces));
    return this.terminalsState;
  }

  createTerminal(input: CreateTerminalInput): Promise<TerminalView> {
    return hostCreateTerminal(this, this.terminals(), input);
  }

  updateTerminal(input: Parameters<IHost["updateTerminal"]>[0]): TerminalView {
    return hostUpdateTerminal(this, this.terminals(), input);
  }

  agentTerminals(input: Parameters<IHost["agentTerminals"]>[0]): AgentTerminalPort {
    return hostAgentTerminals(this, this.terminals(), input);
  }

  listTerminals(input: Parameters<IHost["listTerminals"]>[0]): TerminalView[] {
    return hostListTerminals(this, this.terminals(), input);
  }

  getTerminal(input: { readonly caller: AiCaller; readonly id: string }): TerminalView {
    return hostGetTerminal(this, this.terminals(), input);
  }

  closeTerminal(input: { readonly caller: AiCaller; readonly id: string }): Promise<{ readonly closed: boolean }> {
    return hostCloseTerminal(this, this.terminals(), input);
  }

  resizeTerminal(input: Parameters<IHost["resizeTerminal"]>[0]): ReturnType<IHost["resizeTerminal"]> {
    return hostResizeTerminal(this, this.terminals(), input);
  }

  terminalInput(input: { readonly caller: AiCaller; readonly id: string; readonly dataB64: string }): { readonly bytes: number } {
    return hostTerminalInput(this, this.terminals(), input);
  }

  ackTerminal(input: { readonly caller: AiCaller; readonly id: string; readonly chars: number }): Record<string, never> {
    return hostAckTerminal(this, this.terminals(), input);
  }

  attachTerminal(input: Parameters<IHost["attachTerminal"]>[0]): ReturnType<IHost["attachTerminal"]> {
    return hostAttachTerminal(this, this.terminals(), input);
  }

  watchTerminals(input: Parameters<IHost["watchTerminals"]>[0]): ReturnType<IHost["watchTerminals"]> {
    return hostWatchTerminals(this, this.terminals(), input);
  }

  terminalShells(input: { readonly caller: AiCaller }): Promise<readonly DetectedShell[]> {
    return hostTerminalShells(this, this.terminals(), input);
  }

  private async closeAgentTerminals(sessionId: string): Promise<void> {
    const registry = this.terminalsState?.registry;
    if (registry === undefined) {
      return;
    }
    const mine = registry.list({ sessionId }).filter((view) => view.opener === TerminalOpener.Agent && view.ownerSessionId === sessionId);
    const settled = await Promise.allSettled(mine.map(view => Promise.resolve().then(() => registry.close(view.id))));
    const failures = settled.flatMap(result => result.status === "rejected" ? [result.reason] : []);
    if (failures.length > 0) throw new AggregateError(failures, "agent terminal closures failed");
  }

  async closeAllTerminals(notice?: string): Promise<number> {
    const state = this.terminalsState;
    if (state === null) {
      return 0;
    }
    const open = state.registry.size;
    await state.registry.disposeAll(notice);
    return open;
  }

  get draining(): boolean {
    return this.drainGate.draining;
  }

  hostDrain(input: HostDrainInput): Promise<HostDrainOutput> {
    return hostDrain(this, this.drainGate, this.options.drainTiming ?? realTiming, input);
  }


  private get turnHost(): TurnMethodsHost {
    return {
      withEnv: (work, overrides, label) => this.withEnv(work, overrides, label),
      withReadEnv: (work, label) => this.withReadEnv(work, label),
      runDetached: (turnId) => this.runDetached(turnId),
      streamEnv: () => this.streamEnv(),
      closing: this.closing.signal,
    };
  }

  runDetached(turnId: string): void {
    // runWithoutLease: a turn may be started while the unit that made it pending is still active; the turn opens its own units and waits for that one to end.
    const run = this.flowUnit.exit(() => runWithoutLease(async () => {
      for (let next: string | null = turnId; next !== null && hostAllows(this.phase, "detach"); ) {
        const id: string = next;
        // The launch semaphore: a burst of starts queues here. The place is held from now until the turn emits
        // its first item (the boot is over) or ends, never for the whole turn: a turn that waits for an
        // approval or a long tool must not block other starts. A host that closes drops the waiter.
        const waitStart = Date.now();
        const start = await acquireStart(this.closing.signal);
        if (start === null) {
          return;
        }
        logStartWait({ session: id, waitedMs: Date.now() - waitStart, running: startSlots.running, waiting: startSlots.waiting });
        try {
          const output = await this.withEnv(async (env) => await executeTurn(env, { turnId: id, worker: this.worker, onStarted: () => start.release() }), {}, TURN_UNIT_LABEL);
          next = output.nextTurn?.state === "pending" ? output.nextTurn.id : null;
        } catch (error) {
          next = null;
          if ((error as { code?: unknown }).code !== "turn_not_pending") {
            this.report({ kind: "failed", loop: HostLoop.DetachedTurn, error });
          }
        } finally {
          start.release();
        }
      }
    }));
    this.detached.add(run);
    void run.finally(() => this.detached.delete(run));
  }

  private async streamEnv(): Promise<{ readonly env: SessionEnv; release(): Promise<void> }> {
    const service = this.storage;
    const unit = await service.unitOfWork("host.stream");
    return {
      env: liveSessionEnv(this.kernel.root, unit, this.fixed(), {}),
      release: async () => {
        try {
          await unit.commit();
        } finally {
          await unit[Symbol.asyncDispose]();
        }
      },
    };
  }

  async startTurn(input: turns.HostStartTurnInput): Promise<SendMessageOutput> {
    this.drainGate.assertOpen("start a turn");
    return await turns.startTurn(this.turnHost, input);
  }

  async steer(input: turns.HostSteerInput): Promise<SendMessageOutput> {
    this.drainGate.assertOpen("steer a turn");
    return await turns.steer(this.turnHost, input);
  }

  async cancelTurn(input: turns.HostCancelInput): Promise<RequestCancelOutput> {
    if (input.turnId !== undefined && input.turnId !== null) {
      this.hooks?.cancelTurn(input.turnId);
    }
    return await turns.cancelTurn(this.turnHost, input);
  }

  async answerTurn(input: turns.HostAnswerTurnInput): Promise<AnswerTurnOutput> {
    return await turns.answer(this.turnHost, input);
  }

  followTurn(input: turns.HostFollowTurnInput): AsyncIterable<FeedLine> {
    return turns.follow(this.turnHost, input);
  }

  async listTurns(input: ListTurnsInput): Promise<ListTurnsOutput> {
    return await turns.turns(this.turnHost, input);
  }

  async getTurn(input: GetTurnInput): Promise<TranscriptTurn> {
    return await turns.turn(this.turnHost, input);
  }

  async listTurnMessages(input: ListTurnMessagesInput): Promise<TranscriptTurn> {
    return await turns.turnMessages(this.turnHost, input);
  }

  async getToolResults(input: GetToolResultsInput): Promise<readonly ToolResultItem[]> {
    return await turns.toolResults(this.turnHost, input);
  }

  async listQueue(input: ListQueueInput): Promise<ListQueueOutput> {
    return await turns.queue(this.turnHost, input);
  }

  async withdrawRequest(input: WithdrawRequestInput): Promise<WithdrawRequestOutput> {
    return await turns.withdraw(this.turnHost, input);
  }

  async promoteRequest(input: PromoteRequestInput): Promise<PromoteRequestOutput> {
    return await turns.promote(this.turnHost, input);
  }

  async moveQueued(input: MoveQueuedInput): Promise<MoveQueuedOutput> {
    return await turns.move(this.turnHost, input);
  }

  async beginQueueEdit(input: BeginQueueEditInput): Promise<BeginQueueEditOutput> {
    return await turns.beginEdit(this.turnHost, input);
  }

  async commitQueueEdit(input: CommitQueueEditInput): Promise<CommitQueueEditOutput> {
    return await turns.commitEdit(this.turnHost, input);
  }

  async cancelQueueEdit(input: CancelQueueEditInput): Promise<CancelQueueEditOutput> {
    return await turns.cancelEdit(this.turnHost, input);
  }

  async resolveSteerDelivery(input: HostResolveSteerDeliveryInput): Promise<HostResolveSteerDeliveryOutput> {
    return await turns.resolveDelivery(this.turnHost, input);
  }

  async listPendingApprovals(input: ListPendingApprovalsInput): Promise<readonly PendingApproval[]> {
    return await approvals.pending(this.turnHost, input);
  }

  async answerApproval(input: AnswerApprovalInput): Promise<AnswerApprovalOutput> {
    return await approvals.answerAsk(this.turnHost, input);
  }

  createTimer(input: CreateTimerInput): Promise<CreateTimerOutput> { return timerMethods.create(this.turnHost, input); }
  listTimers(input: ListTimersInput): Promise<readonly Timer[]> { return timerMethods.list(this.turnHost, input); }
  getTimer(input: timerMethods.TimerRef): Promise<Timer> { return timerMethods.get(this.turnHost, input); }
  pauseTimer(input: timerMethods.TimerRef): Promise<Timer> { return timerMethods.pause(this.turnHost, input); }
  resumeTimer(input: timerMethods.TimerRef): Promise<Timer> { return timerMethods.resume(this.turnHost, input); }
  cancelTimer(input: timerMethods.TimerRef): Promise<Timer> { return timerMethods.cancel(this.turnHost, input); }

  async listWaiting(input: ListWaitingInput): Promise<ListWaitingOutput> {
    return await approvals.waiting(this.turnHost, input);
  }

  async listApprovalInbox(input: ListApprovalInboxInput): Promise<ApprovalInboxPage> {
    return await approvals.inbox(this.turnHost, input);
  }

  async claimApproval(input: ClaimApprovalInput): Promise<ClaimApprovalOutput> {
    return await approvals.claim(this.turnHost, input);
  }

  async releaseApproval(input: ReleaseApprovalInput): Promise<{ readonly released: boolean }> {
    return await approvals.release(this.turnHost, input);
  }

  listCommands(input: ListCommandsInput): Promise<{ readonly items: readonly CommandListed[] }> {
    return listCommands(this, input);
  }

  runCommand(input: RunCommandInput): Promise<CommandRunOutput> {
    return runCommand(this, input);
  }

  listAgents(): { readonly items: readonly AgentListed[] } {
    return listAgents(this);
  }

  getAgent(id: string): AgentDetailed {
    return getAgent(this, id);
  }

  async saveAgent(input: SaveAgentInput): Promise<SaveAgentOutput> {
    return await saveAgent(this, input);
  }

  async deleteAgent(id: string, caller?: { readonly id: string }): Promise<{ readonly version: number | null }> {
    return await deleteAgent(this, id, caller);
  }

  async importAgent(input: ImportAgentInput): Promise<ImportAgentOutput> {
    return await importAgent(this, input);
  }

  versionKeys = (input: Parameters<typeof versionKeysOf>[1]) => versionKeysOf(this, input);
  listVersions = (input: Parameters<typeof listVersionsOf>[1]) => listVersionsOf(this, input);
  getVersion = (input: Parameters<typeof getVersionOf>[1]) => getVersionOf(this, input);
  diffVersions = (input: Parameters<typeof diffVersionsOf>[1]) => diffVersionsOf(this, input);
  restoreVersion = (input: RestoreVersionHostInput) => restoreVersionOf(this, input);
  purgeVersion = (input: Parameters<typeof purgeVersionOf>[1]) => purgeVersionOf(this, input);

  exportAgent(id: string, includeSkills: boolean): ExportAgentOutput {
    return exportAgentOf(this, id, includeSkills);
  }

  exportSkill(name: string, format: "zip" | "inline"): ExportSkillOutput {
    return exportSkillOf(this, name, format);
  }

  sessionScanRoots(sessionId: string): readonly { readonly label: string | null; readonly path: string }[] {
    const project = this.bindings.get(sessionId);
    const folders = project !== null ? null : this.bindings.chats.get(sessionId);
    const workspace = sessionWorkspace(this.kernel.root, sessionId);
    return scanRootsForSession({ project, folders, workspace });
  }

  listSkills(input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<{ readonly items: readonly SkillListed[] }> {
    return listSkills(this, input);
  }

  getSkill(name: string, input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<SkillDetailed> {
    return getSkill(this, name, input);
  }

  putSkill(input: Parameters<typeof putSkill>[1]): ReturnType<typeof putSkill> {
    return putSkill(this, input);
  }

  getTool(name: string): Promise<ToolDetailed> {
    return getTool(this, name);
  }

  listTools(input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<{ readonly items: readonly ToolListed[] }> {
    return listTools(this, input);
  }

  listToolGroups(input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<{ readonly items: readonly ToolGroupListed[] }> {
    return listToolGroups(this, input);
  }

  putToolGroup(input: PutToolGroupInput): Promise<{ readonly group: ToolGroupListed }> {
    return putToolGroup(this, input);
  }

  deleteToolGroup(groupId: string): Promise<{ readonly removed: boolean }> {
    return deleteToolGroup(this, groupId);
  }

  private harnessesState: HarnessesState | null = null;

  private harnesses(): HarnessesState {
    this.harnessesState ??= new HarnessesState(this.options.harnesses ?? {}, (change) => publishHostEvent(this, EventType.HarnessAvailabilityChanged, change.harness_id, change));
    return this.harnessesState;
  }

  harnessesStatus(input: Parameters<IHost["harnessesStatus"]>[0]): ReturnType<IHost["harnessesStatus"]> {
    return hostHarnessesStatus(this.harnesses(), input);
  }

  harnessesSignIn(input: Parameters<IHost["harnessesSignIn"]>[0]): ReturnType<IHost["harnessesSignIn"]> {
    return hostHarnessesSignIn(this, this.harnesses(), this.terminals(), input);
  }

  harnessesInstall(input: Parameters<IHost["harnessesInstall"]>[0]): ReturnType<IHost["harnessesInstall"]> {
    return hostHarnessesInstall(this, this.harnesses(), this.terminals(), input);
  }

  harnessesModels(input: Parameters<IHost["harnessesModels"]>[0]): ReturnType<IHost["harnessesModels"]> {
    return hostHarnessesModels(this.harnesses(), input);
  }

  private speechState: SpeechState | null = null;
  private readonly dictationListeners = new Set<(utterance: IDictationUtterance) => void>();

  private speech(): SpeechState {
    this.speechState ??= new SpeechState({
      ...(this.options.speech ?? {}),
      onUtterance: (utterance) => {
        this.options.speech?.onUtterance?.(utterance);
        for (const listener of [...this.dictationListeners]) {
          try { listener(utterance); } catch {  }
        }
      },
    }, {
      transcriber: this.options.localTranscriber,
      transcribe: (wav, language, model, signal) => this.withEnv((env) => transcribeWith(async (request, abort) => (env.client === null ? Promise.reject(new SpeechError(AiErrorCode.SpeechNotAvailable, "this host has no model client")) : env.client.transcribeWire(request as never, abort)), wav, language, model, signal)),
    });
    return this.speechState;
  }

  speechStatus(input: Parameters<IHost["speechStatus"]>[0]): SpeechStatusView {
    return hostSpeechStatus(this.speech(), input);
  }

  speechDownload(input: Parameters<IHost["speechDownload"]>[0]): ModelStatus {
    return hostSpeechDownload(this.speech(), input);
  }

  speechDownloadCancel(input: Parameters<IHost["speechDownloadCancel"]>[0]): ModelStatus {
    return hostSpeechDownloadCancel(this.speech(), input);
  }

  speechModelRemove(input: Parameters<IHost["speechModelRemove"]>[0]): Promise<ModelStatus> {
    return hostSpeechModelRemove(this.speech(), input);
  }

  speechStart(input: Parameters<IHost["speechStart"]>[0]): ReturnType<IHost["speechStart"]> {
    return hostSpeechStart(this.speech(), input);
  }

  speechAudio(input: Parameters<IHost["speechAudio"]>[0]): ReturnType<IHost["speechAudio"]> {
    return hostSpeechAudio(this.speech(), input);
  }

  speechStop(input: Parameters<IHost["speechStop"]>[0]): ReturnType<IHost["speechStop"]> {
    return hostSpeechStop(this.speech(), input);
  }

  speechFollow(input: Parameters<IHost["speechFollow"]>[0]): ReturnType<IHost["speechFollow"]> {
    return hostSpeechFollow(this.speech(), input);
  }

  speechConsent(input: Parameters<IHost["speechConsent"]>[0]): ReturnType<IHost["speechConsent"]> {
    return hostSpeechConsent(this.speech(), input);
  }

  listBrowserProfiles(): Promise<{ readonly items: readonly BrowserProfileView[] }> {
    return listBrowserProfiles(this);
  }

  getBrowserProfile(idOrName: string): Promise<{ readonly profile: BrowserProfileView }> {
    return getBrowserProfile(this, idOrName);
  }

  putBrowserProfile(input: PutBrowserProfileInput): Promise<{ readonly profile: BrowserProfileView }> {
    return putBrowserProfile(this, input);
  }

  deleteBrowserProfile(profileId: string, caller?: AiCaller): Promise<{ readonly removed: boolean }> {
    return deleteBrowserProfile(this, profileId, caller);
  }

  listComputerProfiles(): Promise<{ readonly items: readonly ComputerProfileView[] }> {
    return listComputerProfiles(this);
  }

  getComputerProfile(idOrName: string): Promise<{ readonly profile: ComputerProfileView }> {
    return getComputerProfile(this, idOrName);
  }

  putComputerProfile(input: PutComputerProfileInput): Promise<{ readonly profile: ComputerProfileView }> {
    return putComputerProfile(this, input);
  }

  deleteComputerProfile(profileId: string, caller?: AiCaller): Promise<{ readonly removed: boolean }> {
    return deleteComputerProfile(this, profileId, caller);
  }

  listPlugins(): { readonly items: readonly PluginListed[] } {
    return listPlugins(this);
  }

  listUi(holds?: HoldsScope, options?: UiListOptions): UiList {
    return listUi(this, holds, options);
  }

  setPluginEnabled = (input: { readonly id: string; readonly enabled: boolean }) => setPluginEnabled(this, input);
  resetPlugin = (input: { readonly id: string }) => resetPlugin(this, input);
  approvePluginGrant = (input: Parameters<typeof approvePluginGrant>[1]) => approvePluginGrant(this, input);
  denyPluginGrant = (input: Parameters<typeof denyPluginGrant>[1]) => denyPluginGrant(this, input);
  revokePluginGrant = (input: Parameters<typeof revokePluginGrant>[1]) => revokePluginGrant(this, input);
  killPlugin = (id: string, actor: string) => killPluginNow(this, id, actor);
  setSafeMode = (enabled: boolean, actor: string) => setSafeModeNow(this, enabled, actor);
  setGlobalKill = (enabled: boolean, actor: string) => setGlobalKillNow(this, enabled, actor);
  killPluginFor = (input: Parameters<typeof killPlugin>[1]) => killPlugin(this, input);
  listPluginAudit = (input: Parameters<typeof listPluginAudit>[1]) => listPluginAudit(this, input);
  setSafeModeFor = (input: Parameters<typeof setSafeMode>[1]) => setSafeMode(this, input);
  setGlobalKillFor = (input: Parameters<typeof setGlobalKillFlag>[1]) => setGlobalKillFlag(this, input);
  async withGrantStore<T>(work: (store: IGrantStore) => Promise<T>): Promise<T | undefined> {
    return this.kernel.root.get("storage") === undefined ? undefined : await this.withCurrentEnv((env) => work((env.uow as unknown as { pluginGrants: IGrantStore }).pluginGrants), "host.grant_store");
  }
  removeUiPlugin = (input: Parameters<typeof removeUiPlugin>[1], caller: Parameters<typeof removeUiPlugin>[2]) => removeUiPlugin(this, input, caller);
  listUiPlugins = () => listUiPlugins(this.uiPlugins);
  validateUiPlugin = (source: Parameters<typeof validateUiPlugin>[0]) => validateUiPlugin(source, this.uiPlugins);
  installUiPlugin = (input: Parameters<typeof installUiPlugin>[1], caller: Parameters<typeof installUiPlugin>[2]) => installUiPlugin(this, input, caller);
  setUiPluginStatus = (input: Parameters<typeof setUiPluginStatus>[1], caller: Parameters<typeof setUiPluginStatus>[2]) => setUiPluginStatus(this, input, caller);
  restoreUiPlugin = (input: Parameters<typeof restoreUiPlugin>[1], caller: Parameters<typeof restoreUiPlugin>[2]) => restoreUiPlugin(this, input, caller);
  filesTree(input: FilesTreeInput): Promise<FilesTreeOutput> {
    return filesTree(this, input);
  }
  filesView(input: FilesViewInput): Promise<FilesViewOutput> {
    return filesView(this, input);
  }
  filesFind(input: FilesFindInput): Promise<FilesFindOutput> {
    return filesFind(this, input);
  }

  turnChangesList(input: TurnChangesInput): Promise<TurnChangesListOutput> {
    return turnChangesList(this, input);
  }

  turnChangesDiff(input: TurnChangesDiffInput): Promise<TurnChangesDiffOutput> {
    return turnChangesDiff(this, input);
  }

  turnChangesUndo(input: TurnChangesUndoInput): Promise<TurnChangesUndoOutput> {
    return turnChangesUndo(this, input);
  }

  branchChangesList(input: TurnChangesInput): Promise<BranchChangesListOutput> {
    return branchChangesList(this, input);
  }

  branchChangesDiff(input: TurnChangesInput & { readonly path: string; readonly repo?: string | undefined }): Promise<BranchChangesDiffOutput> {
    return branchChangesDiff(this, input);
  }

  branchesList(input: BranchesInput): Promise<BranchesListOutput> {
    return branchesList(this, input);
  }

  branchesHistory(input: BranchesInput): Promise<BranchHistory> {
    return branchesHistory(this, input);
  }

  branchesSwitch(input: BranchesSwitchInput): Promise<RepoBranches> {
    return branchesSwitch(this, input);
  }

  projectBranchesList(input: ProjectBranchesInput): Promise<BranchesListOutput> {
    return projectBranchesList(this, input);
  }

  projectBranchesHistory(input: ProjectBranchesInput): Promise<BranchHistory> {
    return projectBranchesHistory(this, input);
  }

  projectBranchesSwitch(input: ProjectBranchesSwitchInput): Promise<RepoBranches> {
    return projectBranchesSwitch(this, input);
  }

  get configuredModel(): string | undefined {
    return this.options.agent?.model;
  }

  gitStatus(input: GitStatusInput) { return gitStatus(this, input); }
  gitDiff(input: GitDiffInput) { return gitDiff(this, input); }
  gitStage(input: GitPathsInput) { return gitStage(this, input); }
  gitUnstage(input: GitPathsInput) { return gitUnstage(this, input); }
  gitDiscard(input: GitDiscardInput) { return gitDiscard(this, input); }
  gitCommit(input: GitCommitInput) { return gitCommit(this, input); }
  gitSync(input: GitSyncInput) { return gitSync(this, input); }
  gitCreateBranch(input: GitCreateBranchInput) { return gitCreateBranch(this, input); }
  gitCommitMessage(input: GitCommitMessageInput) { return gitCommitMessage(this, input); }
  gitPrCurrent(input: GitPrBase) { return gitPrCurrent(this, input); }
  gitPrChecks(input: GitPrNumberInput) { return gitPrChecks(this, input); }
  gitPrDetail(input: GitPrNumberInput) { return gitPrDetail(this, input); }
  gitPrWatch(input: GitPrWatchInput) { return gitPrWatch(this, input); }
  gitPrUnwatch(input: GitPrWatchInput) { return gitPrUnwatch(this, input); }
  gitPrComments(input: GitPrNumberInput) { return gitPrComments(this, input); }
  gitPrCreate(input: GitPrCreateInput) { return gitPrCreate(this, input); }
  gitPrUpdateBranch(input: GitPrNumberInput) { return gitPrUpdateBranch(this, input); }
  gitPrMerge(input: GitPrMergeInput) { return gitPrMerge(this, input); }
  gitPrComment(input: GitPrCommentInput) { return gitPrComment(this, input); }
  gitPrResolveThread(input: GitPrResolveInput) { return gitPrResolveThread(this, input); }
  gitIssuesList(input: GitIssuesListInput) { return gitIssuesList(this, input); }
  gitIssuesGet(input: GitIssuesGetInput) { return gitIssuesGet(this, input); }
  gitIssuesComments(input: GitIssuesCommentsInput) { return gitIssuesComments(this, input); }

  async sessionGitFolders(sessionId: string, uow?: ISessionUnitOfWork): Promise<readonly string[]> {
    const session = uow === undefined ? await this.withEnv((env) => env.uow.sessions.get(sessionId)) : await uow.sessions.get(sessionId);
    const bound = session === null ? null : uow === undefined ? await this.bindings.refresh(session) : await loadBinding(uow, session);
    if (bound !== null) {
      const repos = bound.repos.flatMap((repo) => (repo.kind === ProjectRepoKind.Git ? [repoPathOf(repo)] : []));
      const rootIsRepo = bound.workspace === null && existsSync(join(bound.folder, ".git")) && !repos.some((repo) => samePath(repo, bound.folder));
      return rootIsRepo ? [bound.folder, ...repos] : repos;
    }
    return (await this.sessionReach(sessionId, uow)).map((folder) => folder.path);
  }

  async sessionReach(sessionId: string, uow?: ISessionUnitOfWork): Promise<readonly WorkspaceFolder[]> {
    const session = uow === undefined ? await this.withEnv((env) => env.uow.sessions.get(sessionId)) : await uow.sessions.get(sessionId);
    if (session === null) {
      return [];
    }
    const bound = uow === undefined ? await this.bindings.refresh(session) : await loadBinding(uow, session);
    if (bound === null) {
      return await this.bindings.chats.refresh(session, uow);
    }
    this.bindings.chats.drop(sessionId);
    const repos = bound.repos.map((repo) => ({ path: repo.path, access: repo.access }));
    const references = this.bindings.referencesOf(sessionId).map((path) => ({ path, access: WorkspaceAccess.Ask }));
    return sessionReach({ projectBound: true, projectFolders: [...repos, ...references], chatList: [], projectFoldersEnabled: false, chatProjectRepos: [] });
  }

  readonly snapshots: TurnSnapshots | null;

  async snapshotFolder(sessionId: string): Promise<string | null> {
    const session = await this.withEnv((env) => env.uow.sessions.get(sessionId));
    if (session === null) {
      return null;
    }
    const bound = await this.bindings.refresh(session);
    if (bound !== null) {
      return bound.folder;
    }
    const folder = sessionWorkspace(this.kernel.root, session.id);
    if (folder !== null) {
      mkdirSync(folder, { recursive: true });
    }
    return folder;
  }
  /** The git repos whose changes a turn is diffed in, and how the agent works in them: the task folder's worktrees, or, for a project session with no task folder, the linked git repos it edits in place (view only). Undo and the branch view use `taskFolderRepos` only. */
  async trackedRepos(sessionId: string): Promise<TrackedRepos> {
    const session = await this.withEnv((env) => env.uow.sessions.get(sessionId));
    const bound = session === null ? null : await this.bindings.refresh(session);
    if (bound === null) {
      return { mode: RepoMode.Worktree, repos: [] };
    }
    if (bound.workspace !== null) {
      return { mode: RepoMode.Worktree, repos: bound.repos.flatMap((repo) => (repo.worktree !== null && repo.worktree !== undefined && repo.kind === ProjectRepoKind.Git ? [repo.worktree] : [])) };
    }
    return { mode: RepoMode.InPlace, repos: bound.repos.flatMap((repo) => (repo.kind === ProjectRepoKind.Git ? [repo.path] : [])) };
  }
  async taskFolderRepos(sessionId: string): Promise<readonly string[]> {
    const tracked = await this.trackedRepos(sessionId);
    return tracked.mode === RepoMode.Worktree ? tracked.repos : [];
  }

  listUiSlots(): ReturnType<typeof listUiSlots> {
    return listUiSlots();
  }

  listMcpServers(): { readonly items: readonly McpServerListed[] } {
    return listMcpServers(this);
  }

  connectMcpServer(input: ConnectMcpInput): Promise<McpServerListed> {
    return connectMcpServer(this, input);
  }

  disconnectMcpServer(serverId: string): Promise<McpServerListed> {
    return disconnectMcpServer(this, serverId);
  }

  setMcpServerLoading(serverId: string, loading: McpLoading): Promise<McpServerListed> {
    return setMcpServerLoading(this, serverId, loading);
  }

  removeMcpServer(serverId: string): Promise<{ readonly version: number | null }> {
    return removeMcpServer(this, serverId);
  }

  attachSessionMcpServers(input: { readonly caller: AiCaller; readonly sessionId: string; readonly servers: readonly SessionMcpServerInput[] }): Promise<{ readonly items: readonly McpServerListed[] }> {
    return attachSessionMcpServers(this, input);
  }

  detachSessionMcpServers(input: { readonly caller: AiCaller; readonly sessionId: string }): Promise<{ readonly removed: readonly string[] }> {
    return detachSessionMcpServers(this, input);
  }

  marketplaceList(): IMarketplaceListed {
    return marketplaceList(this);
  }

  marketplaceInspect(input: { readonly kind: MarketplaceKind; readonly ref: string }): Promise<IMarketplaceInspected> {
    return marketplaceInspect(this, input);
  }

  marketplaceAdd(input: MarketplaceCall): Promise<IMarketplaceDone> {
    return marketplaceAdd(this, input);
  }

  marketplaceUpdate(input: MarketplaceCall): Promise<IMarketplaceDone> {
    return marketplaceUpdate(this, input);
  }

  marketplaceRemove(input: Omit<MarketplaceCall, "trusted">): IMarketplaceDone {
    return marketplaceRemove(this, input);
  }

  marketplaceSetEnabled(input: { readonly ref: string; readonly enabled: boolean; readonly scope?: Scope }): IMarketplaceDone | Promise<IMarketplaceDone> {
    return marketplaceSetEnabled(this, input);
  }

  communityCatalogueList = (input: { readonly query?: string }) => pluginsCatalogueList(this, input);
  communityInspect = (input: { readonly id: string; readonly version?: string }) => inspectCommunity(this, input);
  communityInstall = (input: { readonly id: string; readonly version?: string; readonly sha256?: string; readonly trusted?: boolean }) => installCommunity(this, input);
  communityUpdateCheck = (input: { readonly id: string }) => checkCommunityUpdate(this, input);
  communityUpdate = (input: { readonly id: string; readonly trusted?: boolean }) => updateCommunity(this, input);
  communityAddUrl = (input: { readonly url: string; readonly version?: string; readonly sha256?: string; readonly trusted?: boolean }) => addCommunityUrl(this, input);
  communityUninstall = (input: { readonly id: string }) => uninstallCommunity(this, input);
  communityGateGet = () => communityGateGet(this);
  communityGateSet = (input: Parameters<typeof communityGateSet>[1]) => communityGateSet(this, input);

  marketplaceUpload(input: { readonly name: string; readonly data: Uint8Array }): IMarketplaceUploaded {
    return marketplaceUpload(this, input);
  }
}

class HostDictationPortService extends Service implements IDictationPort {
  constructor(ctx: Context, private readonly port: IDictationPort) {
    super(ctx, "dictationPort");
  }
  subscribe(listener: (utterance: IDictationUtterance) => void): () => void {
    return this.port.subscribe(listener);
  }
  isListening(): boolean {
    return this.port.isListening();
  }
  stop(): Promise<void> {
    return this.port.stop();
  }
}
