/**
 * The `code` of an error value (`AiCallError`, `AiToolError`) a producer in these packages writes, spelled once. A binding's or
 * a node's code is read back by name (a mapping table, a recovery rule, a test), so a typo is a silent mismatch: producers
 * and readers take the code from here. The wire value is the string; this table adds no code and renames none.
 *
 * The attachment codes (`file_*`, `files_not_configured`) are here although a session service raises them (`SessionRefused`, `SessionNotFound`): the model-call resolver of attachments uses the same words.
 *
 * Not here: `AiCauseCode` (the closed vocabulary a turn's cause uses, `agent/records/Cause.ts`) and the codes of
 * `SessionRefused` (`sessions/Errors.ts`). `tests/core/RatchetGuards.test.ts` fails on a code literal outside these homes.
 */
export const AiErrorCode = {
  SelfEditInvalid: "self_edit_invalid",
  SelfEditNotFound: "self_edit_not_found",
  SelfEditConflict: "self_edit_conflict",
  /** `plugin_migrations`: a version was applied with another checksum (docs/PLUGIN_DATA.md). */
  ChecksumMismatch: "checksum_mismatch",
  /** `plugin_events`: the `after_seq` cursor is older than the retained change events (docs/PLUGIN_DATA.md). */
  CursorExpired: "cursor_expired",
  /** Plugin reactions (docs/PLUGIN_DATA.md, "Reactions"). */
  ReactionNotFound: "reaction_not_found",
  ReactionInvalid: "reaction_invalid",
  ReactionDepthExceeded: "reaction_depth_exceeded",
  AutomationScriptNotFound: "automation_script_not_found",
  AutomationResourceNotFound: "automation_resource_not_found",
  BrowserResourceNotFound: "browser_resource_not_found",
  AutomationAuthorizationRequired: "automation_authorization_required",
  InvalidInput: "invalid_input",
  /** An agent a session is bound to names a skill, server or tool this host does not have (docs/AGENTS.md). */
  AgentUnresolved: "agent_unresolved",
  /** A live claim by another person holds this pending approval (advisory: an answer still settles it). */
  ApprovalClaimed: "approval_claimed",
  ApprovalDenied: "approval_denied",
  ApprovalTimeout: "approval_timeout",
  ApproverFailed: "approver_failed",
  AskFailed: "ask_failed",
  AuthInvalid: "auth_invalid",
  AuthNotConfigured: "auth_not_configured",
  AuthRequired: "auth_required",
  BadSecretReference: "bad_secret_reference",
  BudgetSpent: "budget_spent",
  Canceled: "canceled",
  /** A capability check refused a plugin use: it did not declare it, or nobody granted it (docs/PLUGIN_CAPABILITIES.md). */
  CapabilityDenied: "capability_denied",
  CatalogueUnavailable: "catalogue_unavailable",
  CliApiError: "cli_api_error",
  CliApprovalUnavailable: "cli_approval_unavailable",
  CliNotFound: "cli_not_found",
  CliExitCode: "cli_exit_code",
  CliNoResult: "cli_no_result",
  /** A CLI on the person's own login that is signed out: sign in under Settings > Harnesses. */
  CliSignedOut: "cli_signed_out",
  CliRouteUnresolvable: "cli_route_unresolvable",
  CliRouteUnsupported: "cli_route_unsupported",
  Closed: "closed",
  ContentFilter: "content_filter",
  ContextOverflow: "context_overflow",
  ContextWindowExceeded: "context_window_exceeded",
  DeferralUnavailable: "deferral_unavailable",
  /** The token has spent its daily USD cap on the model API (docs/AUTH.md, "Model API seam"). */
  DailySpendReached: "daily_spend_reached",
  DeniedByRule: "denied_by_rule",
  EmbeddingCount: "embedding_count",
  ExecutorLost: "executor_lost",
  /** A file the viewer would not show as text: a NUL byte in its first bytes (`files.view`). */
  BinaryFile: "binary_file",
  Failed: "failed",
  FakeDown: "fake_down",
  FileLimitReached: "file_limit_reached",
  FileNotFound: "file_not_found",
  FilesNotConfigured: "files_not_configured",
  FileTooLarge: "file_too_large",
  FileUnsupported: "file_unsupported",
  ForbiddenScope: "forbidden_scope",
  /** `files.tree`: the path is not inside a folder granted to the session or project (an escape, a link out, or not a folder). */
  PathNotGranted: "path_not_granted",
  /** `generation` read of an id the model API has no record of (or of another token). */
  GenerationNotFound: "generation_not_found",
  /** A call to a reserved kind of the /ai family: listed in the kinds table, no handler yet (answers 501). */
  KindNotImplemented: "kind_not_implemented",
  HarnessCannotSuspend: "harness_cannot_suspend",
  HarnessEndedSilently: "harness_ended_silently",
  HookBlocked: "hook_blocked",
  HostDisposed: "host_disposed",
  /** The host is draining for a restart (`host.drain`): a door that starts a turn refuses (answers 503). */
  ShuttingDown: "shutting_down",
  HttpError: "http_error",
  IncompleteBlock: "incomplete_block",
  IncompleteStream: "incomplete_stream",
  IncompleteToolUse: "incomplete_tool_use",
  InconsistentResponse: "inconsistent_response",
  InconsistentStream: "inconsistent_stream",
  InvalidContext: "invalid_context",
  InvalidOutput: "invalid_output",
  InvalidRequest: "invalid_request",
  MalformedFrame: "malformed_frame",
  MalformedResponse: "malformed_response",
  MalformedToolInput: "malformed_tool_input",
  MissingUsage: "missing_usage",
  ModelNotPulled: "model_not_pulled",
  /** The token's `allowedModels` does not name the model asked for. */
  ModelNotAllowed: "model_not_allowed",
  NoRoute: "no_route",
  /** A tool that works on the session it runs in (file, issue and delegate-talk tools) was called outside any session. */
  NoSession: "no_session",
  NotAnswerable: "not_answerable",
  NotApproved: "not_approved",
  NotAsked: "not_asked",
  NotGranted: "not_granted",
  NothingToRead: "nothing_to_read",
  NothingToSummarize: "nothing_to_summarize",
  OutputTruncated: "output_truncated",
  /** The call asks for more output tokens than the token's `maxOutputTokens`. */
  OutputLimitExceeded: "output_limit_exceeded",
  PlaintextSecretRefused: "plaintext_secret_refused",
  /** A feature's owning plugin is disabled. */
  PluginDisabled: "plugin_disabled",
  /** A plugin data budget refused the write: `max_rows`, `max_bytes` or a rate (docs/PLUGIN_DATA.md). */
  PluginDataQuota: "plugin_data_quota",
  /** The public API has no such collection or record, or the collection is closed to it (the two look the same: a closed one is not revealed). */
  PluginDataNotFound: "plugin_data_not_found",
  /** A vector's length differs from the dimension its collection declared: a vector is never truncated or padded (docs/PLUGIN_DATA.md). */
  VectorDimensionMismatch: "vector_dimension_mismatch",
  /** A project write lost a race: the project changed since the caller read it (compare-and-set on `updatedAt`). */
  ProjectConflict: "project_conflict",
  /** The caller sees the project but may not change it. */
  ProjectForbidden: "project_forbidden",
  /** The community gate is `restricted`: community plugins cannot be installed, updated, enabled or mounted until the person allows them (docs/PLUGINS.md). */
  CommunityRestricted: "community_restricted",
  /** No project with this id (or slug) is visible to the caller. */
  ProjectNotFound: "project_not_found",
  /** A path a project or repo names is not usable: missing, not a folder, outside the allowed base, or not a git working tree. */
  ProjectPathInvalid: "project_path_invalid",
  /** The url to clone is not accepted (only https, ssh, scp-style or an absolute local path). */
  ProjectUrlInvalid: "project_url_invalid",
  /** git could not clone the url (the message is redacted). */
  ProjectCloneFailed: "project_clone_failed",
  /** The cloned repo has uncommitted files: remove it with force. */
  ProjectRepoDirty: "project_repo_dirty",
  /** The project owner cannot be added as a person nor removed from the project. */
  ProjectOwnerRequired: "project_owner_required",
  /** The repo is already in the project (same name or same path). */
  ProjectRepoDuplicate: "project_repo_duplicate",
  /** No repo with this id or name in the project. */
  ProjectRepoNotFound: "project_repo_not_found",
  /** The slug is in use by another project of the tenant. */
  ProjectSlugTaken: "project_slug_taken",
  /** An issue write lost a race: the issue changed since the caller read it (compare-and-set on `updatedAt`). */
  IssueConflict: "issue_conflict",
  /** The issue input is not usable: an empty or over-long title, body, comment or label, a close reason that does not fit the state, a missing project. */
  IssueInvalid: "issue_invalid",
  /** No terminal with this id is visible to the caller. */
  TerminalNotFound: "terminal_not_found",
  /** The agent wrote into a terminal of the user that is not shared with it (`terminals.update` `shared`). */
  TerminalNotShared: "terminal_not_shared",
  /** The working folder of a terminal does not exist, is not a folder, or is outside the folders the caller may use. */
  TerminalCwdInvalid: "terminal_cwd_invalid",
  /** The shell asked for is not installed (or not one `terminals.shells` lists). */
  TerminalShellNotFound: "terminal_shell_not_found",
  /** The terminal limits (per session, in total) are reached. */
  TerminalLimitReached: "terminal_limit_reached",
  /** One input is larger than the input limit. */
  TerminalInputTooLarge: "terminal_input_too_large",
  /** The host does not run terminals (`terminals.enabled` is off). */
  TerminalsNotConfigured: "terminals_not_configured",
  /** `harnesses.sign_in` for a harness whose state is not `signed_out` (it is ready, missing, outdated or unsupported: nothing to sign in to). */
  HarnessNotSignedOut: "harness_not_signed_out",
  /** `harnesses.sign_in` for a harness that has no separate login command (Antigravity signs in on first run). */
  HarnessNoLoginCommand: "harness_no_login_command",
  /** `harnesses.install` for a harness whose state is not `missing` or `outdated`. */
  HarnessNotInstallable: "harness_not_installable",
  /** `harnesses.install` for a harness that has no CLI install command (installed via its docs/installer). */
  HarnessNoInstallCommand: "harness_no_install_command",
  /** The host cannot dictate here: no speech engine for this platform or architecture (`speech.status` says why), or the engine did not load. */
  SpeechNotAvailable: "speech_not_available",
  /** `speech.download` was called without the person's consent (`consent: true`). Nothing is downloaded without it. */
  SpeechConsentRequired: "speech_consent_required",
  /** `speech.start` was called while the speech model is not downloaded (or not verified). */
  SpeechModelMissing: "speech_model_missing",
  /** The engine process crashed, hung past its timeout or returned an error; the dictation session ended. */
  SpeechEngineFailed: "speech_engine_failed",
  /** A second `speech.start` while a dictation session is open: one session at a time. */
  SpeechSessionBusy: "speech_session_busy",
  /** No dictation session with this id (it ended, or the `run` does not match). */
  SpeechSessionNotFound: "speech_session_not_found",
  /** `speech.audio`: the host queue of unprocessed frames is full (`SPEECH_MAX_QUEUED_FRAMES`). Retryable: the frame was not taken; send the same `seq` again after a short wait. Not a session failure. */
  SpeechBackpressure: "speech_backpressure",
  /** The model download failed (network, checksum or disk). */
  SpeechDownloadFailed: "speech_download_failed",
  /** The audio is not PCM16 mono 16 kHz WAV. */
  UnsupportedAudioFormat: "unsupported_audio_format",
  /** No issue with this id or number is visible to the caller. */
  IssueNotFound: "issue_not_found",
  /** The state change is not in the transition table (`ISSUE_TRANSITIONS`). */
  IssueTransitionInvalid: "issue_transition_invalid",
  /** A close of an `in_review` task by an agent is refused while `delegation.review` is `reviewer`: the review run closes it (`issue_review`). */
  IssueReviewRequired: "issue_review_required",
  /** `issue_review` called by a session without the matching issue label, or on an issue that is not `in_review`. */
  IssueReviewRefused: "issue_review_refused",
  /** No webhook subscription with this id. */
  WebhookNotFound: "webhook_not_found",
  /** No inbound webhook hook with this name. */
  InboundHookNotFound: "inbound_hook_not_found",
  /** An inbound hook with this name exists already. */
  InboundHookExists: "inbound_hook_exists",
  /** An inbound hook name that is not lower snake or kebab case (`[a-z0-9_-]{1,64}`). */
  InboundHookInvalid: "inbound_hook_invalid",
  /** A webhook URL the guard refuses (not https, a private address, user info, or not a URL). */
  WebhookUrlInvalid: "webhook_url_invalid",
  /** `agent_message` named a session or job that is not one of the caller's own delegates. */
  DelegateNotYours: "delegate_not_yours",
  /** No delegate (job or child session) with this id. */
  DelegateNotFound: "delegate_not_found",
  /** The person stopped this delegate: it takes no message from its lead. */
  DelegateStoppedByPerson: "delegate_stopped_by_person",
  /** `agent_ask_parent` was called in a session that is not a delegate's. */
  NotADelegate: "not_a_delegate",
  /** A task folder (workspace) name is empty, has a path separator, `..`, an edge space or a Windows device name. */
  WorkspaceNameInvalid: "workspace_name_invalid",
  /** A worktree path is longer than the Windows limit: pick a shorter task folder or repo name. */
  PathTooLong: "path_too_long",
  /** No base ref resolves to a commit: the repo has no default branch and no commit, or the named base is gone. */
  BaseMissing: "base_missing",
  /** The task folder has uncommitted files: remove it with `force`. */
  WorktreeDirty: "worktree_dirty",
  /** A setup hook was asked for and was not approved or no runner is wired: the worktree is kept. */
  WorktreeHookRefused: "worktree_hook_refused",
  /** A session that is not closed works in the task folder: never overridden by `force`. */
  WorktreeInUse: "worktree_in_use",
  /** The session is bound to a task folder whose folder is gone. Data: `project` and `name`. Recreate the folder or unbind the session. */
  TaskFolderMissing: "task_folder_missing",
  /** Another session is the writer of this task folder; data: the writer session id. Reads stay allowed. */
  TaskFolderWriterBusy: "task_folder_writer_busy",
  /** `turn_changes.undo`: the session is not in a task folder, so there are no checkpoints to restore from. */
  TaskFolderRequired: "task_folder_required",
  /** `sessions.branches.switch`: the repo has no local branch with this name. */
  BranchNotFound: "branch_not_found",
  /** `sessions.branches.switch`: another worktree holds the branch; data: its path. */
  BranchCheckedOutElsewhere: "branch_checked_out_elsewhere",
  /** `sessions.branches.switch`: the working tree has uncommitted changes to tracked files. */
  WorkingTreeDirty: "working_tree_dirty",
  /** `sessions.branches.switch`: a turn of the session is running or queued. */
  SwitchBusy: "switch_busy",
  /** No task folder with this name in the project. */
  WorktreeNotFound: "worktree_not_found",
  /** A branch of the task folder has commits no default branch or remote has: remove it with `force`. */
  WorktreeUnmerged: "worktree_unmerged",
  /** A task folder holds ignored files the main checkout has no identical copy of: remove it with `force`. */
  WorktreeAtRisk: "worktree_at_risk",
  /** The folder is a repo, a drive root, a parent of a repo, the home folder or holds a worktree: it is never removed, not even with `force`. */
  ProtectedPath: "protected_path",
  QuestionExpired: "question_expired",
  /** The token is over its `requestsPerMinute`. */
  RateLimited: "rate_limited",
  RoutingFailed: "routing_failed",
  SecretNotFound: "secret_not_found",
  SecretStoreUnavailable: "secret_store_unavailable",
  StreamError: "stream_error",
  StreamIncomplete: "stream_incomplete",
  StreamOutOfOrder: "stream_out_of_order",
  TimedOut: "timed_out",
  Timeout: "timeout",
  TokenAdminRequired: "token_admin_required",
  TokenExpired: "token_expired",
  TokenNotFound: "token_not_found",
  TokenRevoked: "token_revoked",
  ToolCallAsText: "tool_call_as_text",
  ToolsUnavailable: "tools_unavailable",
  UnknownTool: "unknown_tool",
  Unreachable: "unreachable",
  UnresolvableSettings: "unresolvable_settings",
  UnsentMessage: "unsent_message",
  UnsupportedContent: "unsupported_content",
  /** `turn_changes.undo`: a file changed since the turn ended, or another session works in the same folder; nothing was written. */
  TurnChangesConflict: "turn_changes_conflict",
  /** `presence.set`: the client id is bound to another person (the API refuses it). */
  PresenceClientBound: "presence_client_bound",
  UnsupportedKind: "unsupported_kind",
  UnsupportedModel: "unsupported_model",
  UnsupportedSetting: "unsupported_setting",
  UnsupportedSource: "unsupported_source",
  UnsupportedValue: "unsupported_value",
  VersionConflict: "version_conflict",
  VersionContentTooLarge: "version_content_too_large",
  VersionKindUnsupported: "version_kind_unsupported",
  VersionNotFound: "version_not_found",
  VersionRecordFailed: "version_record_failed",
  VersionsNotConfigured: "versions_not_configured",
} as const;
export type AiErrorCode = (typeof AiErrorCode)[keyof typeof AiErrorCode];
