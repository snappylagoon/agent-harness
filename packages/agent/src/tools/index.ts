/**
 * `tools/`: the tool runtimes: who runs a tool call, and how the answer gets back.
 *
 * Not a layer: it implements the loop's tool port, for the API process and for a pod alike. Nothing here may import
 * `agent/` or `sessions/`, so the contract cannot learn the loop.
 *
 * - `Ask.ts`: `ask_user_question`: the tool the model calls to put questions to a person; the person's answer is its result
 * - `Memory.ts`: `memory`: the tool the model calls to search (and read) kept facts; its host's `lookup` answers, as data
 * - `Approval.ts`: `AiApprover`: the port a person approves a write-capable call through
 * - `Call.ts`: `AiToolCall`, `AiToolCallState`: one call, its states and the rule for moving between them
 * - `Contract.ts`: the port: `IAiToolRuntime`, `AiToolSpec`, `AiToolList`, `AiToolInvocation`, the three outcomes, `AiToolError`
 * - `Execution.ts`: `AiToolBatch`, `ended`, `invokeSafely`: a batch of calls run with a bound, each outcome as it arrives;
 *   and the one place a runtime that throws, defers or is missing becomes a result
 * - `Toolset.ts`: `AiToolSet`, `resolveTools`: what a runtime serves of the enabled list, for one run
 * - `Router.ts`: `AiToolRouter`: one runtime over many, one `mount___tool` namespace, so the loop holds a single runtime
 * - `Compose.ts`: `runtimeOf`: what an agent is given as tools (functions, runtimes, named groups) as the one runtime it holds
 * - `Local.ts`: `LocalRuntime`: functions registered as tools; `AiToolFailure` for a failure they know
 * - `Builtin.ts`: `builtinTools(root)`: the time, files under one folder, and HTTP GET to allowed hosts
 *
 * `McpRuntime` and its transports live in `Mcp.ts`, `Transports.ts`, `Content.ts` (another port); import them from
 * there.
 */
export { AiApprovalHasNoOne, AiNotAnswerable, attributed, askToolApproval, autoApproved, offeredDuration } from "./Approval";
export type { AiApprover } from "./Approval";
export {
  ASK_USER_QUESTION,
  AiAskInputInvalid,
  AiAskUserQuestionInputSchema,
  answerResult,
  askUserQuestion,
  askUserQuestionSpec,
  inlined,
  modelSchemaOf,
} from "./Ask";
export type { AiAskUserQuestionInput } from "./Ask";
export { AiAuthError, BearerAuth, authenticatedFetch } from "./Auth";
export type { AiAuthRequest, IAiAuth } from "./Auth";
export { DEFAULT_HOSTS, builtinTools, holdsSecrets } from "./Builtin";
export type { BuiltinOptions } from "./Builtin";
export {
  AiToolCallSchema,
  AiToolCallState,
  AiToolCallStateSchema,
  aiToolCallErrorResult,
  aiToolCallMoved,
  aiToolCallRepairRequest,
  aiToolCallStateTerminal,
} from "./Call";
export type { AiToolCall, AiToolCallInput } from "./Call";
export { commandsIn, denied, refusal, shlexSplit } from "./Commands";
export { runtimeOf } from "./Compose";
export type { AiToolGroup, AiTools } from "./Compose";
export {
  AiToolAccess,
  AiToolAccessSchema,
  AiToolApproval,
  AiToolApprovalSchema,
  AiToolCompletedSchema,
  AiToolDeferredSchema,
  AiToolErrorKind,
  AiToolErrorKindSchema,
  AiToolErrorSchema,
  AiToolFailedSchema,
  AiToolInvocationSchema,
  AiToolListSchema,
  AiToolNotListed,
  AiToolOutcomeSchema,
  AiToolProvenanceSchema,
  AiToolSpecSchema,
  AiToolsUnavailable,
  aiToolAccessDefaultApproval,
  aiToolAccessRank,
  aiToolCompleted,
  aiToolError,
  aiToolErrorForModel,
  aiToolErrorRepairable,
  aiToolFailed,
  aiToolFailedWith,
  aiToolListEverything,
  aiToolListLists,
  aiToolListNarrowed,
  aiToolListOf,
  aiToolListUnlisted,
  aiToolSpecName,
  aiToolSpecNeedsApproval,
  aiToolSpecWith,
  approvalFor,
  isAiToolRuntime,
} from "./Contract";
export type {
  AiToolCompleted,
  AiToolDeferred,
  AiToolError,
  AiToolFailed,
  AiToolInvocation,
  AiToolInvocationInput,
  AiToolList,
  AiToolOutcome,
  AiToolProvenance,
  AiToolSpec,
  AiToolSpecInput,
  IAiToolRuntime,
} from "./Contract";
export { AiToolBatch, ended, invokeSafely } from "./Execution";
export { fnmatchCase, fnmatchTranslate } from "./Fnmatch";
export { AiLifetimes, enterAll } from "./Lifetime";
export { AiToolFailure, LocalRuntime, declared, inputSchemaOf, tool, validationMessage } from "./Local";
export type { AiToolContext, AiToolDeclaration, AiToolFunction, AiToolOptions } from "./Local";
export {
  AiMemorySearchInputSchema,
  LOOKUP_TIMEOUT_SECONDS,
  MEMORY_LEAD,
  MEMORY_TOOL,
  MemoryOp,
  MemoryTool,
  SEARCH_MODES,
  modeSchema,
  factsAsData,
  memoryToolSpec,
  memoryOpOf,
  statementsIn,
} from "./Memory";
export type { AiMemorySearchInput, MemoryAnswer, MemoryLookup, MemoryReader } from "./Memory";
export { HostedTool } from "./Hosted";
export type { HostedAnswer } from "./Hosted";
export { AccessOverride, AiMockEntrySchema, MockToolRuntime, RedactToolRuntime, redact, withAccess } from "./Overrides";
export type { AiMockEntry } from "./Overrides";
export { AiOwnTools, withOwnTools } from "./Own";
export {
  AiPermissionMode,
  AiPermissionModeSchema,
  AiPermissionSettingsSchema,
  aiPermissionModeStrictness,
  aiPermissionSettingsEffectiveMode,
  aiPermissionSettingsNarrowed,
  verdictFor,
} from "./Permissions";
export type { AiPermissionSettings, AiPermissionVerdict, Verdict } from "./Permissions";
export { AiToolCompositionError, AiToolRouter, SEPARATOR } from "./Router";
export type { AiToolMount } from "./Router";
export { AiRedactionSchema, ScreenedRuntime } from "./Screen";
export type { AiRedaction, IAiRedactor } from "./Screen";
export { aiToolSetTools, emptyToolSet, resolveTools } from "./Toolset";
export type { AiToolSet } from "./Toolset";
export { AiGrantedTools, AiToolUnion, union } from "./Union";
export { AiJobState, DEFAULT_JOB_SECONDS, DELEGATE_BUDGET_MARK, DELEGATE_RESULT_MAX_CHARS, DELEGATE_REVIEW_ATTRIBUTE, DelegateResultStatus, aiJobStateTerminal, jobHandleText, jobResultText } from "./Jobs";
export type { AiJobRecord, AiJobStart, IAiJobHost } from "./Jobs";
export { AiJobs, JOB_OUTPUT_LIMIT, jobTextCapped } from "./JobsMemory";
