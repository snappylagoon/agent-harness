import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { runGitAsync, samePath } from "@agent-harness/plugin-projects";
import type { GitRunnerLike } from "@agent-harness/plugin-projects";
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
import { AiAgentConfigSchema, aiAgentConfigOverriddenBy, AiToolUnion, aiToolListEverything } from "@agent-harness/agent";
import * as automationCatalogue from "@agent-harness/sessions/services";
import { type AutomationScriptDocument, type AutomationScriptSummary } from "@agent-harness/sessions";
import { ensureProjectOrchestrator } from "@agent-harness/sessions/services";
import type { EnsureProjectOrchestratorOutput } from "@agent-harness/sessions/services";

import { HookDispatcher } from "@agent-harness/agent";
import { DEFAULT_MAX_RUNNING_DELEGATES } from "@agent-harness/agent";
import type { HookInput } from "@agent-harness/agent";
import { SessionHookActions } from "./SessionHookActions";
import { AsyncLock } from "@agent-harness/core/Async";
import { HookEvent, TurnHooks } from "@agent-harness/agent";
import { AiCallerKind, AiCallerSchema, AiErrorCode, HostLoop, LineageKind, LineageOrigin, ProjectRepoKind, TerminalOpener, type McpLoading, type ProjectRole, type AgentDefinition, type AiCaller, type AiClient, type LocalTranscriber, type AgentTerminalPort, type ComputerActionReceipt, type ComputerTargetReason, type ComputerControllerRequest } from "@agent-harness/core";
import { SEAM_KEYS, SAFE_MODE_ENV, Service, bootHarness, liveClock, loadPluginsConfig } from "@agent-harness/kernel";
import type { Context, IDelegateOptions, IDictationPort, IDictationUtterance, IKernel, IPluginRowInput } from "@agent-harness/kernel";
import { registryAgent, registryPromptSource, type IRegistryAgentSpec } from "@agent-harness/plugin-agent";
import { AuthError } from "@agent-harness/plugin-auth";
import type { AuthAuditEvent, AuthPluginOptions, AuthService } from "@agent-harness/plugin-auth";
import { registryClient } from "@agent-harness/plugin-providers";
import type { CouncilPort } from "@agent-harness/plugin-council";
import { councilPort } from "./CouncilPort";
import { AccountUsageState } from "./methods/AccountUsage";
import type { AccountUsageRow } from "@agent-harness/protocol";
import type { AccessOptions } from "@agent-harness/plugin-seams/Access";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { ProjectTeam } from "@agent-harness/sessions/services";
import { ProjectRoleIndex } from "./methods/SessionAccess";
import type { IMarketplaceDone, IMarketplaceInspected, IMarketplaceListed, IMarketplaceUploaded, MarketplaceKind, Scope } from "@agent-harness/plugin-marketplace";
import { liveEmbedding } from "@agent-harness/plugin-seams/Embedding";
import type { EmbeddingOptions } from "@agent-harness/plugin-seams/Embedding";
import { liveExtractors } from "@agent-harness/plugin-seams/Extractors";
import type { ExtractorsService } from "@agent-harness/plugin-seams/Extractors";
import { liveFiles } from "@agent-harness/plugin-seams/Files";
import type { FilesPluginOptions, FilesService } from "@agent-harness/plugin-seams/Files";
import { forwardRegistryChanges } from "./ConfigHooks";
import { HarnessesState, hostHarnessesInstall, hostHarnessesModels, hostHarnessesSignIn, hostHarnessesStatus } from "./methods/Harnesses";
import type { HarnessModelList } from "@agent-harness/harnesses";
import type { HarnessStatusView, HarnessesOptions, InstallResult, SignInResult } from "./methods/Harnesses";
import { hostLookupSource } from "./HookLookups";
import { mountPluginHooks } from "./PluginHooks";
import { pluginDelegateOptions } from "./PluginDelegates";
import { pluginTurnTools } from "./PluginTurnTools";
import type { PluggedTools } from "./PluginTurnTools";
import { SpeechError, SpeechState, hostSpeechAudio, hostSpeechConsent, hostSpeechDownload, hostSpeechDownloadCancel, hostSpeechFollow, hostSpeechModelRemove, hostSpeechStart, hostSpeechStatus, hostSpeechStop, transcribeWith } from "./methods/Speech";
import type { ModelStatus, SpeechOptions, SpeechSessionOptions, SpeechStatusView, SpeechStreamItem } from "./methods/Speech";
import { getPrompt, listPrompts, promptsApplier, resetPrompt, setPrompt } from "./methods/Prompts";
import type { PromptDetailed, PromptListed, PromptWrittenView } from "./methods/Prompts";
import { countTokens } from "./methods/Tokens";
import type { TokensCounted } from "./methods/Tokens";
import { modelCatalogueApply, modelCatalogueRead, modelCatalogueTest } from "./methods/ModelCatalogue";
import type { ModelCatalogueRowView, ModelCatalogueTestView, ModelCatalogueView } from "./methods/ModelCatalogue";
import { agentsApplier, deleteAgent, exportAgentOf, exportSkillOf, getAgent, importAgent, listAgents, saveAgent } from "./methods/Agents";
import type { AgentDetailed, AgentListed, ExportAgentOutput, ExportSkillOutput, ImportAgentInput, ImportAgentOutput, SaveAgentInput, SaveAgentOutput } from "./methods/Agents";
import { HostVersions, diffVersionsOf, getVersionOf, listVersionsOf, purgeVersionOf, restoreVersionOf, versionKeysOf, versionsOf } from "./methods/Versions";
import type { RestoreVersionHostInput, VersionKeysPage, VersionListPage } from "./methods/Versions";
import { deleteCommand, exportCommand, getCommand, importCommand, saveCommand } from "./methods/CommandFiles";
import type { CommandCallerInput, CommandDetailed, ImportCommandOutput, SaveCommandInput } from "./methods/CommandFiles";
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
import { branchChangesDiff, branchChangesList } from "./methods/BranchChanges";
import { branchesList, branchesSwitch, projectBranchesList, projectBranchesSwitch } from "./methods/Branches";
import type { BranchesInput, BranchesListOutput, BranchesSwitchInput, ProjectBranchesInput, ProjectBranchesSwitchInput, RepoBranches } from "./methods/Branches";
import type { BranchChangesDiffOutput, BranchChangesListOutput } from "./methods/BranchChanges";
import { startTurnSnapshots, turnChangesDiff, turnChangesList, turnChangesUndo } from "./methods/TurnChanges";
import type { TurnChangesDiffInput, TurnChangesDiffOutput, TurnChangesInput, TurnChangesListOutput, TurnChangesUndoInput, TurnChangesUndoOutput } from "./methods/TurnChanges";
import { createTurnSnapshots } from "./Snapshots";
import type { TurnSnapshots } from "./Snapshots";
import type { FilesTreeInput, FilesTreeOutput } from "./methods/FilesTree";
import type { FilesViewInput, FilesViewOutput } from "./methods/FilesView";
import type { FilesFindInput, FilesFindOutput } from "./methods/FilesFind";
import { PLUGIN_OVERRIDES_ENV, PluginOverrides, readPluginOverrides, rowsWithPluginOverrides } from "./methods/PluginOverrides";
import { resetPlugin, setPluginEnabled } from "./methods/PluginsManage";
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
import { runningChildren } from "@agent-harness/sessions/RunningChildren";
import { ProjectBindings, loadBinding, projectHarnessCwd, repoPathOf } from "./ProjectBinding";
import { hostCommentIssue, hostCreateIssue, hostGetIssue, hostListIssueEvents, hostListIssues, hostUpdateIssue } from "./methods/Issues";
import * as pluginData from "./methods/PluginData";
import type { PluginDataBatchOpInput, PluginDataSchemaView } from "./methods/PluginData";
import type { PluginCollectionSummary } from "@agent-harness/plugin-data";
import type { PluginRecord } from "@agent-harness/sessions";
import { hostCreateSelfEditJob, hostGetSelfEditJob, hostCancelSelfEditJob, hostRetrySelfEditJob } from "./methods/SelfEdit";
import type { SelfEditCallerInput } from "./methods/SelfEdit";
import type { FolderScope } from "@agent-harness/core";
import { WorkspaceAccess, sessionReach, workspaceFolderStore } from "@agent-harness/agent";
import type { WorkspaceFolder } from "@agent-harness/agent";
import type { HarnessId } from "@agent-harness/core";
import type { CreateSelfEditInput } from "@agent-harness/core";
import type { SelfEditJob } from "@agent-harness/core";
import type { SelfEditCommandInput } from "@agent-harness/sessions/services";
import type { CallerInput as IssueCaller } from "./methods/Issues";
import type { CreateIssueInput, IssueView, ListIssuesInput, UpdateIssueInput } from "@agent-harness/sessions/services";
import { removeSessionToolOutput, sweepToolOutput } from "./ToolOutput";
import { rowsWithCommands, rowsWithFolders, rowsWithPrompts, rowsWithSessionHooks, rowsWithToolOutput, rowsWithWorkspaces, sessionShell, sessionWorkspace, workspaceSkill } from "./Workspace";
import {
  hostAddProject,
  hostAddProjectPerson,
  hostAddProjectRepo,
  hostCreateProject,
  hostCreateProjectWorkspace,
  hostGetProject,
  hostGetSessionProject,
  hostApproveProjectWorkspaceSetup,
  hostRecreateProjectWorkspace,
  hostUnbindSessionProject,
  hostListProjectPeople,
  hostListProjectRepos,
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
import type { CallerInput as ProjectCaller, SessionProjectView } from "./methods/Projects";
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
import { envOnlyStore, liveAllowsPlaintext, liveRedactor, liveSecrets, scanRows, scrubPatterns } from "@agent-harness/plugin-secrets";
import type { SecretsPluginOptions } from "@agent-harness/plugin-secrets";
import type { IAiRedactor } from "@agent-harness/agent";
import type { ISecretStore } from "@agent-harness/sessions/secrets/SecretStore";
import type { TraceStoreOptions } from "@agent-harness/plugin-seams/TraceStore";
import { storageOf } from "@agent-harness/plugin-storage/Storage";
import type { StorageService } from "@agent-harness/plugin-storage/Storage";
import { graphKind } from "@agent-harness/sessions/graphs/index";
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
import { DEFAULT_PROJECT_AGENT, boundAgentOverlay, catalogDelegates, catalogLeadOf, missingOf, toolsOfOverlay } from "./BoundAgent";
import type { AgentOverlayFor } from "./BoundAgent";
import { MemoryTurnFeed, type ITurnFeed, type MemoryTurnFeedOptions } from "@agent-harness/sessions/Feed";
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
  drainBackground,
  deleteSession,
  deleteSessionFile,
  listSessionFiles,
  readSessionFile,
  releaseFileBlobs,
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
  type GetTranscriptOutput,
  type ListAllSessionsInput,
  type ListSessionSummariesInput,
  type ListSessionSummariesOutput,
  type ListSessionsOutput,
  type ListSubAgentSessionsInput,
  type SubAgentSession,
  type DelegateSession,
  type ListDelegatesInput,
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
import { recoverStaleTurns } from "@agent-harness/sessions/services/SessionRecovery";
import { DEFAULT_SUBAGENT_TTL_SECONDS } from "@agent-harness/sessions";
import { archiveExpiredSubAgents } from "@agent-harness/sessions/services";
import { agentBindingHistory, bindAgent, getAgentBinding, unbindAgent } from "./methods/SessionAgents";
import type { BindSessionAgentInput, BindSessionAgentOutput, GetSessionAgentInput, GetSessionAgentOutput, UnbindSessionAgentOutput } from "./methods/SessionAgents";
import type { GenerateInput, GenerateOutput } from "@agent-harness/sessions/services/SessionGeneration";
import { readSessionHistory } from "@agent-harness/sessions/services/SessionHistoryRead";
import type { ReadSessionHistoryInput, ReadSessionHistoryResult } from "@agent-harness/sessions/services/SessionHistoryRead";
import type { SearchSessionHistoryInput, SessionHistoryResult } from "@agent-harness/sessions/services/SessionHistorySearch";
import type { CreateSessionInput, CreateSessionOutput, DeleteSessionInput, DeleteSessionOutput } from "@agent-harness/sessions/services/Sessions";
import type { IAuthCredential, IAuthRefusal, IAuthResult, ITokenLimits } from "@agent-harness/sessions/auth/Authenticator";
import { seedSessionTypes } from "@agent-harness/sessions/services/SessionSeed";
import { executeNextTurn } from "@agent-harness/sessions/services/SessionTurns";
import type { TurnWakeups } from "@agent-harness/sessions/Wakeups";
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
import { lazyUnit } from "@agent-harness/storage/LazyUnit";
import { NestedLeaseError } from "@agent-harness/storage/orm/mikro/Unit";
import type { ReadingSink } from "@agent-harness/sessions";
import { createDbSecretProvider, defaultMasterKey, deleteSecret, listSecrets, rotateDataKey, rotateMasterKey, setSecret } from "@agent-harness/plugin-secrets/Db";
import type { DeleteSecretInput, ListSecretsInput, MasterKeyFn, RotateDataKeyOutput, RotateMasterKeyInput, RotateMasterKeyOutput, SecretListing, SetSecretInput } from "@agent-harness/plugin-secrets/Db";

import { buildReport } from "./Doctor";
import type { MethodsContext } from "./methods/Context";
import { editFeedbackOf, getFeedbackOf, rateFeedbackOf, removeFeedbackOf } from "./methods/Feedback";
import type { HostEditFeedbackInput, HostFeedbackRemoved, HostFeedbackWritten, HostGetFeedbackInput, HostRateFeedbackInput, HostRemoveFeedbackInput, GetFeedbackOutput } from "./methods/Feedback";
import { meterReaderOf } from "./methods/MeterReader";
import type { MeterReading } from "./MeterNote";
import { branchFromMessageOf, getSessionOf, getTranscriptOf, listDelegateSessionsOf, markSessionSeenOf, listSessionsOf, listSubAgentSessionsOf, listSummariesOf, listTimelinesOf, measureContextOf, startEditOf, startRegenerateOf, updateSessionOf } from "./methods/Sessions";
import type { HostStartAnswerAgainOutput, HostStartEditInput, HostStartRegenerateInput } from "./methods/Sessions";
import type { IDoctorInput, IDoctorSecrets, IHostReport } from "./Doctor";
import { liveSessionEnv } from "./Env";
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
import { NOTIFICATION_PREFERENCES_ENV, answerSelfEditFor, dismissOf, filePreferences, listNotificationsOf, markSeenOf, mergePreferences, startNotificationService, watchPresenceFor } from "./methods/Notifications";
import type { AnswerSelfEditInput, DismissNotificationsInput, ListNotificationsInput, ListNotificationsOutput, MarkNotificationsSeenInput, PresenceInput, PresenceWatchItem, WatchPresenceInput } from "./methods/Notifications";
import { Presence } from "@agent-harness/notifications";
import type { NotificationPreferences, NotificationService, PreferencesStore } from "@agent-harness/notifications";
import type { EventsOptions, ReadEventsInput, ReadEventsOutput } from "./methods/Events";
import * as webhookMethods from "./methods/Webhooks";
import type { CreateInboundHookInput, CreateInboundHookOutput, InboundHookWire, ReceiveWebhookInput, ReceiveWebhookOutput } from "./methods/Webhooks";
import type { CreateWebhookInput, CreateWebhookOutput, UpdateWebhookInput, WebhookDeliveriesInput, WebhookDeliveriesOutput, WebhookSubscriptionWire, WebhookDeliveryWire } from "./methods/Webhooks";
import * as pluginReactionMethods from "./methods/PluginReactions";
import type { CreatePluginReactionInput, CreatePluginReactionOutput, PluginReactionDeliveriesInput, PluginReactionDeliveryWire, PluginReactionWire, UpdatePluginReactionInput } from "./methods/PluginReactions";
import { createPluginReactionActions } from "./PluginReactionActions";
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
import type { TurnMethodsHost } from "./methods/Turns";
import { readSystemInfo } from "./SystemInfo";

const SEAMS = "@agent-harness/plugin-seams";
const AUTH_PLUGINS = "@agent-harness/plugin-auth";

/** How often the files loop collects, and how many blobs one tick takes. */
const DEFAULT_FILES_SECONDS = 600;

/** How often the change source reads on its own: only for a change another process made; this process's changes are pushed (`StoreChanges.ts`). */
const DEFAULT_FILES_BATCH = 100;
/** How long `dispose` waits for the turns running without a caller before it closes the store. */
const DETACHED_GRACE_MS = 10_000;
/** The label of the unit a turn runs in: `lease_wait` and `lease_held` lines name it. */
const TURN_UNIT_LABEL = "turn.execute";
/** What a unit of a store with one connection tells about the lease (a store with a connection per unit has no such methods). */
type LeaseAware = ISessionUnitOfWork & { readonly holdsLease?: () => boolean; readonly leaseHolder?: () => { readonly label: string } | null };

/** The agent every turn runs when the host is given no `agents` source: built from the registries, one definition. */
export type HostAgent = Omit<IRegistryAgentSpec, "commit" | "name"> & { readonly name?: string };

/** The git runner of the projects service. */
type ProjectGitRunner = GitRunnerLike;

/** The loops `start()` runs. `false` leaves one out. */
export type HostLoops = {
  /** Extract attached documents and embed what the journal and the extractions queued (turn edges, summaries, facts, file units). Never started while the embedding is `none` and no extractors are mounted. Default: every 30 s, and after each `withEnv`. */
  readonly embedding?: false | { readonly everySeconds?: number };
  /** Close turns that went quiet, and mark the jobs of a worker that is gone lost and deliver them (`recoverStaleTurns`), and archive the sub-agents finished for `subAgentTtlSeconds` (`archiveExpiredSubAgents`; 0 keeps them). Default: every 60 s, quiet for 300 s, sub-agents archived after 120 s. */
  readonly recovery?: false | { readonly everySeconds?: number; readonly idleSeconds?: number; readonly subAgentTtlSeconds?: number; readonly workerGone?: (workerId: string) => boolean | Promise<boolean> };
  /** Delete the blobs no live file references (`collectFileBlobs`). Never started while no file store is mounted. Default: every 600 s, 100 blobs a tick. */
  readonly files?: false | { readonly everySeconds?: number; readonly batch?: number };
  /** Claim and run the pending turns (`executeNextTurn`) under the host's worker name. Default: off (a request runs its own turn). */
  readonly turns?: false | { readonly everySeconds?: number; readonly perTick?: number };
};

export type HostOptions = {
  /** An already booted kernel (the host leaves it running on `dispose`), or ... */
  readonly kernel?: IKernel;
  /** ... a plugins file path, or its rows, to boot one (the host disposes it). */
  readonly plugins?: string | readonly IPluginRowInput[];
  /** The file of the person's overrides of the shipped plugin rows (default `AGENT_HARNESS_PLUGIN_OVERRIDES`; none: no override is kept). */
  readonly pluginOverrides?: string;
  /** The community plugin catalogue: a folder, `owner/repo` or a git URL with `community-plugins.json` at its root. Left out, the catalogue is empty. */
  readonly communityCatalogue?: string;
  /** Mount only the bundled plugins (safe mode). Default: on when `AGENT_HARNESS_SAFE_MODE=1` or the safe mode flag file beside the overrides file exists. */
  readonly safeMode?: boolean;
  /** The file of the notification preferences (default `AGENT_HARNESS_NOTIFICATION_PREFERENCES`; none: kept in memory). */
  readonly notificationPreferences?: string;
  /** Absolute path of the operator-owned session hook command configuration. */
  readonly sessionHookScripts?: string;
  /** Base for relative modules of `plugins`; default the working directory. */
  readonly baseUrl?: string;
  /** Modules the program already holds, by the specifier a plugins row (or a storage driver package) names; see `IBootConfig.modules`. Only with `plugins` (the host boots the kernel). */
  readonly modules?: Readonly<Record<string, object>>;
  /** This process's name: `env.worker`, and the `claimedBy` of the turns its loop claims. Default `<host name>-<pid>`. */
  readonly worker?: string;
  /** The worker name of the process this one replaces (a handover, docs/SELF_EDIT.md): on start one sweep closes its turns and marks its jobs `lost` at once, and `loops.recovery.workerGone` is true for it. Default: none (nothing changes). */
  readonly previousWorker?: string;
  /** The time `drain` reads (now, sleep): tests give a fake one. */
  readonly drainTiming?: DrainTiming;
  /**
   * Terminals (a shell on a pty, `terminals.*`, docs/HOST.md): off unless `enabled`. The desktop sidecar turns it on; a host others can reach must not.
   * Operator-only even when on.
   */
  readonly terminals?: TerminalsOptions;
  /** The tenant of the tools and calls that name none (default `default`); a session keeps its own. Mounts the `tenant` seam. */
  readonly tenant?: string;
  /** The embedding model (`"none"` or its setting); mounts the `embedding` seam. Default: the seam a plugins row provides, else none. */
  readonly embedding?: "none" | EmbeddingOptions;
  /** Where the bytes of attachments live: a store you built, or the options of a `files` row (`local`, `s3`, `memory`); mounts the `files` seam. Default: none (attachments are refused). */
  readonly files?: FilesPluginOptions;
  /** Who is calling: the authenticators that turn a bearer token into a caller (docs/AUTH.md): an `IAuth` you built, or the options of an `auth` row (`database`, `static`, `launch`, `pepperRef`); mounts the `auth` seam. Default: the seam a plugins row provides, else none (`host.authenticate` is refused `auth_not_configured`). */
  readonly auth?: AuthPluginOptions;
  /** The extractors that turn attached documents into text units: a `FileExtractors` you built, `true` for the shipped set (`defaultExtractors()`), or the options of the `extractors` row (`{ defaults, workerUrl, limits }`: a compiled program names where its worker landed, docs/COMPILED_BUILD.md); mounts the `extractors` seam. Default: the seam a plugins row provides, else none (attachments are not ingested). */
  readonly extractors?: FileExtractors | true | HostExtractorsRow;
  /** How secret references (`secret:env:NAME`) are resolved: a store you built, or the options of a `secrets` row (`providers`, `env`); mounts the `secrets` seam. Default: the seam a plugins row provides, else none (the `env` references of a plugin still resolve). */
  readonly secrets?: SecretsPluginOptions;
  /** Development only: a field that holds a secret may hold a plain value, not a `secret:` reference. Mounts the `secrets` seam (with the `secrets` option, or the `env` and `file` providers); `doctor` warns while it is on. Default false. */
  readonly allowPlaintextSecrets?: boolean;
  /** Who may do what; mounts the `access` seam. Default: owner-only. */
  readonly access?: AccessOptions["policy"];
  /**
   * The deployment setting `access.project_roles`: a project's viewers see the sessions bound to it, its editors also steer them, its owner administers them
   * (`ProjectTeam`). Default false: a session is its owner's alone. Ignored when `access` gives a policy of its own.
   */
  readonly projectRoles?: boolean;
  /** Hides free text before it is stored; mounts the `screen` seam. Default: none (free text is dropped). */
  readonly screen?: (text: string) => string;
  /** The local speech-to-text engine the `local` provider calls (`docs/AI_API.md`); mounts the `localTranscriber` seam. Disposed with the host (its `dispose`, when it has one, ends the engine child). Default: none (a local transcription answers `speech_not_available`). */
  readonly localTranscriber?: LocalTranscriber;
  /**
   * Dictation (`speech.*`, docs/DICTATION.md): the model manager of the local model, the data folder of the consent list and the phrase cutter's timings. Each phrase goes
   * through `AiClient.transcribe` to the model address of the session. Always present; `speech.status` says why dictation is not available.
   */
  readonly speech?: SpeechOptions;
  /** The subscription harness probe (`harnesses.status`, docs/HARNESSES.md): tests pass one with stub executables. Default: one on the process PATH, made at first use. */
  readonly harnesses?: HarnessesOptions;
  /** Hooks that react to, and at the guardrail points decide on, what every turn does (`docs/HOOKS.md`): a dispatcher you built and share, or the hooks to register on one. Default: none. */
  readonly hooks?: HookDispatcher | readonly HookInput[];
  /** The global kill of plugin hooks (docs/HOOKS.md): `false` runs no hook of a plugin that is not bundled and refuses its new registrations. Default: true. */
  readonly pluginHooks?: boolean;
  /** A folder for the traces of turns; mounts the `traceStore` seam. Default: no trace. */
  readonly trace?: TraceStoreOptions;
  /**
   * The base folder of the sessions' working folders (`<base>/<session id>`): the `workspaces` option of the built-in tools row, for a row
   * that sets neither `workspaces` nor `root`. Only with `plugins` (the host boots the kernel). Default: the row's, else the environment
   * variable `AGENT_HARNESS_WORKSPACES_DIR`, else `workspaces` in the working directory.
   */
  readonly workspaces?: string;
  /**
   * The file that keeps the folders a person gave the file tools besides each session's own (`{ folders: [{ path, access }] }`): the `foldersFile` option of the
   * built-in tools row that sets neither `foldersFile` nor `root`, and what `workspace.folders.*` change. Default: none, and the methods answer `workspace_folders_not_configured`.
   */
  readonly workspaceFolders?: string;
  /**
   * The folder that keeps the whole output of a `bash` command whose output was cut (`<dir>/<session id>/bash-*.txt`; the `spillDir` option of the built-in tools row): outside every working folder.
   * A session's folder goes with the session, files older than 7 days at `start()`. Default: none (a cut output is only cut).
   */
  readonly toolOutputDir?: string;
  /**
   * The folder of the per-turn snapshots of the sessions' working folders (`<dir>/<session id>.git`, hidden git repositories outside every working folder; docs/HOST.md, "Turn changes").
   * Default: none, and `turnChangesList` and the others answer `{ off: "disabled" }`.
   */
  readonly snapshotsDir?: string;
  /**
   * The projects base: the folder each project's own folder (`<base>/<slug>`) is made in. Default: the environment variable `AGENT_HARNESS_PROJECTS_DIR`, else `projects` in the working directory.
   * Resolved to an absolute path when the host is made.
   */
  readonly projects?: string;
  /** The git runner the projects methods use (default: the `git` executable). A test passes one that fails to prove the repo is then read from its `.git` files. */
  readonly projectsGit?: ProjectGitRunner;
  /**
   * The agent's system prompt, as files read at the start of every turn (docs/SYSTEM_PROMPT.md): `file` is the prompt the program ships, `dir` the person's folder, whose
   * `system_prompt.md` replaces it and whose `system_prompt.append.md` is added after. It goes before the agent's own `instructions`. Applies to the `agent` option's agent.
   */
  readonly systemPrompt?: SystemPromptSource;
  /**
   * The folder of the user's command files (`<app data>/commands`): the `directory` of every commands directory row that sets neither `directory` nor
   * `directories`. Only with `plugins` (the host boots the kernel). Also what `commands.save`, `delete`, `import` and `get` (`can_edit`) write and read:
   * without it they answer `commands_not_configured`. Default: the rows' own.
   */
  readonly commands?: string;
  /**
   * The folder of the operation prompt overrides, `<id>.md` each (`<app data>/prompts`): the `directory` of every prompts directory row that sets none, and what
   * `prompts.*` read and write. Made when the host opens (recursively) so the plugin finds it. Default: none, and the methods answer `prompts_not_configured`.
   */
  readonly promptsDir?: string;
  /** The one agent of every turn, from the registries; or ... */
  readonly agent?: HostAgent;
  /**
   * Offer the agents of the catalog (docs/AGENTS.md) to the model as delegates, each a tool named `agent_<id>` whose description is the agent's own.
   * A call runs a child session bound to the agent (role `delegate`). Default: off. Only with `agent`.
   */
  readonly catalogDelegates?: boolean;
  /** ... your own source (default: none, and a turn refuses `no_agent_source`). */
  readonly agents?: IAgentSource;
  /** `false`: keep no version history of the agents, prompts, skills and MCP servers (a no-op recorder; `versions.*` answers `versions_not_configured`). Default: kept in the store. */
  readonly versions?: false;
  /** Rule 3 of the computer action gate, the optional decider model (docs/COMPUTER.md). Default: none, so the decider is off and a write action the rules allow runs. */
  readonly computerDecider?: ComputerDeciderConfig;
  /** What only the native side knows (window list, elevation) for computer use; default none (docs/COMPUTER.md, "The window directory seam"). */
  readonly computerWindows?: ComputerWindowDirectory;
  /** How long a turn waits for the app to bind its computer controller before `no_controller` (milliseconds). Default 5000. */
  readonly computerBindWaitMs?: number;
  /** The agent ref of a session made through `host.createSession` with none: by session type, then `default`, then `agent`. */
  readonly sessionAgents?: SessionAgents;
  /** Seconds. Defaults: a cancel is looked for every 2 s, a running turn notes it is alive every 15 s (0: never). */
  readonly polling?: { readonly cancelSeconds?: number; readonly heartbeatSeconds?: number };
  readonly feed?: ITurnFeed | null;
  /**
   * What a server needs to follow turns (`followTurn`): an in-process feed (`MemoryTurnFeed`) when `feed` is not given, and the trace store
   * a turn run by another process, or one the feed let go of, is read from (`trace`; none when left out: only turns run in this process can
   * then be followed). `true` is the defaults. Off by default: `feed` stays null and no trace is kept unless the options above say so.
   */
  readonly following?: true | { readonly feed?: MemoryTurnFeedOptions; readonly trace?: TraceStoreOptions };
  readonly wakeups?: TurnWakeups | null;
  readonly onRequestExpired?: SessionEnv["onRequestExpired"];
  /** Told of an edit lease taken or ended, and of a queued message promoted or edited (`request.edit_started`, `request.edit_ended`, `request.promoted`, `request.updated`). */
  readonly onQueueEvent?: SessionEnv["onQueueEvent"];
  /** How long one memory search may take, in seconds (the search default when left out). */
  readonly searchTimeoutSeconds?: number;
  /** Seed the default session types when the host opens (default true). */
  readonly seedSessionTypes?: boolean;
  readonly loops?: HostLoops;
  /** The master key of the encrypted secret store (`secret:db:`): 32 bytes as bytes, hex or base64. Default: the environment variable `AGENT_HARNESS_MASTER_KEY`. Missing or malformed, the store refuses `secret_store_unavailable`. */
  readonly secretMasterKey?: MasterKeyFn;
  /**
   * Outbound webhooks (docs/WEBHOOKS.md). `allowHttpLoopback` lets a subscription use `http://` to a loopback address (default false: https to public addresses only).
   * `fetch`, `resolver`, `now`, `random` and `consumerOptions` are for tests. Signing secrets need the `secrets` option and a master key.
   */
  readonly webhooks?: {
    readonly allowHttpLoopback?: boolean;
    readonly fetch?: FetchLike;
    readonly resolver?: Resolver;
    readonly now?: () => number;
    readonly random?: WebhookServiceOptions["random"];
    readonly consumerOptions?: WebhookServiceOptions["consumerOptions"];
  };
  /** Told of every tick and every failure of a loop. */
  readonly onEvent?: (event: HostEvent) => void;
};

/** The tenant is the host's when the call names none. */
export type HostSetSecretInput = Omit<SetSecretInput, "tenant"> & { readonly tenant?: string };
export type HostDeleteSecretInput = Omit<DeleteSecretInput, "tenant"> & { readonly tenant?: string };
export type HostListSecretsInput = Omit<ListSecretsInput, "tenant"> & { readonly tenant?: string };
/** Rotate the master key (re-wrap every data key), the tenant's data key (re-encrypt its secrets), or both (master first). */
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
  /** The embedding model, or `none`. */
  readonly embedding: string;
  readonly tenant: string;
  /** The kind of the file store (`local`, `s3`, `memory`, ...), or `none`. */
  readonly files: string;
  /** The kind of the extractors (`default`, `custom`, `empty`), or `none`. */
  readonly extractors: string;
  /** The authenticators in the order they are tried (`launch`, `static`, `database`), joined by commas, or `none`. */
  readonly auth: string;
  /** Each seam and who provides it (a plugin row id), or `default`. */
  readonly seams: Readonly<Record<string, string>>;
  readonly loops: readonly string[];
  /** Whether the host runs terminals (`terminals.enabled`). */
  readonly terminals: boolean;
}

export interface IHost {
  readonly councilPort: CouncilPort;
  /** Private native relay injection; no credential and no ordinary catalogue lifecycle setter. */
  readonly browserAutomationRelay: HostBrowserAutomationRelay;
  /** Private native relay of computer use (the controller reference only; no public grant methods yet). */
  readonly computerAutomationRelay: HostComputerAutomationRelay;
  /** The app binds its native computer controller (the controller reference only). Refused while a window is retained for another controller. */
  bindComputerController(input: { caller: AiCaller; controllerInstanceId: string; controllerEpoch: number }): Promise<Record<string, never>>;
  /** Unbind the controller of `controllerInstanceId`. An instance that is not the bound one changes nothing. */
  unbindComputerController(input: { caller: AiCaller; controllerInstanceId: string }): Promise<Record<string, never>>;
  pendingComputerActions(input: { caller: AiCaller; sessionId: string; limit?: number }): ReturnType<typeof automationCatalogue.pendingComputerActions>;
  claimComputerAction(input: { caller: AiCaller; actionId: string; controllerInstanceId: string; controllerEpoch: number }): Promise<ComputerControllerRequest | null>;
  /** The bound controller uploads the PNG of a screenshot action (base64); it is verified against the receipt before it is kept. */
  uploadComputerCapture(input: { caller: AiCaller; actionId: string; controllerInstanceId: string; controllerEpoch: number; artifactId: string; dataBase64: string }): Promise<Record<string, never>>;
  /** The person's consent for screenshot pixels to reach the model: in memory, off by default, cleared when the controller unbinds. */
  setComputerScreenshotConsent(input: { caller: AiCaller; enabled: boolean }): Promise<Record<string, never>>;
  submitComputerReceipt(input: { caller: AiCaller; actionId: string; receipt: ComputerActionReceipt }): Promise<Record<string, never>>;
  /** A person revokes a computer grant: open actions stop, the target closes and the relay reconciles. A service caller is refused by the journal. */
  revokeComputerGrant(input: { caller: AiCaller; grantId: string; expectedRevision: number }): Promise<ReturnType<typeof automationCatalogue.computerGrantView>>;
  /** A person gives a window that waits for them back. */
  resumeComputerTarget(input: { caller: AiCaller; targetId: string }): Promise<ReturnType<typeof automationCatalogue.computerTargetView>>;
  /** The native shell reports a takeover or an elevated window; only the bound controller's targets change. */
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
  readonly worker: string;
  /** The tenant of what names none, as it is now. */
  readonly tenant: string;
  /** The model client every env shares: it reads the registries at each call. */
  readonly client: AiClient;
  /** The model API seam: what the `/api/v1` routes call (docs/AUTH.md, "Model API seam"). */
  readonly modelApi: ModelApi;
  /**
   * An env over the host's own unit of work, for a caller that keeps it (a test world). Members that come from the registries
   * and seams are read live: do not spread it. `overrides` replace members as plain values. Commit through `env.uow`.
   */
  env(overrides?: Partial<SessionEnv>): Promise<SessionEnv>;
  /**
   * Open a unit, run `work` on an env over it, commit when it returns, roll back when it throws, release the unit. `label` names the unit in
   * the host log (default `host.withEnv`). On a store with one connection, a `withEnv` inside the work of a `withEnv` that holds the lease
   * throws `NestedLeaseError` at once: read through the held `env.uow` instead.
   */
  withEnv<T>(work: (env: SessionEnv) => PromiseLike<T>, overrides?: Partial<SessionEnv>, label?: string): Promise<T>;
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
  /** The agent ref a session of `sessionType` (default `chat`) gets when it is made with none (`sessionAgents`). */
  agentRefFor(sessionType?: string): string;
  /** `createSession` in its own unit, with `agentRef` taken from `sessionAgents` when the input names none. */
  createSession(input: Omit<CreateSessionInput, "agentRef"> & { readonly agentRef?: string }): Promise<CreateSessionOutput>;
  /** One turn in its own unit: `generate`, committed when it returns. */
  generate(input: GenerateInput): Promise<GenerateOutput>;
  /** Store a file in a session (`attachFile`) in its own unit. Refused `files_not_configured` when no file store is mounted. */
  attach(input: AttachFileInput): Promise<SessionFile>;
  /** The live files of a session the caller may view, oldest first. */
  listFiles(input: ListSessionFilesInput): Promise<SessionFile[]>;
  /** A file and its bytes (or a range, `end` exclusive) as a stream, with the byte window and its length. Not found, or not the caller's to see: `file_not_found`; a range that cannot be served: `range_not_satisfiable`. */
  readFile(input: ReadSessionFileInput): Promise<HostReadFileOutput>;
  /** Remove a file from its session; its blob goes when no other file references it (the collector, or `deleteSession`). */
  deleteFile(input: SessionFileInput): Promise<void>;
  /** `deleteSession` in its own unit; once it has committed, the blobs no file references any more are deleted (the trace objects in `output.tracePrefixes` are the caller's to remove, as with `deleteSession`). */
  deleteSession(input: DeleteSessionInput): Promise<DeleteSessionOutput>;
  /** Delete the blobs no live file references, once, now, and commit: what the files loop does at each tick. Null with no file store. */
  collectFiles(limit?: number): Promise<FileBlobReport | null>;
  /** Who a bearer token is: the chain of the `auth` seam (launch, static, database), with the host's unit for the database. A refusal is a value (`auth_invalid`, `token_expired`, `token_revoked`); no `auth` seam: `auth_not_configured`. */
  authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal>;
  /** Make an API token in the actor's tenant (the actor must administer it). The plaintext token is in the answer once and nowhere else. */
  createApiToken(input: CreateApiTokenInput): Promise<CreatedApiToken>;
  /** The actor's tenant's tokens as metadata (never a hash). The actor must administer the tenant. */
  listApiTokens(input: { readonly actor: ApiTokenActor }): Promise<ApiTokenInfo[]>;
  /** Revoke a token of the actor's tenant, at once (the next call with it is `token_revoked`). */
  revokeApiToken(input: { readonly actor: ApiTokenActor; readonly tokenId: string }): Promise<void>;
  /** Keep a fact by hand (`addSessionMemory`). */
  addMemory(input: AddSessionMemoryInput): Promise<AddSessionMemoryOutput>;
  /** Search the turns the caller may see; the host's tenant and embedding are filled in. */
  searchHistory(input: Omit<SearchSessionHistoryInput, "tenant" | "embedding">): Promise<SessionHistoryResult>;
  /** Search the facts the caller may see by words (or meaning, with an embedding); the host's tenant and embedding are filled in. */
  searchMemory(input: HostMemorySearch): Promise<MemorySearched>;
  /** Read turns of a session back (`readSessionHistory`); the host's tenant is filled in. */
  readHistory(input: Omit<ReadSessionHistoryInput, "tenant">): Promise<ReadSessionHistoryResult>;
  /** The embedding model as the seam has it now (what to pass a search's `embedding`), or null: none. */
  embedding(): MemoryEmbedding | null;
  /**
   * Extract the attached documents waiting for it, then embed what the journal and the extractions queued, once, now, and commit: what the
   * embedding loop does at each tick. The result is the embedder's outcome with the extraction's (`extraction`, null with no extractors).
   * Null with neither an embedding nor extractors.
   */
  drain(): Promise<BackgroundDrain | null>;
  /** Store a secret encrypted (`secret:db:`), in its own unit. Write-only: nothing returns a value. Refused `secret_store_unavailable` without a master key. */
  setSecret(input: HostSetSecretInput): Promise<SecretListing>;
  /** Remove a secret, in its own unit. */
  deleteSecret(input: HostDeleteSecretInput): Promise<void>;
  /** The names and metadata of the actor's own secrets, or (an administrator) the tenant's; never a value. */
  listSecrets(input: HostListSecretsInput): Promise<SecretListing[]>;
  /** Rotate the master key and/or the tenant's data key, in one unit. */
  rotateSecretKeys(input: HostRotateSecretKeysInput): Promise<HostRotateSecretKeysOutput>;
  /** Start the loops (idempotent). A tick that throws is reported to `onEvent`; the loop goes on. */
  start(): Promise<void>;
  /** Hear the report of every loop's tick (`ran`, `failed`); returns the unsubscribe. */
  onEvent(listener: (event: HostEvent) => void): () => void;
  describe(): IHostDescription;
  /**
   * Why a setting has the value it has: the effective value of `key` (a dotted path of a session's settings, such as
   * `operations.memory.operations.recall.options.min_relevance`, or a host key: `embedding`, `tenant`, `storage`, `worker`), the layer that decided
   * (`code`, `file`, `type`, `call`), and what every layer offered. An unknown key throws `UnknownSettingError` naming the close ones.
   * `scope.sessionType` picks the type whose stored settings are read (default `chat`); `scope.call` is what one call asks for.
   */
  explain(key: string, scope?: IExplainScope): Promise<IExplained>;
  /** `explain` for many keys over one read of the layers: the function answers a key at once (the settings view of a session uses it). */
  explainer(scope?: IExplainScope): Promise<(key: string) => IExplained>;
  /** What the host is made of and what is wrong with it (seams, embedding, storage, prices, prompt sources, warnings). A read: no network, no write. */
  doctor(): Promise<IHostReport>;
  /**
   * Stop the loops and wait for the tick running, end the host's unit of work, and only then dispose the kernel (when the host
   * booted it): a unit used after its store is closed fails. Idempotent.
   */
  dispose(): Promise<void>;

  // --- memory
  /** A session's facts the caller may view, oldest first. */
  listMemory(input: ListSessionMemoryInput): Promise<ListSessionMemoryOutput>;
  /** One fact; the fact's session decides visibility (`memory_not_found` otherwise). */
  getMemory(input: GetSessionMemoryInput): Promise<GetSessionMemoryOutput>;
  /** Edit a fact: a new fact takes its place and supersedes it. */
  editMemory(input: EditSessionMemoryInput): Promise<EditSessionMemoryOutput>;
  /** Remove a fact (optionally with its history, or everywhere in its sharing boundary). */
  removeMemory(input: RemoveSessionMemoryInput): Promise<RemoveSessionMemoryOutput>;
  /** A fact, its cluster and its line of versions, under the search's visibility; the host fills the tenant and the reader. */
  readMemory(input: ReadMemoryInput): Promise<ReadSessionMemoryOutput>;
  /** What removing a fact everywhere would take now. */
  memoryMembers(input: SessionMemoryMembersInput): Promise<SessionMemoryMembersOutput>;
  /** Bring facts into a session, idempotent on `externalKey`. */
  importMemories(input: ImportSessionMemoriesInput): Promise<ImportSessionMemoriesOutput>;
  /** The tenant's memory labels, the seeded system ones too, each with how many standing facts carry it. */
  listMemoryLabels(input: ListLabelsInput): Promise<ListMemoryLabelsOutput>;
  /** Add a label. Tenant administrators only (`memory_admin_forbidden`). */
  createMemoryLabel(input: CreateLabelInput): Promise<{ readonly label: MemoryLabelUsage }>;
  /** Rename, describe or re-purpose a label; a system label's description only. Tenant administrators only. */
  updateMemoryLabel(input: UpdateLabelInput): Promise<{ readonly label: MemoryLabelUsage; readonly rewritten: number }>;
  /** Remove a label (`reassignTo` or `strip` while facts carry it); never a system label. Tenant administrators only. */
  deleteMemoryLabel(input: DeleteLabelInput): Promise<{ readonly removed: boolean; readonly rewritten: number }>;
  /** The tenant's tombstones. The caller must administer the tenant (`memory_admin_forbidden`). */
  listTombstones(input: ListTombstonesInput): Promise<ListMemoryTombstonesOutput>;
  /** Lift a tombstone: who removed it, its boundary's owner, or a tenant administrator. */
  liftTombstone(input: LiftTombstoneInput): Promise<LiftMemoryTombstoneOutput>;
  /** The embedder's queue and what is embedded. Tenant administrators only. */
  memoryEmbeddingStatus(input: MemoryEmbeddingStatusHostInput): Promise<MemoryEmbeddingStatusOutput>;
  /** Every fact of the tenant, a page at a time. Tenant administrators only. */
  exportMemories(input: ExportMemoriesHostInput): Promise<ExportMemoriesOutput>;
  /** Add tags to the facts of the named sessions. Tenant administrators only. */
  tagMemories(input: TagMemoriesInput): Promise<TagSessionMemoriesOutput>;
  // --- models, usage, configuration, files, meta (h-config)
  /** The enabled model offerings that resolve, with capabilities and prices (never a provider's connection); optionally one provider's. Any caller. */
  models(input?: { readonly providerId?: string }): Promise<readonly ModelOffering[]>;
  /** One offering by address (`<provider>:<model>`) or key; refused with the catalogue's code (`unknown_model`, `provider_disabled`, ...). */
  model(input: { readonly address: string }): Promise<ModelOffering>;
  /** Turns, tokens and cost over the sessions the caller may view. */
  usageReport(input: UsageReportInput): Promise<UsageReportOutput>;
  accountUsage(input?: { readonly refresh?: boolean | undefined }): Promise<{ readonly accounts: readonly AccountUsageRow[] }>;
  /** The turns not ended, by state, over the sessions the caller may view. */
  countActiveTurns(input: CountActiveTurnsInput): Promise<CountActiveTurnsOutput>;
  /** What one session has used (`session_not_found` when the caller may not view it). */
  sessionUsage(input: GetSessionUsageInput): Promise<Awaited<ReturnType<typeof getUsageOfSession>>>;
  /** The calls one turn made, each with its usage, cost and composition (`turn_not_found` when the turn is not the session's). */
  turnCalls(input: ListTurnCallsInput): Promise<Awaited<ReturnType<typeof getTurnCalls>>>;
  /** The dotted keys of a session's settings and the host's own keys. */
  settingKeys(): SettingKeys;
  listSessionTypes(input: { readonly caller: AiCaller; readonly activeOnly?: boolean }): Promise<{ readonly items: readonly SessionType[] }>;
  getSessionType(input: { readonly caller: AiCaller; readonly code: string }): Promise<{ readonly sessionType: SessionType }>;
  getSessionTypeSettings(input: { readonly caller: AiCaller; readonly code: string; readonly version?: number | null }): Promise<GetSessionTypeSettingsOutput>;
  listSessionTypeSettingsVersions(input: { readonly caller: AiCaller; readonly code: string }): Promise<ListSessionTypeSettingsVersionsOutput>;
  /** A session's own settings layer, what it runs with and the layer each setting comes from (`session_not_found` when the caller may not view it). */
  getSessionSettings(input: { readonly caller: AiCaller; readonly sessionId: string; readonly version?: number | null }): Promise<SessionSettingsView>;
  /** Every version of a session's own settings layer, newest first. */
  listSessionSettingsVersions(input: { readonly caller: AiCaller; readonly sessionId: string }): Promise<ListSessionSettingsVersionsOutput>;
  /** Put an old version of a session's own settings back as a new one, through the update path (the widening guard, the stale `expectedVersion`). Refused `settings_version_not_found`. */
  restoreSessionSettings(input: { readonly caller: AiCaller; readonly sessionId: string; readonly version: number; readonly expectedVersion?: number | null }): Promise<{ readonly settings: SessionSettingsView; readonly changed: boolean }>;
  /** What changed between two versions of a session's own settings, in the common diff shape. */
  diffSessionSettings(input: DiffSessionSettingsInput): Promise<DiffSessionSettingsOutput>;
  /** Put an old settings version of a type back as a new one, through the update path. Refused `type_settings_forbidden` unless `isOperator(caller)`. */
  restoreSessionTypeSettings(input: RestoreSessionTypeSettingsInput): Promise<RestoreSessionTypeSettingsOutput>;
  /** What changed between two versions of a type's settings, in the common diff shape. */
  diffSessionTypeSettings(input: DiffSessionTypeSettingsInput): Promise<DiffSessionTypeSettingsOutput>;
  /** The session's active primary binding to an agent of the catalog (null: it runs as the host's one agent), and its past rows (docs/AGENTS.md). */
  getSessionAgent(input: GetSessionAgentInput): Promise<GetSessionAgentOutput>;
  /** Bind the session to a catalog agent from its next turn, ending the active binding. Refused `turn_in_flight`, `agent_not_found`, `agent_unresolved`, `session_settings_forbidden` (an agent only narrows). */
  bindSessionAgent(input: BindSessionAgentInput): Promise<BindSessionAgentOutput>;
  /** End the active binding: the session runs as the host's one agent from its next turn. */
  unbindSessionAgent(input: GetSessionAgentInput): Promise<UnbindSessionAgentOutput>;
  listSessionAgentHistory(input: GetSessionAgentInput): Promise<{ readonly items: readonly SessionAgent[] }>;
  /** Write a new version of a session's own settings (merged over its latest; `replace`, `unset`, `expectedVersion`). Refused `session_settings_forbidden` for a key more permissive than the type's unless `isOperator(caller)`. */
  updateSessionSettings(input: UpdateSessionSettingsInput): Promise<{ readonly settings: SessionSettingsView; readonly changed: boolean }>;
  /** Write a new settings version of a type. Refused `type_settings_forbidden` unless `isOperator(caller)`. */
  updateSessionTypeSettings(input: UpdateSessionTypeSettingsInput): Promise<UpdateSessionTypeSettingsOutput>;
  /** Whether the caller administers the tenant (default the host's): the access policy shows it every session of it. */
  isTenantAdmin(caller: AiCaller, tenant?: string): boolean;
  /** Whether the caller is an operator of the deployment (`canConfigureTypes`): may write the settings of a session type. */
  isOperator(caller: AiCaller): boolean;
  /** A file the caller may view, with its ingest state; `file_not_found` otherwise. */
  getFile(input: SessionFileInput): Promise<SessionFile>;
  /** The caller, the host's tenant and its features (`embedding`, `files`, `extractors`). */
  whoami(caller: AiCaller): Whoami;
  // --- sessions and feedback (h-sessions)
  /** A session with its head turn and turn count; `session_not_found` when the caller may not view it. */
  getSession(input: GetSessionInput): Promise<GetSessionOutput>;
  /** The sessions the caller may view (the access policy's visibility), newest activity first, one page. */
  listSessions(input: ListAllSessionsInput): Promise<ListSessionsOutput>;
  updateSession(input: UpdateSessionInput): Promise<UpdateSessionOutput>;
  /** A new session copied through an assistant's final answer. */
  branchFromMessage(input: BranchFromMessageInput): Promise<BranchFromMessageOutput>;
  listTimelines(input: ListTimelinesInput): Promise<ListTimelinesOutput>;
  /** How much a timeline's context takes now, by kind (the last request's context from the trace, else the stored transcript); needs `view`. */
  measureContext(input: MeasureSessionContextInput): Promise<MeasureSessionContextOutput>;
  /**
   * The working folder of a session the caller may view: the absolute path its file tools work in (null when no file tool is mounted)
   * and whether it exists yet (it is made when a tool first needs it). Refused as `getSession` refuses.
   */
  sessionWorkspace(input: GetSessionInput): Promise<{ readonly path: string | null; readonly exists: boolean }>;
  /** The task folder a session works in (its worktrees and branches), refused as `getSession` refuses; null when it is in no task folder. */
  sessionTaskFolder(input: GetSessionInput): Promise<SessionTaskFolder | null>;
  /** The project the session works in and its task folder; `project` is null when it is bound to none. */
  getSessionProject(input: GetSessionProjectInput): Promise<SessionProjectView>;
  unbindSessionProject(input: GetSessionProjectInput): Promise<SessionProjectView>;
  /** The file that keeps the folders given to the file tools (`workspaceFolders`), or null when the host keeps none. */
  readonly workspaceFoldersFile: string | null;
  /**
   * The folders a session reaches: a project session its project's repos and reference folders; a chat its own list (and its project's repos when
   * its project folders toggle is on). Reads the database and refreshes what the file tools read; `uow` is the caller's unit when it holds the lease.
   */
  sessionReach(sessionId: string, uow?: ISessionUnitOfWork): Promise<readonly WorkspaceFolder[]>;
  /** The absolute projects base (`projects` option, `AGENT_HARNESS_PROJECTS_DIR`, else `projects` in the working directory). */
  readonly projectsBase: string;
  /** The git runner of the projects: the `projectsGit` option, else the async runner (git never runs on the event loop). */
  readonly projectsGit: ProjectGitRunner;
  /** The folder of the operation prompt overrides (`promptsDir`), or null when the host keeps none. */
  readonly promptsDir: string | null;
  /** The model catalogue's labs, models, providers and links with merged fields, origin, refusals and provenance, disabled and broken rows included (`models_not_configured`). */
  modelCatalogueRead(input: { readonly kind?: "lab" | "model" | "provider" | "link" | undefined; readonly id?: string | undefined }): Promise<ModelCatalogueView>;
  /** Edit the catalogue's user layer, all or none (`model_invalid` names the refused rows and writes nothing); the models show at once. */
  modelCatalogueApply(input: {
    readonly ops: readonly {
      readonly kind: "lab" | "model" | "provider" | "link";
      readonly op: "upsert" | "unset" | "hide" | "reset";
      readonly id: string;
      readonly patch?: Readonly<Record<string, unknown>> | undefined;
    }[];
  }): Promise<{ readonly rows: readonly ModelCatalogueRowView[] }>;
  /** Test a provider's or a link's connection; no model is called, no tokens are spent. */
  modelCatalogueTest(input: { readonly provider?: string | undefined; readonly link?: string | undefined }): Promise<ModelCatalogueTestView>;
  /** The tokens of each text, by the host's one counter: an estimate (`method: "estimate"`), never exact (`invalid_input` for too many or too long texts). */
  countTokens(input: { readonly texts: readonly string[] }): TokensCounted;
  /** Every operation prompt with whether a file overrides it and why that file is refused (`prompts_not_configured`). */
  listPrompts(): { readonly items: readonly PromptListed[] };
  /** One operation prompt: the built-in, what runs now, and the text of the override file (or of the built-in as a file); `prompt_not_found`. */
  getPrompt(id: string): PromptDetailed;
  /** Write the whole text of an override file after the plugin's own check: `prompt_invalid` (nothing written) when it is refused. Takes effect at once. */
  setPrompt(input: { readonly id: string; readonly text: string; readonly expectedRevision?: string; readonly note?: string; readonly caller?: { readonly id: string } }): Promise<PromptWrittenView>;
  /** Remove the override file (none is no error): the built-in runs again. */
  resetPrompt(id: string, caller?: { readonly id: string }): Promise<PromptWrittenView>;
  /** The folder of the user's command files (`commands`), or null when the host keeps none (`commands_not_configured`). */
  readonly commandsDir: string | null;
  /** One command as `listCommands` shows it, with its template and the text of its file; `command_not_found`. */
  getCommand(input: CommandCallerInput & { readonly commandId: string }): Promise<CommandDetailed>;
  /** Write a command file after the plugin's own check and the saved-file rules: `command_invalid` (nothing written), `command_exists`, `command_read_only`. Takes effect at once. */
  saveCommand(input: SaveCommandInput): Promise<CommandDetailed>;
  /** Remove the file of a command of the user's folder; `command_read_only` for any other. */
  deleteCommand(commandId: string): Record<string, never>;
  /** Check a command text and say what it is; it is written only with `save`. */
  importCommand(input: CommandCallerInput & { readonly text: string; readonly save?: boolean }): Promise<ImportCommandOutput>;
  /** The text of a prompt command to share, and a file name for it. */
  exportCommand(commandId: string): { readonly text: string; readonly fileName: string };
  /** The folders given to the file tools besides each session's own, the same for every session; `workspace_folders_not_configured` with no list. */
  listWorkspaceFolders(): { readonly items: readonly { readonly path: string; readonly access: "ask" | "full" }[] };
  /** Give the file tools a folder (or change its access); it makes no project. `full` access (writes there run without asking) is an operator's: `workspace_folder_forbidden`; `workspace_folder_invalid` for a path that is not a folder to give. */
  addWorkspaceFolder(input: AddWorkspaceFolderInput): Promise<{ readonly path: string; readonly access: "ask" | "full" }>;
  /** Take a folder away; `workspace_folder_not_found` when it was not given. */
  removeWorkspaceFolder(input: { readonly caller: AiCaller; readonly path: string }): Record<string, never>;
  /** The folders of one chat (the first call copies the library once) and its project-folders flag. */
  listSessionFolders(input: { readonly caller: AiCaller; readonly sessionId: string }): Promise<SessionFolderList>;
  /** Add a folder to the chat (`scope` global: also to the library, with no project). `full` access is an operator's. */
  addSessionFolder(input: { readonly caller: AiCaller; readonly sessionId: string; readonly scope: FolderScope; readonly path: string; readonly access: WorkspaceAccess }): Promise<SessionFolderRow>;
  /** Take a folder out of the chat (`scope` global: out of the library only; the chats keep their copies). */
  removeSessionFolder(input: { readonly caller: AiCaller; readonly sessionId: string; readonly scope: FolderScope; readonly path: string }): Promise<Record<string, never>>;
  /** Change the access of a folder of the chat, or of the library with `scope` global. */
  setSessionFolderAccess(input: { readonly caller: AiCaller; readonly sessionId: string; readonly scope: FolderScope; readonly path: string; readonly access: WorkspaceAccess }): Promise<SessionFolderRow>;
  /** Turn the chat's project folders on or off. */
  setSessionProjectFolders(input: { readonly caller: AiCaller; readonly sessionId: string; readonly enabled: boolean }): Promise<{ readonly project_folders_enabled: boolean }>;
  /** Make a project: its folder under the projects base and the existing folders given as its repos. Committed; the access policy decides. */
  createProject(input: ProjectCaller & { readonly name: string; readonly repos?: readonly string[] }): Promise<ProjectView>;
  /** A project named for the folder, with that folder as its one repo. */
  addProject(input: ProjectCaller & { readonly path: string }): Promise<ProjectView>;
  /** One project with its repos; `project_not_found` also for one the caller may not view. */
  getProject(input: ProjectCaller & { readonly projectId: string }): Promise<ProjectView>;
  ensureProjectOrchestrator(input: ProjectCaller & { readonly projectId: string }): Promise<EnsureProjectOrchestratorOutput>;
  /** The projects the caller may view, oldest first. */
  listProjects(input: ProjectCaller): Promise<Project[]>;
  /** One summary per project the caller may view: its repos, its chats' counts and its last activity, in one call. */
  listProjectSummaries(input: ProjectCaller): Promise<ProjectSummary[]>;
  /** The folders two or more projects the caller may view hold as a repo; `excludeProjectId` leaves out the ones that project holds. */
  listSharedFolders(input: ProjectCaller & { readonly excludeProjectId?: string }): Promise<SharedFolder[]>;
  /** Rename or pin the kind; `expectedUpdatedAt` is the compare-and-set token (`project_conflict`). */
  updateProject(input: ProjectCaller & UpdateProjectInput & { readonly projectId: string }): Promise<ProjectView>;
  /** Make an issue (the app's task) on a project's board, or on a chat's (the chat's project). Committed; `issue_invalid`, `project_not_found`, `project_forbidden`. */
  createIssue(input: IssueCaller & CreateIssueInput): Promise<IssueView>;
  createSelfEditJob(input: SelfEditCallerInput & CreateSelfEditInput): Promise<SelfEditJob>;
  getSelfEditJob(input: SelfEditCallerInput & { readonly jobId: string }): Promise<SelfEditJob>;
  cancelSelfEditJob(input: SelfEditCallerInput & SelfEditCommandInput): Promise<SelfEditJob>;
  retrySelfEditJob(input: SelfEditCallerInput & SelfEditCommandInput): Promise<SelfEditJob>;
  /** One issue with its labels; `issue_not_found` also for one in a project the caller may not view. */
  getIssue(input: IssueCaller & { readonly issueId: string }): Promise<IssueView>;
  /** A board: a project's issues, or a chat's (`sessionId`), by position then number; `limit` and `offset` page it. */
  listIssues(input: IssueCaller & ListIssuesInput): Promise<IssueView[]>;
  /** Change an issue; `expectedUpdatedAt` is the compare-and-set token (`issue_conflict`), a state change follows the transition table (`issue_transition_invalid`). */
  updateIssue(input: IssueCaller & UpdateIssueInput & { readonly issueId: string }): Promise<IssueView>;
  /** Add a comment to the log of an issue. */
  commentIssue(input: IssueCaller & { readonly issueId: string; readonly text: string }): Promise<IssueEvent>;
  /** The log of an issue, oldest first. */
  listIssueEvents(input: IssueCaller & { readonly issueId: string }): Promise<IssueEvent[]>;
  /** The collections of plugin data the public API serves (opened by the plugin and allowed by the user), of one plugin or of all. */
  pluginDataCollections(input: { readonly caller: AiCaller; readonly plugin?: string | undefined }): readonly PluginCollectionSummary[];
  /** The manifest of one served collection; `plugin_data_not_found` when it is closed to the API. */
  pluginDataSchema(input: { readonly caller: AiCaller; readonly plugin: string; readonly collection: string }): PluginDataSchemaView;
  /** Records in the scopes the caller names; the same `PluginCollection` service plugin code uses. */
  pluginDataList(input: Parameters<typeof pluginData.hostPluginDataList>[1]): ReturnType<typeof pluginData.hostPluginDataList>;
  pluginDataGet(input: Parameters<typeof pluginData.hostPluginDataGet>[1]): Promise<PluginRecord>;
  /** The change events of a collection from `after` (a gap marker when it is too old), then live; refusals come before the first item. Ends on `signal` or when the host is disposed. */
  pluginDataSubscribe(input: pluginData.PluginDataSubscribeInput): AsyncGenerator<pluginData.PluginDataStreamItem, void, undefined>;
  pluginDataCreate(input: Parameters<typeof pluginData.hostPluginDataCreate>[1]): Promise<PluginRecord>;
  /** `version` is the version the caller read: a stale one is `version_conflict`. */
  pluginDataUpdate(input: Parameters<typeof pluginData.hostPluginDataUpdate>[1]): Promise<PluginRecord>;
  pluginDataDelete(input: Parameters<typeof pluginData.hostPluginDataDelete>[1]): Promise<boolean>;
  /** Up to 100 writes in one transaction. */
  pluginDataBatch(input: { readonly caller: AiCaller; readonly plugin: string; readonly collection: string; readonly ops: readonly PluginDataBatchOpInput[] }): Promise<readonly (PluginRecord | boolean)[]>;
  pluginDataFilePut(input: Parameters<typeof pluginData.hostPluginDataFilePut>[1]): ReturnType<typeof pluginData.hostPluginDataFilePut>;
  pluginDataFileGet(input: Parameters<typeof pluginData.hostPluginDataFileGet>[1]): ReturnType<typeof pluginData.hostPluginDataFileGet>;
  pluginDataFileDelete(input: Parameters<typeof pluginData.hostPluginDataFileDelete>[1]): Promise<boolean>;
  pluginDataVectorSearch(input: Parameters<typeof pluginData.hostPluginDataVectorSearch>[1]): ReturnType<typeof pluginData.hostPluginDataVectorSearch>;
  /** Remove the project and the folder made for it; a linked repo stays. */
  removeProject(input: ProjectCaller & { readonly projectId: string }): Promise<Record<string, never>>;
  /** The repos of a project, in order. */
  listProjectRepos(input: ProjectCaller & { readonly projectId: string }): Promise<ProjectRepo[]>;
  /** Link a folder into the project. */
  addProjectRepo(input: ProjectCaller & { readonly projectId: string; readonly path?: string; readonly url?: string; readonly name?: string }): Promise<ProjectRepo>;
  /** Take a repo out of the project (by id or name); the folder is never touched. */
  removeProjectRepo(input: ProjectCaller & { readonly projectId: string; readonly repoId: string; readonly force?: boolean }): Promise<Record<string, never>>;
  /** Probe a repo again and recompute the project's kind. */
  redetectProjectRepo(input: ProjectCaller & { readonly projectId: string; readonly repoId: string }): Promise<ProjectRepo>;
  /** The people with a role on a project. */
  listProjectPeople(input: ProjectCaller & { readonly projectId: string }): Promise<ProjectPerson[]>;
  /** Give a person a role (default viewer) or change it. */
  addProjectPerson(input: ProjectCaller & { readonly projectId: string; readonly person: string; readonly role?: ProjectRole }): Promise<ProjectPerson>;
  /** Take a person off a project; the owner cannot be removed. */
  removeProjectPerson(input: ProjectCaller & { readonly projectId: string; readonly person: string }): Promise<Record<string, never>>;
  /** Make a task folder of the project: a git worktree per git repo and a link to each folder repo; only what is missing. A `setup` command is refused (no way to approve it outside a turn). */
  createProjectWorkspace(input: ProjectCaller & { readonly projectId: string } & CreateWorkspaceInput): Promise<WorkspaceCreated>;
  /** The task folders of the project, read from disk and git. */
  listProjectWorkspaces(input: ProjectCaller & { readonly projectId: string }): Promise<WorkspaceState[]>;
  /** The git worktrees of the project's git repos that are not the main checkout and not under `workspaces/`; a repo that fails adds a warning. */
  listProjectExternalWorktrees(input: ProjectCaller & { readonly projectId: string }): Promise<{ external: ExternalWorktree[]; warnings: string[] }>;
  /** The lineage rows of a project, oldest first (`projects.workspaces.lineage`). */
  listWorkspaceLineage(input: ProjectCaller & { readonly projectId: string }): Promise<LineageRecord[]>;
  /** Remove a task folder: a dirty or unmerged one only with `force`, one a live session works in never. */
  approveProjectWorkspaceSetup(input: ProjectCaller & { readonly projectId: string; readonly repo: string; readonly command: string }): Promise<{ readonly repo: string; readonly hash: string }>;
  recreateProjectWorkspace(input: ProjectCaller & { readonly projectId: string; readonly name: string }): Promise<WorkspaceCreated>;
  removeProjectWorkspace(input: ProjectCaller & { readonly projectId: string; readonly name: string; readonly force?: boolean }): Promise<WorkspaceRemoved>;
  /** The git state of the task folders of a project (or of one: `name`): from the watched snapshot, or read now with `refresh`. A change is announced as `task_folder.changed`. */
  projectWorkspaceStatus(input: ProjectCaller & { readonly projectId: string; readonly name?: string | undefined; readonly refresh?: boolean | undefined }): Promise<WorkspaceStatusView[]>;
  /** The six aspects and their operations (ids, prompt ids, endpoint kinds, default chain, option schemas, prompt parameters), from the operations table. */
  operationCatalogue(): OperationCatalogue;
  /** The session's operation runs, newest first, narrowed by aspect, operation, status and turn; needs `view`. */
  listOperationRuns(input: ListOperationRunsInput): Promise<ListOperationRunsOutput>;
  /** One run with its attempts; needs `view`; `operation_run_not_found`. */
  getOperationRun(input: GetOperationRunInput): Promise<OperationRunView>;
  /**
   * Run an operation now as a person asked (trigger `manual`): the automatic title (`/rename` with no title; with `input.title` a person's own rename, a run decided by the person) or
   * a summary of the history (`/compact`). `unknown_operation`, `operation_not_runnable`, `nothing_to_run`, `operation_failed`, `session_busy`.
   */
  runSessionOperation(input: RunSessionOperationInput): Promise<RunSessionOperationOutput>;
  /** The transcript of a timeline written into the session's working folder (`/export`); needs `view`; `no_workspace` without a file tool. */
  exportSession(input: ExportSessionInput): Promise<ExportSessionOutput>;
  listSubAgentSessions(input: ListSubAgentSessionsInput): Promise<SubAgentSession[]>;
  /** The delegates of one chat (`sessionId`) or of a project (`projectId`), oldest first, each with state, task and parent title; one of the two. */
  listDelegateSessions(input: ListDelegatesInput): Promise<DelegateSession[]>;
  /** The caller opened a session: stamps its `viewedAt` (the seen marker of `delegateState`); needs `view`. */
  markSessionSeen(input: MarkSeenInput): Promise<MarkSeenOutput>;
  /** The attention tier of each session the caller may view (`sessions.attention`): kept in memory from the bus events, seeded from storage with `restored` true. */
  listSessionAttention(input: ListAttentionInput): Promise<readonly AttentionItem[]>;
  /** Newest revision first. */
  listSummaries(input: ListSessionSummariesInput): Promise<ListSessionSummariesOutput>;
  getTranscript(input: GetTranscriptInput): Promise<GetTranscriptOutput>;
  /** Answer a turn's user message again on a new branch: the new turn is written and committed, then run in the background (follow it). */
  startRegenerate(input: HostStartRegenerateInput): Promise<HostStartAnswerAgainOutput>;
  /** As `startRegenerate`, with the user message replaced. */
  startEdit(input: HostStartEditInput): Promise<HostStartAnswerAgainOutput>;
  getFeedback(input: HostGetFeedbackInput): Promise<GetFeedbackOutput>;
  /** `trust` is the server's (`verified` only for a verified identity), never the caller's. */
  rateFeedback(input: HostRateFeedbackInput, trust: SessionFeedbackTrust): Promise<HostFeedbackWritten>;
  editFeedback(input: HostEditFeedbackInput, trust: SessionFeedbackTrust): Promise<HostFeedbackWritten>;
  removeFeedback(input: HostRemoveFeedbackInput, trust: SessionFeedbackTrust): Promise<HostFeedbackRemoved>;
  // --- ops: traces, jobs, admin, changes
  /** A turn's trace spans (what there is, and whether each is complete). Needs `view`; `turn_not_found`, `trace_not_configured`. */
  getTurnTrace(input: GetTurnTraceInput): Promise<GetTurnTraceOutput>;
  /** The lines of a turn's trace in `seq` order (`detail: "summary"` leaves out the prompt, settings and context bodies). Needs `view`; a refusal comes from the first `next()`. */
  streamTurnTrace(input: StreamTurnTraceInput): AsyncGenerator<TraceLine, void, undefined>;
  /** The explanation of a session from stored data (turns, calls, approvals, sub-agents, plugins). Needs `view` (checked first); `session_not_found`, `trace_not_configured`. */
  buildSessionTrace(input: BuildSessionTraceInput): Promise<ISessionTrace>;
  /** A session's jobs, newest first. Needs `view`. */
  listJobs(input: ListJobsInput): Promise<SessionJob[]>;
  /** One job. Needs `view` of its session; `job_not_found` (also for a session the caller may not see). */
  getJob(input: GetJobInput): Promise<SessionJob>;
  /** Cancel a job, committed. Needs `run`; `canceled: false` when it had ended. */
  cancelJob(input: CancelJobInput): Promise<CancelJobOutput>;
  /** `collectFiles` for an operator (`session_forbidden` otherwise); `files_not_configured` with no file store. */
  adminCollectFiles(input: AdminCollectFilesInput): Promise<FileBlobReport>;
  /** `drain` for an operator (`session_forbidden` otherwise). Null with neither an embedding nor extractors. */
  adminDrain(input: AdminDrainInput): Promise<BackgroundDrain | null>;
  /** Get ready to stop (`host.drain`, operator): new turns are refused (`shutting_down`), running ones end or wait, the rest are cancelled after the timeout; idempotent. */
  hostDrain(input: HostDrainInput): Promise<HostDrainOutput>;
  /** Whether `hostDrain` was called: the host refuses new turns and is about to stop. */
  readonly draining: boolean;
  /** Whether `terminals.enabled` is on: the `terminals.*` methods answer `terminals_not_configured` otherwise. */
  readonly terminalsEnabled: boolean;
  /** Open a terminal (operator): a shell on a pty in a folder the host resolves (`resolveTerminalCwd`). */
  createTerminal(input: CreateTerminalInput): Promise<TerminalView>;
  /** Share a terminal of the user with the agent, or rename it (operator); sends an `updated` change. */
  updateTerminal(input: { readonly caller: AiCaller; readonly id: string; readonly shared?: boolean | undefined; readonly title?: string | undefined }): TerminalView;
  /** The terminal tools' port for one chat (`AgentTerminalPort`): its own agent terminals and the shared ones of the user. Calls answer `terminals_not_configured` when the terminals are off. */
  agentTerminals(input: { readonly caller: AiCaller; readonly sessionId: string }): AgentTerminalPort;
  listTerminals(input: { readonly caller: AiCaller; readonly sessionId?: string; readonly projectId?: string; readonly status?: TerminalView["status"] }): TerminalView[];
  getTerminal(input: { readonly caller: AiCaller; readonly id: string }): TerminalView;
  /** Kill the shell's tree, close the pty, forget the terminal. */
  closeTerminal(input: { readonly caller: AiCaller; readonly id: string }): Promise<{ readonly closed: boolean }>;
  resizeTerminal(input: { readonly caller: AiCaller; readonly id: string; readonly cols: number; readonly rows: number; readonly intent?: "claim" | "update" }): { readonly cols: number; readonly rows: number; readonly owner: boolean };
  /** Type (bytes, base64). */
  terminalInput(input: { readonly caller: AiCaller; readonly id: string; readonly dataB64: string }): { readonly bytes: number };
  ackTerminal(input: { readonly caller: AiCaller; readonly id: string; readonly chars: number }): Record<string, never>;
  /** The output of a terminal as items (cursor = byte offset after the event); see `TerminalRegistry.attach`. */
  attachTerminal(input: { readonly caller: AiCaller; readonly id: string; readonly after?: number; readonly restore?: "tail" | "none"; readonly signal?: AbortSignal }): AsyncGenerator<TerminalStreamItem, void, undefined>;
  watchTerminals(input: { readonly caller: AiCaller; readonly sessionId?: string; readonly after?: number; readonly signal?: AbortSignal }): AsyncGenerator<TerminalChangeItem, void, undefined>;
  terminalShells(input: { readonly caller: AiCaller }): Promise<readonly DetectedShell[]>;
  /** Kill the tree of every terminal and close every pty, telling the attached clients first (host stop, `host.drain`). Returns how many were closed. */
  closeAllTerminals(notice?: string): Promise<number>;
  /** The host's event bus (docs/EVENT_BUS.md), over its storage: opened at first use, closed on dispose, reopened when the storage plugin is replaced. `host_disposed` once closed. */
  bus(): Promise<Bus>;
  /**
   * The changes in the stores as a view over the bus (sessions, turns, approvals, jobs, memory, ui; see `methods/Changes.ts`): the events after
   * `after` (a gap first when that is older than the bus keeps), then the live ones. Every change carries its event's `seq`. Ends on `signal`
   * or when the host is disposed. Check `canView` per subscriber. `host_disposed` once closed.
   */
  changes(options?: ChangesOptions): AsyncIterable<DomainChange | ChangeGap>;
  /** A page of the stored events whose type matches `types` (topic patterns), after a seq, that the caller may see (docs/EVENT_BUS.md, "Wire"). `host_disposed` once closed. */
  readEvents(input: ReadEventsInput): Promise<ReadEventsOutput>;
  /** The same events, then the live ones: a gap first when `after` is older than the bus keeps. Ends on `signal` or when the host is disposed. */
  events(options: EventsOptions): AsyncIterable<BusEvent | BusGap>;
  /** The caller inbox (the sessions it may view), newest first, with its unseen count (docs/EVENT_BUS.md, "Notifications"). */
  listNotifications(input: ListNotificationsInput): Promise<ListNotificationsOutput>;
  /** Marks the caller rows seen (`ids` null: all of them) and tells the bus (`notification.seen`); how many changed. */
  markNotificationsSeen(input: MarkNotificationsSeenInput): Promise<number>;
  /** Dismisses the caller rows; how many. */
  dismissNotifications(input: DismissNotificationsInput): Promise<number>;
  /** Publishes the answer of a self-edit approval card (`self_edit.approval_answered`) for the waiting promotion script. */
  answerSelfEditApproval(input: AnswerSelfEditInput): Promise<void>;
  /** The caller's notification preferences, per kind and per channel (a person with none stored reads the legacy host-wide file). */
  getNotificationSettings(caller: AiCaller): Promise<NotificationPreferences>;
  readonly sessionHookActions: Pick<SessionHookActions, "view" | "set">;
  /** Lays a partial change over the caller's preferences; the whole set after it. Another person's delivery is not changed. */
  setNotificationSettings(caller: AiCaller, change: Readonly<Record<string, Readonly<Record<string, boolean>>>>): Promise<NotificationPreferences>;
  /** A client reports what it shows (in memory, forgotten after 45 s). */
  setPresence(report: PresenceInput): void;
  /** The app reports slow and failed events; they go to the host log (docs/LOGGING.md). The number written. */
  logClientEvents(input: ClientLogInput): number;
  /** Who looks at or types in a session the caller may view: a snapshot, then the list after each change (in memory, one process). `session_not_found` when hidden. */
  watchPresence(input: WatchPresenceInput): AsyncGenerator<PresenceWatchItem, void, undefined>;
  /** Forgets a client (its socket closed). */
  removePresence(clientId: string): void;
  // --- outbound webhooks (methods/Webhooks.ts; docs/WEBHOOKS.md): records in the wire's spelling; `webhook_not_found`, `webhook_url_invalid`
  /** Subscribe a URL to the events whose type matches the patterns; the signing secret is in the answer once. */
  createWebhook(input: CreateWebhookInput): Promise<CreateWebhookOutput>;
  listWebhooks(): Promise<{ subscriptions: WebhookSubscriptionWire[] }>;
  updateWebhook(input: UpdateWebhookInput): Promise<{ subscription: WebhookSubscriptionWire }>;
  deleteWebhook(input: { readonly id: string }): Promise<Record<string, never>>;
  /** One signed `webhook.test` ping, no retry; the attempt is logged. */
  testWebhook(input: { readonly id: string }): Promise<{ delivery: WebhookDeliveryWire }>;
  /** Inbound hooks (`POST /api/v1/hooks/<name>`): the secret is answered once; `inbound_hook_not_found`, `inbound_hook_exists`, `inbound_hook_invalid`. */
  createInboundHook(input: CreateInboundHookInput): Promise<CreateInboundHookOutput>;
  listInboundHooks(): Promise<{ hooks: InboundHookWire[] }>;
  deleteInboundHook(input: { readonly name: string }): Promise<Record<string, never>>;
  /** One delivery to an inbound hook (the API route calls this; the signature is the authentication). The answer carries the HTTP status. */
  receiveWebhook(input: ReceiveWebhookInput): Promise<ReceiveWebhookOutput>;
  /** The delivery attempts of a subscription, newest first. */
  webhookDeliveries(input: WebhookDeliveriesInput): Promise<WebhookDeliveriesOutput>;

  // --- plugin reactions (methods/PluginReactions.ts; docs/PLUGIN_DATA.md, "Reactions"): host methods; the protocol rows wait for step p2b.
  /** Bind a change of a plugin collection to an action. An `agent_wake` answer shows the exact tools and access the binding fixed (the approval); a webhook answers its secret once. `caller` is the person binding (default: the host). */
  createPluginReaction(input: CreatePluginReactionInput, options?: { readonly caller?: AiCaller }): Promise<CreatePluginReactionOutput>;
  listPluginReactions(input?: { readonly plugin?: string; readonly collection?: string; readonly enabled?: boolean }): Promise<{ reactions: PluginReactionWire[] }>;
  getPluginReaction(input: { readonly id: string }): Promise<{ reaction: PluginReactionWire }>;
  updatePluginReaction(input: UpdatePluginReactionInput): Promise<{ reaction: PluginReactionWire }>;
  deletePluginReaction(input: { readonly id: string }): Promise<Record<string, never>>;
  /** A dead delivery goes back to pending with its attempts reset. */
  retryPluginReactionDelivery(input: { readonly id: string; readonly eventId: string }): Promise<{ retried: boolean }>;
  listPluginReactionDeliveries(input: PluginReactionDeliveriesInput): Promise<{ deliveries: PluginReactionDeliveryWire[] }>;
  /** One pass of the reaction dispatcher now (the wake and the 30 s sweep do the same). */
  sweepPluginReactions(): Promise<void>;
  // --- turns and approvals (methods/Turns.ts, methods/Approvals.ts)
  /** Say something to a session without waiting for the turn: stored, queued or made a turn, and a `pending` turn runs in the host. */
  startTurn(input: turns.HostStartTurnInput): Promise<SendMessageOutput>;
  /** Steer the turn in flight (`inject` or `redirect`); with none running it is the next message. */
  steer(input: turns.HostSteerInput): Promise<SendMessageOutput>;
  /** Cancel a turn (the session's open one when none is named), committed; idempotent. */
  cancelTurn(input: turns.HostCancelInput): Promise<RequestCancelOutput>;
  /** Answer an ask of a turn; a waiting turn it resumes runs in the host. `outcome: "declined"` turns the ask down. */
  answerTurn(input: turns.HostAnswerTurnInput): Promise<AnswerTurnOutput>;
  /** The lines of a turn once each and in order after `afterSeq`, ending with `feed.end`. Needs `following` (or `feed` and `trace`) for a turn still running. */
  followTurn(input: turns.HostFollowTurnInput): AsyncIterable<FeedLine>;
  listTurns(input: ListTurnsInput): Promise<ListTurnsOutput>;
  getTurn(input: GetTurnInput): Promise<TranscriptTurn>;
  listQueue(input: ListQueueInput): Promise<ListQueueOutput>;
  withdrawRequest(input: WithdrawRequestInput): Promise<WithdrawRequestOutput>;
  /** Make a queued message a steer of the turn in flight, in one step (`nothing_to_steer`, `not_steerable`, `queue_locked`, `request_not_queued`). */
  promoteRequest(input: PromoteRequestInput): Promise<PromoteRequestOutput>;
  /** Take, or renew (`leaseId`), the edit lease of a queued message: the queue is held while it lives. */
  beginQueueEdit(input: BeginQueueEditInput): Promise<BeginQueueEditOutput>;
  /** Replace the text of the queued message in place and release the lease; a queue it lets drain has its turn run. */
  commitQueueEdit(input: CommitQueueEditInput): Promise<CommitQueueEditOutput>;
  /** Release the edit lease (idempotent); a queue it lets drain has its turn run. */
  cancelQueueEdit(input: CancelQueueEditInput): Promise<CancelQueueEditOutput>;
  /** The asks a sub-agent raised at the root, in the session or below it, oldest first. */
  listPendingApprovals(input: ListPendingApprovalsInput): Promise<readonly PendingApproval[]>;
  answerApproval(input: AnswerApprovalInput): Promise<AnswerApprovalOutput>;
  /** Every turn of a session the caller may view that waits on a person, one item per ask, oldest first. */
  listWaiting(input: ListWaitingInput): Promise<ListWaitingOutput>;
  /** The pending asks the caller may run the origin session of, oldest first, with their live claims (`claimedBy`, `claimExpiresAt`). */
  listApprovalInbox(input: ListApprovalInboxInput): Promise<ApprovalInboxPage>;
  /** Claim a pending ask (advisory, 5 minutes unless refreshed); another person's live claim is `approval_claimed`. */
  claimApproval(input: ClaimApprovalInput): Promise<ClaimApprovalOutput>;
  /** Release the caller's own claim. */
  releaseApproval(input: ReleaseApprovalInput): Promise<{ readonly released: boolean }>;
  /** The commands a session (or none) offers, with what is on, off and allowed for the caller (docs/COMMANDS.md). */
  listCommands(input: ListCommandsInput): Promise<{ readonly items: readonly CommandListed[] }>;
  /** Resolve and run `/name arguments`: a prompt is sent as a message, an action runs with the caller's rights, a client command is handed back. */
  runCommand(input: RunCommandInput): Promise<CommandRunOutput>;
  /** The agents of the catalogue (docs/AGENTS.md) with what each requires and what is missing here. */
  listAgents(): { readonly items: readonly AgentListed[] };
  /** One agent in full; `agent_not_found` when the catalogue has none by that id. */
  getAgent(id: string): AgentDetailed;
  /** Write a user or project agent from YAML or an object (a new one, or an update with `agentId`): `agent_invalid`, `agent_exists`, `agent_read_only`, `agents_not_configured`. */
  saveAgent(input: SaveAgentInput): Promise<SaveAgentOutput>;
  /** Remove the file of a user or project agent (`agent_read_only` for the others), after the history recorded a tombstone (`version_record_failed` leaves the file). */
  deleteAgent(id: string, caller?: { readonly id: string }): Promise<{ readonly version: number | null }>;
  /** Check YAML text for an agent and say what it requires and what is missing here; writes only with `save`. Creates no MCP server. */
  importAgent(input: ImportAgentInput): Promise<ImportAgentOutput>;
  /** The documents of a kind that have a history, deleted ones included (`versions_not_configured` without a store). */
  versionKeys(input: Parameters<typeof versionKeysOf>[1]): Promise<VersionKeysPage>;
  /** The versions of one document, newest first, without content. */
  listVersions(input: Parameters<typeof listVersionsOf>[1]): Promise<VersionListPage>;
  /** One version with its content; `latest` allowed. `version_not_found`. */
  getVersion(input: Parameters<typeof getVersionOf>[1]): ReturnType<typeof getVersionOf>;
  /** What changed between two versions. */
  diffVersions(input: Parameters<typeof diffVersionsOf>[1]): ReturnType<typeof diffVersionsOf>;
  /** Write an old version back through the kind's own write path; a new version with `restoredFrom`. */
  restoreVersion(input: RestoreVersionHostInput): ReturnType<typeof restoreVersionOf>;
  /** Hard-delete the content of one version; the latest is refused. */
  purgeVersion(input: Parameters<typeof purgeVersionOf>[1]): ReturnType<typeof purgeVersionOf>;
  /** The YAML text of an agent; `includeSkills` inlines the skills it names by reference, within the caps. */
  exportAgent(id: string, includeSkills: boolean): ExportAgentOutput;
  /** `skills.export`: a skill of this host as a zip of its folder or in the inline form of an agent file. */
  exportSkill(name: string, format: "zip" | "inline"): ExportSkillOutput;
  /** The skills mounted. */
  listSkills(input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<{ readonly items: readonly SkillListed[] }>;
  /** One skill in full: its instructions and how it is called; `skill_not_found` when none is mounted by that name. */
  getSkill(name: string, input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<SkillDetailed>;
  /** `skills.put`: write a user-owned skill (SKILL.md and its text files); recorded in the history. A skill of another origin is refused. */
  putSkill(input: Parameters<typeof putSkill>[1]): ReturnType<typeof putSkill>;
  /** One tool in full: the JSON Schemas of its input and, when it declares one, its result; `tool_not_found` when none is mounted by that name. */
  getTool(name: string): Promise<ToolDetailed>;
  /** The tools mounted, and for a session which it has enabled. */
  listTools(input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<{ readonly items: readonly ToolListed[] }>;
  /** `tool_groups.list`: the derived and the custom tool groups, each resolved against the live registry (for a session, how many of its tools are enabled). */
  listToolGroups(input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<{ readonly items: readonly ToolGroupListed[] }>;
  /** `tool_groups.put`: create or replace a custom group; `tool_group_derived` for a derived id, `tool_group_name_taken` for a name in use. */
  putToolGroup(input: PutToolGroupInput): Promise<{ readonly group: ToolGroupListed }>;
  /** `tool_groups.delete`: remove a custom group; `tool_group_not_found` when there is none. */
  deleteToolGroup(groupId: string): Promise<{ readonly removed: boolean }>;
  /** Dictation (docs/DICTATION.md): the local engine, the pinned model and its download, and where the audio of the asked model address goes (`destination`). */
  speechStatus(input: { readonly caller: AiCaller; readonly model?: string | undefined }): SpeechStatusView;
  /** `harnesses.status`: the subscription harnesses with their availability. The first call probes; `refresh: true` probes again. */
  harnessesStatus(input: { readonly caller: AiCaller; readonly refresh?: boolean | undefined; readonly harnessId?: HarnessId | undefined }): Promise<{ readonly harnesses: readonly HarnessStatusView[] }>;
  /** `harnesses.sign_in`: open a terminal that runs the login command of a signed out harness; when it ends the harness is probed again and `harness.availability_changed` is published if its state changed. Needs terminals on and an operator. */
  harnessesSignIn(input: { readonly caller: AiCaller; readonly harnessId: HarnessId; readonly cols?: number | undefined; readonly rows?: number | undefined }): Promise<SignInResult>;
  /** `harnesses.install`: open a terminal that runs the install command of a missing or outdated harness; when it ends the harness is probed again and `harness.availability_changed` is published if its state changed. Needs terminals on and an operator. */
  harnessesInstall(input: { readonly caller: AiCaller; readonly harnessId: HarnessId; readonly cols?: number | undefined; readonly rows?: number | undefined }): Promise<InstallResult>;
  /** `harnesses.models`: the models each ready harness offers, cached per probe id. */
  harnessesModels(input: { readonly caller: AiCaller; readonly refresh?: boolean | undefined; readonly harnessId?: HarnessId | undefined }): Promise<{ readonly harnesses: readonly HarnessModelList[] }>;
  /** Download a local speech model of the catalogue (default: the pinned default). Without `consent: true`: `speech_consent_required`, nothing is fetched. An unknown id: `invalid_input`. */
  speechDownload(input: { readonly caller: AiCaller; readonly consent: boolean; readonly modelId?: string | undefined }): ModelStatus;
  speechDownloadCancel(input: { readonly caller: AiCaller; readonly modelId?: string | undefined }): ModelStatus;
  /** Delete a downloaded model's file (a running download of it is cancelled instead). */
  speechModelRemove(input: { readonly caller: AiCaller; readonly modelId: string }): Promise<ModelStatus>;
  /** Open the one dictation session on a model address (default the local one). `speech_consent_required` for a remote address without consent; `speech_not_available` or `speech_model_missing` for a local one that cannot run; `speech_session_busy` when one is open. */
  speechStart(input: { readonly caller: AiCaller; readonly language?: string | undefined; readonly run?: number | undefined; readonly model?: string | undefined } & SpeechSessionOptions): { readonly sessionId: string; readonly run: number };
  /** One frame (100 ms, 16 kHz mono PCM16 little-endian, base64) in order; at most 2 unprocessed. */
  speechAudio(input: { readonly caller: AiCaller; readonly sessionId: string; readonly run: number; readonly seq: number; readonly pcmB64: string }): { readonly acceptedSeq: number };
  speechStop(input: { readonly caller: AiCaller; readonly sessionId: string; readonly run: number; readonly cancel?: boolean | undefined }): Promise<{ readonly stopped: boolean }>;
  /** The events of a session as items (cursor = seq); ends after `ended`. */
  speechFollow(input: { readonly caller: AiCaller; readonly sessionId: string; readonly after?: number | undefined; readonly signal?: AbortSignal | undefined }): AsyncGenerator<SpeechStreamItem, void, undefined>;
  /** Store (`granted: true`) or withdraw the person's consent to send audio to a remote model address. A local address answers `granted: true`. */
  speechConsent(input: { readonly caller: AiCaller; readonly model: string; readonly granted: boolean }): { readonly model: string; readonly granted: boolean };
  /** `browser_profiles.list`: the browser access profiles, by name (docs/BROWSER_PROFILES.md). */
  listBrowserProfiles(): Promise<{ readonly items: readonly BrowserProfileView[] }>;
  /** `browser_profiles.get`: one profile by id, or by name; `browser_profile_not_found` when there is none. */
  getBrowserProfile(idOrName: string): Promise<{ readonly profile: BrowserProfileView }>;
  /** `browser_profiles.put`: create or replace a profile and record its version; `browser_profile_name_taken`, `browser_profile_invalid_pattern`. */
  putBrowserProfile(input: PutBrowserProfileInput): Promise<{ readonly profile: BrowserProfileView }>;
  /** `browser_profiles.delete`: record a tombstone, then remove the profile; `browser_profile_not_found` when there is none. */
  deleteBrowserProfile(profileId: string, caller?: AiCaller): Promise<{ readonly removed: boolean }>;
  /** `computer_profiles.list`: the computer access profiles, by name (docs/COMPUTER.md). */
  listComputerProfiles(): Promise<{ readonly items: readonly ComputerProfileView[] }>;
  /** `computer_profiles.get`: one profile by id, or by name; `computer_profile_not_found` when there is none. */
  getComputerProfile(idOrName: string): Promise<{ readonly profile: ComputerProfileView }>;
  /** `computer_profiles.put`: create or replace a profile and record its version; `computer_profile_name_taken`, `computer_profile_invalid_pattern`. */
  putComputerProfile(input: PutComputerProfileInput): Promise<{ readonly profile: ComputerProfileView }>;
  /** `computer_profiles.delete`: record a tombstone, then remove the profile; `computer_profile_not_found` when there is none. */
  deleteComputerProfile(profileId: string, caller?: AiCaller): Promise<{ readonly removed: boolean }>;
  /** The plugins rows: what they are, never their options. */
  listPlugins(): { readonly items: readonly PluginListed[] };
  /** What plugins and `config/ui/` put in the app's slots, for a caller that holds these scopes (default: all). Docs: specs/UI_SLOTS.md. */
  listUi(holds?: HoldsScope, options?: UiListOptions): UiList;
  /** The installed UI plugins (`ui.plugins.*`, docs/PLUGINS.md "UI plugins"). The folder is `AGENT_HARNESS_UI_PLUGINS_DIR`. */
  /** The person's overrides of the shipped plugin rows (`plugins.set_enabled`, `plugins.reset`). */
  readonly pluginOverrides: PluginOverrides;
  setPluginEnabled(input: { readonly id: string; readonly enabled: boolean }): ReturnType<typeof setPluginEnabled>;
  resetPlugin(input: { readonly id: string }): ReturnType<typeof resetPlugin>;
  /** The plugin capability grants (`plugins.grants.*`, docs/PLUGIN_CAPABILITIES.md). */
  readonly pluginGrants: PluginGrants;
  /** The plugin audit trail (the host writes it; no plugin ctx has it). `audit.sensitiveUse` is the hook point for `secrets`, `native` and `network`. */
  readonly pluginAudit: PluginAudit;
  /** Kill one plugin (the kernel's kill order), keep it off for the next boot, record it. */
  killPlugin(id: string, actor: string): Promise<IKilledPlugin>;
  /** Keep the safe mode choice for the next boot; it takes effect on restart. */
  setSafeMode(enabled: boolean, actor: string): ISafeModeSet;
  /** Turn the global kill flag on or off. */
  setGlobalKill(enabled: boolean, actor: string): Promise<IKillAllSet>;
  killPluginFor(input: Parameters<typeof killPlugin>[1]): ReturnType<typeof killPlugin>;
  /** The latest rows of the plugin audit trail, newest first (`plugins.audit.list`). */
  listPluginAudit(input: Parameters<typeof listPluginAudit>[1]): ReturnType<typeof listPluginAudit>;
  setSafeModeFor(input: Parameters<typeof setSafeMode>[1]): ReturnType<typeof setSafeMode>;
  setGlobalKillFor(input: Parameters<typeof setGlobalKillFlag>[1]): ReturnType<typeof setGlobalKillFlag>;
  approvePluginGrant(input: Parameters<typeof approvePluginGrant>[1]): ReturnType<typeof approvePluginGrant>;
  denyPluginGrant(input: Parameters<typeof denyPluginGrant>[1]): ReturnType<typeof denyPluginGrant>;
  revokePluginGrant(input: Parameters<typeof revokePluginGrant>[1]): ReturnType<typeof revokePluginGrant>;
  removeUiPlugin(input: Parameters<typeof removeUiPlugin>[1], caller: Parameters<typeof removeUiPlugin>[2]): ReturnType<typeof removeUiPlugin>;
  listUiPlugins(): ReturnType<typeof listUiPlugins>;
  /** Check a plugin folder or inline files; writes nothing. */
  validateUiPlugin: typeof validateUiPlugin;
  /** Install a plugin (refused before any write when incompatible) and record a `ui_plugin` version. */
  installUiPlugin(input: Parameters<typeof installUiPlugin>[1], caller: Parameters<typeof installUiPlugin>[2]): ReturnType<typeof installUiPlugin>;
  setUiPluginStatus(input: Parameters<typeof setUiPluginStatus>[1], caller: Parameters<typeof setUiPluginStatus>[2]): ReturnType<typeof setUiPluginStatus>;
  /** Put an old `ui_plugin` version back as a new one. */
  restoreUiPlugin(input: Parameters<typeof restoreUiPlugin>[1], caller: Parameters<typeof restoreUiPlugin>[2]): ReturnType<typeof restoreUiPlugin>;
  /** The slot catalogue, built from the protocol tables (`ui.slots.list`). */
  listUiSlots(): ReturnType<typeof listUiSlots>;
  /** One level of the folders granted to a session or project (`files.tree`): read-only, never content, granted roots only. */
  filesTree(input: FilesTreeInput): Promise<FilesTreeOutput>;
  /** The text of one file inside a granted folder (`files.view`; `files.read` is the attachment download): read-only, capped, never binary. */
  filesView(input: FilesViewInput): Promise<FilesViewOutput>;
  /** Files and folders by name under the folders granted to a session or project (`files.find`): ranked, bounded, read-only, links never followed. */
  filesFind(input: FilesFindInput): Promise<FilesFindOutput>;
  /** What each turn of the session changed in its working folder (`sessions.turn_changes.list`). Needs `view`; `{ off }` when there are no snapshots. */
  turnChangesList(input: TurnChangesInput): Promise<TurnChangesListOutput>;
  /** The unified diff of one turn, of one file or all (`sessions.turn_changes.diff`). Needs `view`; `turn_not_found`. */
  turnChangesDiff(input: TurnChangesDiffInput): Promise<TurnChangesDiffOutput>;
  /** Puts the files of a turn (or of it and every later one: `after`) back (`sessions.turn_changes.undo`). Needs the right to run the session; `turn_changes_conflict` writes nothing. */
  turnChangesUndo(input: TurnChangesUndoInput): Promise<TurnChangesUndoOutput>;
  /** What the branch of each repo of the session's task folder changed since its recorded base (`sessions.branch_changes.list`); `{ off }` when there is no task folder. */
  branchChangesList(input: TurnChangesInput): Promise<BranchChangesListOutput>;
  /** The diff of one file of the branch against its base (`sessions.branch_changes.diff`). */
  branchChangesDiff(input: TurnChangesInput & { readonly path: string; readonly repo?: string | undefined }): Promise<BranchChangesDiffOutput>;
  /** The local git branches of each repo folder the session reaches (`sessions.branches.list`). Needs `view`. */
  branchesList(input: BranchesInput): Promise<BranchesListOutput>;
  /** Switches one repo folder of the session to a local branch with a plain `git switch` (`sessions.branches.switch`). Needs the right to run the session; refused when dirty, held by another worktree, unknown, or while a turn runs. */
  branchesSwitch(input: BranchesSwitchInput): Promise<RepoBranches>;
  /** The local git branches of each repo folder of a project or one of its task folders (`projects.branches.list`). Needs `view`. */
  projectBranchesList(input: ProjectBranchesInput): Promise<BranchesListOutput>;
  /** Switches one repo folder of a project or one of its task folders to a local branch with a plain `git switch` (`projects.branches.switch`). Needs `admin`. */
  projectBranchesSwitch(input: ProjectBranchesSwitchInput): Promise<RepoBranches>;
  /** The MCP servers declared and their state (docs/MCP.md). Refused `mcp_not_configured` with no `mcp-servers` plugin. */
  listMcpServers(): { readonly items: readonly McpServerListed[] };
  /** Connect a declared server by its id, or a new http server by URL. A server that does not connect stays declared, `failed`, and the refusal says why. */
  connectMcpServer(input: ConnectMcpInput): Promise<McpServerListed>;
  disconnectMcpServer(serverId: string): Promise<McpServerListed>;
  /** Change how a server's tools reach the model (`always` or `on_demand`); kept across restarts, in force from the next turn. */
  setMcpServerLoading(serverId: string, loading: McpLoading): Promise<McpServerListed>;
  /** Forget a server a person connected; a declared one is refused `mcp_server_refused`. */
  removeMcpServer(serverId: string): Promise<{ readonly version: number | null }>;
  /** Attach a client's own MCP servers to one session: connected for it only, never kept (docs/MCP.md "Session servers"). A server that does not connect comes back `failed`. */
  attachSessionMcpServers(input: { readonly caller: AiCaller; readonly sessionId: string; readonly servers: readonly SessionMcpServerInput[] }): Promise<{ readonly items: readonly McpServerListed[] }>;
  /** Disconnect and forget the servers attached to a session (also done when the session is deleted). */
  detachSessionMcpServers(input: { readonly caller: AiCaller; readonly sessionId: string }): Promise<{ readonly removed: readonly string[] }>;
  /** The marketplaces, the plugins they list, what is installed and the skill repositories imported (docs/MARKETPLACE.md). Throws `marketplace_not_configured` when no `marketplace` row is mounted. */
  marketplaceList(): IMarketplaceListed;
  /** What a plugin or a skill repository would bring in, without bringing it in. */
  marketplaceInspect(input: { readonly kind: MarketplaceKind; readonly ref: string }): IMarketplaceInspected;
  /** Add a marketplace, install a plugin or import a skill repository (the last two need `trusted`). */
  marketplaceAdd(input: MarketplaceCall): IMarketplaceDone;
  /** Fetch again: a git marketplace, an installed plugin or an imported skill repository. */
  marketplaceUpdate(input: MarketplaceCall): IMarketplaceDone;
  /** Remove a marketplace, uninstall a plugin or delete an imported skill repository. */
  marketplaceRemove(input: Omit<MarketplaceCall, "trusted">): IMarketplaceDone;
  /** Turn an installed plugin on or off in a scope. */
  marketplaceSetEnabled(input: { readonly ref: string; readonly enabled: boolean; readonly scope?: Scope }): IMarketplaceDone | Promise<IMarketplaceDone>;
  /** Community plugins (docs/PLUGINS.md): the gate, the in-flight states and the catalogue read last. */
  readonly community: CommunityRuntime;
  /** `plugins.catalogue.list`: the community catalogue with what is installed and the state of each entry. */
  communityCatalogueList(input: { readonly query?: string }): ICommunityCatalogue;
  communityInspect(input: { readonly id: string; readonly version?: string }): Promise<ICommunityInspected>;
  communityInstall(input: { readonly id: string; readonly version?: string; readonly sha256?: string; readonly trusted?: boolean }): Promise<ICommunityDone>;
  communityUpdateCheck(input: { readonly id: string }): Promise<ICommunityUpdateChecked>;
  communityUpdate(input: { readonly id: string; readonly trusted?: boolean }): Promise<ICommunityDone>;
  communityAddUrl(input: { readonly url: string; readonly version?: string; readonly sha256?: string; readonly trusted?: boolean }): Promise<ICommunityDone>;
  communityUninstall(input: { readonly id: string }): Promise<ICommunityDone>;
  communityGateGet(): ICommunityGateSet;
  communityGateSet(input: Parameters<typeof communityGateSet>[1]): ReturnType<typeof communityGateSet>;
  /** Keep an uploaded zip as a source for a skill import (a folder the page zipped is the same): the `ref` it returns goes to `marketplaceInspect` and `marketplaceAdd` with kind `skills`. */
  marketplaceUpload(input: { readonly name: string; readonly data: Uint8Array }): IMarketplaceUploaded;
}

/** Who acts on tokens: a resolved caller and its tenant (an `IAuthResult` is one). */
export type ApiTokenActor = { readonly caller: AiCaller; readonly tenant: string };

export type CreateApiTokenInput = {
  readonly actor: ApiTokenActor;
  /** What the token is for. */
  readonly name: string;
  /** The caller the token resolves to. */
  readonly callerId: string;
  readonly callerKind?: AiCaller["kind"];
  readonly callerName?: string;
  readonly scopes: readonly string[];
  readonly expiresAt?: Date;
  /** Limits of the model API (docs/AUTH.md); left out: unlimited. */
  readonly limits?: Partial<ITokenLimits>;
};
export type CreatedApiToken = {
  /** The token itself: shown this once. */
  readonly token: string;
  readonly record: ApiTokenInfo;
};


/** Who the host acts as where an operation needs a caller (seeding the session types). */
const HOST_CALLER = AiCallerSchema.parse({ id: "host", kind: AiCallerKind.Service });

/**
 * An agent source that builds `agent` from the registries for each turn. On our own loop it runs the session graph of the
 * session type's runtime (`graphKind(runtime.graph).graphFor`, built from `config.graph`), so what the type's settings switch
 * on (a title, the facts to keep, recall, the turn summary) happens; an agent that names its own `graph` or a harness keeps it.
 */
export function registryAgentSource(
  root: IKernel["root"],
  agent: HostAgent,
  systemPrompt?: SystemPromptSource,
  overlay?: AgentOverlayFor,
  /** Offer the catalog's agents to the model as delegates, each by its `description` (a session that is itself a delegate is offered none). */
  offerCatalog = false,
  /** The project bindings of the sessions (ProjectBinding.ts): a bound session works in its project's folder and is told the project. */
  bindings?: ProjectBindings,
  /** Told when a turn note source fails or times out and is left out of the turn. */
  onNoteSkipped?: (name: string, error: unknown) => void,
  /** The meter note's reader of a session (methods/MeterReader.ts); absent: the meter tells nothing. */
  meterOf?: (session: Session) => () => Promise<MeterReading | null>,
  /** The plugin turn tools of a turn (`PluginTurnTools.ts`); the names of the other sources are passed so a plugin never shadows them. Absent: none. */
  pluginTools?: (session: Session, turnId: string | undefined, reserved: ReadonlySet<string>, toolsEnabled: readonly string[] | null) => Promise<PluggedTools>,
  /** Told which plugin owns each tool the plugins offer in a turn (provenance); the map fills as the tools are listed. */
  onToolOwners?: (session: Session, owners: ReadonlyMap<string, string>) => void,
  /** The plugin delegate options of a lead's catalog delegates (`PluginDelegates.ts`). Absent: the host default for every delegate. */
  delegateOptions?: (scope: { readonly sessionId: string; readonly projectId: string | null; readonly leadId: string | null }, delegateIds: readonly string[]) => Promise<(agentId: string) => IDelegateOptions>,
): IAgentSource {
  return {
    agentFor: async (session, config, options) => {
      // read the session's project binding now, before the file tools resolve its folder (they read the map, they cannot wait on the database)
      const reading = (options.commit as Partial<ReadingSink>).reading;
      const project = bindings === undefined ? null : reading === undefined
        ? await bindings.refresh(session)
        : await reading(async (uow) => await loadBinding(uow, session)) as Awaited<ReturnType<typeof loadBinding>>;
      bindings?.set(session.id, project);
      bindings?.setReferences(session.id, referencePathsOf(config));
      // a chat (bound to no project) reaches its own list, read now for the same reason; a project session has none of it
      if (bindings !== undefined) {
        if (project !== null) {
          bindings.chats.drop(session.id);
        } else if (reading === undefined) {
          await bindings.chats.refresh(session);
        } else {
          await reading(async (uow) => await bindings.chats.refresh(session, uow));
        }
      }
      // a session bound to an agent of the catalog: its overlay (`BoundAgent.ts`: instructions, skill and server selection, revision); null runs as before
      const bound = overlay === undefined ? null : await overlay(session, options);
      const kind = options.runtime === null ? null : graphKind(options.runtime.graph);
      const harness = config.harness ?? options.runtime?.harness ?? agent.harness;
      const runsOwnGraph = harness === undefined || root.harnessRouter.route(harness).capabilities.graph;
      const graph = runsOwnGraph && agent.graph === undefined && kind !== null ? kind.graphFor?.(config) ?? null : null;
      // the model is told its working folder when a file tool is enabled for the turn; the folders a person gave are a turn note, not system text (Workspace.ts)
      // skills: the `paths` filter reads the live working folder, so a matching file that appears changes the list (a cold turn); a per-session frozen list would need a stored field, so it is not done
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
      // when a shell is enabled the model is told its real shell and the OS, and the notes speak of commands, not of file tools
      const shell = folder === null ? null : sessionShell(root, agent.tools, enabled);
      // the system prompt files, read now (every turn builds the agent again), then whatever instructions the agent has of its own
      const prompt = readSystemPrompt(systemPrompt);
      const sessionText = bound === null ? null : config.instructions?.text;
      const instructions = [prompt, agent.instructions, bound?.instructions, sessionText]
        .filter((part): part is string => part !== null && part !== undefined && part !== "")
        .join("\n\n");
      const tools = bound === null ? agent.tools : toolsOfOverlay(root, bound, agent.tools);
      let delegates = agent.delegates;
      if ((offerCatalog || project !== null || catalogLeadOf(bound).delegates.length > 0) && session.parentSessionId === null && root.agents.list().length > 0) {
        // a placeholder runs a catalog delegate only where no session host does; the child session runs it as the agent
        const placeholder = await registryAgent(root, { ...agent, name: "agent", tools: [], delegates: [], commit: options.commit, provenance: false });
        const lead = catalogLeadOf(bound);
        const delegateScope = { sessionId: session.id, projectId: project === null ? null : project.projectId, leadId: lead.id };
        // what each delegate's tool takes: the plugins' options folded now (nothing where none spoke); no plugin source: nothing
        const optionsOf = lead.delegates.length === 0 ? (): IDelegateOptions => ({}) : delegateOptions === undefined ? (): IDelegateOptions => ({}) : await delegateOptions(delegateScope, lead.delegates);
        delegates = [...(agent.delegates ?? []), ...catalogDelegates(root, placeholder, new Set((agent.delegates ?? []).map((delegate) => delegate.name)), lead, config.limits?.maxRunningDelegates ?? DEFAULT_MAX_RUNNING_DELEGATES, optionsOf)];
      }
      // the notes, in a stable order (Notes.ts): the folders a person gave, the project, then the sources that come after
      const readChildren = reading !== undefined && (options.binding?.agentId === DEFAULT_PROJECT_AGENT || session.agentRef === DEFAULT_PROJECT_AGENT || (delegates?.length ?? 0) > 0)
        ? async () => await reading((uow) => runningChildren(uow, session.id)) as Awaited<ReturnType<typeof runningChildren>>
        : undefined;
      const notes = await composeNotes(
        NOTE_SOURCES,
        { session, settings: config, folders: folder === null ? null : bindings?.chats.get(session.id) ?? [], project, shell, now: () => new Date(), git: createGitReader(), workspace: folder, redact: (text) => scrubPatterns(liveRedactor(root)?.scrub(text) ?? text).text, system: readSystemInfo(), ...(meterOf === undefined ? {} : { meter: meterOf(session) }), ...(readChildren === undefined ? {} : { runningChildren: readChildren }) },
        { onSkip: onNoteSkipped },
      );
      if (options.services !== undefined) { noteBrowserTurn(session, options.services); noteComputerTurn(session, options.services); } // the browser and computer ports (`ctx.browserAutomation`, `ctx.computerAutomation`) start a generation for this turn
      const catalogue = options.services === undefined ? undefined : await automationCatalogueTools(session, options.services, tools);
      // the plugin turn tools (`turn_tools`, PluginTurnTools.ts), the script___ tools of the `script-tools` plugin among them (docs/SCRIPT_TOOLS.md; built again at each turn start): one more source of the union; its aclose runs the plugins' cleanups (turn end, cancel and failure)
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
      if (!runsOwnGraph && project === null && harnessCwd !== null && !existsSync(harnessCwd)) {
        mkdirSync(harnessCwd, { recursive: true });
      }
      // a throw while the arguments are made also runs the cleanups: it is inside the promise chain
      const made = await Promise.resolve().then(() => registryAgent(root, {
        name: "agent",
        redactToolResults: secretsToolRedactor(root),
        ...agent,
        ...(harness === undefined ? {} : { harness }),
        ...(delegates === undefined ? {} : { delegates }),
        ...(instructions === "" ? {} : { instructions }),
        ...(tools === undefined ? {} : { tools }),
        ...(turnTools === undefined ? {} : { turnTools }),
        ...(bound === null ? {} : { skillNames: bound.skillNames, skills: [...(agent.skills ?? []), ...bound.inlineSkills] }),
        ...(folder === null ? {} : { skills: [...(agent.skills ?? []), ...(bound?.inlineSkills ?? []), workspaceSkill(folder, project !== null, shell)], workspace: folder }),
        ...(harnessCwd === null ? {} : { harnessCwd }),
        ...(notes.length === 0 ? {} : { note: notes }),
        // the type's and the session's limits and permissions are laid over the agent's own: a person's choice (Full access) widens, a request still only narrows
        settings: withLayerPermissions(withTypeLimits(options.wake === undefined ? agent.settings : aiAgentConfigOverriddenBy(AiAgentConfigSchema.parse(agent.settings ?? {}), AiAgentConfigSchema.parse({ approvals: { autoApprove: options.wake.access } })), effectiveConfig), effectiveConfig),
        ...(graph === null ? {} : { graph }),
        commit: options.commit,
      })).catch(async error => { await catalogue?.aclose(); await plugged?.aclose?.(); throw error; });
      return bound === null ? made : builtAgent(made, { revision: bound.revision, definition: bound.definition, extraTools: bound.extraTools });
    },
  };
}

/** `registryAgentSource` with the host's overlay: a session bound to an agent of the catalog runs as it (`BoundAgent.ts`), any other as before. */
export function boundAgentSource(root: IKernel["root"], agent: HostAgent, systemPrompt?: SystemPromptSource, offerCatalog = false, bindings?: ProjectBindings, onNoteSkipped?: (name: string, error: unknown) => void, meterOf?: (session: Session) => () => Promise<MeterReading | null>, pluginTools?: Parameters<typeof registryAgentSource>[8], onToolOwners?: Parameters<typeof registryAgentSource>[9], delegateOptions?: Parameters<typeof registryAgentSource>[10]): IAgentSource {
  return registryAgentSource(root, agent, systemPrompt, boundAgentOverlay(root), offerCatalog, bindings, onNoteSkipped, meterOf, pluginTools, onToolOwners, delegateOptions);
}

/** The one dispatcher of the host: the one given, or a new one holding the hooks given. It always holds the built-in guards (`BuiltinHooks.ts`), ahead of the others. */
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

/** The options of the `files` row for the host's option: a store instance is passed as a function that returns it (the plugin loader of the compiled app copies option values: an instance would lose its methods). */
function filesRow(files: HostOptions["files"]): Record<string, unknown> {
  if (files === undefined) {
    return {};
  }
  return "put" in files && typeof files.put === "function" ? { source: () => files } : (files as Record<string, unknown>);
}

/** The options of the `auth` row for the host's option: an `IAuth` is passed as a function that returns it (the loader copies option values). */
function authRow(auth: HostOptions["auth"]): Record<string, unknown> {
  if (auth === undefined) {
    return {};
  }
  return "authenticate" in auth && typeof auth.authenticate === "function" ? { source: () => auth } : (auth as Record<string, unknown>);
}

/** The options of an `extractors` row, as a program gives them to the host: plain values, so they reach the plugin as they are. */
export type HostExtractorsRow = { readonly defaults?: boolean; readonly workerUrl?: string; readonly limits?: Readonly<Record<string, number>> };

/** The options of the `extractors` row for the host's option: `true` is the shipped set, a registry is passed as a function that returns it (the loader copies option values). */
function extractorsRow(extractors: HostOptions["extractors"]): Record<string, unknown> {
  if (extractors === undefined) {
    return {};
  }
  if (extractors === true) {
    return { defaults: true };
  }
  return "register" in extractors ? { source: () => extractors } : { ...extractors };
}

/** The options of the `secrets` row for the host's options: a store is passed as a function that returns it, the development flag rides along (the loader copies option values). */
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

/**
 * Build a host: boot the kernel (or take one), mount the seams the options give, check the storage seam is there, seed the
 * session types, and hand back the handle. Nothing runs in the background until `start()`.
 */
/** The plugin rows with the host options that fill their options (`workspaces`, `commands`). */
function rowsOfOptions(rows: readonly IPluginRowInput[], options: HostOptions, bindings: ProjectBindings): readonly IPluginRowInput[] {
  const withHooks = rowsWithSessionHooks(rows, bindings);
  const withWorkspaces = options.workspaces === undefined ? withHooks : rowsWithWorkspaces(withHooks, options.workspaces);
  const withFolders = options.workspaceFolders === undefined ? withWorkspaces : rowsWithFolders(withWorkspaces, options.workspaceFolders);
  const withOutput = options.toolOutputDir === undefined ? withFolders : rowsWithToolOutput(withFolders, options.toolOutputDir);
  const withCommands = options.commands === undefined ? withOutput : rowsWithCommands(withOutput, options.commands);
  return options.promptsDir === undefined ? withCommands : rowsWithPrompts(withCommands, options.promptsDir);
}

export async function createHost(options: HostOptions = {}): Promise<IHost> {
  if (options.kernel !== undefined && options.plugins !== undefined) {
    throw new Error("createHost takes a kernel or the plugins to boot one, not both");
  }
  const owned = options.kernel === undefined;
  const bindings = new ProjectBindings();
  // the prompts plugin refuses to mount on a folder that is not there
  if (options.promptsDir !== undefined) {
    mkdirSync(options.promptsDir, { recursive: true });
  }
  const overridesPath = options.pluginOverrides ?? process.env[PLUGIN_OVERRIDES_ENV];
  const shippedRows = options.kernel === undefined ? rowsOfOptions(await rowsOf(options.plugins), options, bindings) : [];
  const pluginOverrides = new PluginOverrides(overridesPath, shippedRows);
  const allow = typeof options.plugins === "string" ? loadPluginsConfig(options.plugins).allow : {};
  let kernelRef: IKernel | undefined;
  let hostRef: Host | undefined;
  const now = (): number => (kernelRef === undefined ? new Date() : liveClock(kernelRef.root).now()).getTime();
  // the audit trail is the host's alone: it publishes `plugin.audit` on the host bus and no plugin ctx holds it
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
  // the enabled community plugins mount with the rest; their rows are not in the plugins file or the overrides file
  const communityRows = marketplaceRows(shippedRows, community.gate, safeMode);
  const kernel =
    options.kernel ??
    (await bootHarness({ grants: pluginGrants, onCapabilityDenied: pluginAudit.denied, allow, safeMode, plugins: [...rowsWithPluginOverrides(shippedRows, readPluginOverrides(overridesPath)), ...communityRows], ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }), ...(options.modules === undefined ? {} : { modules: options.modules }) }));
  kernelRef = kernel;
  const host = new Host(kernel, owned, options, bindings, pluginOverrides, pluginGrants, pluginAudit, community);
  hostRef = host;
  try {
    await host.open();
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

class Host implements IHost {
  get councilPort(): CouncilPort {
    return councilPort(this, this.options.agent?.model);
  }
  readonly browserAutomationRelay = new HostBrowserAutomationRelay(work => this.withEnv(work), () => this.tenant);
  readonly computerAutomationRelay = new HostComputerAutomationRelay(work => this.withEnv(work), () => this.tenant);
  async pendingBrowserActions(input: { caller: AiCaller; sessionId: string; limit?: number }) { return this.withEnv(env => automationCatalogue.pendingBrowserActions(env, input, this.browserAutomationRelay.authority())); }
  /** The per-call fence of the computer relay: it aborts with the call and stays current only while the bound controller is the one named. */
  private computerOperation(reference: { controllerInstanceId: string; controllerEpoch: number }) {
    const controller = new AbortController();
    const current = () => { const bound = this.computerAutomationRelay.authority().controller; return bound?.controllerInstanceId === reference.controllerInstanceId && bound.controllerEpoch === reference.controllerEpoch; };
    return { signal: controller.signal, assertCurrent: async () => { if (!current()) { controller.abort(); throw new automationCatalogue.SessionConflict(AiErrorCode.VersionConflict, "native computer controller changed"); } } };
  }
  /** The relay throws plain errors for a refusal; the wire gets an existing code. */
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
    return this.withEnv(env => automationCatalogue.computerStatus(env, { ...input, ...(unavailable === undefined ? {} : { unavailable }) }, scope));
  }
  async listBrowserGrants(input: { caller: AiCaller; sessionId: string }) { return this.withEnv(env => automationCatalogue.listBrowserGrants(env, input, this.browserAutomationRelay.authority())); }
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
  async listBrowserCaptures(input: { caller: AiCaller; sessionId: string }) { return this.withEnv(env => automationCatalogue.listBrowserCaptures(env, input, this.browserAutomationRelay.authority())); }
  async readBrowserCapture(input: { caller: AiCaller; captureId: string }) { return this.withEnv(env => automationCatalogue.readBrowserCapture(env, input, this.browserAutomationRelay.authority())); }
  async promoteBrowserCapture(input: { caller: AiCaller; captureId: string }) { return this.withEnv(env => automationCatalogue.promoteBrowserCapture(env, input, this.browserAutomationRelay.authority())); }
  private automationDriver: AutomationRunDriver | undefined;
  private automationConsumer: ConsumerHandle | undefined;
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

  private readonly runner = new Runner((event) => this.report(event));

  private kept: { readonly service: StorageService; readonly unit: ISessionUnitOfWork } | undefined;

  /** The lifecycle (HostPhase.ts): every change goes through `advance`. */
  private phase: HostPhase = "created";

  /** The one disposal every `dispose()` caller shares. */
  private disposal: Promise<void> | null = null;

  private readonly running: HostLoop[] = [];

  private readonly hooks: HookDispatcher | null;

  private readonly stopConfigHooks: () => void;
  readonly sessionHookActions: SessionHookActions;
  private readonly stopPluginHooks: () => void;
  /** Provenance of the plugin turn tools: the owner plugin of each tool of a session's latest turn (`toolOwner`). */
  private readonly toolOwners = new Map<string, ReadonlyMap<string, string>>();

  /** The plugin that offers the tool `name` in the latest turn of `sessionId`; undefined for a core tool or another source. */
  toolOwner(sessionId: string, name: string): string | undefined {
    return this.toolOwners.get(sessionId)?.get(name);
  }

  private readonly stopUiWatch: () => void;
  private readonly stopScriptToolsWatch: () => void;

  /** The feed turns publish to and `followTurn` reads: the option, or the in-process one `following` asks for. */
  private readonly feed: ITurnFeed | null;

  /** Flows (requests, detached turns) on the one unit a store without concurrent units shares: a failure rolls the unit back only when it is alone on it. */
  // SQLite shares a unit: project setup/savepoints and deletion must finish before
  // the next workspace command starts. PostgreSQL also locks the project row.
  private projectWorkspaceTail: Promise<unknown> = Promise.resolve();
  private projectWorkspaceCommand<T>(work: () => Promise<T>): Promise<T> {
    const next = this.projectWorkspaceTail.then(work, work);
    this.projectWorkspaceTail = next.catch(() => undefined);
    return next;
  }

  /** The turns running without a caller waiting on them (`runDetached`). */
  private readonly detached = new Set<Promise<void>>();

  /** Aborted by `dispose`: ends every follow. */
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
  ) {
    this.snapshots = options.snapshotsDir === undefined ? null : createTurnSnapshots({ snapshotsDir: options.snapshotsDir });
    this.bindings.attachTerminals((who) => (this.terminalsEnabled ? this.agentTerminals(who) : null));
    this.bindings.attach(async (session) => await this.withEnv(async (env) => await loadBinding(env.uow, session)));
    this.bindings.chats.attach(
      () => (this.workspaceFoldersFile === null ? [] : workspaceFolderStore(this.workspaceFoldersFile).list()),
      async (work) => await this.withEnv(async (env) => await work(env.uow)),
    );
    this.worker = options.worker ?? `${hostname()}-${process.pid}`;
    this.preferences = filePreferences(options.notificationPreferences ?? process.env[NOTIFICATION_PREFERENCES_ENV]);
    // the talk tools (agent_message, agent_ask_parent) deliver in this host's environment: its agent source, and its way to run the turn a message makes
    setHostEnv((uow) => liveSessionEnv(this.kernel.root, uow, this.fixed()));
    this.client = registryClient(kernel.root);
    this.modelApi = new ModelApi({ client: this.client, offerings: async () => await listModels(this) });
    this.hooks = dispatcherOf(options.hooks);
    this.sessionHookActions = new SessionHookActions(options.sessionHookScripts, this.hooks, () => this.bus(), () => this.tenant);
    const following = options.following === undefined || options.following === true ? {} : options.following;
    this.feed = options.feed ?? (options.following === undefined ? null : new MemoryTurnFeed(following.feed));
    this.stopConfigHooks = forwardRegistryChanges(kernel, this.hooks, { clock: liveClock(kernel.root), tenant: () => this.tenant });
    this.stopPluginHooks = this.hooks === null ? () => undefined : mountPluginHooks(kernel, this.hooks, () => options.pluginHooks !== false, hostLookupSource((work) => this.withEnv(work), () => this.tenant));
    this.stopUiWatch = this.forwardUiChanges();
    this.stopScriptToolsWatch = this.forwardScriptToolChanges();
    if (options.onEvent !== undefined) {
      this.listeners.add(options.onEvent);
    }
  }

  get tenant(): string {
    return liveTenant(this.kernel.root)();
  }

  /** The roles of the people of the tenant's projects, kept while `projectRoles` is on; null otherwise. */
  private roleIndex: ProjectRoleIndex | null = null;

  /** `ProjectTeam` reading the tenant lazily (as `OwnerOnly` does) and the caller's roles from the index. */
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

  /** Mount the seams the options give (once, in one place), check the storage, seed the session types. */
  async open(): Promise<void> {
    const given = this.options;
    const embedding = given.embedding === undefined ? {} : given.embedding === "none" ? { model: "none" } : given.embedding;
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
    // `ctx.pluginEvents`: the plugins' publish and subscribe over this host's transactional bus (it is read again at each use, so a replaced store is followed)
    if (this.kernel.root.get("pluginEvents") === undefined) {
      new PluginEventsService(this.kernel.root, {
        bus: async () => await this.bus(),
        tenant: () => this.tenant,
        grantedTopics: (plugin) => this.pluginGrants.grantedTopics(plugin),
        isMounted: (plugin) => this.kernel.snapshot().plugins.some((row) => row.id === plugin),
      });
    }
    // `ctx.browserAutomation`: the narrow browser port of the browser-tools plugin (docs/PLUGIN_CAPABILITIES.md). The relay and the bus are read again at each use.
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
    // `ctx.computerAutomation`: the narrow computer port of the computer-tools plugin (docs/COMPUTER.md). The restriction is the computer profile the bound agent names, read lazily at the first prepare.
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
        // rule 3 is off unless a decider model is configured
        ...(this.options.computerDecider?.model === undefined ? {} : { decider: (input, signal) => decideAction(input, { client: this.client, config: this.options.computerDecider! }, signal) }),
      });
    }
    // `ctx.dictationPort`: the narrow dictation port for `@agent-harness/plugin-dictation` (gated by `PluginCapability.Dictation`).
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
    // the storage seam must be there before anything reads it
    void this.storage;
    // the encrypted `secret:db:` provider joins the store the seam holds, reading through the host's own unit
    this.addDbSecrets();
    // an auth seam without its pepper refuses to start, rather than refuse every call later
    await this.authService()?.assertReady();
    await this.openVersions();
    if (given.seedSessionTypes !== false) {
      await this.withEnv(async (env) => {
        await seedSessionTypes(env, { caller: HOST_CALLER });
        // the system labels, in the host's tenant (a tenant met later is seeded when its labels are first read)
        await seedMemoryLabels(env.uow, this.tenant);
      });
    }
    // the library keeps no project repo any more: the one-time cleanup removes what the earlier version added (never fails the host)
    await cleanWorkspaceFolderLibrary(this);
  }

  /**
   * Provide the `versions` seam (the history of the file-backed documents) over this host's store, register the applier of the agents, and learn
   * the version of each agent already recorded (so `agents.list` can say it without a query). Kinds other than the agents register their own.
   */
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
      provider.register("ui_plugin", uiPluginVersionRegistration());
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

  /** Mount the seam `key` from the host's option; refused when a plugins row already provides it (one place). With `mount` false and no option, nothing. */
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
    // a mount that fails records its error and does not throw: without this check a seam that failed (a bad option, a module missing from the compiled map) is only a seam that is absent
    const failed = this.kernel.snapshot().plugins.find((plugin) => plugin.id === id)?.error;
    if (failed !== undefined) {
      throw new Error(`the \`${key}\` seam did not mount: ${failed}`);
    }
  }

  private advance(event: HostPhaseEvent): void {
    this.phase = hostStep(this.phase, event);
  }

  /** Refuse a door the phase has closed (`host_disposed`). */
  private assertOpen(door: HostDoor): void {
    if (!hostAllows(this.phase, door)) {
      throw new HostDisposedError(door);
    }
  }

  private async unit(): Promise<ISessionUnitOfWork> {
    this.assertOpen("work");
    const service = this.storage;
    if (this.kept === undefined || this.kept.service !== service) {
      // the storage plugin was replaced: a unit of the closed store is not used again
      this.kept = { service, unit: await service.unitOfWork("host.kept") };
    }
    return this.kept.unit;
  }

  private fixed(): EnvFixed {
    const options = this.options;
    const storage = (): StorageService => this.storage;
    return {
      worker: this.worker,
      agents: options.agents ?? (options.agent === undefined ? null : boundAgentSource(this.kernel.root, options.agent, options.systemPrompt, options.catalogDelegates === true, this.bindings, (name, error) => this.report({ kind: "note_skipped", name, error }), (session) => meterReaderOf(this, session), (session, turnId, reserved, toolsEnabled) => pluginTurnTools(this.kernel, session, { ...(turnId === undefined ? {} : { turnId }), reserved, toolsEnabled, enabled: () => options.pluginHooks !== false, log: (source, reason) => this.report({ kind: "note_skipped", name: source, error: reason }) }), (session, owners) => this.toolOwners.set(session.id, owners), (scope, delegateIds) => pluginDelegateOptions(this.kernel, delegateIds, scope, { enabled: () => options.pluginHooks !== false, log: (source, reason) => this.report({ kind: "note_skipped", name: source, error: reason }) }))),
      cancelPollSeconds: options.polling?.cancelSeconds ?? 2,
      heartbeatSeconds: options.polling?.heartbeatSeconds ?? 15,
      feed: this.feed,
      wakeups: options.wakeups ?? null,
      onRequestExpired: options.onRequestExpired ?? null,
      onQueueEvent: options.onQueueEvent ?? null,
      onTurnPending: (turnId) => this.runDetached(turnId),
      commands: commandGate(this),
      hooks: this.hooks,
      workspaceProbe: workspaceProbe((id, uow) => this.sessionGitFolders(id, uow)),
      taskFolders: {
        create: (caller, projectId, name, parentSessionId) =>
          hostCreateProjectWorkspace(this, { caller, projectId, name, parent: { kind: LineageKind.Session, id: parentSessionId }, origin: LineageOrigin.Orchestrator }),
      },
      searchTimeoutSeconds: options.searchTimeoutSeconds ?? null,
      client: this.client,
      // a store that gives a unit a connection of its own gets jobs and sub-agents their own; one that shares a unit gets none
      openUnitNow: () => (storage().capabilities.concurrentUnits ? () => lazyUnit(storage().unitOfWork()) : null),
    };
  }

  async env(overrides: Partial<SessionEnv> = {}): Promise<SessionEnv> {
    return liveSessionEnv(this.kernel.root, await this.unit(), this.fixed(), overrides);
  }

  /** The unit of the `withEnv` the running flow is inside (none outside one): a nested `withEnv` checks whether it holds the lease. */
  private readonly flowUnit = new AsyncLocalStorage<{ readonly unit: LeaseAware; readonly label: string }>();

  async withEnv<T>(work: (env: SessionEnv) => PromiseLike<T>, overrides: Partial<SessionEnv> = {}, label: string = "host.withEnv"): Promise<T> {
    return this.runEnv(work, overrides, label, "write");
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
      // the outer unit holds the only connection and this flow waits for it to end: the wait would never finish
      throw new NestedLeaseError(outer.unit.leaseHolder?.()?.label ?? outer.label, label);
    }
    const service = this.storage;
    const readUnit = mode === "read" ? service.readOnlyUnit?.(label) : undefined;
    const unit = await (readUnit ?? service.unitOfWork(label));
    let result: T;
    try {
      // under project roles the policy is synchronous: it reads the roles this unit has just read (kept for ROLE_INDEX_TTL_MS)
      if (this.roleIndex !== null) {
        await this.roleIndex.refresh(unit, this.tenant);
      }
      result = await this.flowUnit.run({ unit: unit as LeaseAware, label }, async () => await work(liveSessionEnv(this.kernel.root, unit, this.fixed(), overrides)));
      await unit.commit();
    } catch (error) {
      await unit.rollback();
      throw error;
    } finally {
      await unit[Symbol.asyncDispose]();
    }
    // what the work wrote may have queued embeddings: the drain goes now rather than at its next interval
    if (mode === "write") this.runner.nudge(HostLoop.Embedding);
    return result;
  }

  private report(event: HostEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // a listener that throws must not stop a loop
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
    // every chat, in a project or not, starts as the shipped orchestrator when the catalog has one this host can run and no agent was asked for
    const lead = this.kernel.root.agents.get(DEFAULT_PROJECT_AGENT);
    const lacking = lead === undefined ? null : missingOf(this.kernel.root, lead.definition as AgentDefinition);
    const leadRuns = lacking !== null && lacking.skills.length + lacking.mcp.length + lacking.tools.length === 0;
    const agent = input.agent ?? (leadRuns ? DEFAULT_PROJECT_AGENT : undefined);
    const made = await this.withEnv((env) => createSession(env, { ...input, ...(agent === undefined ? {} : { agent }), agentRef, tenant: input.tenant ?? this.tenant }));
    // a session made in a project: its folder is known to the file tools from the start
    if (input.project !== undefined) {
      await this.bindings.refresh(made.session);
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

  /**
   * Add the encrypted `db` provider (`secret:db:name`) to the secret store the seam holds, when that store takes providers and has
   * none for `db`. The provider opens a short unit of the host's own for each lookup; the master key is `secretMasterKey` or the
   * `AGENT_HARNESS_MASTER_KEY` environment variable, and a missing one makes a `db` lookup throw `secret_store_unavailable`
   * (never a plaintext fallback). With no `secrets` seam mounted there is no store and nothing is added.
   */
  private addDbSecrets(): void {
    const store = liveSecrets(this.kernel.root);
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
    await this.closeAgentTerminals(input.sessionId);
    // the servers a client attached to this session go with it (best effort: a server that will not close must not keep the session)
    await this.kernel.root.get("mcp")?.detachSession(input.sessionId).catch(() => undefined);
    const output = await this.withEnv((env) => deleteSession(env, input));
    this.bindings.chats.drop(input.sessionId);
    if (this.options.toolOutputDir !== undefined) {
      removeSessionToolOutput(this.options.toolOutputDir, input.sessionId);
    }
    await this.snapshots?.settled(input.sessionId);
    await this.snapshots?.remove(input.sessionId);
    // the commit is ours: what lives outside the database goes now, never before
    await this.withEnv((env) => releaseFileBlobs(env, output.fileBlobs));
    return output;
  }

  async collectFiles(limit: number = DEFAULT_FILES_BATCH): Promise<FileBlobReport | null> {
    return liveFiles(this.kernel.root) === null ? null : await this.withEnv((env) => collectFileBlobs(env, { limit }));
  }

  /** The `auth` seam as it is now, given the host's short units and event stream (asked again at each use: a reloaded plugin is a new service). Null with none. */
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

  /** The seam that makes tokens, after proof that the actor administers its tenant. */
  private tokenAdmin(actor: ApiTokenActor): AuthService {
    const service = this.authService();
    if (service === null || !service.hasDatabase) {
      throw new AuthError(AiErrorCode.AuthNotConfigured, "the host has no database authenticator: API tokens cannot be made");
    }
    if (!canAdminTenant(liveAccess(this.kernel.root), actor.caller, actor.tenant)) {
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
    return liveEmbedding(this.kernel.root)();
  }

  async drain(): Promise<BackgroundDrain | null> {
    const model = this.embedding();
    return model === null && liveExtractors(this.kernel.root) === null ? null : await this.withEnv((env) => drainBackground(env, model));
  }

  async start(): Promise<void> {
    this.assertOpen("start");
    if (this.phase !== "created") {
      return;
    }
    if (this.options.toolOutputDir !== undefined) {
      sweepToolOutput(this.options.toolOutputDir);
    }
    // the turn snapshots follow the bus: open it now so no turn starts before they listen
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
    if (loops.embedding !== false && (this.embedding() !== null || liveExtractors(this.kernel.root) !== null)) {
      this.runner.start({ name: HostLoop.Embedding, everySeconds: loops.embedding?.everySeconds ?? 30, tick: () => this.drain() });
      this.running.push(HostLoop.Embedding);
    }
    if (loops.files !== false && liveFiles(this.kernel.root) !== null) {
      const batch = loops.files?.batch ?? DEFAULT_FILES_BATCH;
      this.runner.start({ name: HostLoop.Files, everySeconds: loops.files?.everySeconds ?? DEFAULT_FILES_SECONDS, tick: () => this.collectFiles(batch) });
      this.running.push(HostLoop.Files);
    }
    const previous = this.options.previousWorker;
    if (previous !== undefined) {
      // a handover: the process before this one drained and stopped, so whatever it still holds is gone now, not after the idle time
      await this.withEnv((env) => recoverStaleTurns(env, { idleForSeconds: 0, workerGone: (workerId) => workerId === previous })).catch((error: unknown) =>
        console.warn("the recovery sweep for the previous worker failed", error),
      );
    }
    if (loops.recovery !== false) {
      const given = loops.recovery?.workerGone ?? null;
      const subAgentTtl = loops.recovery?.subAgentTtlSeconds ?? DEFAULT_SUBAGENT_TTL_SECONDS;
      const workerGone = previous === undefined ? given : async (workerId: string) => workerId === previous || (given !== null && (await given(workerId)));
      this.runner.start({
        name: HostLoop.Recovery,
        everySeconds: loops.recovery?.everySeconds ?? 60,
        // a queue held by an edit lease that ran out drains here too: the turn it starts is `pending`, and the turns loop (or a worker) takes it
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
        tick: () =>
          this.withEnv(async (env) => {
            let ran = 0;
            while (ran < perTick && (await executeNextTurn(env, { worker: this.worker })) !== null) {
              ran += 1;
            }
            return { ran };
          }),
      });
      this.running.push(HostLoop.Turns);
    }
    // the subscriptions deliver while the host runs; a store without webhooks, or a failure here, never stops the host
    await this.webhooks().catch((error: unknown) => console.warn("webhooks did not start", error));
    // the plugin reactions run while the host runs; a failure here never stops the host
    await this.pluginReactions().catch((error: unknown) => console.warn("plugin reactions did not start", error));
    this.advance("started");
    this.announce("started");
  }

  /** Fire the `setup` hook event (observe; names only, never an option or a credential): `created` once at the end of `createHost`, `started` once at the first `start()`. */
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
      embedding: liveEmbedding(this.kernel.root)()?.model ?? "none",
      tenant: this.tenant,
      files: liveFiles(this.kernel.root)?.kind ?? "none",
      extractors: (this.kernel.root.get("extractors") as ExtractorsService | undefined)?.kind ?? "none",
      auth: this.authenticatorNames(),
      seams: Object.fromEntries(SEAM_KEYS.map((key) => [key, services[key] ?? "default"])),
      loops: [...this.running],
      terminals: this.terminalsEnabled,
    };
  }

  /** The host's own keys, each with the layer that set it. */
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
      embedding: { value: liveEmbedding(this.kernel.root)()?.model ?? "none", ...layerOf("embedding") },
      tenant: { value: this.tenant, ...layerOf("tenant") },
      secrets: { value: liveSecrets(this.kernel.root)?.schemes().join(", ") ?? "none", ...layerOf("secrets") },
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
        // the agent's layer as a turn applies it: what it would widen of its type is left out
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
    return (key) => explainSetting(key, input, scope);
  }

  /** The file store now and the credential variables it names that are empty, for the doctor. */
  private filesFact(): { readonly kind: string; readonly missingEnv: readonly string[] } | null {
    const store = liveFiles(this.kernel.root);
    const service = this.kernel.root.get("files") as FilesService | undefined;
    return store === null ? null : { kind: store.kind, missingEnv: service?.missingEnv ?? [] };
  }

  /** The extractors now, and the tenant's files by ingestion state (null when the store cannot be read), for the doctor. */
  private async ingestFact(present: boolean): Promise<{ readonly extractors: string; readonly counts: Awaited<ReturnType<ISessionUnitOfWork["sessionFiles"]["ingestCounts"]>> | null }> {
    const extractors = (this.kernel.root.get("extractors") as ExtractorsService | undefined)?.kind ?? "none";
    return { extractors, counts: present ? await this.withEnv(async (env) => await env.uow.sessionFiles.ingestCounts(this.tenant)) : null };
  }

  /** The secrets seam, every secret reference in the enabled plugin rows with whether it resolves, and the plain values in secret fields. Never a value. */
  private async secretsFact(): Promise<IDoctorSecrets> {
    const store = liveSecrets(this.kernel.root);
    const rows = this.kernel.pluginRows().filter((row) => row.enabled).map((row) => ({ id: row.id, options: row.options }));
    const found = scanRows(rows);
    // a reference is checked the way a plugin resolves it: through the seam, else `secret:env:` alone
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

  /** The authenticators in order, joined, or `none`. */
  private authenticatorNames(): string {
    const service = this.kernel.root.get("auth") as { readonly authenticators?: readonly string[] } | undefined;
    return service?.authenticators?.join(",") || "none";
  }

  /** The auth seam's facts and the tenant's tokens by status (null: no auth seam; tokens null: no store to count in), for the doctor. */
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
    });
  }

  /** Idempotent: every caller, concurrent or later, gets the same promise and none returns before the disposal is done. */
  dispose(): Promise<void> {
    if (this.disposal === null) {
      const browser = this.browserAutomationRelay.cleanupStatus();
      if (browser.retainedListeners > 0 || browser.retainedNativePages > 0 || browser.retainedNativeCaptures > 0) return this.browserAutomationRelay.closeInputs().then(() => {
        const remaining = this.browserAutomationRelay.cleanupStatus();
        if (remaining.retainedListeners > 0 || remaining.retainedNativePages > 0 || remaining.retainedNativeCaptures > 0) throw new Error("browser cleanup unconfirmed; host disposal refused while exact native pages, captures or fixture listeners remain");
        return this.dispose();
      });
    }
    this.disposal ??= this.tearDown();
    return this.disposal;
  }

  private async tearDown(): Promise<void> {
    await this.browserAutomationRelay.closeInputs();
    await this.computerAutomationRelay.closeInputs();
    await this.automationConsumer?.stop();
    await this.automationDriver?.stopOwned();
    this.advance("dispose");
    this.stopConfigHooks();
    this.sessionHookActions.close();
    this.stopPluginHooks();
    this.stopUiWatch();
    this.stopScriptToolsWatch();
    disposeStatusService(this);
    disposeWorktreeWatch(this);
    // the sign-in watchers end first (no probe after the stop), then the shells: a pty must never outlive the host that started it
    await this.harnessesState?.stop();
    await this.closeAllTerminals();
    await this.runner.stop();
    // an open dictation session ends with the host
    this.speechState?.service.close();
    // the engine child exits with the host: on Windows an update cannot replace files a running engine holds
    await (this.options.localTranscriber as { dispose?: () => Promise<void> } | undefined)?.dispose?.().catch(() => undefined);
    // the follows end, and the turns running without a caller are let finish (a unit used after its store is closed fails)
    this.closing.abort();
    // the notification consumer works through units: it stops before the store drains
    await this.keptBus?.attention.then((stop) => stop()).catch(() => undefined);
    await this.keptBus?.snapshots.then((stop) => stop()).catch(() => undefined);
    await this.keptBus?.service.then((service) => service.stop()).catch(() => undefined);
    await Promise.race([Promise.allSettled([...this.detached]), new Promise((resolve) => setTimeout(resolve, DETACHED_GRACE_MS).unref())]);
    // drained: from here every door refuses, and the store closes
    this.advance("drained");
    // the reaction dispatcher reads the bus and the store: stop it before they close
    if (this.reactionsOpening !== undefined) {
      const opened = this.reactionsOpening;
      this.reactionsOpening = undefined;
      await opened.then(({ dispatcher }) => dispatcher.stop()).catch(() => undefined);
    }
    // the webhook consumers read the bus: stop them before it closes
    if (this.webhooksOpening !== undefined) {
      const opened = this.webhooksOpening;
      this.webhooksOpening = undefined;
      await opened.then(({ service }) => service.stop()).catch(() => undefined);
    }
    // the unit first: it belongs to a store that the kernel's disposal closes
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

  // --- memory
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
  // --- models, usage, configuration, files, meta (h-config)
  models = (input?: { readonly providerId?: string }) => listModels(this, input);
  model = (input: { readonly address: string }) => getModel(this, input);
  usageReport = (input: UsageReportInput) => getUsageReport(this, input);
  private readonly accountUsageState = new AccountUsageState();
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
  // --- sessions and feedback (h-sessions)

  private methods(): MethodsContext {
    return {
      worker: this.worker,
      withEnv: (work) => this.withEnv(work),
      withReadEnv: (work) => this.withReadEnv(work),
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

  async sessionWorkspace(input: GetSessionInput): Promise<{ readonly path: string | null; readonly exists: boolean }> {
    const { session } = await this.getSession(input);
    await this.bindings.refresh(session);
    const path = sessionWorkspace(this.kernel.root, session.id);
    return { path, exists: path !== null && existsSync(path) };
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

  getCommand(input: CommandCallerInput & { readonly commandId: string }): Promise<CommandDetailed> {
    return getCommand(this, input);
  }

  saveCommand(input: SaveCommandInput): Promise<CommandDetailed> {
    return saveCommand(this, input);
  }

  deleteCommand(commandId: string): Record<string, never> {
    return deleteCommand(this, commandId);
  }

  importCommand(input: CommandCallerInput & { readonly text: string; readonly save?: boolean }): Promise<ImportCommandOutput> {
    return importCommand(this, input);
  }

  exportCommand(commandId: string): { readonly text: string; readonly fileName: string } {
    return exportCommand(this, commandId);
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

  createProject(input: ProjectCaller & { readonly name: string; readonly repos?: readonly string[] }): Promise<ProjectView> {
    return hostCreateProject(this, input).finally(() => this.roleIndex?.invalidate());
  }

  addProject(input: ProjectCaller & { readonly path: string }): Promise<ProjectView> {
    return hostAddProject(this, input);
  }

  getProject(input: ProjectCaller & { readonly projectId: string }): Promise<ProjectView> {
    return hostGetProject(this, input);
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

  updateProject(input: ProjectCaller & UpdateProjectInput & { readonly projectId: string }): Promise<ProjectView> {
    return hostUpdateProject(this, input);
  }

  removeProject(input: ProjectCaller & { readonly projectId: string }): Promise<Record<string, never>> {
    return this.projectWorkspaceCommand(() => hostRemoveProject(this, input)).finally(() => this.roleIndex?.invalidate());
  }

  listProjectRepos(input: ProjectCaller & { readonly projectId: string }): Promise<ProjectRepo[]> {
    return hostListProjectRepos(this, input);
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

  listDelegateSessions(input: ListDelegatesInput): Promise<DelegateSession[]> {
    return listDelegateSessionsOf(this.methods(), input);
  }

  markSessionSeen(input: MarkSeenInput): Promise<MarkSeenOutput> {
    return markSessionSeenOf(this.methods(), input);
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

  // --- ops: traces, jobs, admin, changes (the bodies are in `methods/`)
  private keptBus: { readonly storage: StorageService["storage"]; readonly bus: Promise<StoredBus>; readonly service: Promise<NotificationService>; readonly snapshots: Promise<() => Promise<void>>; readonly attention: Promise<() => Promise<void>> } | undefined;
  private readonly attention = new AttentionStamps();
  private readonly presence = new Presence();
  private readonly preferences: PreferencesStore;
  private readonly notificationSettingsLock = new AsyncLock();

  async bus(): Promise<Bus> {
    this.assertOpen("work");
    const { storage } = this.storage;
    if (this.keptBus === undefined || this.keptBus.storage !== storage) {
      // the storage plugin was replaced: the bus of the closed store is not used again
      const old = this.keptBus;
      const opened = createStoredBus(storage);
      this.keptBus = { storage, bus: opened, service: opened.then((bus) => startNotificationService(this, bus, this.presence, this.preferences)), snapshots: opened.then((bus) => startTurnSnapshots(this, bus)), attention: opened.then((bus) => followAttention(this.attention, bus)) };
      this.attention.clear();
      this.keptBus.attention.catch(() => undefined);
      this.keptBus.service.catch(() => undefined);
      this.keptBus.snapshots.catch(() => undefined);
      await this.closeBus(old);
    }
    await this.keptBus.service;
    return await this.keptBus.bus;
  }

  /** The notification service first (its consumer reads the store), then the bus. */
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
    const signal = AbortSignal.any([this.closing.signal, ...(input.signal === undefined ? [] : [input.signal])]);
    return watchPresenceFor(this, this.presence, { ...input, signal });
  }

  removePresence(clientId: string): void {
    this.presence.remove(clientId);
  }

  changes(options: ChangesOptions = {}): AsyncIterable<DomainChange | ChangeGap> {
    this.assertOpen("subscribe");
    const signal = AbortSignal.any([this.closing.signal, ...(options.signal === undefined ? [] : [options.signal])]);
    const after = options.after;
    return (async function* (host: Host) {
      const bus = await host.bus();
      yield* changesView(host, bus, () => listUi(host).revision, { ...(after === undefined ? {} : { after }), signal });
    })(this);
  }

  private webhooksOpening: Promise<{ readonly store: IWebhookStore; readonly service: WebhookService; readonly inbound: InboundWebhooks }> | undefined;

  /** The one `WebhookService` of this host: made at first use (or `start()`), its consumers running until `dispose`. */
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

  /** The one reaction dispatcher of this host: made at first use (or `start()`), woken by the `plugin.**` bus events and swept every 30 s, until `dispose`. */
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
      });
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
    const signal = AbortSignal.any([this.closing.signal, ...(options.signal === undefined ? [] : [options.signal])]);
    return (async function* (host: Host) {
      yield* eventsView(host, await host.bus(), { ...options, signal });
    })(this);
  }

  /** `registry/changed` of the `ui` registry becomes one `ui_plugin.changed` event per tick (a plugin reload changes many entries), for `ui.watch`. */
  private forwardUiChanges(): () => void {
    let queued = false;
    return this.kernel.root.on("registry/changed", (change) => {
      if (change.registry !== "ui" || queued) {
        return;
      }
      queued = true;
      queueMicrotask(() => {
        queued = false;
        // a watcher's notice never fails the host (and a closed host publishes nothing)
        void publishHostEvent(this, EventType.UiPluginChanged, null, { revision: listUi(this).revision });
      });
    });
  }

  /**
   * A script tool change (the plugin's cordis event `script-tools/changed`) and a skill change (`registry/changed` of `skills`: the skill writer links a tool to a
   * skill) both become one `script_tools.changed` per tick. The last tool change of the tick names itself; a skills change alone names none.
   */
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
          // a watcher's notice never fails the host (and a closed host publishes nothing)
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

  /** The state of the terminals when they are on (made at first use), else null. */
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

  /** A session ends: the terminals its agent opened are closed (the user's terminals stay). */
  private async closeAgentTerminals(sessionId: string): Promise<void> {
    const registry = this.terminalsState?.registry;
    if (registry === undefined) {
      return;
    }
    const mine = registry.list({ sessionId }).filter((view) => view.opener === TerminalOpener.Agent && view.ownerSessionId === sessionId);
    await Promise.all(mine.map((view) => registry.close(view.id)));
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

  // --- turns and approvals

  /** What the turn methods need of this host. */
  private get turnHost(): TurnMethodsHost {
    return {
      withEnv: (work) => this.withEnv(work),
      runDetached: (turnId) => this.runDetached(turnId),
      streamEnv: () => this.streamEnv(),
      closing: this.closing.signal,
    };
  }

  /**
   * Run the `pending` turn `turnId` in a unit of its own, and then the one its end made (the queue), until none: the caller is not waited on.
   * A turn another worker claimed first is not an error. A failure is told to `onEvent` (`failed`, loop `turn`).
   */
  runDetached(turnId: string): void {
    // outside the flow of the caller: a turn that waits for the caller's lease is not nested in it
    const run = this.flowUnit.exit(async () => {
      for (let next: string | null = turnId; next !== null && hostAllows(this.phase, "detach"); ) {
        const id: string = next;
        try {
          const output = await this.withEnv(async (env) => await executeTurn(env, { turnId: id, worker: this.worker }), {}, TURN_UNIT_LABEL);
          next = output.nextTurn?.state === "pending" ? output.nextTurn.id : null;
        } catch (error) {
          next = null;
          if ((error as { code?: unknown }).code !== "turn_not_pending") {
            this.report({ kind: "failed", loop: HostLoop.DetachedTurn, error });
          }
        }
      }
    });
    this.detached.add(run);
    void run.finally(() => this.detached.delete(run));
  }

  /** An env for a stream, with its own logical unit; `release` settles and disposes it. */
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
    // a plugin hook still answering for the turn is discarded from here on (the dispatcher forgets it at the turn's end)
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

  async listQueue(input: ListQueueInput): Promise<ListQueueOutput> {
    return await turns.queue(this.turnHost, input);
  }

  async withdrawRequest(input: WithdrawRequestInput): Promise<WithdrawRequestOutput> {
    return await turns.withdraw(this.turnHost, input);
  }

  async promoteRequest(input: PromoteRequestInput): Promise<PromoteRequestOutput> {
    return await turns.promote(this.turnHost, input);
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

  async listPendingApprovals(input: ListPendingApprovalsInput): Promise<readonly PendingApproval[]> {
    return await approvals.pending(this.turnHost, input);
  }

  async answerApproval(input: AnswerApprovalInput): Promise<AnswerApprovalOutput> {
    return await approvals.answerAsk(this.turnHost, input);
  }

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

  /** The state of dictation (made at first use). A phrase is one `transcribeWire` call of the host's own client. */
  private speech(): SpeechState {
    this.speechState ??= new SpeechState({
      ...(this.options.speech ?? {}),
      onUtterance: (utterance) => {
        this.options.speech?.onUtterance?.(utterance);
        for (const listener of [...this.dictationListeners]) {
          try { listener(utterance); } catch { /* never break speech */ }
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
  /** The plugin_grants repository of the host's unit (the grant service is its one caller). */
  async withGrantStore<T>(work: (store: IGrantStore) => Promise<T>): Promise<T | undefined> {
    return this.kernel.root.get("storage") === undefined ? undefined : await this.withEnv((env) => work((env.uow as unknown as { pluginGrants: IGrantStore }).pluginGrants));
  }
  removeUiPlugin = (input: Parameters<typeof removeUiPlugin>[1], caller: Parameters<typeof removeUiPlugin>[2]) => removeUiPlugin(this, input, caller);
  listUiPlugins = () => listUiPlugins();
  validateUiPlugin = validateUiPlugin;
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

  branchesSwitch(input: BranchesSwitchInput): Promise<RepoBranches> {
    return branchesSwitch(this, input);
  }

  projectBranchesList(input: ProjectBranchesInput): Promise<BranchesListOutput> {
    return projectBranchesList(this, input);
  }

  projectBranchesSwitch(input: ProjectBranchesSwitchInput): Promise<RepoBranches> {
    return projectBranchesSwitch(this, input);
  }

  /** The git folders the session reaches: its project's repos (the task folder's worktrees when it is in one), else the folders given for chats. */
  async sessionGitFolders(sessionId: string, uow?: ISessionUnitOfWork): Promise<readonly string[]> {
    // with the caller's unit (a turn holds the lease): read through it, a `withEnv` of its own would wait for the lease the caller keeps
    const session = uow === undefined ? await this.withEnv((env) => env.uow.sessions.get(sessionId)) : await uow.sessions.get(sessionId);
    const bound = session === null ? null : uow === undefined ? await this.bindings.refresh(session) : await loadBinding(uow, session);
    if (bound !== null) {
      const repos = bound.repos.flatMap((repo) => (repo.kind === ProjectRepoKind.Git ? [repoPathOf(repo)] : []));
      // a session in the project root is on the root folder's own branch when that folder is a git repo itself (a task folder is not: it is made of worktrees)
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

  /** The per-turn snapshots (null without the `snapshotsDir` option). */
  readonly snapshots: TurnSnapshots | null;

  /** The folder a session's turns work in: its project's folder, else the file tools' working folder (made, so the first snapshot has a base); null when it has none. */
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
  /** The git worktrees of the session's repos when it is in a task folder (turn checkpoints, TurnCheckpoints.ts); empty when it is not. */
  async taskFolderRepos(sessionId: string): Promise<readonly string[]> {
    const session = await this.withEnv((env) => env.uow.sessions.get(sessionId));
    const bound = session === null ? null : await this.bindings.refresh(session);
    if (bound === null || bound.workspace === null) {
      return [];
    }
    return bound.repos.flatMap((repo) => (repo.worktree !== null && repo.worktree !== undefined && repo.kind === ProjectRepoKind.Git ? [repo.worktree] : []));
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

  marketplaceInspect(input: { readonly kind: MarketplaceKind; readonly ref: string }): IMarketplaceInspected {
    return marketplaceInspect(this, input);
  }

  marketplaceAdd(input: MarketplaceCall): IMarketplaceDone {
    return marketplaceAdd(this, input);
  }

  marketplaceUpdate(input: MarketplaceCall): IMarketplaceDone {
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

/** `ctx.dictationPort`: the narrow dictation port as a Cordis kernel service for `@agent-harness/plugin-dictation`. */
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
