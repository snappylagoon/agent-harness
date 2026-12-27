export { GIT_FAILED, GIT_OUTPUT_LIMIT_BYTES, GitError, GitErrorCode, locateGit, resolveGit, setGitResolver, INHERITED_GIT_VARIABLES, normalizePath, prepareTrustedWorktreeGit, invalidateTrustedConfig, TRUSTED_CONFIG_TTL_MS, GIT_SYNC_TIMEOUT_MS, realKey, runGit, samePath, trustedWorktreeGit } from "./Git";
export type { GitRunner, IGitLocateOptions, IGitOptions, PreparedGitInvocation } from "./Git";
export { GIT_ASYNC_TIMEOUT_MS, GIT_CONCURRENCY, forgeQueueDepth, isReadOnlyGit, runGitAsync, scheduleForge, setGitBudgets, setGitConcurrency, withPriority } from "./GitAsync";
export { GIT_AGING_MS, GIT_BACKGROUND_QUEUE_CAP, GIT_BUDGETS, GIT_INTERACTIVE_RESERVE, GitClass, GitPriority, GitQueueFull, GitScheduleAborted, GitScheduler, classifyGit } from "./GitScheduler";
export type { IGitRequest, IGitSchedulerOptions } from "./GitScheduler";
export type { AsyncGitRunner, GitRunnerLike, IGitAsyncOptions } from "./GitAsync";
export { IndeterminateWhy, markerAbove, probeGitAsync } from "./Probe";
export { GIT_COULD_NOT_RUN, GIT_NOT_FOUND_TEXT, GIT_TIMED_OUT_TEXT, probeOrMarkerAsync, readMarker, workspaceHead } from "./Marker";
export type { IMarkerRepo, MarkerProbe } from "./Marker";
export type { IProbeAsyncOptions, ProbeResult } from "./Probe";
export { forgeOf, parseRemoteUrl, readRemotes, remoteOf } from "./Remotes";
export type { IParsedRemote, IRemote } from "./Remotes";
export { dedupeKeys, sameRepo } from "./Dedupe";
export type { IDedupeKeys } from "./Dedupe";
export { codingType, folderType } from "./Detect";
export type { IProjectTypesOptions } from "./Detect";
export {
  LINK_MARKER_SUFFIX,
  addWorktree,
  linkFolder,
  linkTarget,
  listWorktrees,
  listWorktreesSync,
  parseWorktreeList,
  removeTreePreservingLinkTargets,
  removeWorktree,
  REMOVE_JUNCTION_LONG_PATH_ERROR,
  REMOVE_LOCK_ATTEMPTS,
  REMOVE_LOCK_ERROR,
  REMOVE_WORKTREE_TIMEOUT_MS,
  WORKTREE_PATH_LIMIT_WINDOWS,
  sanitizeBranchName,
  unlinkFolder,
  unlinkNestedLinks,
  worktreeStatus,
  worktreesByBranch,
} from "./Worktrees";
export { listWorktreesFromFiles } from "./WorktreeFiles";
export { GIT_BACKOFF_MS, resetGitBackoff, SCAN_STAT_CONCURRENCY, SCAN_TIMEOUT_MS, WorktreeOwnership, isBelow, ownershipOf, resolveRepository, scanWorktrees, worktreeAdminDirs, worktreeFingerprint } from "./WorktreeScan";
export type { IScanOptions, IScannedWorktree, IWorktreeScan } from "./WorktreeScan";
export { IDLE_SCAN, ScanEventKind, ScanPhase, lastGood, reduceScan } from "./WorktreeScanState";
export type { IKnownScan, ScanEvent, ScanState } from "./WorktreeScanState";
export { SCAN_TTL_MS, WorktreeScanner } from "./WorktreeScanner";
export type { IScanOutcome, IWorktreeScannerOptions } from "./WorktreeScanner";
export type { IAddedWorktree, IAddWorktreeOptions, IWorktreeEntry, IWorktreeStatus, LinkMode, RemoveWorktreeOptions } from "./Worktrees";
export { AT_RISK_LIMIT, ProtectedPathReason, atRiskFiles, preserveDetachedHead, protectedPathReason } from "./WorktreeSafety";
export type { AtRiskOptions, AtRiskResult, ProtectedPathContext } from "./WorktreeSafety";
export { BaseMissingError, recordedBase, resolveBase, resolveRef } from "./WorktreeBase";
export { branchTip, deleteBranchIfMerged } from "./BranchDelete";
export type { BranchDeleteOutcome, IBranchDeleteOptions } from "./BranchDelete";
export type { IWorktreeBase, WorktreeBaseSource } from "./WorktreeBase";
export {
  WORKTREE_COPY_MAX_BYTES,
  WORKTREE_COPY_MAX_FILES,
  WORKTREE_INCLUDE_FILE,
  WORKTREE_INCLUDE_MAX_BYTES,
  WORKTREE_INCLUDE_MAX_ENTRIES,
  WORKTREE_SHARE_FILE,
  copyWorktreeInclude,
  linkSharedDirectories,
  parseWorktreeInclude,
  parseWorktreeShare,
  readWorktreeShare,
} from "./WorktreeInclude";
export type { ICopyOptions, ICopyResult, ILinkResult, IParsedInclude } from "./WorktreeInclude";
export { KeyedLock } from "./KeyedLock";
export {
  DiffScope,
  FileChange,
  SYNC_TIMEOUT_MS,
  SyncAction,
  UNTRACKED_COUNT_MAX_BYTES,
  WORKING_TREE_FILE_DIFF_MAX_BYTES,
  WORKING_TREE_MAX_FILES,
  WorkingTreeError,
  WorkingTreeErrorCode,
  WorkingTreeState,
  commitWorkingTree,
  createBranch,
  discardPaths,
  parseNumstatZ,
  parsePorcelainV2,
  readWorkingTreeDiff,
  readWorkingTreeStatus,
  stagePaths,
  syncWorkingTree,
  unstagePaths,
} from "./WorkingTree";
export type { ICommitResult, IStatusOptions, IWorkingTreeDiffFile, IWorkingTreeFile, IWorkingTreeOptions, IWorkingTreeStatus } from "./WorkingTree";
export { NO_PROMPT_ENV, parseRegistryQuery, userEnvironment } from "./UserEnv";
export type { IUserEnvOptions, RegistryReader, UserEnvSource } from "./UserEnv";
export { parsePatch } from "./Patch";
export type { IPatchHunk, IPatchLine, IPatchSection } from "./Patch";
export { parseCloneUrl, redactUrl } from "./CloneUrl";
export type { ParsedCloneUrl } from "./CloneUrl";
export { CHECKPOINT_REF_PREFIX, checkpointStats, checkpointDiff, checkpointRef, checkpointStat, encodeRefPart, listCheckpoints, removeCheckpoints, takeCheckpoint } from "./Checkpoints";
export type { CheckpointFileStatus, ICheckpoint, ICheckpointDiff, ICheckpointFile, ITakenCheckpoint } from "./Checkpoints";
export { BRANCH_DIFF_MAX_BYTES, BRANCH_DIFF_MAX_FILES, PATHSPEC_BATCH_CHARS, batchPathspecs, branchDiff, branchFileDiff, parseNameStatus, parseNumstat, resolveBranchBase } from "./BranchDiff";
export type { BranchFileStatus, BranchLineCounts, IBranchDiff, IBranchDiffFile, IBranchFilePatch } from "./BranchDiff";
export { restoreFromCheckpoint } from "./CheckpointRestore";
export type { CheckpointRestoreResult, IRestoredFile } from "./CheckpointRestore";
export { CheckConclusion, CheckStatus, ForgeError, ForgeErrorCode, ForgeUnavailableReason, PrMergeMethod, PrMergeState, PrMergeable, PrState, ThreadKind } from "./ForgeAdapter";
export type { ForgeAdapter, IForgeCallOptions, ICreatePr, IMergePr, IPostComment, IPr, IPrCheck, IPrComment, IPrCounts, IPrIssueLink, IPrReaction, IPrThread, PrCurrent } from "./ForgeAdapter";
export { DETAIL_QUERY, GH_PUSH_TIMEOUT_MS, GH_READ_TIMEOUT_MS, GH_WRITE_TIMEOUT_MS, GhCliForgeAdapter, REPLY_MUTATION, RESOLVE_MUTATION, THREADS_PAGE_QUERY, UNRESOLVE_MUTATION, admitForgeCall, abortable, defaultGhRunner, ghCandidates, ghFailure, killProcessTree, locateGh, unavailableReason } from "./GhCliForgeAdapter";
export type { GhRunner, IGhCliOptions, IGhRunOptions, IGhRunResult } from "./GhCliForgeAdapter";
export { buildPrStack, countsOf, parseDetail, parsePrView, parseRateLimit, parseRollupChecks, parseThreadPage } from "./GhForgeParse";
export { GITHUB_CAPABILITIES, IssueSort, IssueState } from "./ProviderTypes";
export type { CommentPage, IssueComment, IssueDetail, IssueListResult, IssuePage, IssueQuery, IssueRef, IssueSummary, PrDetail, PrStack, PrStackMember, ProviderCapabilities, ProviderUnavailable, RepoRef, TrackerSource } from "./ProviderTypes";
export type { ForgeTransport, TransportRequest, TransportResponse } from "./ForgeTransport";
export type { ChangeRequestProvider } from "./ChangeRequestProvider";
export type { IssueTracker } from "./IssueTracker";
export { ProviderRegistry, cacheKey } from "./ProviderRegistry";
export type { IProviderRegistration } from "./ProviderRegistry";
export { FORGE_BREAKER_MS, FORGE_BREAKER_THRESHOLD, FORGE_CACHE_BYTE_CAP, FORGE_CACHE_ENTRY_CAP, FORGE_RATE_GATE_RATIO, ForgeCache, ForgeTtl, KeyKind, forgeKey, forgePrefix, ttlFor } from "./ForgeCache";
export type { Cached, IForgeCacheOptions, IForgeReadOptions, RateLimitInfo } from "./ForgeCache";
export { CachedChangeRequestProvider } from "./CachedChangeRequestProvider";
export type { ICachedChangeRequestOptions, IForgeReadOpts } from "./CachedChangeRequestProvider";
export { CachedIssueTracker } from "./CachedIssueTracker";
export type { ICachedIssueTrackerOptions } from "./CachedIssueTracker";
export { renderIssueSearch } from "./IssueSearchQuery";
export { ISSUE_COMMENTS_PAGE_SIZE, ISSUE_COMMENTS_QUERY, ISSUE_DETAIL_QUERY, ISSUE_SEARCH_QUERY, GhCliIssueTracker } from "./GhCliIssueTracker";
export { COMMENT_FIELDS, ISSUE_FIELDS, parseIssueComments, parseIssueDetail, parseIssueSearch } from "./GhIssueParse";
