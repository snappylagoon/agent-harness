/**
 * The one home of ACP wire strings (AGENTS.md ratchet: import these, never write the literal).
 *
 * Verified against agentclientprotocol.com (protocol/schema, tool-calls, initialization) on 2026-12-17:
 *  - Agent methods (the client calls them): initialize, authenticate, session/new, session/load,
 *    session/prompt, session/set_mode, session/set_config_option, plus newer optional ones
 *    (session/resume, list, close, delete, options, set_title; auth/status; logout).
 *    `session/cancel` is a NOTIFICATION, not a request.
 *  - Client methods (the agent calls them): session/request_permission, fs/read_text_file,
 *    fs/write_text_file, terminal/create|output|wait_for_exit|kill|release. `session/update` is a
 *    notification from the agent.
 *  - `$/cancel_request` (either side, params { requestId }) cancels a pending request; the
 *    receiver answers the original request with error -32800.
 *  - Protocol version is an integer; the current one is 1.
 *  - Fields are camelCase on the wire (sessionId, stopReason, toolCallId, ...). That is a
 *    third-party wire format, an exception to the snake_case wire rule, like OpenRouter's.
 *  - There is no `available commands` method: commands arrive as the `available_commands_update`
 *    session update.
 */

/** Requests the client sends to the agent. */
export const AcpAgentMethod = {
  Initialize: "initialize",
  Authenticate: "authenticate",
  AuthStatus: "auth/status",
  Logout: "logout",
  SessionNew: "session/new",
  SessionLoad: "session/load",
  SessionResume: "session/resume",
  SessionList: "session/list",
  SessionClose: "session/close",
  SessionPrompt: "session/prompt",
  SessionSetMode: "session/set_mode",
  SessionSetConfigOption: "session/set_config_option",
} as const;
export type AcpAgentMethod = (typeof AcpAgentMethod)[keyof typeof AcpAgentMethod];

/** Notifications the client sends to the agent. */
export const AcpAgentNotification = {
  SessionCancel: "session/cancel",
} as const;
export type AcpAgentNotification = (typeof AcpAgentNotification)[keyof typeof AcpAgentNotification];

/** Requests the agent sends to the client. */
export const AcpClientMethod = {
  SessionRequestPermission: "session/request_permission",
  FsReadTextFile: "fs/read_text_file",
  FsWriteTextFile: "fs/write_text_file",
  TerminalCreate: "terminal/create",
  TerminalOutput: "terminal/output",
  TerminalWaitForExit: "terminal/wait_for_exit",
  TerminalKill: "terminal/kill",
  TerminalRelease: "terminal/release",
} as const;
export type AcpClientMethod = (typeof AcpClientMethod)[keyof typeof AcpClientMethod];

/** Notifications the agent sends to the client. */
export const AcpClientNotification = {
  SessionUpdate: "session/update",
} as const;
export type AcpClientNotification = (typeof AcpClientNotification)[keyof typeof AcpClientNotification];

/** Sent by either side to cancel a pending request. */
export const AcpProtocolNotification = {
  CancelRequest: "$/cancel_request",
} as const;

/** The protocol version this package speaks (integer, as on the wire). */
export const ACP_PROTOCOL_VERSION = 1;

/** The `sessionUpdate` discriminator of a `session/update` notification. */
export const AcpSessionUpdateKind = {
  UserMessageChunk: "user_message_chunk",
  AgentMessageChunk: "agent_message_chunk",
  AgentThoughtChunk: "agent_thought_chunk",
  ToolCall: "tool_call",
  ToolCallUpdate: "tool_call_update",
  Plan: "plan",
  AvailableCommandsUpdate: "available_commands_update",
  CurrentModeUpdate: "current_mode_update",
  ConfigOptionUpdate: "config_option_update",
  SessionInfoUpdate: "session_info_update",
  UsageUpdate: "usage_update",
} as const;
export type AcpSessionUpdateKind = (typeof AcpSessionUpdateKind)[keyof typeof AcpSessionUpdateKind];

/** Why a `session/prompt` turn ended. */
export const AcpStopReason = {
  EndTurn: "end_turn",
  MaxTokens: "max_tokens",
  MaxTurnRequests: "max_turn_requests",
  Refusal: "refusal",
  Cancelled: "cancelled",
} as const;
export type AcpStopReason = (typeof AcpStopReason)[keyof typeof AcpStopReason];

export const AcpPermissionOptionKind = {
  AllowOnce: "allow_once",
  AllowAlways: "allow_always",
  RejectOnce: "reject_once",
  RejectAlways: "reject_always",
} as const;
export type AcpPermissionOptionKind = (typeof AcpPermissionOptionKind)[keyof typeof AcpPermissionOptionKind];

/** The `outcome` discriminator of a `session/request_permission` result. */
export const AcpPermissionOutcome = {
  Selected: "selected",
  Cancelled: "cancelled",
} as const;
export type AcpPermissionOutcome = (typeof AcpPermissionOutcome)[keyof typeof AcpPermissionOutcome];

export const AcpToolKind = {
  Read: "read",
  Edit: "edit",
  Delete: "delete",
  Move: "move",
  Search: "search",
  Execute: "execute",
  Think: "think",
  Fetch: "fetch",
  SwitchMode: "switch_mode",
  Other: "other",
} as const;
export type AcpToolKind = (typeof AcpToolKind)[keyof typeof AcpToolKind];

export const AcpToolCallStatus = {
  Pending: "pending",
  InProgress: "in_progress",
  Completed: "completed",
  Failed: "failed",
} as const;
export type AcpToolCallStatus = (typeof AcpToolCallStatus)[keyof typeof AcpToolCallStatus];

/** The `type` of a tool call content entry. */
export const AcpToolCallContentType = {
  Content: "content",
  Diff: "diff",
  Terminal: "terminal",
} as const;

/** The `type` of a content block. */
export const AcpContentBlockType = {
  Text: "text",
  Image: "image",
  Audio: "audio",
  ResourceLink: "resource_link",
  Resource: "resource",
} as const;
export type AcpContentBlockType = (typeof AcpContentBlockType)[keyof typeof AcpContentBlockType];

export const AcpPlanEntryStatus = {
  Pending: "pending",
  InProgress: "in_progress",
  Completed: "completed",
} as const;
export type AcpPlanEntryStatus = (typeof AcpPlanEntryStatus)[keyof typeof AcpPlanEntryStatus];

export const AcpPlanEntryPriority = {
  High: "high",
  Medium: "medium",
  Low: "low",
} as const;
export type AcpPlanEntryPriority = (typeof AcpPlanEntryPriority)[keyof typeof AcpPlanEntryPriority];

/**
 * ACP error codes beyond JSON-RPC's. -32000 (auth required) and -32002 (resource not found) are
 * from the ACP schema as remembered and still to be confirmed against a live agent;
 * -32800 is the documented `$/cancel_request` answer.
 */
export const AcpErrorCode = {
  AuthRequired: -32000,
  ResourceNotFound: -32002,
  RequestCancelled: -32800,
} as const;
