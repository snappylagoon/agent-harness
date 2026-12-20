/**
 * `Agent`: the loop around one model call.
 *
 * Exports its own layer and nothing below it: nothing here may import `sessions`, a database driver, or the network.
 *
 * `agent.request()` returns an `AiAgentRun`: await it for the `AiAgentResponse`, or iterate it for the events and then the
 * response. The run walks a graph that runs itself. Four parts, each importing only those before it: `records`, `events`,
 * `engine`, `default`, and the surface beside them.
 *
 * - `Agent.ts`: `AiAgent`: an identity, its defaults, its graph, and `request()`
 * - `Run.ts`: `AiAgentRun`: await it, iterate it, observe it, cancel it
 * - `Turn.ts`: the turn's frame: `start` (a request becomes a context) and `end` (a context a response)
 * - `default/`: the kit's own graph, the spec's, built with the engine below
 *
 * - `AgentIdentity.ts`: `AiAgentIdentity`: who is running; the one surface file the layers below may import
 * - `Request.ts`: `AiAgentRequest`: what `request()` was asked; `AiAgentDefaults`: what it overrides
 * - `Response.ts`: `AiAgentResponse`: what a run returns
 * - `Pricer.ts`: `IAiPricer`: what a model call cost, from a host's price list (the budget's `maxCostUsd`)
 *
 * `harness/`: who runs the loop: `InternalHarness` is our graph; every other harness reports `AiHarnessSignal`s and `drive`
 * makes the same events, records and spend of them. A coding CLI is driven as a process (`harness/cli/`).
 *
 * Skills are `skills/`' and the tool contract is `tools/`': the loop uses both; this entry re-exports only `tool`, `builtinTools` and `AiToolAccess`, which a consumer writes tools with.
 *
 * Python's protocols are `I`-prefixed here (`IAiHarness`, `IAiPricer`) with no un-prefixed alias.
 */
export { aiToolCallStateTerminal } from "./tools/Call";

export { AiAgent } from "./Agent";
export type { AiAgentOptions, AiRequestOptions, AiResumeOptions } from "./Agent";
export { decimalAdd, decimalShares } from "./records/Money";
export { AiAgentIdentitySchema } from "./AgentIdentity";
export type { AiAgentIdentity } from "./AgentIdentity";
export {
  AiCondition,
  AiConditionError,
  asCondition,
  budgetSpent,
  canceled,
  condition,
  decidedYes,
  hasToolCalls,
  labelIs,
  notTitled,
  stopReasonIs,
} from "./engine/Conditions";
export { AiGraph, AiGraphError } from "./engine/Graph";
export type { AiGraphResult } from "./engine/Graph";
export type { AiMove } from "./engine/Move";
export { AiNode, AiNodeContractError, AiNodeOutput, AiOutcome } from "./engine/Node";
export type { AiNodeInput } from "./engine/Node";
export { AiBack, AiEnd, BACK, END } from "./engine/Route";
export { AiCancellation } from "./engine/Step";
export type { AiEnding, AiGraphStep } from "./engine/Step";
export { to } from "./engine/Transition";
export type { AiNodeTransitions, AiTransition } from "./engine/Transition";
export { AiCommitError } from "./events/Emitter";
export {
  AiAgentCommandName,
  AiAgentEventKind,
  AiBoundary,
  AiEventClass,
  AiMessageSource,
  AiModelPurpose,
  AiRefusalStage,
  EVENT_CLASS,
} from "./events/Kinds";
export type { AiAgentEvent } from "./events/Kinds";
export {
  AiHarnessRegistry,
  AiNamedHarness,
  AiSignalHarness,
  InternalHarness,
  aiApprovalAsked,
  aiApprovalDecided,
  aiHarnessCapabilities,
  aiHarnessEnd,
  aiHarnessReported,
  aiSessionTitled,
  aiModelDelta,
  aiModelFailure,
  aiModelFinished,
  aiModelStarted,
  aiQuestionAnswered,
  aiQuestionAsked,
  aiQuestionExpired,
  aiToolEnded,
  aiToolStarted,
  drive,
  namedEntry,
} from "./harness";
export type {
  AiApprovalAsked,
  AiApprovalDecided,
  AiHarnessCapabilities,
  AiHarnessEnd,
  AiHarnessEntry,
  AiHarnessFactory,
  AiHarnessReported,
  AiHarnessSignal,
  AiSessionTitled,
  AiModelDelta,
  AiModelFailure,
  AiModelFinished,
  AiModelStarted,
  AiQuestionAnswered,
  AiQuestionAsked,
  AiQuestionExpired,
  AiToolEnded,
  AiToolStarted,
  IAiCancelView,
  IAiHarness,
  IAiHarnessServices,
  IAiSuspendingHarness,
} from "./harness";
export type { IAiPricer } from "./Pricer";
export { AiHost, failedEnd } from "./harness/Host";
export type { IAiCallsKnown } from "./harness/Host";
export { continuedConversationPrompt, conversationPrompt } from "./harness/cli/Prompt";
export { launchable } from "./harness/cli/WindowsShim";
export { stopProcess } from "./harness/cli/Process";
export { Normaliser } from "./harness/cli/Normaliser";
export { RUNTIME, cliEnvironment } from "./harness/cli/Environment";
export { aiTurnEndOf, AiTurnEnd } from "./records/TurnEnd";
export type { AiTurnEndParts } from "./records/TurnEnd";
export {
  AI_ROUTING_DEFAULTS,
  AiAgentConfigSchema,
  AiAgentGenerationSettingsSchema,
  AiApprovalSettingsSchema,
  AiRecoverySettingsSchema,
  AiRoutingSettingsSchema,
  AiToolSettingsSchema,
  AiWaitSettingsSchema,
} from "./records/AgentConfig";
export type {
  AiAgentConfig,
  AiAgentGenerationSettings,
  AiApprovalSettings,
  AiRecoverySettings,
  AiRoutingSettings,
  AiToolSettings,
  AiWaitSettings,
} from "./records/AgentConfig";
export {
  AiAgentContextSchema,
  AiBudgetDimension,
  AiLoopBudgetSchema,
  AiTurnContextSchema,
  AiTurnSpendSchema,
} from "./records/Context";
export type { AiAgentContext, AiLoopBudget, AiTurnContext, AiTurnSpend } from "./records/Context";
export { ModelInputSchema } from "./records/ModelInput";
export type { ModelInput } from "./records/ModelInput";
export {
  STEP,
  AiAnsweredSchema,
  AiApprovalSchema,
  AiClassifiedSchema,
  AiDecidedSchema,
  AiFactsExtractedSchema,
  AiGeneratedSchema,
  AiHarnessRunSchema,
  AiPermissionDecidedSchema,
  AiRoutedSchema,
  AiTitledSchema,
  AiTurnSummarizedSchema,
  AiToolClosedSchema,
  AiToolDispatchedSchema,
  AiToolErroredSchema,
  AiToolsDeclaredSchema,
  titled,
  usageByCaller,
} from "./records/Messages";
export type {
  AiAnswered,
  AiApproval,
  AiClassified,
  AiDecided,
  AiFactsExtracted,
  AiGenerated,
  AiHarnessRun,
  AiPermissionDecided,
  AiRouted,
  AiTitled,
  AiTurnSummarized,
  AiToolClosed,
  AiToolDispatched,
  AiToolErrored,
  AiToolsDeclared,
} from "./records/Messages";
export { AiTurnOutcome, AiTurnOutcomeSchema } from "./records/Outcome";
export { AiGraphRouting, AiOfferSchema, aiGraphRoutingLevel } from "./records/Routing";
export type { AiOffer } from "./records/Routing";
export {
  AiContextSettingsSchema,
  DEFAULT_EXECUTORS,
  ExecutorSchema,
  INHERIT_MODEL,
  OPERATIONS_MERGE_RULES,
  OperationsSettingsSchema,
  executorModelFor,
  operationSettings,
  operationSettingsOf,
} from "./records/Settings";
export type {
  AiContextSettings,
  AspectSettings,
  CommonOperationSettings,
  EffectiveOperation,
  ExecutorSettings,
  OperationsSettings,
  PromptSetting,
} from "./records/Settings";
export { promptIdOf, withSourcePrompt } from "./prompts/Source";
export type { IPromptSource } from "./prompts/Source";
export {
  AiCancelResumeSchema,
  AiExpiredSchema,
  AiRedirectSchema,
  AiResolutionSchema,
  AiSuspensionSchema,
  AiWaitingOnSchema,
} from "./records/Suspension";
export type {
  AiCancelResume,
  AiExpired,
  AiRedirect,
  AiResolution,
  AiSuspension,
  AiWaitingOn,
} from "./records/Suspension";
export { AiAgentDefaultsSchema, AiAgentRequestSchema } from "./Request";
export { AiTurnNoteSchema, aiMessageWithTurnNote, aiMessageWithTurnNotes, aiTurnNotePart } from "./TurnNote";
export type { AiTurnNote, AiTurnNotes } from "./TurnNote";
export type { AiAgentDefaults, AiAgentRequest } from "./Request";
export { AiAgentResponseSchema, aiAgentResponseOutputText } from "./Response";
export type { AiAgentResponse } from "./Response";
export { AiAgentRun } from "./Run";
export {
  AiDelegateRefused,
  AiDelegateRuntime,
  DELEGATE_CAP_REACHED_CODE,
  MAX_DELEGATION_DEPTH,
  checkDelegates,
  delegationDepthOf,
} from "./Delegates";
export type { AiDelegate, AiDelegateFinish, AiDelegateHost } from "./Delegates";
export { AiTurnJobs } from "./Jobs";
export { AiCauseCode } from "./records/Cause";
export { AiJobState, DELEGATE_RESULT_MAX_CHARS, DELEGATE_REVIEW_ATTRIBUTE, aiJobStateTerminal, jobResultText } from "./tools/Jobs";
export { AiJobSettledEvent, AiJobStartedEvent } from "./events/Kinds";
export { AiHookCompletedEvent, AiHookFailedEvent, AiHookStartedEvent } from "./events/Kinds";
export {
  HOOK_EVENTS,
  HOOK_EVENT_ALIASES,
  HOOK_EVENT_NAMES,
  HookCapability,
  HookDecisionKind,
  HookDecisionSchema,
  HookDispatcher,
  HookEvent,
  HookFailure,
  HookGroup,
  HookKind,
  HookStatus,
  TurnHooks,
  builtinHook,
  hookEventName,
} from "./hooks/index";
export { ModelSwitchReason } from "./hooks/events/PreModelSwitch";
export { HookExpansionKind } from "./hooks/events/UserPromptExpansion";
export { CompactionKind } from "./default/nodes/Summarize";
export type { CompactionOutcome } from "./default/nodes/Summarize";
export { aiAgentConfigOverriddenBy } from "./records/AgentConfig";
export { aiContextSettingsLifted } from "./records/Settings";
export { HOOK_DEFAULT_TENANT } from "./hooks/Payload";
export { NOTIFICATION_TITLES, NotificationKind } from "./hooks/Notifications";
export type {
  HookCall,
  HookDecision,
  HookEventDescriptor,
  HookEventName,
  HookFields,
  HookHandler,
  HookInput,
  HookMatcher,
  HookOptions,
  HookPayload,
  HookRecord,
  HookDelegate,
  HookRunScope,
  HookSpec,
  HookStats,
  HookVerdict,
} from "./hooks/index";

// The tool surface a consumer writes tools against and the loop's built-in tools (docs/GETTING_STARTED.md).
export { BuiltinRuntime, builtinTools } from "./tools/Builtin";
export { fnmatchCase } from "./tools/Fnmatch";
export { holdsSecrets } from "./tools/FilePaths";
export { ProcessRegistry } from "./tools/Processes";
// The names of the built-in tools, the default set, and the working folder per session the file tools resolve (docs/PLUGINS.md).
export { BuiltinTool, FileReadOp, FileWriteOp, CANDIDATE_TOOLS, DEFAULT_BUILTIN_TOOLS, FILE_TOOLS, FOLDER_TOOLS, PROCESS_TOOLS, TERMINAL_TOOLS } from "./tools/BuiltinNames";
export { ASK_USER_QUESTION } from "./tools/Ask";
export type { AgentTerminalPort } from "@agent-harness/core";
export { TerminalReadMode, registerTerminalTools, terminalRunUnasked, terminalSendUnasked } from "./tools/Terminals";
export { CandidateRegistry } from "./tools/Candidates";
export type { CandidateOptions } from "./tools/Candidates";
export type { BrowserDriver } from "./tools/CandidateView";
export { MAIN_CHECKOUT_IN_TASK, bashUnasked, spillFolderOf } from "./tools/Bash";
export type { BashSession } from "./tools/Bash";
export { BASH_INSIDE_FOLDER, writesInsideFolder } from "./tools/ShellWrites";
export type { TaskCheckout } from "./tools/Bash";
export { classifyCommand, namesSecretPath } from "./tools/ShellRisk";
export type { ShellRisk, ShellVerdict } from "./tools/ShellRisk";
export { chooseShell, describeShell, killTree, scrubbedEnvironment } from "./tools/Shell";
export { SECRET_ENV_NAMES } from "./tools/ShellRules";
export { processWindowsEnvironment } from "./tools/WindowsEnvironment";
export type { ShellSpec } from "./tools/Shell";
export { SHARED_WORKSPACE, WORKSPACES_ENV, WorkspaceAccess, projectFolder, sessionWorkspaces, toolCallContext, workspaceBase } from "./tools/Workspaces";
export type { WorkspaceFolder, WorkspaceFolders } from "./tools/Workspaces";
export { SEARCH_SKIPPED } from "./tools/FileSearch";
export { WorkspaceFolderRefused, WorkspaceFolderStore, inFullFolder, samePlace, validWorkspaceFolder, workspaceFolderStore } from "./tools/WorkspaceFolders";
export { sessionReach } from "./tools/SessionReach";
export type { SessionReachInput } from "./tools/SessionReach";
export type { ToolCallContext, WorkspaceBaseOverride, WorkspaceFolderOverride, WorkspaceResolver } from "./tools/Workspaces";
export { AiToolAccess, AiToolErrorKind, aiToolAccessRank, aiToolError, aiToolCompleted, aiToolFailedWith } from "./tools/Contract";
export { AiToolSpecSchema } from "./tools/Contract";
export { modelSchemaOf } from "./tools/Ask";
export { HostedTool } from "./tools/Hosted";
export { AiToolUnion } from "./tools/Union";
export { AiSkillSchema } from "./skills/Skill";
export { aiSkillInvoke, skillArgumentWords } from "./skills/Invoke";
export type { ISkillInvocation, SkillShell } from "./skills/Invoke";
export type { AiSkill } from "./skills/Skill";
export { HIGH_RISK_TOOLS, AiPermissionMode, aiPermissionSettingsEffectiveMode, aiPermissionSettingsInherited, aiPermissionSettingsNarrowed, commandLinesOf, AiShellProfile, AiShellProfileSchema } from "./tools/Permissions";
export type { AiPermissionSettings } from "./tools/Permissions";
export { AiToolFailure, AiToolFiles, LocalRuntime, tool, validationMessage } from "./tools/Local";
// An MCP server as a tool runtime, and the three ways to reach one (`mcpHttp`, `mcpStdio`, `mcpMemory`); what `plugin-mcp` mounts from config.
export { McpRuntime } from "./tools/Mcp";
export { http as mcpHttp, memory as mcpMemory, stdio as mcpStdio } from "./tools/Transports";
export type { IAiMcpTransport } from "./tools/Transports";
export { SEPARATOR as TOOL_NAME_SEPARATOR } from "./tools/Router";
export { aiToolListEverything } from "./tools/Contract";
export { AiOwnTools } from "./tools/Own";
export type { AiToolError, AiToolSpec, AiUnaskedCall, IAiToolRuntime, AiToolInvocation, AiToolOutcome, AiToolList } from "./tools/Contract";
export { SCRIPT_TOOL_TRUST } from "./tools/ScriptToolsService";
export type { IScriptToolsService, ScriptToolListing, ScriptToolTrust } from "./tools/ScriptToolsService";
export type { ISkillWriterService, SkillWriterScope } from "./skills/SkillWriterService";
// A screen over every tool result before the model reads it (`ScreenedRuntime`), and what a host gives it (`IAiRedactor`): the PII scrubber, the secrets redactor.
export { ScreenedRuntime } from "./tools/Screen";
export type { AiRedaction, IAiRedactor } from "./tools/Screen";

export {
  DEFAULT_ATTEMPT_TIMEOUT_MS,
  DEFAULT_HISTORY_BOUNDS,
  boundedHistory,
  chatExecutors,
  emitOperationRunEvent,
  historyBlock,
  operationUsageOf,
  resolveMemory,
  resolvePrompt,
  runOperation,
  settingsDigestOf,
  standaloneOperationContext,
} from "./operations";
export type { StandaloneRun } from "./operations";
export type {
  ExecutorAnswer,
  ExecutorCall,
  ExecutorMap,
  HistoryBounds,
  HistoryItem,
  IOperationExecutor,
  IOperationHistory,
  OperationContext,
  OperationDefinition,
  OperationOutcome,
  OperationRunEvent,
  ResolvedPrompt,
} from "./operations";
export { AiOperationCompletedEvent, AiOperationFailedEvent, AiOperationSkippedEvent } from "./events/Kinds";
export { skillSummary } from "./SkillsTool";
export {
  AiSlotState,
  AiSlots,
  DEFAULT_MAX_MODEL_STREAMS,
  DEFAULT_MAX_RUNNING_DELEGATES,
  MAX_PENDING_DELEGATES,
  delegateSlotsOf,
  logDelegateDone,
  logDelegateWait,
  maxModelStreams,
  modelStreamSlots,
  setMaxModelStreams,
} from "./Slots";
export { AiCliHost } from "./harness/cli/Host";
export type { IAiCliNaming } from "./harness/cli/Host";
export type { AiSlot } from "./Slots";
