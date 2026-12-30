export { Service, Context, definePlugin } from "@agent-harness/kernel/Authoring";
export { PluginCapability } from "@agent-harness/kernel/Authoring";
export { registerAssignmentOptions } from "@agent-harness/kernel/Authoring";
export { registerHook } from "@agent-harness/kernel/Authoring";
export type { IClockService, IToolCall, IToolEntry } from "@agent-harness/kernel/Authoring";
export type { IHookLookups } from "@agent-harness/kernel/Authoring";
export type { IPlugin } from "@agent-harness/kernel/Authoring";
export { SystemClock, ManualClock } from "@agent-harness/core/Clock";
export type { IClock } from "@agent-harness/core/Clock";
export { ISSUE_WRITE, IssueState } from "@agent-harness/core/Issues";
export { yamlText } from "@agent-harness/core/Yaml";
export { assertNever } from "@agent-harness/protocol/Never";
export { holdsSecrets, SEARCH_SKIPPED } from "@agent-harness/agent/Authoring";
export { HookDecisionKind } from "@agent-harness/agent/Authoring";

// Wave 2: authoring agents, commands, skills, prompts and project types.
export { LastGoodPhase, LastGoodSet, watchFiles } from "@agent-harness/kernel/Authoring";
export {
  CommandAccess,
  CommandArgumentType,
  CommandKind,
  CommandOrigin,
  CommandRequires,
  UserPromptOrigin,
} from "@agent-harness/kernel/Authoring";
export type {
  CommandValues,
  IAgentEntry,
  IAgentRequires,
  ICommandArgument,
  ICommandContext,
  ICommandEntry,
  ICommandOutcome,
  IEntry,
  IPromptEntry,
  IPromptParameter,
  IProjectTypeEntry,
  IProjectTypeMatch,
  ISkillEntry,
  IUserPromptEntry,
  IUserPromptsWorkspaceService,
  IWorkspaceUserPrompt,
} from "@agent-harness/kernel/Authoring";

export { AgentScope, parseAgentYaml, checkAgent, agentToYaml } from "@agent-harness/core/Authoring";
export type { AgentDefinition, AgentFileError, AgentInlineSkill, AgentParsed, AgentSkillEntry } from "@agent-harness/core/Authoring";
export { OPERATIONS, OPERATION_PROMPT_IDS, AiPromptSchema, Prompts } from "@agent-harness/core/Authoring";
export type { OperationPromptId, AiPrompt, AiPromptParameter } from "@agent-harness/core/Authoring";
export { SessionActionErrorCode, TEST_CHAT_MESSAGES_COMMAND, USER_PROMPT_NAME, commandNameMatchesAny } from "@agent-harness/core/Commands";
export { AiErrorCode } from "@agent-harness/core/ErrorCodes";
export { AiCallerKind, AiCallerSchema } from "@agent-harness/core/Authoring";
export type { AiCaller } from "@agent-harness/core/Authoring";
export { SkillOrigin, EXTERNAL_SKILL_ORIGINS } from "@agent-harness/core/SkillOrigin";
export type { ExternalSkillOrigin } from "@agent-harness/core/SkillOrigin";
export { SkillReferenceSource, SkillReferenceStatus } from "@agent-harness/core/Authoring";
export { syncCall } from "@agent-harness/core/SyncCalls";
export { ProjectRepoKind, DEFAULT_PROJECT_AGENT } from "@agent-harness/core/Projects";

export { aiSkillInvoke, skillArgumentWords, AiSkillSchema, aiSkillRender, fnmatchCase } from "@agent-harness/agent/Authoring";
export type { ISkillInvocation, SkillShell, AiSkill, IScriptToolsService, ISkillWriterService, SkillWriterScope } from "@agent-harness/agent/Authoring";

export { GitError } from "@agent-harness/project-git/Git";
export { runGitAsync } from "@agent-harness/project-git/GitAsync";
export type { GitRunnerLike } from "@agent-harness/project-git/GitAsync";
export { probeGitAsync } from "@agent-harness/project-git/Probe";
export { parseRemoteUrl, readRemotes } from "@agent-harness/project-git/Remotes";


// Wave 3: auth, secrets and storage infrastructure seams. The host supplies
// the implementations through Context; these are narrow contracts only.
export { liveClock, modulesOf } from "@agent-harness/kernel/Authoring";
export type { IStorageService, IAuthService, ISecretsService } from "@agent-harness/kernel";
export type {
  IAuth,
  IAuthCredential,
  IAuthRefusal,
  IAuthResult,
  IAuthenticator,
  ITokenLimits,
  AuthRefusalCode,
  AuthScope,
} from "@agent-harness/sessions/auth/Authenticator";
export { SecretError, parseSecretRef, isSecretRef } from "@agent-harness/sessions/secrets/SecretStore";
export type {
  ISecretProvider,
  ISecretRedactor,
  ISecretRef,
  ISecretScope,
  ISecretStore,
  SecretErrorCode,
} from "@agent-harness/sessions/secrets/SecretStore";
export { SecretScope, newSecretRow, newSecretKeyRow, newApiTokenRecord, canAdminTenant, SessionForbidden, SessionNotFound, SessionRefused } from "@agent-harness/sessions/Authoring";
export type { ApiToken, ApiTokenInfo } from "@agent-harness/sessions";
export type { SecretKeyRow, SecretMeta, SecretRow } from "@agent-harness/sessions";
export type { ISessionUnitOfWork } from "@agent-harness/sessions";
export { openStorage } from "@agent-harness/storage/Storage";
export type { IStorage, StorageCapabilities, StorageOptions } from "@agent-harness/storage/Storage";

// Wave 4: model catalogue and trace authoring surfaces.
export {
  BEDROCK_CONVERSE,
  FLAT_LISTS,
  MODEL_LABS_FILE,
  MODEL_PROVIDERS_FILE,
  ModelCatalogueErrorCode,
  OLLAMA,
  cacheHitRate,
  enabledProviderModels,
  aiMessageExtensions,
  mergePricing,
  mergeUserLayer,
  modelFilePaths,
  normalise,
  parseModelFiles,
  providerModelAddress,
  readModelFiles,
  resolve,
  strictCapabilities,
  sumUsd,
  userRowsOf,
  withLocalSpeech,
} from "@agent-harness/core/Authoring";
export type {
  AiLab,
  AiLabModel,
  AiPricing,
  AiProvider,
  AiProviderModel,
  FlatCatalogue,
  FlatList,
  FlatRow,
  ModelFiles,
  UserFields,
} from "@agent-harness/core/Authoring";
export type { IModelEntry, IProvenanceRecord } from "@agent-harness/kernel/Authoring";
export { AiAgentEventKind, AiContextCompactedExtension, AiMemoryRecalledExtension } from "@agent-harness/agent/Authoring";
export { SessionEventKind, describeSeparator, loadSession, streamTurnTrace } from "@agent-harness/sessions/Authoring";
export type { Session, SessionEnv, SessionMessageContext, SessionMessageUsage, SessionTurn, TurnSeparator } from "@agent-harness/sessions/Authoring";

// Harnesses: bindings, capabilities, probes, dialects and the ACP runtime.
export { HarnessAvailability, HarnessId, envSecretResolver } from "@agent-harness/core/Authoring";
export type { IHarnessEntry } from "@agent-harness/kernel/Authoring";
export { AiHarnessRegistry, CliHarness, INTERNAL_HARNESS_CAPABILITIES, INTERNAL_HARNESS_NAME, aiHarnessCapabilities, failedEnd } from "@agent-harness/agent/Authoring";
export type { AiAgentContext, AiHarnessCapabilities, AiHarnessSignal, CliHarnessOptions, IAiCliBinding, IAiHarness, IAiHarnessServices } from "@agent-harness/agent/Authoring";
export { ANTIGRAVITY_DIALECT, AcpHarness, GROK_DIALECT, OPENCODE_DIALECT, antigravityDialect, antigravityRuntime } from "@agent-harness/harnesses/HarnessAcp";
export type { AcpDialect, AcpHarnessOptions, AntigravityRuntime } from "@agent-harness/harnesses/HarnessAcp";
export { HarnessProbe } from "@agent-harness/harnesses/HarnessAvailability";
export type { HarnessProbeOptions } from "@agent-harness/harnesses/HarnessAvailability";
export { CLAUDE_CODE_CAPABILITIES, CLI_CAPABILITIES, CODEX_CAPABILITIES, ClaudeCodeBinding, ClaudeCodeHarness, CliName, cliRuntime, CodexAppServerHarness, CodexBinding, CodexModelRouteKind, PiBinding, codexRuntime, nativeCodexModelId } from "@agent-harness/harnesses/HarnessBindings";
export type { CliRuntime, CodexModelRoute, CodexRuntime } from "@agent-harness/harnesses/HarnessBindings";

// Wave 4 engine primitives (no plugin implementations or worker boot).
export * from "./Wave4";
export * from "./Providers";

// Wave 5 Data and Tools contracts erase at runtime; host factories stay host-owned.
export type * from "./Wave5";

// Wave 6 Agent, MCP and Script Tools contracts erase at runtime; host values stay injected.
export type * from "./Wave6";

// Wave 7: consumer helpers and host-configured data access.
export * from "./Wave7";

// Wave 8 host bridge contracts and host-owned tool constructor identities.
export * from "./Wave8";
export { HostedTool, AiToolUnion, AiToolErrorKind } from "./Wave8";

// Wave 9 final plugin host contracts; no runtime additions.
export type * from "./Wave9";
