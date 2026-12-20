/**
 * `Sessions`: where a run survives between processes, as plain values and rules.
 *
 * Exports its own layer and nothing below it: nothing here may import `db`, a database driver, or the network. `db` maps
 * these entities onto tables and is the only package that holds a handle. Never re-exported from the package root, or
 * importing the package would load it.
 *
 * The whole flow is here, written against ports: `records/` are the values, `repositories/` is what the flow needs of
 * storage (one interface per section, and the unit of work), `services/` are the operations a controller delegates to, and
 * `Errors.ts` is what they refuse with, and `graphs/` is the registry of session graph kinds. `db` implements the ports.
 * Import `repositories`, `services` and `graphs` by their own path: this surface re-exports only the records, so importing
 * `sessions` stays cheap.
 *
 * `records/` is what a session is made of (see its own barrel):
 *
 * - `Session.ts`: `Session`, `SessionType`, `SessionState`
 * - `Settings.ts`: `SessionConfig`, the sparse document of every setting (the loop's `AiAgentConfig` as its `agent` part,
 *   the session graph's groups as `graph`, and the settings every session has), `SessionRuntime` (the session graph and the
 *   harness a type's sessions run), and the layer that stores them: `SessionTypeSettings`
 * - `Timeline.ts`: `SessionTimeline`, `SessionTimelineTurn`, `BranchReason`
 * - `Turn.ts`: `SessionTurn`, `SessionTurnState`, `SessionTurnTrace`, `SessionAppliedEvent`
 * - `Message.ts`: `SessionMessage`: an `AiMessage` and where it sits
 * - `ToolCall.ts`: `SessionToolCall`
 * - `Summary.ts`: `SessionTurnSummary`, `SessionSummary`, `SummaryTrigger`
 * - `Memory.ts`: `SessionMemory`, `MemoryOrigin`; `SessionMemoryChange`, `MemoryChangeAction`; `SessionMemoryTombstone`
 * - `Embedding.ts`: `SessionTurnEdge`, `SessionVector`, `EmbeddingJob`: what search is built on
 * - `Feedback.ts`: `SessionTurnFeedback`, `SessionMessageFeedback` (over `SessionFeedback`), `SessionRating`: a person's
 *   1, 2, 3 rating; `SessionFeedbackAttribution`, `SessionFeedbackTrust`: how far its rater can be trusted
 */

export * from "./records";

// What a host passes the services and what a memory search takes (docs/HOST.md). The operations are the `./services` entry; the ports
// are internal, except the unit of work a program is handed.
export { ProjectAction, canAdminTenant, projectAllowed, withProjectPeople } from "./Access";
export { profileOf, vectorsOf } from "./services/SessionEmbeddingModel";
export type { Counts as EmbeddingCounts, Profile as EmbeddingProfile } from "./services/SessionEmbeddingModel";
export { StaticAgentSource, builtAgent, isBuiltAgent } from "./Agents";
export type { AgentForOptions, IAgentSource } from "./Agents";
export type { TurnServices } from "./TurnServices";
export type { ReadingSink } from "./Spec";
export { reviewRequiredFor } from "./services/DelegateIssues";
export { agentLayerOf, delegationReviewOf, effectiveConfig, narrowedAgentLayer } from "./SettingsLadder";
export { BrowserProfileLayer, browserProfileNames, resolveBrowserRestriction } from "./BrowserProfileResolution";
export type { BrowserProfileName, BrowserProfileStatus } from "./BrowserProfileResolution";
export { computerProfileName, computerRecordRevision, resolveComputerRestriction } from "./ComputerProfileResolution";
export type { ComputerProfileName, ComputerProfileStatus } from "./ComputerProfileResolution";
export { withLayerPermissions, withTypeLimits } from "./Runtime";
export { type FileToolsInit, fileTools } from "./FileTools";
export { ISSUE_READ_DESCRIPTION, ISSUE_REVIEW_DESCRIPTION, type IssueToolsInit, issueTools } from "./IssueTools";
export {
  WORKTREE_LEAD,
  WORKTREE_READ,
  WORKTREE_WRITE,
  WorktreeReadOp,
  WorktreeWriteOp,
  type WorktreeToolsInit,
  worktreeToolSpecs,
  worktreeTools,
} from "./WorktreeTools";
export { type DelegateTalkToolsInit, delegateTalkToolSpecs, delegateTalkTools, setHostEnv } from "./DelegateTalkTools";
export { runningChildren } from "./RunningChildren";
export { AgentSessionState, agentSessionStateOf } from "./AgentSessionState";
export type { AgentSessionStateInput } from "./AgentSessionState";
export { AGENT_SESSION_LEAD_ROLE, AGENT_SESSION_NOTICE, renderAgentSession } from "./AgentSessionRender";
export type { AgentSessionRenderOptions, AgentSessionRendered, AgentSessionView } from "./AgentSessionRender";
export { MemoryAudienceSchema, MemoryMatchSchema, MemoryQuerySchema } from "./MemoryQuery";
export type { MemoryEmbedding } from "./MemoryQuery";
export type { SessionEnv } from "./services/Support";
export type { LookupUnit } from "./MemoryLookup";
export { agentIsMissing } from "./AgentCatalog";
export type { AgentCatalogEntry, AgentMissing, IAgentCatalog } from "./AgentCatalog";
export type { ISessionUnitOfWork } from "./repositories/UnitOfWork";
export type { IAutomationScriptRepository } from "./repositories/AutomationScripts";
export * from "./automation/State";
export * from "./automation/Records";
export type { IAutomationRunRepository, IAutomationGrantRepository, IAutomationArtifactRepository } from "./repositories/AutomationRuns";
export type { ISessionMemoryLabelRepository } from "./repositories/MemoryLabels";
export type { IBrowserProfileRepository } from "./repositories/BrowserProfiles";
export type { IComputerProfileRepository } from "./repositories/ComputerProfiles";
export type { IToolGroupRepository } from "./repositories/ToolGroups";
export type { IPluginDataRepository, IPluginTableRepository, PluginDataCollectionKey, PluginDataKey, PluginDataPage, PluginDataQuery, PluginTableSpec, PluginWriteMeta } from "./repositories/PluginData";
export type { IPluginReactionRepository } from "./repositories/PluginReactions";
export { DEFAULT_FILE_MAX_BYTES, FileStoreError } from "./files/FileStore";
export type { IFileStore } from "./files/FileStore";
export { blobKey } from "./files/Layout";
export { cosine } from "./search/Rank";
export type { IPluginVectorRepository, PluginUnembedded, PluginVectorCapabilities, PluginVectorHit, PluginVectorNearest, PluginVectorQuery, PluginVectorScope } from "./repositories/PluginVectors";
export type { ILineageRepository } from "./repositories/Lineage";
export type { ISessionQueueLeaseRepository } from "./repositories/QueueLeases";
export type { ITurnActionRepository } from "./repositories/TurnActions";
export type { ApprovalClaimOutcome, IApprovalClaimRepository } from "./repositories/ApprovalClaims";
export type { IDocumentVersionRepository, VersionPrunePolicy, VersionPruneResult } from "./repositories/DocumentVersions";
export type { ISessionAgentRepository } from "./repositories/SessionAgents";
export type { ISessionViewRepository } from "./repositories/SessionViews";
export type { IIssueRepository, IssueFilter } from "./repositories/Issues";
export type { IProjectPersonRepository, IProjectRepository, ISessionProjectRepository } from "./repositories/Projects";
export type { ISessionFolderRepository } from "./repositories/SessionFolders";
export type { ISessionSettingsRepository } from "./repositories/SessionSettings";
export { ConfigLayer, emitConfigChange } from "./Hooks";
export { CommandExpansionKind, SkillExpansionKind, expandSkillMentions } from "./Commands";
export type { CommandExpansion, CommandExpansionNote, ICommandGate, SkillExpansion, SkillExpansionNote } from "./Commands";
// The session layer's event kinds, and the separators a turn can carry (a trace builder names them).
export { SessionEventKind } from "./Events";
export { describeSeparator, type IWorkspaceProbe, type TurnSeparator, type WorkspaceFolderFact } from "./Separators";

export type { ISelfEditJobs } from "./repositories/SelfEditJobs";
export { BrowserRecordKind, BrowserActionPhase, BrowserPagePhase, nextBrowserAction, nextBrowserPage, observedBrowserPage, detectLoginWall } from "./browser/State";
export type { BrowserAutomationRecord, BrowserGrant, BrowserPage, BrowserActionRecord, BrowserActionState, BrowserCaptureRecord, BrowserActionEvent, BrowserReadyPage, BrowserPageState, BrowserPageEvent } from "./browser/State";
export type { IBrowserAutomationRepository } from "./repositories/BrowserAutomation";
export type { IComputerAutomationRepository } from "./repositories/ComputerAutomation";
export { ComputerRecordKind, ComputerActionPhase, ComputerTargetPhase, ComputerGrantLiveness, computerCaptureId, computerGrantLiveness, computerLeaseExpiresAt, nextComputerAction, nextComputerCapture, nextComputerTarget, observedComputerTarget } from "./computer/State";
export type { ComputerAutomationRecord, ComputerGrant, ComputerTarget, ComputerActionRecord, ComputerActionState, ComputerCaptureRecord, ComputerCaptureEvent, ComputerActionEvent, ComputerCurrentTarget, ComputerReadyTarget, ComputerTargetState, ComputerTargetEvent } from "./computer/State";
export { holdTurnUnit, turnUnitOf } from "./TurnUnits";
