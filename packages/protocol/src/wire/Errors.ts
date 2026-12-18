// The error table (docs/specs/PROTOCOL_CATALOGUE.md, section 1.7): every code a client can see, with its HTTP status.
//
// - A: request refusals raised by the session services (the class gives the default status; a few override it).
// - B: protocol codes raised by the server and the SDK (not by a service).
// - C: codes a client sees inside a turn (`AiErrorCode`, `AiCauseCode`): data on a 202 or in the feed, never an HTTP status.
// - L: codes the catalogue names for methods that no other list holds (the `models.get` lookups, `unknown_setting`).

export type ErrorGroup = "not_found" | "forbidden" | "conflict" | "refused" | "override" | "protocol" | "websocket" | "turn" | "lookup";

export type ErrorInfo = {
  readonly code: string;
  /** The HTTP status, or null for a code that is data in a turn or a WebSocket-only code. */
  readonly status: number | null;
  readonly group: ErrorGroup;
};

/**
 * The codes a server, a client or a UI names in code (as opposed to the `AiErrorCode` values of a turn): spelled once here,
 * every value a row of `ERROR_TABLE` (a test keeps it so). A raise site, a branch on a code and a UI that reacts to one import
 * the member; `tests/guards` fails on the literal outside this file.
 */
export const WireErrorCode = {
  AskNotFound: "ask_not_found",
  ForbiddenScope: "forbidden_scope",
  InternalError: "internal_error",
  InvalidCursor: "invalid_cursor",
  InvalidParams: "invalid_params",
  MarketplaceNeedsTrust: "marketplace_needs_trust",
  MarketplaceNotConfigured: "marketplace_not_configured",
  MemoryLabelInUse: "memory_label_in_use",
  MethodNotAllowed: "method_not_allowed",
  MethodNotFound: "method_not_found",
  NotImplemented: "not_implemented",
  PayloadTooLarge: "payload_too_large",
  ProtocolVersionUnsupported: "protocol_version_unsupported",
  RangeNotSatisfiable: "range_not_satisfiable",
  RequestTimeout: "request_timeout",
  ShuttingDown: "shutting_down",
  SubscriptionNotFound: "subscription_not_found",
  TooManySubscriptions: "too_many_subscriptions",
  TraceNotConfigured: "trace_not_configured",
  Unauthenticated: "unauthenticated",
  UnknownSetting: "unknown_setting",
  UnsupportedMediaType: "unsupported_media_type",
} as const;
export type WireErrorCode = (typeof WireErrorCode)[keyof typeof WireErrorCode];

const NOT_FOUND = [
  "automation_resource_not_found",
  "browser_resource_not_found",
  "self_edit_not_found",
  "session_not_found", "branch_not_found", "turn_not_found", "timeline_not_found", "message_not_found", "user_message_not_found", "request_not_found",
  "command_not_found", "ask_not_found", "feedback_not_found", "job_not_found", "memory_not_found", "memory_label_not_found", "tombstone_not_found", "session_type_not_found",
  "settings_version_not_found", "operation_run_not_found", "file_not_found", "marketplace_not_found", "mcp_server_not_found", "workspace_folder_not_found", "project_not_found", "project_repo_not_found", "worktree_not_found", "skill_not_found", "tool_not_found", "tool_group_not_found", "browser_profile_not_found", "computer_profile_not_found", "agent_not_found", "prompt_not_found", "version_not_found",
  "issue_not_found", "plugin_data_not_found", "reaction_not_found", "webhook_not_found", "inbound_hook_not_found", "terminal_not_found", "automation_script_not_found", "speech_session_not_found",
] as const;

const FORBIDDEN = [
  "automation_authorization_required", "capability_denied", "presence_client_bound",
  "session_forbidden", "attribution_rejected", "rater_not_a_person", "answer_not_by_caller", "history_search_forbidden",
  "memory_search_forbidden", "read_full_forbidden", "memory_admin_forbidden", "memory_remove_forbidden", "command_forbidden", "tombstone_lift_forbidden", "type_settings_forbidden", "session_settings_forbidden", "marketplace_source_not_allowed", "workspace_folder_forbidden", "path_not_granted", "project_forbidden", "agent_read_only", "command_read_only", "community_restricted",
] as const;

const CONFLICT = [
  "self_edit_conflict",
  "session_state", "session_being_made", "session_type_exists", "session_type_in_use", "session_graph_fixed", "settings_version_conflict",
  "turn_in_flight", "timeline_exists", "turn_running", "turn_not_terminal", "turn_not_pending", "turn_not_waiting", "turn_closed", "turn_abandoned",
  "not_awaiting", "not_pending", "approval_claimed", "already_resolved", "ambiguous_ask", "external_ref_taken", "history_ambiguous", "history_incomplete",
  "queue_locked", "queue_lease_lost", "queue_lease_expired", "request_not_queued", "memory_busy", "tool_group_name_taken", "browser_profile_name_taken", "computer_profile_name_taken", "memory_label_exists", "memory_label_system", "memory_label_in_use", "idempotency_key_taken", "session_busy", "marketplace_already", "marketplace_in_use", "mcp_server_exists", "agent_exists", "command_exists", "version_conflict", "project_conflict", "project_repo_duplicate", "project_slug_taken", "project_repo_dirty", "worktree_dirty", "worktree_in_use", "worktree_unmerged", "worktree_at_risk", "task_folder_missing", "task_folder_required", "branch_checked_out_elsewhere", "working_tree_dirty", "switch_busy",
  "checksum_mismatch", "issue_conflict", "issue_transition_invalid", "inbound_hook_exists", "turn_changes_conflict", "speech_session_busy", "harness_not_signed_out", "harness_not_installable",
] as const;

const REFUSED = [
  "self_edit_invalid",
  "invalid_input", "invalid_cursor", "bad_cursor", "invalid_limit", "approval_needs_answer", "invalid_answer", "cancel_is_not_a_resolution",
  "conflicting_resolutions", "redirect_is_a_steer", "resolution_not_outstanding", "not_due", "not_a_steer", "not_a_user_message",
  "binary_file", "not_running", "not_steerable", "nothing_to_steer", "not_editable", "empty_user_message", "escalation_unbound", "feedback_not_collected", "message_not_rateable",
  "graph_setting_not_allowed", "session_graph_required", "unknown_session_graph", "unknown_harness", "unknown_session_type",
  "unknown_timeline", "state_not_settable", "turn_not_on_timeline", "not_a_final_answer", "not_an_assistant_message", "history_unusable",
  "memory_kind_not_allowed", "memory_label_invalid", "memory_not_shared", "not_resolved", "memory_superseded", "nothing_to_edit", "nothing_to_remember_from",
  "command_disabled", "command_invalid_arguments", "command_needs_confirmation", "command_not_expandable",
  "unknown_operation", "operation_not_runnable", "nothing_to_run", "operation_failed", "no_workspace", "invalid_export_name",
  "mode_unavailable", "bad_pattern", "pattern_too_long", "search_timeout", "tenant_required", "no_live_feed", "no_agent_spec",
  "no_mcp_endpoints", "no_redactor", "no_store", "no_tool_source", "mcp_not_allowed", "mcp_auth_unsupported", "mcp_token_unavailable",
  "mcp_server_invalid", "mcp_server_refused", "workspace_folder_invalid", "project_path_invalid", "project_url_invalid", "project_clone_failed", "project_owner_required", "workspace_name_invalid", "worktree_hook_refused", "path_too_long", "base_missing",
  "marketplace_invalid", "agent_unresolved", "agent_invalid", "prompt_invalid", "model_invalid", "command_invalid", "marketplace_needs_trust", "marketplace_pin_mismatch", "marketplace_unsupported_source", "marketplace_git_failed", "marketplace_hash_mismatch", "marketplace_manifest_invalid",
  "version_kind_unsupported", "version_content_too_large",
  "issue_invalid", "issue_review_required", "issue_review_refused", "webhook_url_invalid", "inbound_hook_invalid", "reaction_invalid", "no_session",
  "terminal_cwd_invalid", "terminal_shell_not_found", "protected_path", "harness_no_login_command", "harness_no_install_command",
  "speech_consent_required", "speech_model_missing",
  "tool_group_derived", "browser_profile_invalid_pattern", "computer_profile_invalid_pattern",
] as const;

/** Overrides of the class default: `[status, codes]`. `file_limit_reached` is a refusal that answers 409. */
const OVERRIDES: readonly (readonly [number, readonly string[]])[] = [
  [409, ["file_limit_reached", "terminal_not_shared"]],
  [413, ["file_too_large", "terminal_input_too_large"]],
  [415, ["file_unsupported", "unsupported_audio_format"]],
  [429, ["queue_full", "plugin_data_quota", "limit_reached", "terminal_limit_reached", "speech_backpressure"]],
  [501, ["files_not_configured", "trace_not_configured", "marketplace_not_configured", "mcp_not_configured", "workspace_folders_not_configured", "agents_not_configured", "prompts_not_configured", "models_not_configured", "commands_not_configured", "kind_not_implemented"]],
  [502, ["marketplace_release_failed", "mcp_connect_failed", "speech_engine_failed", "speech_download_failed"]],
  [503, ["no_agent_source", "versions_not_configured", "version_record_failed", "terminals_not_configured", "speech_not_available"]],
];

/** B: protocol codes. */
const PROTOCOL: readonly (readonly [number, string])[] = [
  [400, "invalid_params"],
  [401, "unauthenticated"],
  [403, "forbidden_scope"],
  [401, "auth_invalid"],
  [401, "token_expired"],
  [401, "token_revoked"],
  [401, "auth_required"],
  [403, "token_admin_required"],
  [404, "token_not_found"],
  [404, "method_not_found"],
  [405, "method_not_allowed"],
  [406, "protocol_version_unsupported"],
  [408, "request_timeout"],
  [409, "idempotency_conflict"],
  [413, "payload_too_large"],
  [415, "unsupported_media_type"],
  [416, "range_not_satisfiable"],
  [429, "rate_limited"],
  [500, "internal_error"],
  [501, "not_implemented"],
  [503, "shutting_down"],
  [503, "host_disposed"],
];

const WEBSOCKET = ["subscription_not_found", "too_many_subscriptions"] as const;

/** Codes the catalogue names in a method's errors that no other list holds (sections 4.8, 4.9 and 1.7 D). */
const LOOKUP: readonly (readonly [number, string])[] = [
  [422, "malformed_address"],
  [404, "unknown_provider"],
  [409, "provider_disabled"],
  [404, "unknown_model"],
  [409, "model_disabled"],
  [422, "unknown_lab_model"],
  [422, "unknown_setting"],
  [422, "unresolvable_settings"],
];

/** `AiErrorCode` (core/src/ErrorCodes.ts), the values a turn's `error_code` carries. A test keeps this list equal to the core's. */
export const AI_ERROR_CODES = [
  "self_edit_invalid", "self_edit_not_found", "self_edit_conflict",
  "automation_script_not_found", "automation_resource_not_found", "browser_resource_not_found", "automation_authorization_required", "invalid_input",
  "agent_unresolved", "approval_denied", "approval_timeout", "approver_failed", "ask_failed", "auth_invalid", "auth_not_configured", "auth_required", "bad_secret_reference", "binary_file", "budget_spent", "canceled",
  "catalogue_unavailable", "cli_api_error", "cli_approval_unavailable", "cli_exit_code", "cli_no_result", "cli_not_found", "cli_route_unresolvable", "cli_route_unsupported", "cli_signed_out", "closed",
  "content_filter", "context_overflow", "context_window_exceeded", "deferral_unavailable", "delegate_not_found", "delegate_not_yours", "delegate_stopped_by_person", "denied_by_rule", "embedding_count",
  "executor_lost", "failed", "fake_down", "file_limit_reached", "file_not_found", "files_not_configured", "file_too_large",
  "file_unsupported", "forbidden_scope", "harness_cannot_suspend", "harness_ended_silently", "hook_blocked", "host_disposed", "http_error",
  "incomplete_block", "incomplete_stream", "incomplete_tool_use", "inconsistent_response", "inconsistent_stream", "invalid_context", "invalid_output", "invalid_request", "malformed_frame",
  "malformed_response", "malformed_tool_input", "missing_usage", "model_not_pulled", "no_route", "no_session","not_a_delegate", "not_answerable", "not_approved", "not_asked",
  "not_granted", "nothing_to_read", "nothing_to_summarize", "output_truncated", "path_not_granted", "plaintext_secret_refused", "question_expired",
  "routing_failed", "secret_not_found", "secret_store_unavailable", "shutting_down", "stream_error", "stream_incomplete", "stream_out_of_order", "timed_out", "timeout",
  "token_admin_required", "token_expired", "token_not_found", "token_revoked", "tool_call_as_text", "tools_unavailable", "unknown_tool", "unreachable",
  "unresolvable_settings", "unsent_message", "unsupported_content", "unsupported_kind", "unsupported_model", "unsupported_setting",
  "unsupported_source", "unsupported_value",
  "version_conflict", "version_content_too_large", "version_kind_unsupported", "version_not_found", "version_record_failed", "versions_not_configured",
  "capability_denied", "plugin_data_quota", "plugin_data_not_found", "checksum_mismatch", "cursor_expired", "reaction_not_found", "reaction_invalid", "reaction_depth_exceeded", "vector_dimension_mismatch",
  "project_clone_failed", "project_conflict", "project_forbidden", "project_not_found", "project_owner_required", "project_path_invalid", "project_repo_dirty", "project_repo_duplicate", "project_repo_not_found", "project_slug_taken", "project_url_invalid",
  "base_missing", "path_too_long", "task_folder_missing", "task_folder_required", "task_folder_writer_busy", "workspace_name_invalid", "worktree_dirty", "worktree_hook_refused", "worktree_in_use", "worktree_not_found", "worktree_unmerged", "worktree_at_risk", "protected_path",
  "daily_spend_reached", "generation_not_found", "kind_not_implemented", "model_not_allowed", "output_limit_exceeded", "rate_limited",
  "issue_conflict", "issue_invalid", "issue_not_found", "issue_transition_invalid", "issue_review_required", "issue_review_refused",
  "webhook_not_found", "webhook_url_invalid", "inbound_hook_not_found", "inbound_hook_exists", "inbound_hook_invalid",
  "terminal_not_found", "terminal_not_shared", "terminal_cwd_invalid", "terminal_shell_not_found", "terminal_limit_reached", "terminal_input_too_large", "terminals_not_configured", "harness_not_signed_out", "harness_no_login_command", "harness_not_installable", "harness_no_install_command", "turn_changes_conflict", "presence_client_bound", "approval_claimed", "branch_not_found", "branch_checked_out_elsewhere", "working_tree_dirty", "switch_busy",
  "speech_not_available", "speech_consent_required", "speech_model_missing", "speech_engine_failed", "speech_session_busy", "speech_session_not_found", "speech_download_failed", "speech_backpressure", "unsupported_audio_format",
] as const;

/** `AiCauseCategory`. */
export const CAUSE_CATEGORIES = ["budget", "model", "approval", "ask", "tools", "runtime", "cancel", "request", "internal"] as const;

/** `AiCauseCode`. */
export const CAUSE_CODES = [
  "budget_steps", "budget_tokens", "budget_cost", "budget_seconds", "output_truncated", "context_window_exceeded", "content_filter",
  "model_refused_request", "model_throttled", "model_unavailable", "model_stream_incomplete", "approval_timeout", "approval_declined",
  "approver_failed", "denied_by_rule", "question_expired", "ask_failed", "tools_unavailable", "runtime_unavailable", "runtime_rejected",
  "placement_refused", "no_runtime", "turn_lost", "worker_lost", "connection_lost", "canceled_by_user", "canceled_by_session",
  "canceled_by_system", "invalid_request", "invalid_context", "harness_unsupported", "internal_error", "routing_failed",
] as const;

/** The kind of an `AiCallError` inside an event. */
export const CALL_ERROR_KINDS = ["transport", "throttle", "request", "content_filter", "canceled"] as const;

function build(): Readonly<Record<string, ErrorInfo>> {
  const table: Record<string, ErrorInfo> = {};
  const put = (code: string, status: number | null, group: ErrorGroup): void => {
    table[code] = { code, status, group };
  };
  // Turn codes first: a code that is also a request refusal (the file codes) takes the request status below.
  for (const code of AI_ERROR_CODES) {
    put(code, null, "turn");
  }
  for (const code of NOT_FOUND) put(code, 404, "not_found");
  for (const code of FORBIDDEN) put(code, 403, "forbidden");
  for (const code of CONFLICT) put(code, 409, "conflict");
  for (const code of REFUSED) put(code, 422, "refused");
  for (const [status, codes] of OVERRIDES) {
    for (const code of codes) put(code, status, "override");
  }
  for (const [status, code] of PROTOCOL) put(code, status, "protocol");
  for (const code of WEBSOCKET) put(code, null, "websocket");
  for (const [status, code] of LOOKUP) put(code, status, "lookup");
  return table;
}

/** Every code with its status, by code. */
export const ERROR_TABLE: Readonly<Record<string, ErrorInfo>> = build();

/** Whether the table knows a code. */
export const isKnownErrorCode = (code: string): boolean => Object.hasOwn(ERROR_TABLE, code);

/** The HTTP status of a code: 500 for a code the table does not know, null for a turn or WebSocket code. */
export function httpStatusOf(code: string): number | null {
  return Object.hasOwn(ERROR_TABLE, code) ? ERROR_TABLE[code]!.status : 500;
}

/** The HTTP status a response carries for a code: `httpStatusOf`, and 500 where the code has none (a turn code is data, never an HTTP status). */
export const responseStatusOf = (code: string): number => httpStatusOf(code) ?? 500;
