import { HARNESS_NAME } from "@agent-harness/core/Authoring";

export const CodexMethod = {
  Initialize: "initialize",
  Initialized: "initialized",
  ThreadStart: "thread/start",
  ThreadResume: "thread/resume",
  TurnStart: "turn/start",
  TurnSteer: "turn/steer",
  TurnInterrupt: "turn/interrupt",
  AccountRead: "account/read",
  AccountRateLimitsRead: "account/rateLimits/read",
  ModelList: "model/list",
} as const;

export const CodexModelRouteKind = { Gateway: "gateway", Account: "account" } as const;
export type CodexModelRoute =
  | { readonly kind: typeof CodexModelRouteKind.Gateway; readonly address: string | null }
  | { readonly kind: typeof CodexModelRouteKind.Account; readonly modelId: string | null };

export const nativeCodexModelId = (value: unknown): string | null => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/.test(value) ? value : null;

export const CodexApprovalRequest = {
  CommandExecution: "item/commandExecution/requestApproval",
  FileChange: "item/fileChange/requestApproval",
  Permissions: "item/permissions/requestApproval",
} as const;
export type CodexApprovalRequest = (typeof CodexApprovalRequest)[keyof typeof CodexApprovalRequest];

export const CodexNotification = {
  ThreadStarted: "thread/started",
  TurnStarted: "turn/started",
  TurnCompleted: "turn/completed",
  ItemStarted: "item/started",
  ItemCompleted: "item/completed",
  AgentMessageDelta: "item/agentMessage/delta",
  ReasoningSummaryTextDelta: "item/reasoning/summaryTextDelta",
  ReasoningTextDelta: "item/reasoning/textDelta",
  ReasoningSummaryPartAdded: "item/reasoning/summaryPartAdded",
  ThreadCompacted: "thread/compacted",
  ThreadSettingsUpdated: "thread/settings/updated",
  ModelRerouted: "model/rerouted",
  TokenUsageUpdated: "thread/tokenUsage/updated",
  ThreadNameUpdated: "thread/name/updated",
  FileChangeOutputDelta: "item/fileChange/outputDelta",
  Error: "error",
} as const;
export type CodexNotification = (typeof CodexNotification)[keyof typeof CodexNotification];

export const CodexQuietNotification = {
  ThreadStatusChanged: "thread/status/changed",
  McpStartupStatus: "mcpServer/startupStatus/updated",
  CommandOutputDelta: "item/commandExecution/outputDelta",
  TurnDiffUpdated: "turn/diff/updated",
  TurnPlanUpdated: "turn/plan/updated",
  RateLimitsUpdated: "account/rateLimits/updated",
  ServerRequestResolved: "serverRequest/resolved",
  McpToolCallProgress: "item/mcpToolCall/progress",
  FilePatchUpdated: "item/fileChange/patchUpdated",
  HookStarted: "hook/started",
  HookCompleted: "hook/completed",
  Warning: "warning",
  RemoteControlStatus: "remoteControl/status/changed",
} as const;

export const CodexDecision = {
  Accept: "accept",
  AcceptForSession: "acceptForSession",
  Decline: "decline",
  Cancel: "cancel",
} as const;
export type CodexDecision = (typeof CodexDecision)[keyof typeof CodexDecision];

export const CodexItemType = {
  ContextCompaction: "contextCompaction",
  AgentMessage: "agentMessage",
  Reasoning: "reasoning",
  CommandExecution: "commandExecution",
  FileChange: "fileChange",
  McpToolCall: "mcpToolCall",
} as const;

export const CodexItemStatus = {
  InProgress: "inProgress",
  Completed: "completed",
  Failed: "failed",
  Declined: "declined",
} as const;

export const CodexTurnStatus = {
  InProgress: "inProgress",
  Completed: "completed",
  Interrupted: "interrupted",
  Failed: "failed",
} as const;
export type CodexTurnStatus = (typeof CodexTurnStatus)[keyof typeof CodexTurnStatus];

export const CodexApprovalPolicy = {
  Untrusted: "untrusted",
  OnRequest: "on-request",
  Never: "never",
} as const;

export const CodexSandbox = {
  ReadOnly: "read-only",
  WorkspaceWrite: "workspace-write",
  DangerFullAccess: "danger-full-access",
} as const;
export type CodexSandbox = (typeof CodexSandbox)[keyof typeof CodexSandbox];

export const CodexTool = {
  Shell: "shell",
  ApplyPatch: "apply_patch",
  Permissions: "permissions",
} as const;

export const CODEX_RECORDED_AGAINST: readonly string[] = ["codex-cli 0.178.", "codex-cli 0.177.4"];

export const CODEX_CLIENT = { name: HARNESS_NAME, title: HARNESS_NAME.replace("-", " "), version: "0.1.0" } as const;
