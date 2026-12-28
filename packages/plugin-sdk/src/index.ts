export { Service, Context, definePlugin } from "@agent-harness/kernel/Authoring";
export { PluginCapability } from "@agent-harness/kernel/Authoring";
export { registerAssignmentOptions } from "@agent-harness/kernel/Authoring";
export { registerHook } from "@agent-harness/kernel/Authoring";
export type { IClockService, IToolCall, IToolEntry } from "@agent-harness/kernel/Authoring";
export type { IHookLookups } from "@agent-harness/kernel/Authoring";
export type { IPlugin } from "@agent-harness/kernel/Authoring";
export { SystemClock, ManualClock } from "@agent-harness/core/Clock";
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
export type { AiCaller } from "@agent-harness/core/Authoring";
export { SkillOrigin, EXTERNAL_SKILL_ORIGINS } from "@agent-harness/core/SkillOrigin";
export type { ExternalSkillOrigin } from "@agent-harness/core/SkillOrigin";
export { SkillReferenceSource, SkillReferenceStatus } from "@agent-harness/core/Authoring";
export { syncCall } from "@agent-harness/core/SyncCalls";
export { ProjectRepoKind, DEFAULT_PROJECT_AGENT } from "@agent-harness/core/Projects";

export { aiSkillInvoke, skillArgumentWords, AiSkillSchema, aiSkillRender, fnmatchCase } from "@agent-harness/agent/Authoring";
export type { ISkillInvocation, SkillShell, AiSkill, IScriptToolsService, ISkillWriterService, SkillWriterScope } from "@agent-harness/agent/Authoring";

export { runGitAsync } from "@agent-harness/project-git/GitAsync";
export type { GitRunnerLike } from "@agent-harness/project-git/GitAsync";
export { probeGitAsync } from "@agent-harness/project-git/Probe";
export { parseRemoteUrl, readRemotes } from "@agent-harness/project-git/Remotes";
