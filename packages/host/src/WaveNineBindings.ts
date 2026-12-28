import { answerResult } from "@agent-harness/agent";
import { BuiltinTool, SKILLS_TOOL } from "@agent-harness/agent/tools/BuiltinNames";
import {
  AiAnswerSchema,
  checkAnswer,
  deferred,
  HARNESS_NAME,
  ISSUE_READ,
  ISSUE_REVIEW,
  IssueLinkRole,
  newId,
} from "@agent-harness/core";
import { ContextReferenceKind } from "@agent-harness/core/ContextReferenceKind";
import { HARNESS_IDS } from "@agent-harness/core/Harnesses";
import { AI_REASONING_EFFORTS, aiReasoningEffortOf } from "@agent-harness/core/ModelSelection";
import { MANIFEST_FILE, parsePluginManifest, PluginCategory, SAFE_MODE_ENV, UI_CONTRACT } from "@agent-harness/kernel";
import { AGENT_FILE_SUFFIX, agentEntryOf } from "@agent-harness/plugin-agents";
import { bundleServerSpec } from "@agent-harness/plugin-mcp";
import { parseUserPromptFile, UserPromptRefused, userPromptPaths } from "@agent-harness/plugin-prompts";
import type {
  CouncilHostBindings,
  MarketplaceHostBindings,
  TaskBoardHostBindings,
  UiHostBindings,
} from "@agent-harness/plugin-sdk";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveTenant } from "@agent-harness/plugin-seams/Tenant";
import { scrubPatterns } from "@agent-harness/plugin-secrets";
import { readSkillFolder, registerSkill, skillFolders, skillShell } from "@agent-harness/plugin-skills";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";
import {
  acceptsRisk,
  canonicalAgentId,
  PluginOrigin,
  UI_BADGE_METHODS,
  UI_COMPOSER_PANEL_SINCE,
  UI_PLUGIN_MANIFEST_FILE,
  UI_PLUGIN_READ_OPS,
  UI_PLUGIN_TOOLS,
  UI_PLUGIN_WRITE_OPS,
  UI_PROTECTED_BUILTINS,
  UI_SLOT_IDS,
  uiAvailable,
  uiEntryProblems,
  UiKind,
  UiPluginReadOp,
  UiPluginStatus,
  uiPluginStructureProblems,
  uiPluginUnmet,
  uiPluginUnmetMessages,
  UiPluginWriteOp,
  uiSlotCatalog,
  UiSlotId,
} from "@agent-harness/protocol/wire";
import { issueTools, reviewRequiredFor } from "@agent-harness/sessions";
import {
  assignmentBrief,
  assignmentResultNotes,
  childLabels,
  IssueService,
  linkedTurnOf,
  reviewBrief,
  RunKind,
  runKindOf,
  settleIssueFor,
  settleOf,
  startIssueFor,
  startReviewFor,
} from "@agent-harness/sessions/services";
import { defineUiModule } from "@agent-harness/ui-sdk/Factory";
import { resolveUiBunExecutable } from "@agent-harness/ui-sdk/BuildCli";
import { uiSdkDeclarations, uiSdkTypeSources } from "@agent-harness/ui-sdk/Declarations";
import {
  UI_MODULE_PROBLEM_PREFIX,
  UI_MODULE_SOURCE_ENTRIES,
  UI_SDK_DECLARATION_FILE,
  uiComposerTemplateDir,
  uiModuleBuildCli,
  uiModuleTemplateDir,
} from "@agent-harness/ui-sdk/Template";

/** Original UI identities and build helpers, configured before plugin use. */
export const uiBindings = {
  acceptsRisk,
  PluginOrigin,
  resolveUiBunExecutable,
  SAFE_MODE_ENV,
  UI_BADGE_METHODS,
  UI_COMPOSER_PANEL_SINCE,
  UI_CONTRACT,
  UI_MODULE_PROBLEM_PREFIX,
  UI_MODULE_SOURCE_ENTRIES,
  UI_PLUGIN_MANIFEST_FILE,
  UI_PLUGIN_READ_OPS,
  UI_PLUGIN_TOOLS,
  UI_PLUGIN_WRITE_OPS,
  UI_PROTECTED_BUILTINS,
  UI_SDK_DECLARATION_FILE,
  UI_SLOT_IDS,
  uiAvailable,
  uiComposerTemplateDir,
  uiEntryProblems,
  UiKind,
  uiModuleBuildCli,
  uiModuleTemplateDir,
  UiPluginReadOp,
  UiPluginStatus,
  uiPluginStructureProblems,
  uiPluginUnmet,
  uiPluginUnmetMessages,
  UiPluginWriteOp,
  uiSdkDeclarations,
  uiSdkTypeSources,
  uiSlotCatalog,
  UiSlotId,
} satisfies UiHostBindings;

/** Marketplace parsing and registration remain with their public owners. */
export const marketplaceBindings = {
  HARNESS_NAME,
  MANIFEST_FILE,
  newId,
  parsePluginManifest,
  PluginCategory,
  AGENT_FILE_SUFFIX,
  agentEntryOf,
  bundleServerSpec,
  registerSkill,
  skillShell,
  readSkillFolder,
  skillFolders,
  UserPromptRefused,
  parseUserPromptFile,
  userPromptPaths,
} satisfies MarketplaceHostBindings;

/** Council receives the original schemas, tools and identity constants. */
export const councilBindings = {
  BuiltinTool,
  AI_REASONING_EFFORTS,
  AiAnswerSchema,
  aiReasoningEffortOf,
  answerResult,
  canonicalAgentId,
  checkAnswer,
  ContextReferenceKind,
  deferred,
  HARNESS_IDS,
  HARNESS_NAME,
  ISSUE_READ,
  newId,
  SKILLS_TOOL,
} satisfies CouncilHostBindings;

/** Preserve service constructors, live accessors and runtime registration. */
export const taskBoardBindings = {
  assignmentBrief,
  assignmentResultNotes,
  childLabels,
  defineUiModule,
  ISSUE_READ,
  ISSUE_REVIEW,
  IssueLinkRole,
  IssueService,
  issueTools,
  linkedTurnOf,
  reviewBrief,
  reviewRequiredFor,
  RunKind,
  runKindOf,
  settleIssueFor,
  settleOf,
  startIssueFor,
  startReviewFor,
  UI_CONTRACT,
  liveAccess,
  liveTenant,
  scrubPatterns,
  registerRuntime,
} satisfies TaskBoardHostBindings;
