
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

export const AcpAgentNotification = {
  SessionCancel: "session/cancel",
} as const;
export type AcpAgentNotification = (typeof AcpAgentNotification)[keyof typeof AcpAgentNotification];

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

export const AcpClientNotification = {
  SessionUpdate: "session/update",
} as const;
export type AcpClientNotification = (typeof AcpClientNotification)[keyof typeof AcpClientNotification];

export const AcpProtocolNotification = {
  CancelRequest: "$/cancel_request",
} as const;

export const ACP_PROTOCOL_VERSION = 1;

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
  CompactionUpdate: "compaction_update",
  UsageUpdate: "usage_update",
} as const;
export type AcpSessionUpdateKind = (typeof AcpSessionUpdateKind)[keyof typeof AcpSessionUpdateKind];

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

export const AcpToolCallContentType = {
  Content: "content",
  Diff: "diff",
  Terminal: "terminal",
} as const;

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

export const AcpErrorCode = {
  AuthRequired: -32000,
  ResourceNotFound: -32002,
  RequestCancelled: -32800,
} as const;
