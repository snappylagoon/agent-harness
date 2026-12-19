/**
 * `services`: the session operations: what a controller delegates to, written against the repositories.
 *
 * One file per domain; each operation is one function with one input and one output, both plain values. They need no
 * database: the unit of work in `SessionEnv` is whatever `db` (or a test) hands in.
 *
 * - `Support.ts`: `SessionEnv`, `loadSession`, `requireState`
 * - `Sessions.ts`: `createSession`, `getSession`, `listSessions`, `listAllSessions`, `updateSession`, `deleteSession`
 * - `SessionTypes.ts`: the type CRUD; `SessionTypeSettings.ts`: the type's settings layer
 * - `SessionGeneration.ts`, `SessionRegeneration.ts`, `SessionEdit.ts`: the operations that run the loop (a `SessionRun`)
 * - `SessionMemory*.ts`, `SessionFeedback.ts`, `SessionFeed.ts`, `SessionTrace.ts`: what the session wrote about itself
 * - `SessionQueue.ts`, `QueueDrain.ts`, `SessionCancel.ts`, `SessionTurns.ts`, `SessionAnswers.ts`, `SessionResolution.ts`,
 *   `SessionRecovery.ts`: what arrives while a session is busy, and turns that wait or stopped
 * - `SessionFiles.ts`, `SessionFileBlobs.ts`: attachments (attach, list, read, delete) and the life of their blobs
 * - `SessionReads.ts`, `SessionSummaries.ts`, `SessionUsage.ts`: reading the record and what it cost
 * - `SessionSeed.ts`, `SessionTeams.ts`: seeding and team assignment
 *
 * Each is exported by `export *`: a name two modules share is a mistake `tsc` reports here.
 */

export * from "./Support";
export * from "./DelegateLifecycle";
export * from "./BrowserCaptures";
export { browserCaptureId } from "../browser/State";
export * from "./Sessions";
export * from "./SessionTypes";
export * from "./DocumentVersions";
export * from "./SessionSettings";
export * from "./SessionAgentBinding";
export * from "./SessionProjectBinding";
export * from "./TaskFolderGuard";
export * from "./ProjectOrchestrator";
export * from "./SessionTypeSettings";
export * from "./SessionReads";
export * from "./SessionSummaries";
export * from "./SessionUsage";
export * from "./SessionContext";
export * from "./SessionResolution";
export * from "./SessionSeed";
export * from "./SessionTeams";
export * from "./SessionAnswers";
export * from "./SessionBranching";
export * from "./SessionCancel";
export * from "./SessionEdit";
export * from "./SessionFeed";
export * from "./SessionFeedback";
export * from "./SessionFiles";
export * from "./SessionFileBlobs";
export * from "./SessionFileIngest";
export * from "./SessionApprovals";
export * from "./SessionApprovalClaims";
export * from "./SessionJobs";
export * from "./Issues";
export * from "./DelegateIssues";
export * from "./ReviewRun";
export * from "./Projects";
export * from "./ProjectWorkspaces";
export * from "./TaskFolderMaker";
export * from "./SetupApprovals";
export * from "./TaskFolderState";
export * from "./SessionGeneration";
export * from "./SessionHistorySearch";
export * from "./SessionMemory";
export * from "./SessionMemoryAdmin";
export * from "./SessionMemoryLabels";
export * from "./SessionEmbedding";
export * from "./SessionMemoryEmbedding";
export * from "./SessionMemoryForget";
export * from "./SessionMemoryResolution";
export * from "./SessionMemoryTags";
export * from "./SessionQueue";
export * from "./SessionQueueEdit";
export * from "./SessionRecovery";
export * from "./SessionRegeneration";
export * from "./AttentionReads";
export * from "./SessionSubAgents";
export * from "./SessionSubAgentArchive";
export * from "./SessionViews";
export * from "./SessionTrace";
export * from "./SessionTurns";
export * from "./SessionWaiting";
export type { FeedLine } from "../Feed";
export * from "./QueueDrain";
export * from "./Run";
export * from "./TurnRunner";

// `NO_SESSION` is defined, with one value, by both embedding and resolution: the barrel names the embedding one.
export { NO_SESSION } from "./SessionEmbedding";

// what a service outside this package (the encrypted secret store) checks and refuses with; `Operations.ts` exports the same names
export { canAdminTenant } from "../Access";

// the memory methods of the host (G7); `Operations.ts` exports the same names
export { readSessionMemory, type ReadSessionMemoryInput, type ReadSessionMemoryOutput } from "./SessionMemoryRead";
export { MemoryQuerySchema, type MemoryEmbedding, type MemoryScope, type MemorySearchResult } from "../MemoryQuery";
export { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused } from "../Errors";
export { OWNER_ONLY, ProjectTeam, SessionAction, ProjectAction, projectAllowed, withProjectPeople, canConfigureTypes, createVisibility } from "../Access";
export type { IAccessPolicy } from "../Access";
export type { TraceLine } from "../Trace";

// the commands settings and the effective config of a session, for the host's commands methods; `Operations.ts` exports the same names
export { effectiveCommandSettings, sessionConfigOf } from "../Commands";
export type { CommandSettings } from "../Commands";

// the operation runs of a session and exporting it on demand; `Operations.ts` exports the same names
export * from "./SessionExport";
export * from "./SessionOperationRuns";
export { SelfEditJobsService, type SelfEditJobsOptions, type SelfEditCommandInput } from "./SelfEditJobs";
export * from "./AutomationScripts";
export * from "./AutomationRuns";
export * from "./AutomationArtifacts";
export * from "./BrowserAutomation";
export * from "./ComputerAutomation";
export * from "./ComputerCaptures";
export { TRUSTED_WAKE_METADATA } from "./TrustedWake";
