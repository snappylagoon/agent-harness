/**
 * The `./services` entry: the session operations a program calls, by name. The rest of `services/` (the barrel `services/index.ts`)
 * is internal, reachable inside this repository only. To make an operation public, export it here (docs/PUBLIC_API.md).
 */

// what a service outside this package (the encrypted secret store) checks and refuses with
export { canAdminTenant } from "./Access";
export { createAutomationScript, updateAutomationScript, getAutomationScript, listAutomationScripts, deleteAutomationScript, type CreateAutomationScriptInput, type UpdateAutomationScriptInput, type GetAutomationScriptInput, type ListAutomationScriptsInput, type DeleteAutomationScriptInput } from "./services/AutomationScripts";
export * from "./services/AutomationRuns";
export * from "./services/AutomationArtifacts";
export { authorizeBrowser, getBrowserRecord, pendingBrowserActions, prepareBrowserAction, claimBrowserAction, acceptBrowserReceipt, acceptBrowserPageRelease, cancelBrowserAction, revokeBrowserGrant, reconcileBrowserActions, browserFixtureSession, browserActionAuthorized, type BrowserServiceAuthority } from "./services/BrowserAutomation";
export { BrowserCaptureService, BROWSER_CAPTURE_LIMITS, browserCaptureView, getBrowserCapture, listBrowserCaptures, readBrowserCapture, promoteBrowserCapture } from "./services/BrowserCaptures";
export { authorizeComputer, getComputerRecord, pendingComputerActions, prepareComputerAction, claimComputerAction, acceptComputerReceipt, cancelComputerAction, revokeComputerGrant, resumeComputerTarget, reportComputerTakeover, computerStatus, computerTargetView, reconcileComputerActions, computerGrantView, computerActionAuthorized, advanceComputerCapture, type ComputerServiceAuthority } from "./services/ComputerAutomation";
export { browserCaptureId } from "./browser/State";
export { SessionForbidden, SessionNotFound, SessionRefused } from "./Errors";
export { followTurn, type FollowTurnInput } from "./services/SessionFeed";
export { createSession, getSession, listSessions, updateSession, deleteSession } from "./services/Sessions";
export { generate } from "./services/SessionGeneration";
export { executeTurn, startTurn } from "./services/SessionTurns";
export { SessionDelegateRunner, type TrustedDelegateToolBoundary } from "./services/SessionSubAgents";
export { searchSessionHistory } from "./services/SessionHistorySearch";
export { searchSessionMemory } from "./services/SessionMemory";
export { collectFileBlobs, releaseFileBlobs, type CollectFileBlobsInput, type FileBlobReport } from "./services/SessionFileBlobs";
export { attachFile, deleteSessionFile, getSessionFile, listSessionFiles, readSessionFile, type AttachFileInput, type ListSessionFilesInput, type ReadSessionFileInput, type ReadSessionFileOutput, type SessionFileInput } from "./services/SessionFiles";
export { type SessionEnv, createSessionEnv } from "./services/Support";
export { drainBackground, drainIngestion, ingestPending, ingestStateAtAttach, type BackgroundDrain, type IngestDrain, type IngestOutcome } from "./services/SessionFileIngest";

// the memory methods of the host (G7)
export { editSessionMemory, getSessionMemory, importSessionMemories, listSessionMemory, removeSessionMemory, sessionMemoryMembers, type EditSessionMemoryInput, type EditSessionMemoryOutput, type GetSessionMemoryInput, type GetSessionMemoryOutput, type ImportSessionMemoriesInput, type ImportSessionMemoriesOutput, type ListSessionMemoryInput, type ListSessionMemoryOutput, type RemoveSessionMemoryInput, type RemoveSessionMemoryOutput, type SessionMemoryMembersInput, type SessionMemoryMembersOutput } from "./services/SessionMemory";
export { readSessionMemory, type ReadSessionMemoryInput, type ReadSessionMemoryOutput } from "./services/SessionMemoryRead";
export { exportMemories, liftMemoryTombstone, listMemoryTombstones, memoryEmbeddingStatus, type ExportMemoriesInput, type ExportMemoriesOutput, type LiftMemoryTombstoneInput, type LiftMemoryTombstoneOutput, type ListMemoryTombstonesInput, type ListMemoryTombstonesOutput, type MemoryEmbeddingStatusInput, type MemoryEmbeddingStatusOutput } from "./services/SessionMemoryAdmin";
export { tagSessionMemories, type TagSessionMemoriesInput, type TagSessionMemoriesOutput } from "./services/SessionMemoryTags";
export { MemoryQuerySchema, type MemoryEmbedding, type MemoryScope, type MemorySearchResult } from "./MemoryQuery";
// models, usage and configuration (the host's `methods/Models.ts` and `methods/Config.ts`)
export { SessionConflict } from "./Errors";
export { countActiveTurns, getSessionUsage, usageReport, type CountActiveTurnsInput, type CountActiveTurnsOutput, type GetSessionUsageInput, type UsageReportInput, type UsageReportOutput } from "./services/SessionUsage";
export { getSessionType, listSessionTypes, type GetSessionTypeInput, type GetSessionTypeOutput, type ListSessionTypesInput, type ListSessionTypesOutput } from "./services/SessionTypes";
export { diffSessionSettings, getSessionSettings, listSessionSettingsVersions, restoreSessionSettings, updateSessionSettings, type DiffSessionSettingsInput, type DiffSessionSettingsOutput, type ListSessionSettingsVersionsInput, type ListSessionSettingsVersionsOutput, type RestoreSessionSettingsInput, type RestoreSessionSettingsOutput, type GetSessionSettingsInput, type GetSessionSettingsOutput, type UpdateSessionSettingsInput, type UpdateSessionSettingsOutput } from "./services/SessionSettings";
export { diffSessionTypeSettings, getSessionTypeSettings, listSessionTypeSettingsVersions, restoreSessionTypeSettings, updateSessionTypeSettings, type DiffSessionTypeSettingsInput, type DiffSessionTypeSettingsOutput, type RestoreSessionTypeSettingsInput, type RestoreSessionTypeSettingsOutput, type GetSessionTypeSettingsInput, type GetSessionTypeSettingsOutput, type ListSessionTypeSettingsVersionsInput, type ListSessionTypeSettingsVersionsOutput, type UpdateSessionTypeSettingsInput, type UpdateSessionTypeSettingsOutput } from "./services/SessionTypeSettings";
export { defaultContentHash, diffVersions, getVersion, listVersions, purgeVersion, recordVersion, restoreVersion, scrubbedContentHash, versionKeys, type DiffVersionsOutput, type RestoreVersionOutput, type VersionDocument, type VersionRef, type VersionsEnv } from "./services/DocumentVersions";
// --- host: sessions and feedback (h-sessions)
export { listAllSessions, type GetSessionInput, type GetSessionOutput, type ListAllSessionsInput, type ListSessionsOutput, type UpdateSessionInput, type UpdateSessionOutput } from "./services/Sessions";
export { branchFromMessage, type BranchFromMessageInput, type BranchFromMessageOutput } from "./services/SessionBranching";
export { getTranscript, listTimelines, type GetTranscriptInput, type GetTranscriptOutput, type ListTimelinesInput, type ListTimelinesOutput } from "./services/SessionReads";
export { listSessionSummaries, type ListSessionSummariesInput, type ListSessionSummariesOutput } from "./services/SessionSummaries";
export { listDelegates, listSubAgentSessions, listSubAgents, type DelegateSession, type ListDelegatesInput, type ListSubAgentSessionsInput, type SubAgentSession } from "./services/SessionSubAgents";
export { markSeen, type MarkSeenInput, type MarkSeenOutput } from "./services/SessionViews";
export { startAnswerAgain, type AnswerAgainInput, type StartAnswerAgainOutput } from "./services/SessionRegeneration";
export type { RegenerateInput } from "./services/SessionRegeneration";
export type { EditInput } from "./services/SessionEdit";
// --- turns and approvals (the host's turn methods)
export { sendMessage, steerMessage, listQueue, withdrawRequest } from "./services/SessionQueue";
export { beginQueueEdit, cancelQueueEdit, commitQueueEdit, promoteRequest, releaseExpiredLeases } from "./services/SessionQueueEdit";
export type {
  BeginQueueEditInput,
  BeginQueueEditOutput,
  CancelQueueEditInput,
  CancelQueueEditOutput,
  CommitQueueEditInput,
  CommitQueueEditOutput,
  PromoteRequestInput,
  PromoteRequestOutput,
} from "./services/SessionQueueEdit";
export type { ListQueueInput, ListQueueOutput, SendMessageInput, SendMessageOutput, SteerInput, WithdrawRequestInput, WithdrawRequestOutput } from "./services/SessionQueue";
export { listTurns, getTurn } from "./services/SessionReads";
export type { GetTurnInput, ListTurnsInput, ListTurnsOutput, TranscriptTurn } from "./services/SessionReads";
export { requestCancel } from "./services/SessionCancel";
export type { RequestCancelInput, RequestCancelOutput } from "./services/SessionCancel";
export type { FeedDetail } from "./services/SessionFeed";
export type { FeedLine } from "./Feed";
export { answerTurn } from "./services/SessionAnswers";
export type { AnswerTurnInput, AnswerTurnOutput } from "./services/SessionAnswers";
export { editMessageFeedback, editTurnFeedback, getFeedback, rateMessage, rateTurn, removeMessageFeedback, removeTurnFeedback, type EditMessageFeedbackOutput, type EditTurnFeedbackOutput, type GetFeedbackInput, type GetFeedbackOutput, type RateMessageOutput, type RateTurnOutput, type RemoveMessageFeedbackOutput, type RemoveTurnFeedbackOutput } from "./services/SessionFeedback";
// the host's traces, jobs and access checks
export { getTurnTrace, openTurnTrace, streamTurnTrace, type GetTurnTraceInput, type GetTurnTraceOutput, type StreamTurnTraceInput, type TraceSpan } from "./services/SessionTrace";
export { cancelJob, getJob, listJobs, type CancelJobInput, type CancelJobOutput, type GetJobInput, type ListJobsInput } from "./services/SessionJobs";
export { loadSession, sessionAccess } from "./services/Support";
export { effectiveCommandSettings, sessionConfigOf } from "./Commands";
export type { CommandSettings } from "./Commands";
export { SessionAction, canConfigureTypes } from "./Access";
export { OWNER_ONLY, ProjectTeam, createVisibility, sessionRoleAllows, visibilityAllows } from "./Access";
export type { IAccessPolicy, SessionMembership, Visibility } from "./Access";
export type { TraceLine } from "./Trace";
export type { EditMessageFeedbackInput, EditTurnFeedbackInput, RateMessageInput, RateTurnInput, RemoveMessageFeedbackInput, RemoveTurnFeedbackInput, Tally } from "./services/SessionFeedback";
export { answerApproval, askOf, listPendingApprovals } from "./services/SessionApprovals";
export type { AnswerApprovalInput, AnswerApprovalOutput, AskView, ListPendingApprovalsInput, PendingApproval } from "./services/SessionApprovals";
export { APPROVAL_CLAIM_TTL_SECONDS, claimApproval, eligibleApprovers, listApprovalInbox, releaseApproval } from "./services/SessionApprovalClaims";
export type {
  ApprovalInboxPage,
  ClaimApprovalInput,
  ClaimApprovalOutput,
  InboxApproval,
  ListApprovalInboxInput,
  ReleaseApprovalInput,
} from "./services/SessionApprovalClaims";
export { listWaiting } from "./services/SessionWaiting";
export type { ListWaitingInput, ListWaitingOutput, WaitingItem } from "./services/SessionWaiting";
// the operation runs of a session (list, get, run by hand: `/compact`, `/rename`) and exporting it on demand (`/export`)
export { getOperationRun, listOperationRuns, operationRunView, runSessionOperation } from "./services/SessionOperationRuns";
export type { GetOperationRunInput, ListOperationRunsInput, ListOperationRunsOutput, OperationAttemptView, OperationRunView, OperationUsageView, RunSessionOperationInput, RunSessionOperationOutput } from "./services/SessionOperationRuns";
export { ExportFormat, renderSessionExport, type RenderSessionExportInput, type RenderSessionExportOutput } from "./services/SessionExport";
export { SelfEditJobsService, type SelfEditJobsOptions, type SelfEditCommandInput } from "./services/SelfEditJobs";
export { ProjectService } from "./services/Projects";
export { ProjectWorkspaceService } from "./services/ProjectWorkspaces";
export { TRUSTED_WAKE_METADATA } from "./services/TrustedWake";
