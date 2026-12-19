import { HARNESS_NAME } from "@agent-harness/core";
/**
 * The wire words of `codex app-server`: JSON-RPC over stdio, one JSON object per line, **without** the `"jsonrpc":"2.0"`
 * member (the connection is opened with `omitJsonRpcHeader`). Third-party wire format: spelled exactly as Codex spells it
 * (camelCase fields, `a/b` method names).
 *
 * Verified against **codex-cli 0.178.0** on 2026-12-17, three ways: the app-server page of OpenAI's Codex documentation
 * (learn.chatgpt.com/docs/app-server, where developers.openai.com/codex/app-server redirects), the schema that
 * `codex app-server generate-json-schema --out <dir>` writes (method lists of `ServerNotification`, `ServerRequest`, `ClientRequest`;
 * the parameter and item types), and a run of the real binary against a scripted local model gateway, with no login
 * (tests/agent/CodexMcpTools.test.ts: initialize, thread/start, turn/start, an MCP tool call, item/completed, turn/completed).
 * The live check with a person's own `codex login` is still a pending gate (docs/specs/2026-12-17-subscription-harnesses-plan.md, h6).
 *
 * Verified table (D = documented on the page, U = named by the plan or the old code but not shown in the page text read):
 *
 * | Direction | Wire name | Params / result | |
 * |---|---|---|---|
 * | client request | `initialize` | `{ clientInfo: { name, title, version }, capabilities?: { experimentalApi, optOutNotificationMethods } }` | D |
 * | client notification | `initialized` | `{}` | D |
 * | client request | `thread/start` | `{ model?, cwd, approvalPolicy, sandbox, serviceName? }` -> `{ thread: { id, sessionId, ... } }` | D |
 * | client request | `thread/resume` | `{ threadId, excludeTurns? }` (and the same overrides as thread/start) -> `{ thread }` | D |
 * | client request | `turn/start` | `{ threadId, input: [{ type: "text", text }], effort? }` -> `{ turn: { id, status } }` | D |
 * | client request | `turn/interrupt` | `{ threadId, turnId }` -> `{}`; the turn ends `status: "interrupted"` | D |
 * | server request | `item/commandExecution/requestApproval` | `{ itemId, threadId, turnId, reason?, command?, cwd?, ... }` -> `{ decision }` | D |
 * | server request | `item/fileChange/requestApproval` | `{ itemId, threadId, turnId, reason?, grantRoot? }` -> `{ decision }` | D |
 * | server request | `item/permissions/requestApproval` | `{ threadId, turnId, itemId, cwd, reason?, permissions }` -> `{ permissions: <granted subset>, scope?: "turn" \| "session" }` | D |
 * | server notification | `thread/started` | `{ thread }` | D |
 * | server notification | `turn/started`, `turn/completed` | `{ threadId, turn: { id, status, error? } }`; status `inProgress`, `completed`, `interrupted`, `failed` | D |
 * | server notification | `item/started`, `item/completed` | `{ threadId, turnId, item }` | D |
 * | server notification | `item/agentMessage/delta` | `{ threadId, turnId, itemId, delta }` | D |
 * | server notification | `item/reasoning/summaryTextDelta`, `item/reasoning/textDelta`, `item/reasoning/summaryPartAdded` | `{ threadId, turnId, itemId, delta, summaryIndex \| contentIndex }` | D |
 * | server notification | `thread/tokenUsage/updated` | `{ threadId, turnId, tokenUsage: { total, last, modelContextWindow } }`, each of `total` and `last`: `{ totalTokens, inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens, reasoningOutputTokens }` | D (schema) |
 * | server notification | `error` | `{ error: { message, additionalDetails?, codexErrorInfo? }, willRetry, threadId, turnId }`; `willRetry: true`: the turn stays active | D |
 *
 * Decision values for the two item approvals: `accept`, `acceptForSession`, `decline` (the agent continues the turn), `cancel`
 * (the turn is interrupted at once); the command approval also takes objects (`acceptWithExecpolicyAmendment`,
 * `applyNetworkPolicyAmendment`) that this harness never sends. `approvalPolicy` is `untrusted`, `on-request`, `never` or
 * `{ granular: ... }` (`on-failure` is gone in 0.178); `sandbox` is `read-only`, `workspace-write` or `danger-full-access`.
 *
 * Items: `agentMessage { id, text }`; `reasoning { id, summary: string[], content: string[] }` (U);
 * `commandExecution { id, command, cwd, status, aggregatedOutput?, exitCode?, durationMs? }`; `fileChange { id, changes: [{ path,
 * kind, diff }], status }` (`kind` is `{ type: "add" | "delete" | "update", move_path? }`; a bare word is read too); `mcpToolCall { id, server, tool, status, arguments,
 * result, error }` (`result.content[].text`, `error.message`). Item status: `inProgress`, `completed`, `failed`, `declined` (an MCP call has no `declined`).
 * The server also has the requests `item/tool/call`, `item/tool/requestUserInput`, `mcpServer/elicitation/request`,
 * `account/chatgptAuthTokens/refresh`, `attestation/generate` and the legacy `applyPatchApproval`, `execCommandApproval`: none has a
 * handler here, so each is answered "method not found". `turn/steer` is not used.
 *
 * Error codes: `-32001` "Server overloaded; retry later"; `Not initialized` before the handshake.
 */

/** Requests this client sends. */
export const CodexMethod = {
  Initialize: "initialize",
  Initialized: "initialized",
  ThreadStart: "thread/start",
  ThreadResume: "thread/resume",
  TurnStart: "turn/start",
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

/** Requests the server sends us: each asks whether something may happen. */
export const CodexApprovalRequest = {
  CommandExecution: "item/commandExecution/requestApproval",
  FileChange: "item/fileChange/requestApproval",
  Permissions: "item/permissions/requestApproval",
} as const;
export type CodexApprovalRequest = (typeof CodexApprovalRequest)[keyof typeof CodexApprovalRequest];

/** Notifications that mean something to a turn. */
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
  TokenUsageUpdated: "thread/tokenUsage/updated",
  ThreadNameUpdated: "thread/name/updated",
  Error: "error",
} as const;
export type CodexNotification = (typeof CodexNotification)[keyof typeof CodexNotification];

/** Notifications Codex prints that a turn does not need: read and dropped, not reported as unrecognised (all named in the 0.178 schema). */
export const CodexQuietNotification = {
  ThreadStatusChanged: "thread/status/changed",
  McpStartupStatus: "mcpServer/startupStatus/updated",
  CommandOutputDelta: "item/commandExecution/outputDelta",
  FileChangeOutputDelta: "item/fileChange/outputDelta",
  TurnDiffUpdated: "turn/diff/updated",
  TurnPlanUpdated: "turn/plan/updated",
  RateLimitsUpdated: "account/rateLimits/updated",
  ServerRequestResolved: "serverRequest/resolved",
  McpToolCallProgress: "item/mcpToolCall/progress",
  FilePatchUpdated: "item/fileChange/patchUpdated",
  ThreadSettingsUpdated: "thread/settings/updated",
  HookStarted: "hook/started",
  HookCompleted: "hook/completed",
  Warning: "warning",
  RemoteControlStatus: "remoteControl/status/changed",
} as const;

/** The answer to a command or file-change approval. */
export const CodexDecision = {
  Accept: "accept",
  AcceptForSession: "acceptForSession",
  Decline: "decline",
  Cancel: "cancel",
} as const;
export type CodexDecision = (typeof CodexDecision)[keyof typeof CodexDecision];

export const CodexItemType = {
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

/** `approvalPolicy` of `thread/start`: ask when a command needs more than the sandbox gives. */
export const CodexApprovalPolicy = {
  Untrusted: "untrusted",
  OnRequest: "on-request",
  Never: "never",
} as const;

/** `sandbox` of `thread/start`. */
export const CodexSandbox = {
  ReadOnly: "read-only",
  WorkspaceWrite: "workspace-write",
  DangerFullAccess: "danger-full-access",
} as const;
export type CodexSandbox = (typeof CodexSandbox)[keyof typeof CodexSandbox];

/** The name the tools of the CLI have in our records. */
export const CodexTool = {
  Shell: "shell",
  ApplyPatch: "apply_patch",
  Permissions: "permissions",
} as const;

/** The versions this was written for: the `codex --version` prefixes (`codex-cli 0.178.0` was checked, see the header). */
export const CODEX_RECORDED_AGAINST: readonly string[] = ["codex-cli 0.178.", "codex-cli 0.177.4"];

/** Who we are to the server. */
export const CODEX_CLIENT = { name: HARNESS_NAME, title: HARNESS_NAME.replace("-", " "), version: "0.1.0" } as const;
