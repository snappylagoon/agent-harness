export { Context, Service } from "@deepseek-ai/cordis";
export { definePlugin } from "./Plugin";
export { PluginCapability } from "./Capabilities";
export { registerAssignmentOptions } from "./AssignableAgents";
export { registerHook } from "./Hooks";
export type { IClockService, IToolCall, IToolEntry } from "./Entries";
export type { IHookLookups } from "./HookLookups";
export type { IPlugin } from "./Plugin";
export { LastGoodPhase, LastGoodSet } from "./LastGood";
export { watchFiles } from "./Watch";
export {
  CommandAccess,
  CommandArgumentType,
  CommandKind,
  CommandOrigin,
  CommandRequires,
  UserPromptOrigin,
} from "./Entries";
export type {
  CommandValues,
  IAgentEntry,
  IAgentRequires,
  ICommandArgument,
  ICommandContext,
  ICommandEntry,
  ICommandOutcome,
  IEntry,
  IHarnessEntry,
  IModelEntry,
  IPromptEntry,
  IPromptParameter,
  IProjectTypeEntry,
  IProjectTypeMatch,
  ISkillEntry,
  IUserPromptEntry,
  IUserPromptsWorkspaceService,
  IWorkspaceUserPrompt,
} from "./Entries";

export { liveClock, modulesOf } from "./Live";
export type { IProvenanceRecord } from "./Provenance";
