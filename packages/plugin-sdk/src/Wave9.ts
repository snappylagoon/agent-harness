// Type-only Wave 9 contracts. Supply the original host values before mounting plugins.
import type { Context, IAgentEntry, IUserPromptEntry, UserPromptOrigin } from "@agent-harness/kernel/Authoring";
import type { AiSkill, SkillShell } from "@agent-harness/agent/Authoring";
import type { AgentParsed, AgentScope } from "@agent-harness/core/Authoring";
import type { McpHostBindings } from "./Wave6";
import type { IAccessPolicy } from "./Wave4";
export type { IssueService } from "@agent-harness/sessions/services";
export type { UiPluginStatus, PluginOrigin, UiPluginReadOp, UiPluginWriteOp, UiKind, UiSlotId } from "@agent-harness/protocol/wire";
export type { PluginCategory } from "@agent-harness/kernel";
export type { IssueLinkRole } from "@agent-harness/core/Issues";
export type { RunKind } from "@agent-harness/sessions/services";
export type { AiQuestionAsk } from "@agent-harness/core/Authoring";
export type { AiReasoningEffort } from "@agent-harness/core/ModelSelection";
export type { AssignmentLifecycle } from "@agent-harness/sessions/services";
export type { AssignmentPreparedRun } from "@agent-harness/sessions/services";
export type { CreateIssueInput } from "@agent-harness/sessions/services";
export type { CreateMilestoneInput } from "@agent-harness/sessions/services";
export type { Deferred } from "@agent-harness/core/Async";
export type { DelegatePrepareInput } from "@agent-harness/sessions/services";
export type { IDelegateLifecycle } from "@agent-harness/sessions/services";
export type { Issue } from "@agent-harness/sessions";
export type { IssueEvent } from "@agent-harness/sessions";
export type { IssueLink } from "@agent-harness/sessions";
export type { IssueServiceOptions } from "@agent-harness/sessions/services";
export type { IssueView } from "@agent-harness/sessions/services";
export type { ITaskBoardService } from "@agent-harness/kernel";
export type { ListIssuesInput } from "@agent-harness/sessions/services";
export type { Milestone } from "@agent-harness/sessions";
export type { MilestoneView } from "@agent-harness/sessions/services";
export type { PluginManifest } from "@agent-harness/kernel";
export type { UiPluginAcceptRisk } from "@agent-harness/protocol/wire";
export type { UiPluginApi } from "@agent-harness/ui-sdk";
export type { UiPluginIncompatible } from "@agent-harness/protocol/wire";
export type { UiPluginInstallResult } from "@agent-harness/protocol/wire";
export type { UiPluginListItem } from "@agent-harness/protocol/wire";
export type { UiPluginPreviewResult } from "@agent-harness/protocol/wire";
export type { UiPluginUnmet } from "@agent-harness/protocol/wire";
export type { UiPluginValidateResult } from "@agent-harness/protocol/wire";
export type { UiSlotCatalogRow } from "@agent-harness/protocol/wire";
export type { UpdateIssueInput } from "@agent-harness/sessions/services";
export type { UpdateMilestoneInput } from "@agent-harness/sessions/services";
export interface UiHostBindings {
  readonly acceptsRisk: typeof import("@agent-harness/protocol/wire").acceptsRisk;
  readonly PluginOrigin: typeof import("@agent-harness/protocol/wire").PluginOrigin;
  readonly resolveUiBunExecutable: typeof import("@agent-harness/ui-sdk/BuildCli").resolveUiBunExecutable;
  readonly SAFE_MODE_ENV: typeof import("@agent-harness/kernel").SAFE_MODE_ENV;
  readonly UI_BADGE_METHODS: typeof import("@agent-harness/protocol/wire").UI_BADGE_METHODS;
  readonly UI_COMPOSER_PANEL_SINCE: typeof import("@agent-harness/protocol/wire").UI_COMPOSER_PANEL_SINCE;
  readonly UI_CONTRACT: typeof import("@agent-harness/kernel").UI_CONTRACT;
  readonly UI_MODULE_PROBLEM_PREFIX: typeof import("@agent-harness/ui-sdk/Template").UI_MODULE_PROBLEM_PREFIX;
  readonly UI_MODULE_SOURCE_ENTRIES: typeof import("@agent-harness/ui-sdk/Template").UI_MODULE_SOURCE_ENTRIES;
  readonly UI_PLUGIN_MANIFEST_FILE: typeof import("@agent-harness/protocol/wire").UI_PLUGIN_MANIFEST_FILE;
  readonly UI_PLUGIN_READ_OPS: typeof import("@agent-harness/protocol/wire").UI_PLUGIN_READ_OPS;
  readonly UI_PLUGIN_TOOLS: typeof import("@agent-harness/protocol/wire").UI_PLUGIN_TOOLS;
  readonly UI_PLUGIN_WRITE_OPS: typeof import("@agent-harness/protocol/wire").UI_PLUGIN_WRITE_OPS;
  readonly UI_PROTECTED_BUILTINS: typeof import("@agent-harness/protocol/wire").UI_PROTECTED_BUILTINS;
  readonly UI_SDK_DECLARATION_FILE: typeof import("@agent-harness/ui-sdk/Template").UI_SDK_DECLARATION_FILE;
  readonly UI_SLOT_IDS: typeof import("@agent-harness/protocol/wire").UI_SLOT_IDS;
  readonly uiAvailable: typeof import("@agent-harness/protocol/wire").uiAvailable;
  readonly uiComposerTemplateDir: typeof import("@agent-harness/ui-sdk/Template").uiComposerTemplateDir;
  readonly uiEntryProblems: typeof import("@agent-harness/protocol/wire").uiEntryProblems;
  readonly UiKind: typeof import("@agent-harness/protocol/wire").UiKind;
  readonly uiModuleBuildCli: typeof import("@agent-harness/ui-sdk/Template").uiModuleBuildCli;
  readonly uiModuleTemplateDir: typeof import("@agent-harness/ui-sdk/Template").uiModuleTemplateDir;
  readonly UiPluginReadOp: typeof import("@agent-harness/protocol/wire").UiPluginReadOp;
  readonly UiPluginStatus: typeof import("@agent-harness/protocol/wire").UiPluginStatus;
  readonly uiPluginStructureProblems: typeof import("@agent-harness/protocol/wire").uiPluginStructureProblems;
  readonly uiPluginUnmet: typeof import("@agent-harness/protocol/wire").uiPluginUnmet;
  readonly uiPluginUnmetMessages: typeof import("@agent-harness/protocol/wire").uiPluginUnmetMessages;
  readonly UiPluginWriteOp: typeof import("@agent-harness/protocol/wire").UiPluginWriteOp;
  readonly uiSdkDeclarations: typeof import("@agent-harness/ui-sdk/Declarations").uiSdkDeclarations;
  readonly uiSdkTypeSources: typeof import("@agent-harness/ui-sdk/Declarations").uiSdkTypeSources;
  readonly uiSlotCatalog: typeof import("@agent-harness/protocol/wire").uiSlotCatalog;
  readonly UiSlotId: typeof import("@agent-harness/protocol/wire").UiSlotId;
}
export interface MarketplaceHostBindings {
  readonly HARNESS_NAME: typeof import("@agent-harness/core/Identity").HARNESS_NAME;
  readonly MANIFEST_FILE: typeof import("@agent-harness/kernel").MANIFEST_FILE;
  readonly newId: typeof import("@agent-harness/core/Authoring").newId;
  readonly parsePluginManifest: typeof import("@agent-harness/kernel").parsePluginManifest;
  readonly PluginCategory: typeof import("@agent-harness/kernel").PluginCategory;
  readonly AGENT_FILE_SUFFIX: ".agent.yaml";
  readonly agentEntryOf: (parsed: AgentParsed, scope: AgentScope, path: string, bundle?: string, instructionsText?: string) => IAgentEntry;
  readonly bundleServerSpec: (bundle: string, name: string, raw: unknown, folder: string) => McpServerSpec;
  readonly registerSkill: (ctx: Context, skill: AiSkill, id: string, shell?: SkillShell, origin?: import("@agent-harness/core/SkillOrigin").ExternalSkillOrigin) => () => void;
  readonly skillShell: (dynamic: IDynamicContext) => SkillShell;
  readonly readSkillFolder: (folder: string) => ISkillRead;
  readonly skillFolders: (directory: string) => string[];
  readonly UserPromptRefused: Omit<ErrorConstructor, "prototype"> & { new (path: string, message: string): UserPromptRefused; readonly prototype: UserPromptRefused };
  readonly parseUserPromptFile: (text: string, path: string, namespace: readonly string[], fallback: string, origin: UserPromptOrigin) => IUserPromptFile;
  readonly userPromptPaths: (directory: string) => IUserPromptPath[];
}
export interface CouncilHostBindings {
  readonly BuiltinTool: typeof import("@agent-harness/agent/tools/BuiltinNames").BuiltinTool;
  readonly AI_REASONING_EFFORTS: typeof import("@agent-harness/core/ModelSelection").AI_REASONING_EFFORTS;
  readonly AiAnswerSchema: typeof import("@agent-harness/core/Authoring").AiAnswerSchema;
  readonly aiReasoningEffortOf: typeof import("@agent-harness/core/ModelSelection").aiReasoningEffortOf;
  readonly answerResult: typeof import("@agent-harness/agent").answerResult;
  readonly canonicalAgentId: typeof import("@agent-harness/protocol/wire").canonicalAgentId;
  readonly checkAnswer: typeof import("@agent-harness/core").checkAnswer;
  readonly ContextReferenceKind: typeof import("@agent-harness/core/ContextReferenceKind").ContextReferenceKind;
  readonly deferred: typeof import("@agent-harness/core/Async").deferred;
  readonly HARNESS_IDS: typeof import("@agent-harness/core/Harnesses").HARNESS_IDS;
  readonly HARNESS_NAME: typeof import("@agent-harness/core/Identity").HARNESS_NAME;
  readonly ISSUE_READ: typeof import("@agent-harness/core/Issues").ISSUE_READ;
  readonly newId: typeof import("@agent-harness/core/Authoring").newId;
  readonly SKILLS_TOOL: typeof import("@agent-harness/agent/tools/BuiltinNames").SKILLS_TOOL;
}
export interface TaskBoardHostBindings {
  readonly assignmentBrief: typeof import("@agent-harness/sessions/services").assignmentBrief;
  readonly assignmentResultNotes: typeof import("@agent-harness/sessions/services").assignmentResultNotes;
  readonly childLabels: typeof import("@agent-harness/sessions/services").childLabels;
  readonly defineUiModule: typeof import("@agent-harness/ui-sdk").defineUiModule;
  readonly ISSUE_READ: typeof import("@agent-harness/core/Issues").ISSUE_READ;
  readonly ISSUE_REVIEW: typeof import("@agent-harness/core/Issues").ISSUE_REVIEW;
  readonly IssueLinkRole: typeof import("@agent-harness/core/Issues").IssueLinkRole;
  readonly IssueService: typeof import("@agent-harness/sessions/services").IssueService;
  readonly issueTools: typeof import("@agent-harness/sessions").issueTools;
  readonly linkedTurnOf: typeof import("@agent-harness/sessions/services").linkedTurnOf;
  readonly reviewBrief: typeof import("@agent-harness/sessions/services").reviewBrief;
  readonly reviewRequiredFor: typeof import("@agent-harness/sessions").reviewRequiredFor;
  readonly RunKind: typeof import("@agent-harness/sessions/services").RunKind;
  readonly runKindOf: typeof import("@agent-harness/sessions/services").runKindOf;
  readonly settleIssueFor: typeof import("@agent-harness/sessions/services").settleIssueFor;
  readonly settleOf: typeof import("@agent-harness/sessions/services").settleOf;
  readonly startIssueFor: typeof import("@agent-harness/sessions/services").startIssueFor;
  readonly startReviewFor: typeof import("@agent-harness/sessions/services").startReviewFor;
  readonly UI_CONTRACT: typeof import("@agent-harness/kernel").UI_CONTRACT;
  readonly liveAccess: (ctx: Context) => IAccessPolicy;
  readonly liveTenant: (ctx: Context) => () => string;
  readonly scrubPatterns: (text: string) => PatternScrub;
  readonly registerRuntime: McpHostBindings["registerRuntime"];
}
export interface IDynamicContext { readonly allow: readonly string[]; readonly timeoutMs?: number; readonly maxChars?: number; }
export interface ISkillRefusal { readonly path: string; readonly message: string; }
export interface ISkillRead { readonly skill: AiSkill; readonly warnings: readonly ISkillRefusal[]; }
export interface UserPromptRefused extends Error { readonly path: string; }
export interface IUserPromptFile { readonly name: string; readonly entry: IUserPromptEntry; readonly rawData: Readonly<Record<string, unknown>>; }
export interface IUserPromptPath { readonly path: string; readonly namespace: readonly string[]; readonly base: string; }
export type PatternKind = "private_key" | "aws_access_key" | "github_token" | "gitlab_token" | "slack_token" | "anthropic_key" | "openrouter_key" | "openai_key" | "stripe_key" | "google_api_key" | "npm_token" | "jwt" | "bearer" | "url_password" | "named_value";
export type PatternScrub = { readonly text: string; readonly found: Readonly<Partial<Record<PatternKind, number>>> };
export interface McpServerSpec {
  readonly id: string;
  readonly transport: { readonly kind: "http"; readonly url: string; readonly headers: Readonly<Record<string, string>> } | { readonly kind: "stdio"; readonly command: readonly string[]; readonly env: Readonly<Record<string, string>>; readonly cwd?: string };
  readonly enabled: boolean;
  readonly trustAnnotations: boolean;
  readonly origin: string;
  readonly timeoutSeconds?: number;
  readonly loading?: import("@agent-harness/core").McpLoading;
}
