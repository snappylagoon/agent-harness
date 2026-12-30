import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { pathToFileURL } from "node:url";
import ts from "typescript-ast";

import * as hostSlots from "../../packages/agent/src/Slots";
import type { HostLimitBindings } from "@agent-harness/plugin-sdk/HostLimits";
import * as sourceProviders from "@agent-harness/plugin-sdk/Providers";
import { declarationSpecifiers, sdkDeclarations, SDK_DECLARATION_FILE } from "../../scripts/PluginSdkDeclarations";
import { resolveSdkRoot, resolveWorkspacePackageRoot } from "../../scripts/PluginSdkPaths";
import { CORDIS, runRelease, sdkBuildInputProblemsFromMetafile } from "../../scripts/PluginSdkRelease";
import { verifySdkTypes } from "../../scripts/PluginSdkTypesCheck";

import { packageFolders, readPackageJson } from "./Imports";
import { ROOT } from "./SourceScan";

const scoped = (rest: string): string => `@agent-harness/${rest}`;
const SPAWN_TIMEOUT_MS = 60_000;
const SDK_ROOT = resolveSdkRoot("plugin", ROOT);

type HostLimitSdk = {
  configureHostLimits(bindings: HostLimitBindings): void;
  setDefaultRunningDelegates(limit: number | undefined): void;
  setMaxModelStreams(limit: number | undefined): void;
};

const linkCordis = (out: string): void => {
  mkdirSync(join(out, "node_modules", "@deepseek-ai"), { recursive: true });
  symlinkSync(join(ROOT, "node_modules", "@deepseek-ai", "cordis"), join(out, "node_modules", "@deepseek-ai", "cordis"), process.platform === "win32" ? "junction" : "dir");
  const zod = join(ROOT, "node_modules", "zod");
  if (existsSync(zod)) symlinkSync(zod, join(out, "node_modules", "zod"), process.platform === "win32" ? "junction" : "dir");
  const mcp = join(ROOT, "node_modules", "@modelcontextprotocol", "sdk");
  if (existsSync(mcp)) {
    mkdirSync(join(out, "node_modules", "@modelcontextprotocol"), { recursive: true });
    symlinkSync(mcp, join(out, "node_modules", "@modelcontextprotocol", "sdk"), process.platform === "win32" ? "junction" : "dir");
  }
};

describe("the plugin SDK", () => {
  // A consumer outside the repository (no `repo` condition) links the packages and
  // imports the SDK through its public entry only.
  const project = mkdtempSync(join(tmpdir(), "plugin-sdk-consumer-"));
  for (const pkg of packageFolders()) {
    const name = readPackageJson(pkg).name;
    const resolved = resolveWorkspacePackageRoot(name, ROOT);
    if (!resolved.ok) {
      throw new Error(resolved.problems.join("; "));
    }
    mkdirSync(dirname(join(project, "node_modules", name)), { recursive: true });
    symlinkSync(resolved.dir, join(project, "node_modules", name), "junction");
  }
  afterAll(() => rmSync(project, { recursive: true, force: true }));

  const run = (body: string): { stdout: string; stderr: string } => {
    writeFileSync(join(project, "probe.ts"), `${body}\n`);
    const done = Bun.spawnSync([process.execPath, "probe.ts"], { cwd: project, timeout: 30000, stdout: "pipe", stderr: "pipe" });
    return { stdout: done.stdout.toString(), stderr: done.stderr.toString() };
  };

  test("re-exports the whole authoring surface from one entry", () => {
    const done = run(`
import * as sdk from "${scoped("plugin-sdk")}";
console.log(JSON.stringify(Object.keys(sdk).sort()));
`);
    expect(done.stderr).toBe("");
    // Type-only exports (IClockService, IPlugin, IToolCall, IToolEntry,
    // IHookLookups and every Wave 2 entry type) are erased, so they are not
    // runtime keys. A const that is also a type appears here as its value.
    expect(JSON.parse(done.stdout)).toEqual([
      "AGENT_START",
      "AGENT_START_MAX",
      "ANTHROPIC_MESSAGES",
      "ANTIGRAVITY_DIALECT",
      "ASK_USER_QUESTION",
      "AcpHarness",
      "AgentScope",
      "AiAgentEventKind",
      "AiCallErrorKind",
      "AiCallerKind",
      "AiCallerSchema",
      "AiClient",
      "AiContextCompactedExtension",
      "AiErrorCode",
      "AiFileMedium",
      "AiFileSchema",
      "AiHarnessRegistry",
      "AiMemoryRecalledExtension",
      "AiModelSource",
      "AiPromptSchema",
      "AiProviderModelSchema",
      "AiProviderSchema",
      "AiRole",
      "AiSkillSchema",
      "AiStopReason",
      "AiToolErrorKind",
      "AiToolFiles",
      "AiToolSpecSchema",
      "AiToolUnion",
      "AiTurnSchema",
      "AnthropicAuth",
      "BEDROCK_CONVERSE",
      "BINDING_SHAPE_CHAT",
      "CLAUDE_CODE_CAPABILITIES",
      "CLI_CAPABILITIES",
      "CODEX_CAPABILITIES",
      "COMPUTER_CONTROLLER_LIMITS",
      "COMPUTER_TOOL_NAMES",
      "ChatFinishReason",
      "ClaudeCodeBinding",
      "CliHarness",
      "CliName",
      "CodexAppServerHarness",
      "CodexBinding",
      "CodexModelRouteKind",
      "CommandAccess",
      "CommandArgumentType",
      "CommandKind",
      "CommandOrigin",
      "CommandRequires",
      "ComputerActionKind",
      "ComputerGrantMode",
      "ComputerUnavailableReason",
      "Context",
      "DEFAULT_FILE_LIMITS",
      "DEFAULT_PROJECT_AGENT",
      "EMPTY_MODEL_FILES",
      "EXTERNAL_SKILL_ORIGINS",
      "FLAT_LISTS",
      "FileExtractionCode",
      "FileExtractionError",
      "FileExtractors",
      "GEMINI_GENERATE_CONTENT",
      "GROK_DIALECT",
      "GitError",
      "HarnessAvailability",
      "HarnessId",
      "HarnessProbe",
      "HookDecisionKind",
      "HostedTool",
      "INTERNAL_HARNESS_CAPABILITIES",
      "INTERNAL_HARNESS_NAME",
      "ISSUE_WRITE",
      "InMemoryCatalogue",
      "IssueState",
      "LastGoodPhase",
      "LastGoodSet",
      "LocalFileStore",
      "LocalTraceStore",
      "MODEL_LABS_FILE",
      "MODEL_PROVIDERS_FILE",
      "ManualClock",
      "MemoryEmbeddingSchema",
      "MemoryFileStore",
      "ModelCatalogueErrorCode",
      "ModelsRegistry",
      "OLLAMA",
      "OPENAI",
      "OPENAI_BASE_URL",
      "OPENCODE_DIALECT",
      "OPENROUTER",
      "OPERATIONS",
      "OPERATION_PROMPT_IDS",
      "OpenAiDialect",
      "OwnerOnly",
      "PiBinding",
      "PluginCapability",
      "ProjectRepoKind",
      "Prompts",
      "ProvidersRegistry",
      "ReasoningDetailType",
      "S3FileStore",
      "SEARCH_SKIPPED",
      "SecretError",
      "SecretScope",
      "Service",
      "SessionActionErrorCode",
      "SessionEventKind",
      "SessionForbidden",
      "SessionNotFound",
      "SessionRefused",
      "SkillOrigin",
      "SkillReferenceSource",
      "SkillReferenceStatus",
      "SystemClock",
      "TEST_CHAT_MESSAGES_COMMAND",
      "TRANSCRIBE_CPP",
      "USER_PROMPT_NAME",
      "UserPromptOrigin",
      "agentToYaml",
      "aiCallError",
      "aiHarnessCapabilities",
      "aiMessageExtensions",
      "aiSkillInvoke",
      "aiSkillRender",
      "aiToolCompleted",
      "aiToolError",
      "antigravityDialect",
      "antigravityRuntime",
      "asExtractionError",
      "assertNever",
      "bareMediaType",
      "cacheHitRate",
      "canAdminTenant",
      "canConfigureTypes",
      "checkAgent",
      "cliRuntime",
      "codexRuntime",
      "commandNameMatchesAny",
      "configureHostLimits",
      "configurePluginDataAccess",
      "configureWave8Host",
      "cutWithin",
      "dataOf",
      "definePlugin",
      "describeSeparator",
      "enabledProviderModels",
      "envSecretResolver",
      "failedEnd",
      "fnmatchCase",
      "holdsSecrets",
      "isSecretRef",
      "liveClock",
      "loadSession",
      "mergePricing",
      "mergeUserLayer",
      "modelFilePaths",
      "modelSchemaOf",
      "modelSettingsOf",
      "modulesOf",
      "multimodalInEmbeddingOut",
      "multimodalInTextOut",
      "nativeCodexModelId",
      "newApiTokenRecord",
      "newSecretKeyRow",
      "newSecretRow",
      "newShortId",
      "normalise",
      "openStorage",
      "parseAgentYaml",
      "parseAnthropicModels",
      "parseModelFiles",
      "parseRemoteUrl",
      "parseSecretRef",
      "probeGitAsync",
      "projectAllowed",
      "providerModelAddress",
      "readModelFiles",
      "readRemotes",
      "registerAssignmentOptions",
      "registerHook",
      "registerTurnTools",
      "registerWorkerExtractors",
      "resolve",
      "runGitAsync",
      "sessionIdOfConversation",
      "setDefaultRunningDelegates",
      "setMaxModelStreams",
      "shown",
      "skillArgumentWords",
      "startExtractWorker",
      "streamTurnTrace",
      "strictCapabilities",
      "sumUsd",
      "syncCall",
      "textInEmbeddingOut",
      "textInTextOut",
      "userRowsOf",
      "watchFiles",
      "withLocalSpeech",
      "workerExtractorFor",
      "yamlText",
    ]);
  }, SPAWN_TIMEOUT_MS);

  test("shares one Cordis runtime with the kernel", () => {
    const done = run(`
import { Service as SdkService } from "${scoped("plugin-sdk")}";
import { Service as KernelService } from "${scoped("kernel")}";
console.log(SdkService === KernelService ? "same" : "different");
`);
    expect(done.stderr).toBe("");
    expect(done.stdout.trim()).toBe("same");
  }, SPAWN_TIMEOUT_MS);

  test("re-exports the same authoring values the plugins import from kernel, core and agent", () => {
    const done = run(`
import {
  PluginCapability, registerAssignmentOptions, registerHook, assertNever, yamlText,
  ISSUE_WRITE, IssueState, holdsSecrets, SEARCH_SKIPPED, HookDecisionKind,
} from "${scoped("plugin-sdk")}";
import { PluginCapability as KernelPluginCapability, registerAssignmentOptions as KernelRegisterAssignmentOptions, registerHook as KernelRegisterHook } from "${scoped("kernel")}";
import { assertNever as CoreAssertNever, yamlText as CoreYamlText, ISSUE_WRITE as CoreIssueWrite, IssueState as CoreIssueState } from "${scoped("core")}";
import { holdsSecrets as AgentHoldsSecrets, SEARCH_SKIPPED as AgentSearchSkipped, HookDecisionKind as AgentHookDecisionKind } from "${scoped("agent")}";
const same = PluginCapability === KernelPluginCapability
  && registerAssignmentOptions === KernelRegisterAssignmentOptions
  && registerHook === KernelRegisterHook
  && assertNever === CoreAssertNever
  && yamlText === CoreYamlText
  && ISSUE_WRITE === CoreIssueWrite
  && IssueState === CoreIssueState
  && holdsSecrets === AgentHoldsSecrets
  && SEARCH_SKIPPED === AgentSearchSkipped
  && HookDecisionKind === AgentHookDecisionKind;
console.log(same ? "same" : "different");
`);
    expect(done.stderr).toBe("");
    expect(done.stdout.trim()).toBe("same");
  }, SPAWN_TIMEOUT_MS);

  test("re-exports the Wave 2 authoring values the plugins import, unchanged", () => {
    // Compare against the engine's unconditional subpaths only (the heavy core
    // barrel and repo-only subpaths are avoided), so the probe proves identity
    // without a full dependency install.
    const done = run(`
import {
  ProjectRepoKind, DEFAULT_PROJECT_AGENT, AiErrorCode, SessionActionErrorCode,
  TEST_CHAT_MESSAGES_COMMAND, USER_PROMPT_NAME, commandNameMatchesAny, syncCall,
  SkillOrigin, EXTERNAL_SKILL_ORIGINS, AiSkillSchema, aiSkillRender,
} from "${scoped("plugin-sdk")}";
import { ProjectRepoKind as SrcProjectRepoKind, DEFAULT_PROJECT_AGENT as SrcDefaultProjectAgent } from "@agent-harness/core/Projects";
import { AiErrorCode as SrcAiErrorCode } from "@agent-harness/core/ErrorCodes";
import { SessionActionErrorCode as SrcSessionActionErrorCode, TEST_CHAT_MESSAGES_COMMAND as SrcTestChatMessagesCommand, USER_PROMPT_NAME as SrcUserName, commandNameMatchesAny as SrcCommandNameMatchesAny } from "@agent-harness/core/Commands";
import { syncCall as SrcSyncCall } from "@agent-harness/core/SyncCalls";
import { SkillOrigin as SrcSkillOrigin, EXTERNAL_SKILL_ORIGINS as SrcExternalSkillOrigins } from "@agent-harness/core/SkillOrigin";
import { AiSkillSchema as SrcAiSkillSchema, aiSkillRender as SrcAiSkillRender } from "@agent-harness/agent/skills";
const same =
  ProjectRepoKind === SrcProjectRepoKind && DEFAULT_PROJECT_AGENT === SrcDefaultProjectAgent &&
  AiErrorCode === SrcAiErrorCode && SessionActionErrorCode === SrcSessionActionErrorCode &&
  TEST_CHAT_MESSAGES_COMMAND === SrcTestChatMessagesCommand && USER_PROMPT_NAME === SrcUserName &&
  commandNameMatchesAny === SrcCommandNameMatchesAny && syncCall === SrcSyncCall &&
  SkillOrigin === SrcSkillOrigin && EXTERNAL_SKILL_ORIGINS === SrcExternalSkillOrigins &&
  AiSkillSchema === SrcAiSkillSchema && aiSkillRender === SrcAiSkillRender;
console.log(same ? "same" : "different");
`);
    expect(done.stderr).toBe("");
    expect(done.stdout.trim()).toBe("same");
  }, SPAWN_TIMEOUT_MS);

  test("re-exports Wave 3 auth, secret and storage values unchanged", () => {
    const done = run(`
import {
  AiCallerKind, AiCallerSchema, SecretError, parseSecretRef, isSecretRef, SecretScope,
  newSecretRow, newSecretKeyRow, newApiTokenRecord, canAdminTenant, SessionForbidden,
  SessionNotFound, SessionRefused, openStorage, liveClock, modulesOf,
} from "${scoped("plugin-sdk")}";
import { AiCallerKind as SrcCallerKind, AiCallerSchema as SrcCallerSchema } from "@agent-harness/core/Authoring";
import { SecretError as SrcSecretError, parseSecretRef as SrcParseSecretRef, isSecretRef as SrcIsSecretRef } from "@agent-harness/sessions/secrets/SecretStore";
import { SecretScope as SrcSecretScope, newSecretRow as SrcNewSecretRow, newSecretKeyRow as SrcNewSecretKeyRow, newApiTokenRecord as SrcNewApiTokenRecord, canAdminTenant as SrcCanAdminTenant, SessionForbidden as SrcSessionForbidden, SessionNotFound as SrcSessionNotFound, SessionRefused as SrcSessionRefused } from "@agent-harness/sessions/Authoring";
import { openStorage as SrcOpenStorage } from "@agent-harness/storage/Storage";
import { liveClock as SrcLiveClock, modulesOf as SrcModulesOf } from "@agent-harness/kernel/Authoring";
const same = AiCallerKind === SrcCallerKind && AiCallerSchema === SrcCallerSchema && SecretError === SrcSecretError && parseSecretRef === SrcParseSecretRef && isSecretRef === SrcIsSecretRef && SecretScope === SrcSecretScope && newSecretRow === SrcNewSecretRow && newSecretKeyRow === SrcNewSecretKeyRow && newApiTokenRecord === SrcNewApiTokenRecord && canAdminTenant === SrcCanAdminTenant && SessionForbidden === SrcSessionForbidden && SessionNotFound === SrcSessionNotFound && SessionRefused === SrcSessionRefused && openStorage === SrcOpenStorage && liveClock === SrcLiveClock && modulesOf === SrcModulesOf;
console.log(same ? "same" : "different");
`);
    expect(done.stderr).toBe("");
    expect(done.stdout.trim()).toBe("same");
  }, SPAWN_TIMEOUT_MS);

  test("re-exports Wave 4 model catalogue and trace values unchanged", () => {
    const done = run(`
import {
  BEDROCK_CONVERSE, FLAT_LISTS, MODEL_LABS_FILE, MODEL_PROVIDERS_FILE, ModelCatalogueErrorCode, OLLAMA,
  cacheHitRate, enabledProviderModels, aiMessageExtensions, mergePricing, mergeUserLayer, modelFilePaths,
  normalise, parseModelFiles, providerModelAddress, readModelFiles, resolve, strictCapabilities, sumUsd,
  userRowsOf, withLocalSpeech, AiAgentEventKind, AiContextCompactedExtension, AiMemoryRecalledExtension,
  SessionEventKind, describeSeparator, loadSession, streamTurnTrace,
} from "${scoped("plugin-sdk")}";
import {
  BEDROCK_CONVERSE as SrcBedrock, FLAT_LISTS as SrcFlatLists, MODEL_LABS_FILE as SrcLabsFile,
  MODEL_PROVIDERS_FILE as SrcProvidersFile, ModelCatalogueErrorCode as SrcCatalogueError, OLLAMA as SrcOllama,
  cacheHitRate as SrcCacheHitRate, enabledProviderModels as SrcEnabledProviderModels,
  aiMessageExtensions as SrcAiMessageExtensions, mergePricing as SrcMergePricing, mergeUserLayer as SrcMergeUserLayer,
  modelFilePaths as SrcModelFilePaths, normalise as SrcNormalise, parseModelFiles as SrcParseModelFiles,
  providerModelAddress as SrcProviderModelAddress, readModelFiles as SrcReadModelFiles, resolve as SrcResolve,
  strictCapabilities as SrcStrictCapabilities, sumUsd as SrcSumUsd, userRowsOf as SrcUserRowsOf, withLocalSpeech as SrcWithLocalSpeech,
} from "@agent-harness/core/Authoring";
import { AiAgentEventKind as SrcAgentEventKind, AiContextCompactedExtension as SrcCompactedExtension, AiMemoryRecalledExtension as SrcRecalledExtension } from "@agent-harness/agent/Authoring";
import { SessionEventKind as SrcSessionEventKind, describeSeparator as SrcDescribeSeparator, loadSession as SrcLoadSession, streamTurnTrace as SrcStreamTurnTrace } from "@agent-harness/sessions/Authoring";
const same = BEDROCK_CONVERSE === SrcBedrock && FLAT_LISTS === SrcFlatLists && MODEL_LABS_FILE === SrcLabsFile && MODEL_PROVIDERS_FILE === SrcProvidersFile && ModelCatalogueErrorCode === SrcCatalogueError && OLLAMA === SrcOllama && cacheHitRate === SrcCacheHitRate && enabledProviderModels === SrcEnabledProviderModels && aiMessageExtensions === SrcAiMessageExtensions && mergePricing === SrcMergePricing && mergeUserLayer === SrcMergeUserLayer && modelFilePaths === SrcModelFilePaths && normalise === SrcNormalise && parseModelFiles === SrcParseModelFiles && providerModelAddress === SrcProviderModelAddress && readModelFiles === SrcReadModelFiles && resolve === SrcResolve && strictCapabilities === SrcStrictCapabilities && sumUsd === SrcSumUsd && userRowsOf === SrcUserRowsOf && withLocalSpeech === SrcWithLocalSpeech && AiAgentEventKind === SrcAgentEventKind && AiContextCompactedExtension === SrcCompactedExtension && AiMemoryRecalledExtension === SrcRecalledExtension && SessionEventKind === SrcSessionEventKind && describeSeparator === SrcDescribeSeparator && loadSession === SrcLoadSession && streamTurnTrace === SrcStreamTurnTrace;
console.log(same ? "same" : "different");
`);
    expect(done.stderr).toBe("");
    expect(done.stdout.trim()).toBe("same");
  }, SPAWN_TIMEOUT_MS);

  test("re-exports harness authoring values unchanged", () => {
    const done = run(`
import {
  ANTIGRAVITY_DIALECT, AcpHarness, AiHarnessRegistry, CLAUDE_CODE_CAPABILITIES, CLI_CAPABILITIES, CODEX_CAPABILITIES,
  ClaudeCodeBinding, CliHarness, CodexAppServerHarness, CodexBinding, CodexModelRouteKind, GROK_DIALECT,
  HarnessAvailability, HarnessId, HarnessProbe, INTERNAL_HARNESS_CAPABILITIES, INTERNAL_HARNESS_NAME, PiBinding,
  aiHarnessCapabilities, antigravityDialect, antigravityRuntime, codexRuntime, envSecretResolver, failedEnd, nativeCodexModelId,
} from "${scoped("plugin-sdk")}";
import { envSecretResolver as SrcEnvSecretResolver, HarnessAvailability as SrcHarnessAvailability, HarnessId as SrcHarnessId } from "@agent-harness/core/Authoring";
import {
  AiHarnessRegistry as SrcAiHarnessRegistry, CliHarness as SrcCliHarness,
  INTERNAL_HARNESS_CAPABILITIES as SrcInternalHarnessCapabilities, INTERNAL_HARNESS_NAME as SrcInternalHarnessName,
  aiHarnessCapabilities as SrcAiHarnessCapabilities, failedEnd as SrcFailedEnd,
} from "@agent-harness/agent/Authoring";
import { ANTIGRAVITY_DIALECT as SrcAntigravityDialect, AcpHarness as SrcAcpHarness, GROK_DIALECT as SrcGrokDialect, antigravityDialect as SrcAntigravityDialectOf, antigravityRuntime as SrcAntigravityRuntime } from "@agent-harness/harnesses/HarnessAcp";
import { HarnessProbe as SrcHarnessProbe } from "@agent-harness/harnesses/HarnessAvailability";
import { CLAUDE_CODE_CAPABILITIES as SrcClaudeCapabilities, CLI_CAPABILITIES as SrcCliCapabilities, CODEX_CAPABILITIES as SrcCodexCapabilities, ClaudeCodeBinding as SrcClaudeCodeBinding, CodexAppServerHarness as SrcCodexAppServerHarness, CodexBinding as SrcCodexBinding, CodexModelRouteKind as SrcCodexModelRouteKind, PiBinding as SrcPiBinding, codexRuntime as SrcCodexRuntime, nativeCodexModelId as SrcNativeCodexModelId } from "@agent-harness/harnesses/HarnessBindings";
const same = ANTIGRAVITY_DIALECT === SrcAntigravityDialect && AcpHarness === SrcAcpHarness && AiHarnessRegistry === SrcAiHarnessRegistry && CLAUDE_CODE_CAPABILITIES === SrcClaudeCapabilities && CLI_CAPABILITIES === SrcCliCapabilities && CODEX_CAPABILITIES === SrcCodexCapabilities && ClaudeCodeBinding === SrcClaudeCodeBinding && CliHarness === SrcCliHarness && CodexAppServerHarness === SrcCodexAppServerHarness && CodexBinding === SrcCodexBinding && CodexModelRouteKind === SrcCodexModelRouteKind && GROK_DIALECT === SrcGrokDialect && HarnessAvailability === SrcHarnessAvailability && HarnessId === SrcHarnessId && HarnessProbe === SrcHarnessProbe && INTERNAL_HARNESS_CAPABILITIES === SrcInternalHarnessCapabilities && INTERNAL_HARNESS_NAME === SrcInternalHarnessName && PiBinding === SrcPiBinding && aiHarnessCapabilities === SrcAiHarnessCapabilities && antigravityDialect === SrcAntigravityDialectOf && antigravityRuntime === SrcAntigravityRuntime && codexRuntime === SrcCodexRuntime && envSecretResolver === SrcEnvSecretResolver && failedEnd === SrcFailedEnd && nativeCodexModelId === SrcNativeCodexModelId;
console.log(same ? "same" : "different");
`);
    expect(done.stderr).toBe("");
    expect(done.stdout.trim()).toBe("same");
  }, SPAWN_TIMEOUT_MS);

  test("bundles the SDK with Cordis external, not duplicated", async () => {
    const probe = join(project, "closure.ts");
    writeFileSync(
      probe,
      `import { Service, Context, definePlugin, SystemClock, ManualClock, PluginCapability, registerHook, registerAssignmentOptions, assertNever, yamlText, ISSUE_WRITE, IssueState, holdsSecrets, SEARCH_SKIPPED, HookDecisionKind, LastGoodSet, LastGoodPhase, watchFiles, AgentScope, parseAgentYaml, checkAgent, agentToYaml, DEFAULT_PROJECT_AGENT, OPERATIONS, OPERATION_PROMPT_IDS, AiErrorCode, SessionActionErrorCode, ProjectRepoKind, aiSkillInvoke, skillArgumentWords, AiSkillSchema, aiSkillRender, fnmatchCase, SkillOrigin, EXTERNAL_SKILL_ORIGINS, SkillReferenceSource, SkillReferenceStatus, syncCall, CommandAccess, CommandKind, CommandArgumentType, UserPromptOrigin, TEST_CHAT_MESSAGES_COMMAND, USER_PROMPT_NAME, commandNameMatchesAny, Prompts } from "${scoped("plugin-sdk")}";\nconsole.log(Service, Context, definePlugin, SystemClock, ManualClock, PluginCapability, registerHook, registerAssignmentOptions, assertNever, yamlText, ISSUE_WRITE, IssueState, holdsSecrets, SEARCH_SKIPPED, HookDecisionKind, LastGoodSet, LastGoodPhase, watchFiles, AgentScope, parseAgentYaml, checkAgent, agentToYaml, DEFAULT_PROJECT_AGENT, OPERATIONS, OPERATION_PROMPT_IDS, AiErrorCode, SessionActionErrorCode, ProjectRepoKind, aiSkillInvoke, skillArgumentWords, AiSkillSchema, aiSkillRender, fnmatchCase, SkillOrigin, EXTERNAL_SKILL_ORIGINS, SkillReferenceSource, SkillReferenceStatus, syncCall, CommandAccess, CommandKind, CommandArgumentType, UserPromptOrigin, TEST_CHAT_MESSAGES_COMMAND, USER_PROMPT_NAME, commandNameMatchesAny, Prompts);\n`,
    );
    const bundle = await Bun.build({
      entrypoints: [probe],
      target: "bun",
      format: "esm",
      external: ["@deepseek-ai/cordis"],
    });
    expect(bundle.success).toBe(true);
    const text = await bundle.outputs[0]!.text();
    expect(text).toContain("@deepseek-ai/cordis"); // the one shared runtime stays external
    // The kernel, core and agent surfaces are inlined into the one bundle.
    for (const name of [
      "definePlugin",
      "SystemClock",
      "ManualClock",
      "PluginCapability",
      "registerHook",
      "registerAssignmentOptions",
      "assertNever",
      "yamlText",
      "ISSUE_WRITE",
      "IssueState",
      "holdsSecrets",
      "SEARCH_SKIPPED",
      "HookDecisionKind",
      "LastGoodSet",
      "watchFiles",
      "parseAgentYaml",
      "OPERATIONS",
      "ProjectRepoKind",
      "AiErrorCode",
      "aiSkillInvoke",
      "AiSkillSchema",
      "Prompts",
      "CommandAccess",
    ]) {
      expect(text).toContain(name);
    }
    // Self-contained: nothing private survives as a module import.
    expect(text).not.toContain('from "@agent-harness/');
  }, SPAWN_TIMEOUT_MS);

  test("inlines Wave 4 helpers without heavy host runtimes", async () => {
    const probe = join(project, "closure-wave4.ts");
    writeFileSync(
      probe,
      `import { BEDROCK_CONVERSE, FLAT_LISTS, MODEL_LABS_FILE, MODEL_PROVIDERS_FILE, ModelCatalogueErrorCode, OLLAMA, cacheHitRate, enabledProviderModels, aiMessageExtensions, mergePricing, mergeUserLayer, modelFilePaths, normalise, parseModelFiles, providerModelAddress, readModelFiles, resolve, strictCapabilities, sumUsd, userRowsOf, withLocalSpeech, AiAgentEventKind, AiContextCompactedExtension, AiMemoryRecalledExtension, SessionEventKind, describeSeparator, loadSession, streamTurnTrace } from "${scoped("plugin-sdk")}";\nconsole.log(BEDROCK_CONVERSE, FLAT_LISTS, MODEL_LABS_FILE, MODEL_PROVIDERS_FILE, ModelCatalogueErrorCode, OLLAMA, cacheHitRate, enabledProviderModels, aiMessageExtensions, mergePricing, mergeUserLayer, modelFilePaths, normalise, parseModelFiles, providerModelAddress, readModelFiles, resolve, strictCapabilities, sumUsd, userRowsOf, withLocalSpeech, AiAgentEventKind, AiContextCompactedExtension, AiMemoryRecalledExtension, SessionEventKind, describeSeparator, loadSession, streamTurnTrace);\n`,
    );
    const bundle = await Bun.build({
      entrypoints: [probe],
      target: "bun",
      format: "esm",
      external: ["@deepseek-ai/cordis"],
    });
    expect(bundle.success).toBe(true);
    const text = await bundle.outputs[0]!.text();
    expect(text).toContain("@deepseek-ai/cordis");
    for (const name of [
      "BEDROCK_CONVERSE",
      "FLAT_LISTS",
      "MODEL_LABS_FILE",
      "MODEL_PROVIDERS_FILE",
      "ModelCatalogueErrorCode",
      "OLLAMA",
      "enabledProviderModels",
      "parseModelFiles",
      "providerModelAddress",
      "AiAgentEventKind",
      "AiContextCompactedExtension",
      "AiMemoryRecalledExtension",
      "SessionEventKind",
      "describeSeparator",
      "streamTurnTrace",
    ]) {
      expect(text).toContain(name);
    }
    for (const heavy of ["@aws-sdk", "bedrock-runtime", "@mikro-orm", "MikroORM", "packages/storage/src/orm", "playwright-core", "playwrightDriver", "packages/kernel/src/Boot.ts", "bootHarness", "loadPluginsConfig"]) {
      expect(text).not.toContain(heavy);
    }
    expect(text).not.toContain('from "@agent-harness/');
  }, SPAWN_TIMEOUT_MS);

  test("inlines harness helpers with Cordis as the only external and no heavy host runtimes", async () => {
    const probe = join(project, "closure-harnesses.ts");
    writeFileSync(
      probe,
      `import { ANTIGRAVITY_DIALECT, AcpHarness, AiAgentEventKind, AiHarnessRegistry, CLAUDE_CODE_CAPABILITIES, CLI_CAPABILITIES, CODEX_CAPABILITIES, ClaudeCodeBinding, CliHarness, CodexAppServerHarness, CodexBinding, CodexModelRouteKind, GROK_DIALECT, HarnessAvailability, HarnessId, HarnessProbe, INTERNAL_HARNESS_CAPABILITIES, INTERNAL_HARNESS_NAME, PiBinding, aiHarnessCapabilities, antigravityDialect, antigravityRuntime, codexRuntime, envSecretResolver, failedEnd, nativeCodexModelId } from "${scoped("plugin-sdk")}";\nconsole.log(ANTIGRAVITY_DIALECT, AcpHarness, AiAgentEventKind, AiHarnessRegistry, CLAUDE_CODE_CAPABILITIES, CLI_CAPABILITIES, CODEX_CAPABILITIES, ClaudeCodeBinding, CliHarness, CodexAppServerHarness, CodexBinding, CodexModelRouteKind, GROK_DIALECT, HarnessAvailability, HarnessId, HarnessProbe, INTERNAL_HARNESS_CAPABILITIES, INTERNAL_HARNESS_NAME, PiBinding, aiHarnessCapabilities, antigravityDialect, antigravityRuntime, codexRuntime, envSecretResolver, failedEnd, nativeCodexModelId);\n`,
    );
    const bundle = await Bun.build({
      entrypoints: [probe],
      target: "bun",
      format: "esm",
      external: ["@deepseek-ai/cordis"],
    });
    expect(bundle.success).toBe(true);
    const text = await bundle.outputs[0]!.text();
    expect(text).toContain("@deepseek-ai/cordis");
    for (const name of [
      "HarnessId",
      "HarnessAvailability",
      "HarnessProbe",
      "AiHarnessRegistry",
      "CLAUDE_CODE_CAPABILITIES",
      "CLI_CAPABILITIES",
      "CODEX_CAPABILITIES",
      "ClaudeCodeBinding",
      "CodexBinding",
      "PiBinding",
      "AcpHarness",
      "ANTIGRAVITY_DIALECT",
      "GROK_DIALECT",
      "CodexAppServerHarness",
      "codexRuntime",
      "failedEnd",
    ]) {
      expect(text).toContain(name);
    }
    for (const heavy of ["@aws-sdk", "bedrock-runtime", "@mikro-orm", "MikroORM", "packages/storage/src/orm", "playwright-core", "playwrightDriver", "node_modules/electron", "from \"electron\"", "packages/kernel/src/Boot.ts", "bootHarness", "loadPluginsConfig"]) {
      expect(text).not.toContain(heavy);
    }
    expect(text).not.toContain('from "@agent-harness/');
  }, SPAWN_TIMEOUT_MS);

  test("source entry preserves the host limit setter identities", () => {
    expect(sourceProviders.setDefaultRunningDelegates).toBe(hostSlots.setDefaultRunningDelegates);
    expect(sourceProviders.setMaxModelStreams).toBe(hostSlots.setMaxModelStreams);
  });

  test("re-exports Wave 4 extractor, provider, seam and limit values unchanged", () => {
    const done = run(`
import {
  FileExtractionCode, FileExtractionError, FileExtractors, DEFAULT_FILE_LIMITS, bareMediaType,
  registerWorkerExtractors, workerExtractorFor, asExtractionError, startExtractWorker,
  OwnerOnly, canConfigureTypes, projectAllowed, MemoryEmbeddingSchema,
  LocalFileStore, MemoryFileStore, S3FileStore, LocalTraceStore,
  AiCallErrorKind, aiCallError, AnthropicAuth, parseAnthropicModels, OpenAiDialect,
  AGENT_START, AGENT_START_MAX, AiRole, AiStopReason, BINDING_SHAPE_CHAT,
  ChatFinishReason, ReasoningDetailType, AiFileMedium, AiModelSource,
  AiProviderSchema, AiProviderModelSchema, EMPTY_MODEL_FILES,
  AiClient, InMemoryCatalogue, AiTurnSchema, modelSettingsOf,
  multimodalInEmbeddingOut, multimodalInTextOut, textInEmbeddingOut, textInTextOut,
  OPENAI_BASE_URL, TRANSCRIBE_CPP, OPENAI, OPENROUTER, ANTHROPIC_MESSAGES, GEMINI_GENERATE_CONTENT,
  ASK_USER_QUESTION, setDefaultRunningDelegates, setMaxModelStreams, ModelsRegistry, ProvidersRegistry,
} from "${scoped("plugin-sdk")}";
import * as Sessions from "@agent-harness/sessions/Authoring";
import * as Core from "@agent-harness/core/Authoring";
import * as Agent from "@agent-harness/agent/Authoring";
import * as Kernel from "@agent-harness/kernel/Authoring";
const pairs: readonly (readonly [unknown, unknown])[] = [
  [FileExtractionCode, Sessions.FileExtractionCode], [FileExtractionError, Sessions.FileExtractionError],
  [FileExtractors, Sessions.FileExtractors], [DEFAULT_FILE_LIMITS, Sessions.DEFAULT_FILE_LIMITS],
  [bareMediaType, Sessions.bareMediaType], [registerWorkerExtractors, Sessions.registerWorkerExtractors],
  [workerExtractorFor, Sessions.workerExtractorFor], [asExtractionError, Sessions.asExtractionError],
  [startExtractWorker, Sessions.startExtractWorker], [OwnerOnly, Sessions.OwnerOnly],
  [canConfigureTypes, Sessions.canConfigureTypes], [projectAllowed, Sessions.projectAllowed],
  [MemoryEmbeddingSchema, Sessions.MemoryEmbeddingSchema], [LocalFileStore, Sessions.LocalFileStore],
  [MemoryFileStore, Sessions.MemoryFileStore], [S3FileStore, Sessions.S3FileStore],
  [LocalTraceStore, Sessions.LocalTraceStore],
  [AiCallErrorKind, Core.AiCallErrorKind], [aiCallError, Core.aiCallError],
  [AnthropicAuth, Core.AnthropicAuth], [parseAnthropicModels, Core.parseAnthropicModels],
  [OpenAiDialect, Core.OpenAiDialect], [AGENT_START, Core.AGENT_START], [AGENT_START_MAX, Core.AGENT_START_MAX],
  [AiRole, Core.AiRole], [AiStopReason, Core.AiStopReason], [BINDING_SHAPE_CHAT, Core.BINDING_SHAPE_CHAT],
  [ChatFinishReason, Core.ChatFinishReason], [ReasoningDetailType, Core.ReasoningDetailType],
  [AiFileMedium, Core.AiFileMedium], [AiModelSource, Core.AiModelSource],
  [AiProviderSchema, Core.AiProviderSchema], [AiProviderModelSchema, Core.AiProviderModelSchema],
  [EMPTY_MODEL_FILES, Core.EMPTY_MODEL_FILES],
  [AiClient, Core.AiClient], [InMemoryCatalogue, Core.InMemoryCatalogue], [AiTurnSchema, Core.AiTurnSchema],
  [modelSettingsOf, Core.modelSettingsOf], [multimodalInEmbeddingOut, Core.multimodalInEmbeddingOut],
  [multimodalInTextOut, Core.multimodalInTextOut], [textInEmbeddingOut, Core.textInEmbeddingOut],
  [textInTextOut, Core.textInTextOut], [OPENAI_BASE_URL, Core.OPENAI_BASE_URL],
  [TRANSCRIBE_CPP, Core.TRANSCRIBE_CPP], [OPENAI, Core.OPENAI], [OPENROUTER, Core.OPENROUTER],
  [ANTHROPIC_MESSAGES, Core.ANTHROPIC_MESSAGES], [GEMINI_GENERATE_CONTENT, Core.GEMINI_GENERATE_CONTENT],
  [ASK_USER_QUESTION, Agent.ASK_USER_QUESTION],
  [setDefaultRunningDelegates, Agent.setDefaultRunningDelegates], [setMaxModelStreams, Agent.setMaxModelStreams],
  [ModelsRegistry, Kernel.ModelsRegistry], [ProvidersRegistry, Kernel.ProvidersRegistry],
];
const different = pairs.flatMap((pair, index) => pair[0] === pair[1] ? [] : [index]);
console.log(JSON.stringify(different));
`);
    expect(done.stderr).toBe("");
    expect(done.stdout.trim()).toBe("[]");
  }, SPAWN_TIMEOUT_MS);

  test("released host limits fail closed before bootstrap and publish only a complete validated pair", async () => {
    const out = mkdtempSync(join(tmpdir(), "plugin-sdk-host-limits-"));
    try {
      await runRelease(out, () => {});
      linkCordis(out);
      const sdk = await import(pathToFileURL(join(out, "index.js")).href) as HostLimitSdk;
      const keys = ["setDefaultRunningDelegates", "setMaxModelStreams"] as const;
      for (const key of keys) expect(() => sdk[key](1)).toThrow("not configured");
      expect(() => sdk.configureHostLimits({} as never)).toThrow(TypeError);
      for (const key of keys) expect(() => sdk[key](1)).toThrow("not configured");
      const calls: string[] = [];
      const prior: HostLimitBindings = {
        setDefaultRunningDelegates: value => { calls.push("delegates:" + value); },
        setMaxModelStreams: value => { calls.push("streams:" + value); },
      };
      sdk.configureHostLimits(prior);
      const replacement: HostLimitBindings = {
        setDefaultRunningDelegates: () => { calls.push("replacement delegates"); },
        setMaxModelStreams: () => { calls.push("replacement streams"); },
      };
      for (const key of keys) {
        for (const invalid of [undefined, null, {}, 1, "setter"]) {
          expect(() => sdk.configureHostLimits({ ...replacement, [key]: invalid } as never)).toThrow(TypeError);
          sdk.setDefaultRunningDelegates(2);
          sdk.setMaxModelStreams(3);
          expect(calls.splice(0)).toEqual(["delegates:2", "streams:3"]);
        }
        const failure = new Error("getter failed");
        const next = Object.defineProperty({ ...replacement }, key, { get() { throw failure; } });
        expect(() => sdk.configureHostLimits(next)).toThrow(failure);
        sdk.setDefaultRunningDelegates(2);
        sdk.setMaxModelStreams(3);
        expect(calls.splice(0)).toEqual(["delegates:2", "streams:3"]);
      }
      const reads = { setDefaultRunningDelegates: 0, setMaxModelStreams: 0 };
      const input = Object.fromEntries(keys.map(key => [key, undefined])) as Record<string, unknown>;
      for (const key of keys) Object.defineProperty(input, key, {
        get() { reads[key]++; return reads[key] === 1 ? prior[key] : undefined; },
      });
      sdk.configureHostLimits(input as unknown as HostLimitBindings);
      expect(reads).toEqual({ setDefaultRunningDelegates: 1, setMaxModelStreams: 1 });
      expect(calls).toEqual([]);
      sdk.configureHostLimits(prior);
      sdk.setMaxModelStreams(7);
      expect(calls).toEqual(["streams:7"]);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test("released host limits change host-owned state and independent copies keep bindings local", async () => {
    const out = mkdtempSync(join(tmpdir(), "plugin-sdk-host-limits-host-"));
    try {
      await runRelease(out, () => {});
      linkCordis(out);
      copyFileSync(join(out, "index.js"), join(out, "independent.js"));
      const sdk = await import(pathToFileURL(join(out, "index.js")).href) as HostLimitSdk;
      const independent = await import(pathToFileURL(join(out, "independent.js")).href) as HostLimitSdk;
      const keys = ["setDefaultRunningDelegates", "setMaxModelStreams"] as const;
      const before = [hostSlots.maxModelStreams(), hostSlots.defaultRunningDelegates()] as const;
      sdk.configureHostLimits({
        setDefaultRunningDelegates: hostSlots.setDefaultRunningDelegates,
        setMaxModelStreams: hostSlots.setMaxModelStreams,
      });
      try {
        sdk.setMaxModelStreams(before[0] + 1);
        sdk.setDefaultRunningDelegates(before[1] + 1);
        expect(hostSlots.maxModelStreams()).toBe(before[0] + 1);
        expect(hostSlots.defaultRunningDelegates()).toBe(before[1] + 1);
        sdk.setMaxModelStreams(undefined);
        sdk.setDefaultRunningDelegates(undefined);
        expect(hostSlots.maxModelStreams()).toBe(hostSlots.DEFAULT_MAX_MODEL_STREAMS);
        expect(hostSlots.defaultRunningDelegates()).toBe(hostSlots.DEFAULT_MAX_RUNNING_DELEGATES);
      } finally {
        hostSlots.setMaxModelStreams(before[0]);
        hostSlots.setDefaultRunningDelegates(before[1]);
      }
      expect(hostSlots.maxModelStreams()).toBe(before[0]);
      expect(hostSlots.defaultRunningDelegates()).toBe(before[1]);
      for (const key of keys) expect(() => independent[key](1)).toThrow("not configured");
      const calls: number[] = [];
      const bindings: HostLimitBindings = {
        setMaxModelStreams: value => { calls.push(value ?? 0); },
        setDefaultRunningDelegates: () => {},
      };
      independent.configureHostLimits(bindings);
      independent.setMaxModelStreams(8);
      const sdkCalls: number[] = [];
      sdk.configureHostLimits({ ...bindings, setMaxModelStreams: value => { sdkCalls.push(value ?? 0); } });
      sdk.setMaxModelStreams(9);
      independent.setMaxModelStreams(10);
      expect(calls).toEqual([8, 10]);
      expect(sdkCalls).toEqual([9]);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test("inlines Wave 4 primitives with Cordis external, without plugins, heavy host runtimes or worker boot", async () => {
    const probe = join(project, "closure-wave4-primitives.ts");
    writeFileSync(
      probe,
      `import { FileExtractionCode,FileExtractionError,FileExtractors,DEFAULT_FILE_LIMITS,bareMediaType,registerWorkerExtractors,workerExtractorFor,asExtractionError,startExtractWorker,OwnerOnly,canConfigureTypes,projectAllowed,MemoryEmbeddingSchema,LocalFileStore,MemoryFileStore,S3FileStore,LocalTraceStore,AiCallErrorKind,aiCallError,AnthropicAuth,parseAnthropicModels,OpenAiDialect,AGENT_START,AGENT_START_MAX,AiRole,AiStopReason,BINDING_SHAPE_CHAT,ChatFinishReason,ReasoningDetailType,AiFileMedium,AiModelSource,AiProviderSchema,AiProviderModelSchema,EMPTY_MODEL_FILES,AiClient,InMemoryCatalogue,AiTurnSchema,modelSettingsOf,multimodalInEmbeddingOut,multimodalInTextOut,textInEmbeddingOut,textInTextOut,OPENAI_BASE_URL,TRANSCRIBE_CPP,OPENAI,OPENROUTER,ANTHROPIC_MESSAGES,GEMINI_GENERATE_CONTENT,ASK_USER_QUESTION,setDefaultRunningDelegates,setMaxModelStreams,ModelsRegistry,ProvidersRegistry,configureHostLimits } from "${scoped("plugin-sdk")}";
console.log(FileExtractionCode,FileExtractionError,FileExtractors,DEFAULT_FILE_LIMITS,bareMediaType,registerWorkerExtractors,workerExtractorFor,asExtractionError,startExtractWorker,OwnerOnly,canConfigureTypes,projectAllowed,MemoryEmbeddingSchema,LocalFileStore,MemoryFileStore,S3FileStore,LocalTraceStore,AiCallErrorKind,aiCallError,AnthropicAuth,parseAnthropicModels,OpenAiDialect,AGENT_START,AGENT_START_MAX,AiRole,AiStopReason,BINDING_SHAPE_CHAT,ChatFinishReason,ReasoningDetailType,AiFileMedium,AiModelSource,AiProviderSchema,AiProviderModelSchema,EMPTY_MODEL_FILES,AiClient,InMemoryCatalogue,AiTurnSchema,modelSettingsOf,multimodalInEmbeddingOut,multimodalInTextOut,textInEmbeddingOut,textInTextOut,OPENAI_BASE_URL,TRANSCRIBE_CPP,OPENAI,OPENROUTER,ANTHROPIC_MESSAGES,GEMINI_GENERATE_CONTENT,ASK_USER_QUESTION,setDefaultRunningDelegates,setMaxModelStreams,ModelsRegistry,ProvidersRegistry,configureHostLimits);
`,
    );
    const bundle = await Bun.build({
      entrypoints: [probe],
      target: "bun",
      format: "esm",
      external: ["@deepseek-ai/cordis"],
    });
    expect(bundle.success).toBe(true);
    const text = await bundle.outputs[0]!.text();
    expect(text).toContain("@deepseek-ai/cordis");
    for (const name of ["FileExtractionCode", "FileExtractionError", "FileExtractors", "startExtractWorker", "LocalFileStore", "LocalTraceStore", "AiCallErrorKind", "AnthropicAuth", "AiRole", "AiProviderSchema", "EMPTY_MODEL_FILES", "AiClient", "InMemoryCatalogue", "ModelsRegistry", "ProvidersRegistry", "configureHostLimits"]) {
      expect(text).toContain(name);
    }
    for (const heavy of ['@aws-sdk','bedrock-runtime','@mikro-orm','MikroORM','packages/storage/src/orm','playwright-core','playwrightDriver','node_modules/electron','from "electron"','packages/kernel/src/Boot.ts','bootHarness','loadPluginsConfig']) {
      expect(text).not.toContain(heavy);
    }
    expect(text).not.toContain('from "@agent-harness/');
  }, SPAWN_TIMEOUT_MS);

  test("Wave 5 authoring contracts are type-only and add no runtime dependency", () => {
    const source = readFileSync(join(SDK_ROOT, "src", "Wave5.ts"), "utf8");
    expect(new Bun.Transpiler({ loader: "ts" }).transformSync(source).trim()).toBe("");
    expect(source).not.toContain('from "@agent-harness/plugin-');
    expect(source).not.toContain('import("@agent-harness/plugin-');
  });

  test("released host limits stay host-injected when the emitted bundle is relocated under plugin-sdk/src/Providers.ts", async () => {
    const out = mkdtempSync(join(tmpdir(), "plugin-sdk-host-limits-relocated-"));
    try {
      await runRelease(out, () => {});
      linkCordis(out);
      const relocated = join(out, "plugin-sdk", "src", "Providers.ts");
      mkdirSync(dirname(relocated), { recursive: true });
      copyFileSync(join(out, "index.js"), relocated);
      const sdk = await import(pathToFileURL(relocated).href) as HostLimitSdk;
      const keys = ["setDefaultRunningDelegates", "setMaxModelStreams"] as const;
      for (const key of keys) expect(() => sdk[key](1)).toThrow("not configured");
      const calls: string[] = [];
      sdk.configureHostLimits({
        setDefaultRunningDelegates: value => { calls.push("delegates:" + value); },
        setMaxModelStreams: value => { calls.push("streams:" + value); },
      });
      sdk.setMaxModelStreams(5);
      sdk.setDefaultRunningDelegates(2);
      expect(calls).toEqual(["streams:5", "delegates:2"]);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test("Wave 6 authoring contracts are type-only and add no runtime dependency", () => {
    const source = readFileSync(join(SDK_ROOT, "src", "Wave6.ts"), "utf8");
    expect(new Bun.Transpiler({ loader: "ts" }).transformSync(source).trim()).toBe("");
    expect(source).not.toContain("@agent-harness/plugin-");
    expect(readFileSync(join(SDK_ROOT, "src", "index.ts"), "utf8")).toContain('export type * from "./Wave6"');
  });

});

describe("the plugin SDK declarations", () => {
  test("are syntactically valid and self-contained", () => {
    const started = Date.now();
    const text = sdkDeclarations(undefined, step => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${step}`));
    // Syntactic validity: the declarations parse as TypeScript.
    expect(new Bun.Transpiler({ loader: "ts" }).transformSync(text)).toEqual(expect.any(String));

    const specifiers = declarationSpecifiers(text);
    // Self-contained: never an engine/private package, only the shared Cordis and public Zod type peers.
    expect(specifiers.filter((spec) => spec.startsWith("@agent-harness/"))).toEqual([]);
    expect(specifiers).toEqual(["zod", "zod/v4/core", "@modelcontextprotocol/sdk/client/index.js", "react", CORDIS, CORDIS]);
  }, 180_000);

  test("declare the public surface: types and default-exportable values", () => {
    const text = sdkDeclarations();
    // Runtime values (present at runtime) and the type-only exports.
    for (const name of [
      "Service",
      "Context",
      "definePlugin",
      "SystemClock",
      "ManualClock",
      "PluginCapability",
      "registerHook",
      "registerAssignmentOptions",
      "assertNever",
      "yamlText",
      "ISSUE_WRITE",
      "IssueState",
      "holdsSecrets",
      "SEARCH_SKIPPED",
      "HookDecisionKind",
      "IClockService",
      "IPlugin",
      "IToolCall",
      "IToolEntry",
      "IHookLookups",
      // Wave 2 authoring surface (types and runtime values).
      "LastGoodSet",
      "LastGoodPhase",
      "watchFiles",
      "AgentScope",
      "AgentDefinition",
      "AgentFileError",
      "AgentInlineSkill",
      "AgentSkillEntry",
      "AgentParsed",
      "parseAgentYaml",
      "checkAgent",
      "agentToYaml",
      "DEFAULT_PROJECT_AGENT",
      "SessionActionErrorCode",
      "TEST_CHAT_MESSAGES_COMMAND",
      "USER_PROMPT_NAME",
      "commandNameMatchesAny",
      "OPERATIONS",
      "OPERATION_PROMPT_IDS",
      "OperationPromptId",
      "AiErrorCode",
      "AiCaller",
      "SkillOrigin",
      "EXTERNAL_SKILL_ORIGINS",
      "ExternalSkillOrigin",
      "SkillReferenceSource",
      "SkillReferenceStatus",
      "syncCall",
      "AiPromptSchema",
      "AiPrompt",
      "ProjectRepoKind",
      "aiSkillInvoke",
      "skillArgumentWords",
      "AiSkillSchema",
      "AiSkill",
      "aiSkillRender",
      "fnmatchCase",
      "ISkillWriterService",
      "SkillWriterScope",
      "IScriptToolsService",
      "Prompts",
      "IProjectTypeEntry",
      "ISkillEntry",
      "IAgentEntry",
      "IPromptEntry",
      "IUserPromptEntry",
      "IUserPromptsWorkspaceService",
      "IWorkspaceUserPrompt",
      "CommandAccess",
      "CommandKind",
      "CommandRequires",
      "CommandOrigin",
      "UserPromptOrigin",
      "CommandArgumentType",
      "CommandValues",
      "ICommandArgument",
      "ICommandEntry",
      "ICommandContext",
      "ICommandOutcome",
      "IClock",
      "IAuthService",
      "ISecretsService",
      "IStorageService",
      "IAuth",
      "IAuthCredential",
      "IAuthRefusal",
      "IAuthResult",
      "IAuthenticator",
      "ITokenLimits",
      "AuthRefusalCode",
      "AuthScope",
      "ISecretProvider",
      "ISecretRedactor",
      "ISecretRef",
      "ISecretScope",
      "ISecretStore",
      "SecretError",
      "SecretErrorCode",
      "SecretScope",
      "SecretRow",
      "SecretMeta",
      "SecretKeyRow",
      "newSecretRow",
      "newSecretKeyRow",
      "newApiTokenRecord",
      "ApiToken",
      "ApiTokenInfo",
      "SessionForbidden",
      "SessionNotFound",
      "SessionRefused",
      "SessionEnv",
      "ISessionUnitOfWork",
      "StorageCapabilities",
      "StorageOptions",
      "IStorage",
      "openStorage",
      "liveClock",
      "modulesOf",
      "AiCallerKind",
      "AiCallerSchema",
      // Wave 4: model catalogue and trace authoring surfaces.
      "IModelEntry",
      "ModelCatalogueErrorCode",
      "AiModelSettings",
      "AiLab",
      "AiLabModel",
      "AiProvider",
      "AiProviderModel",
      "AiPricing",
      "AiPricingOverride",
      "ModelFilePaths",
      "FlatRow",
      "FlatCatalogue",
      "FlatList",
      "PatchedFields",
      "HiddenIds",
      "MergedLayer",
      "UserFields",
      "CatalogueLayer",
      "AiResolvedModel",
      "ModelFiles",
      "FLAT_LISTS",
      "MODEL_LABS_FILE",
      "MODEL_PROVIDERS_FILE",
      "modelFilePaths",
      "readModelFiles",
      "withLocalSpeech",
      "parseModelFiles",
      "enabledProviderModels",
      "mergeUserLayer",
      "normalise",
      "userRowsOf",
      "mergePricing",
      "strictCapabilities",
      "providerModelAddress",
      "BEDROCK_CONVERSE",
      "OLLAMA",
      "IProvenanceRecord",
      "IProvenanceService",
      "Session",
      "SessionTurn",
      "TurnSeparator",
      "SessionMessageUsage",
      "SessionMessageContext",
      "SessionMessage",
      "SessionMemory",
      "SessionJob",
      "SessionApprovalAsk",
      "ISessionTraceUnitOfWork",
      "SessionEventKind",
      "describeSeparator",
      "StreamTurnTraceInput",
      "TraceLine",
      "streamTurnTrace",
      "loadSession",
      "cacheHitRate",
      "sumUsd",
      "aiMessageExtensions",
      "AiExtension",
      "TraceContent",
      "AiMessage",
      "AiAgentEventKind",
      "AiMemoryRecalled",
      "AiContextCompacted",
      "AiMemoryRecalledExtension",
      "AiContextCompactedExtension",
      // Harnesses authoring surface (types and runtime values).
      "IHarnessEntry",
      "HarnessId",
      "HarnessAvailability",
      "HarnessAvailabilityState",
      "SecretResolver",
      "envSecretResolver",
      "AiHarnessCapabilities",
      "aiHarnessCapabilities",
      "AiBudgetDimension",
      "AiHarnessOutcome",
      "AiCallError",
      "AiAgentContext",
      "IAiHarnessServices",
      "AiHarnessEnd",
      "AiHarnessSignal",
      "IAiHarness",
      "AiHarnessFactory",
      "AiHarnessEntry",
      "AiHarnessRegistry",
      "failedEnd",
      "CLAUDE_CODE_CAPABILITIES",
      "CLI_CAPABILITIES",
      "CODEX_CAPABILITIES",
      "INTERNAL_HARNESS_NAME",
      "INTERNAL_HARNESS_CAPABILITIES",
      "IAiCliBinding",
      "ClaudeCodeBinding",
      "CodexBinding",
      "PiBinding",
      "HarnessProbe",
      "HarnessProbeOptions",
      "CodexModelRouteKind",
      "CodexModelRoute",
      "nativeCodexModelId",
      "AcpInitializeParams",
      "AcpInitializeResult",
      "AcpDialect",
      "ANTIGRAVITY_DIALECT",
      "GROK_DIALECT",
      "antigravityDialect",
      "AntigravityRuntime",
      "antigravityRuntime",
      "CodexRuntime",
      "codexRuntime",
      "AcpHarnessOptions",
      "AcpHarness",
      "AiHarnessProfile",
      "CliHarnessOptions",
      "CliHarness",
      "CodexAppServerHarness",
      "FileUnitKind",
      "FileLimitName",
      "IFileUnit",
      "IExtraction",
      "IFileInput",
      "IFileLimits",
      "IFileExtractorsOptions",
      "IFileExtractor",
      "IExtractorWorkerSpec",
      "FileExtractionCode",
      "FileExtractionError",
      "FileExtractors",
      "DEFAULT_FILE_LIMITS",
      "bareMediaType",
      "registerWorkerExtractors",
      "workerExtractorFor",
      "asExtractionError",
      "startExtractWorker",
      "IEmbeddingService",
      "IAccessService",
      "IScreenService",
      "ITraceStoreService",
      "IFilesService",
      "IExtractorsService",
      "ITenantService",
      "IProviderEntry",
      "LocalTranscriber",
      "LocalAvailability",
      "LocalTranscribeOptions",
      "AiCallErrorKind",
      "aiCallError",
      "AnthropicAuth",
      "parseAnthropicModels",
      "DiscoveredAnthropicModel",
      "DiscoveredModelCache",
      "OpenAiDialect",
      "AGENT_START",
      "AGENT_START_MAX",
      "IAccessPolicy",
      "OwnerOnly",
      "canConfigureTypes",
      "projectAllowed",
      "Visibility",
      "ProjectAction",
      "SessionMembership",
      "Project",
      "MemoryEmbedding",
      "MemoryEmbeddingSchema",
      "IFileStore",
      "IFileRange",
      "IFilePutInput",
      "IStoredBlob",
      "LocalFileStoreOptions",
      "S3FileStoreOptions",
      "MemoryFileStore",
      "LocalFileStore",
      "S3FileStore",
      "ITraceStore",
      "TraceSettings",
      "LocalTraceStore",
      "AiRole",
      "AiStopReason",
      "BINDING_SHAPE_CHAT",
      "ChatFinishReason",
      "ReasoningDetailType",
      "AiFileMedium",
      "AiModelSource",
      "AiProviderSchema",
      "AiProviderModelSchema",
      "EMPTY_MODEL_FILES",
      "AiClient",
      "InMemoryCatalogue",
      "AiTurnSchema",
      "modelSettingsOf",
      "multimodalInEmbeddingOut",
      "multimodalInTextOut",
      "textInEmbeddingOut",
      "textInTextOut",
      "OPENAI_BASE_URL",
      "TRANSCRIBE_CPP",
      "OPENAI",
      "OPENROUTER",
      "ANTHROPIC_MESSAGES",
      "GEMINI_GENERATE_CONTENT",
      "BindingDeps",
      "IAiBinding",
      "ChatRoute",
      "ChatStreamItem",
      "EmbedRequest",
      "ChatRequest",
      "ChatResult",
      "ChatStreamChunk",
      "AiTurn",
      "Describe",
      "Discover",
      "IAiCatalogue",
      "MetadataRefresh",
      "ModelMetadataDiscovery",
      "ASK_USER_QUESTION",
      "ModelsRegistry",
      "ProvidersRegistry",
      "HostLimitBindings",
      "configureHostLimits",
      "setDefaultRunningDelegates",
      "setMaxModelStreams",
      "AgentAssignment",
      "AgentAssignmentHost",
      "AgentTerminalPort",
      "AiApprovalDuration",
      "AiToolAccess",
      "AiToolApproval",
      "AiToolCompleted",
      "AiToolContext",
      "AiToolDeclaration",
      "AiToolDeferred",
      "AiToolError",
      "AiToolErrorKind",
      "AiToolFailed",
      "AiToolFunction",
      "AiToolInvocation",
      "AiToolInvocationInput",
      "AiToolList",
      "AiToolOptions",
      "AiToolOutcome",
      "AiToolProvenance",
      "AiToolSpec",
      "AiUnaskedCall",
      "AssignmentTalkToolsInit",
      "BuiltinTool",
      "DataHostBindings",
      "EmbeddingCounts",
      "EmbeddingProfile",
      "FileStoreError",
      "FileToolsInit",
      "IAiToolRuntime",
      "IDataService",
      "IDataUnitOfWork",
      "IPluginDataDeclaration",
      "IPluginDataRepository",
      "IPluginReactionRepository",
      "IPluginTableRepository",
      "IPluginVectorRepository",
      "IssueToolsInit",
      "LookupUnit",
      "MemoryAccessSpec",
      "MemoryScope",
      "PluginChangeEvent",
      "PluginCollectionManifest",
      "PluginCollectionRecord",
      "PluginDataApi",
      "PluginDataCollectionKey",
      "PluginDataEventKind",
      "PluginDataField",
      "PluginDataFieldType",
      "PluginDataFile",
      "PluginDataFilter",
      "PluginDataFilterError",
      "PluginDataFilterLeaf",
      "PluginDataFilterOp",
      "PluginDataFilterParse",
      "PluginDataKey",
      "PluginDataLifecycle",
      "PluginDataLifecycleEvent",
      "PluginDataLimits",
      "PluginDataManifestError",
      "PluginDataOrder",
      "PluginDataOrderDirection",
      "PluginDataPage",
      "PluginDataParseResult",
      "PluginDataQuery",
      "PluginDataRecordError",
      "PluginDataScalar",
      "PluginDataScope",
      "PluginDataState",
      "PluginDataTier",
      "PluginDataTransition",
      "PluginDataValidation",
      "PluginDataVector",
      "PluginDataVectorEvent",
      "PluginDataVectorEventKind",
      "PluginDataVectorLifecycle",
      "PluginDataVectorMetric",
      "PluginDataVectorSpec",
      "PluginDataVectorState",
      "PluginDataVectorTransition",
      "PluginEventRecord",
      "PluginFileRecord",
      "PluginMigrationRecord",
      "PluginReactionAction",
      "PluginReactionBinding",
      "PluginReactionDelivery",
      "PluginReactionDeliveryEvent",
      "PluginReactionDeliveryEventKind",
      "PluginReactionDeliveryRecord",
      "PluginReactionDeliveryState",
      "PluginReactionFilter",
      "PluginReactionInput",
      "PluginReactionPolicy",
      "PluginReactionRecord",
      "PluginReactionRetry",
      "PluginRecord",
      "PluginServiceBindings",
      "PluginTableSpec",
      "PluginUnembedded",
      "PluginVectorCapabilities",
      "PluginVectorHit",
      "PluginVectorNearest",
      "PluginVectorQuery",
      "PluginVectorRecord",
      "PluginVectorScope",
      "PluginVectorStateRecord",
      "PluginWriteMeta",
      "ProcessListener",
      "SchemaValidator",
      "SearchToolsInit",
      "SessionConflict",
      "ShellKind",
      "ShellSpec",
      "TaskCheckout",
      "TimerToolsInit",
      "ToolCallContext",
      "ToolsHostBindings",
      "WorkspaceFolder",
      "WorktreeToolsInit",
      "AgentHostBindings",
      "AiAgent",
      "AiAgentConfigInput",
      "AiAgentEvent",
      "AiAgentOptions",
      "AiApprover",
      "AiEventSink",
      "AiGraph",
      "AiOwnTools",
      "AiTokenCounter",
      "AiToolFailure",
      "AiToolUnion",
      "AiTurnNotes",
      "ApplyCheckpoints",
      "Compact",
      "HarnessRouter",
      "HookEventName",
      "HookKind",
      "HostedTool",
      "IAiMcpTransport",
      "IAiRedactor",
      "IBindingProviderEntry",
      "IPromptSource",
      "IResolvedModel",
      "IRoutedHarness",
      "ISkillFolderEntry",
      "LocalRuntime",
      "McpHostBindings",
      "McpLoading",
      "McpRuntime",
      "RunRequest",
      "RunResult",
      "ScreenedRuntime",
      "ScriptToolListing",
      "ScriptToolsHostBindings",
      "ScriptToolTrust",
      "AiServeTools",
      "IAiServedTools",
      "ServeOptions",
      "TurnToolRow",
      "TurnToolsQuery",
      "TurnToolsResult",
      "VersionSource",
    ]) {
      expect(text).toContain(name);
    }
    expect(text).toContain(`export { Service, Context } from "${CORDIS}"`);
    expect(text).toContain("export declare function definePlugin");
    expect(text).toContain("export declare class SystemClock");
    expect(text).toContain("export declare class ManualClock");
    expect(text).toContain("export interface IClockService");
    expect(text).toContain("export declare const PluginCapability");
    expect(text).toContain("export declare function registerHook");
    expect(text).toContain("export declare function registerAssignmentOptions");
    expect(text).toContain("export declare function assertNever");
    expect(text).toContain("export declare function yamlText");
    expect(text).toContain("export declare const ISSUE_WRITE");
    expect(text).toContain("export declare const IssueState");
    expect(text).toContain("export type IssueState");
    expect(text).toContain("export declare function holdsSecrets");
    expect(text).toContain("export declare const SEARCH_SKIPPED");
    expect(text).toContain("export declare const HookDecisionKind");
    expect(text).toContain("export type HookDecisionKind");
    expect(text).toContain("export interface IPlugin");
    expect(text).toContain("export interface IToolCall");
    expect(text).toContain("export interface IToolEntry");
    expect(text).toContain("export interface IHookLookups");
    // Wave 2: the registry Context augmentation, the operations table and the
    // operation prompts namespace.
    expect(text).toContain("projectTypes: Registry<IProjectTypeEntry>");
    expect(text).toContain("userPromptsWorkspace: IUserPromptsWorkspaceService");
    expect(text).toContain("export declare const OPERATIONS");
    expect(text).toContain("export declare const OPERATION_PROMPT_IDS");
    expect(text).toContain("export declare const Prompts");
    expect(text).toContain("systemOf(chosenPrompt");
    expect(text).toContain("export declare function parseAgentYaml");
    expect(text).toContain("export declare function aiSkillInvoke");
    expect(text).toContain("export interface IAuthCredential");
    expect(text).toContain("export declare class SecretError");
    expect(text).toContain("export interface IStorage");
    expect(text).toContain("export declare function openStorage");
    expect(text).toContain("export declare function liveClock");
    expect(text).toContain("AiCallerKind");
    expect(text).toContain("models: Registry<IModelEntry>");
    expect(text).toContain("provenance/recorded");
    expect(text).toContain("export declare const MODEL_LABS_FILE");
    expect(text).toContain("export interface ModelFiles");
    expect(text).toContain("export declare const SessionEventKind");
    expect(text).toContain("export declare function streamTurnTrace");
    expect(text).toContain("export declare const AiAgentEventKind");
    expect(text).toContain("AiMemoryRecalledExtension");
    expect(text).toContain("readonly providers: Registry<IProviderEntry>");
    expect(text).toContain("readonly tenant: ITenantService");
    expect(text).toContain("readonly extractors: IExtractorsService");
    expect(text).toContain("readonly access: IAccessService");
    expect(text).toContain("readonly localTranscriber: LocalTranscriber");
    expect(text).toContain("export interface HostLimitBindings");
    expect(text).toContain("export declare function configureHostLimits(bindings: HostLimitBindings): void");
    expect(text).toContain("export declare function startExtractWorker(): void");
    expect(text).toContain("export declare class FileExtractors");
    expect(text).toContain("export declare class LocalFileStore");
    expect(text).toContain("export declare class S3FileStore");
    expect(text).toContain("export declare class LocalTraceStore");
    expect(text).toContain("export type AiClient = ProviderSdkTypes.");
    expect(text).toContain("export declare class ModelsRegistry");
    expect(text).toContain("export declare class ProvidersRegistry");
    expect(text).toContain("export type DataHostBindings = Wave5SdkTypes.");
    expect(text).toContain("export type ToolsHostBindings = Wave5SdkTypes.");
    expect(text).toContain("export type PluginServiceBindings = Wave5SdkTypes.");
    expect(text).toContain("export type IDataUnitOfWork = Wave5SdkTypes.");
    expect(text).toContain("export type IPluginDataDeclaration = Wave5SdkTypes.");
    expect(text).toContain("readonly data: IDataService;");
    expect(text).toContain("readonly clock: IClockService;");
    expect(text).toContain('import type * as Zod from "zod";');
    expect(text).toContain('import type * as ZodCore from "zod/v4/core";');
    expect(text).toContain('import type { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";');
    expect(text).toContain("export type AgentHostBindings = Wave6SdkTypes.");
    expect(text).toContain("export type McpHostBindings = Wave6SdkTypes.");
    expect(text).toContain("export type ScriptToolsHostBindings = Wave6SdkTypes.");
    expect(text).toContain("readonly createToolInputValidator: () => (schema: object) => (input: unknown) => string | undefined;");
    expect(text).toContain("turnTools: Registry<");
    expect(text).toContain("versions: Wave6SdkTypes.");
  });

  test("emitted declarations strictly type the Wave 5 Data and Tools contracts", async () => {
    const out = mkdtempSync(join(tmpdir(), "plugin-sdk-wave5-types-"));
    try {
      await runRelease(out, () => {});
      linkCordis(out);
      const file = join(out, "consumer.ts");
      writeFileSync(file, `import type {
  IDataUnitOfWork, PluginCollectionManifest, PluginDataLifecycle,
  PluginDataLifecycleEvent, PluginDataVectorMetric, PluginDataFilter,
  PluginDataKey, DataHostBindings, ToolsHostBindings, IPluginReactionRepository,
  IAiToolRuntime, AiToolInvocation, AiToolOutcome, AiToolSpec, PluginMigrationRecord,
} from "./index";
import { z } from "zod";
import { definePlugin } from "./index";
declare const data: DataHostBindings;
declare const tools: ToolsHostBindings;
declare const uow: IDataUnitOfWork;
declare const reactions: IPluginReactionRepository;
definePlugin({ name: "data-consumer", inject: ["data"], data: { collections: ["notes"], vectors: true }, apply(ctx) { void ctx.data.collection("fixture", {}); } });
declare const fullUnit: import("./index").ISessionUnitOfWork;
fullUnit.pluginData.count([]);
// @ts-expect-error data repositories on the shared unit retain their methods
fullUnit.pluginVectors.invented();
const key: PluginDataKey = { tenant: "tenant", plugin: "fixture", collection: "notes", scopeKind: "user", scopeId: "person" };
uow.pluginData.update(key, "id", { text: "hello" }, 1);
// @ts-expect-error optimistic versions remain numeric
uow.pluginData.update(key, "id", {}, "stale");
// @ts-expect-error repositories expose their real methods
uow.pluginVectors.nonexistent();
const metric: PluginDataVectorMetric = "cosine";
// @ts-expect-error vector metric remains a closed union
const badMetric: PluginDataVectorMetric = "invented";
const filter: PluginDataFilter = { field: "text", op: "prefix", type: "text", value: "hi" };
// @ts-expect-error filter operators remain closed
const badFilter: PluginDataFilter = { field: "text", op: "invented", type: "text" };
const lifecycle: PluginDataLifecycle = { state: "removed" };
// @ts-expect-error active collections carry a serving version
const badLifecycle: PluginDataLifecycle = { state: "active" };
declare const event: PluginDataLifecycleEvent;
data.transitionCollection(lifecycle, event);
// @ts-expect-error invalid lifecycle event kind
data.transitionCollection(lifecycle, { kind: "invented" });
declare const manifest: PluginCollectionManifest;
data.createSchemaValidator().validateRecord("fixture", manifest, {});
const parsed = data.parsePluginCollection({}, "fixture");
if (parsed.ok) { const version: number = parsed.manifest.schema_version; }
const declaration = tools.tool({ name: "echo", input: z.object({ count: z.number() }), run: input => {
  const count: number = input.count;
  // @ts-expect-error schema inference preserves numeric fields
  const text: string = input.count;
  return count;
} });
tools.localRuntime(declaration);
new data.SessionConflict("invalid_input", "fixture");
const runtime: IAiToolRuntime = tools.builtinTools(".", { tools: ["bash"] });
// @ts-expect-error builtin identifiers remain closed
tools.builtinTools(".", { tools: ["invented"] });
declare const spec: AiToolSpec;
const seconds: number = spec.timeoutSeconds;
declare const invocation: AiToolInvocation;
runtime.invoke(invocation).then(outcome => {
  if (outcome.kind === "completed") { const output: string = outcome.output; }
  if (outcome.kind === "failed") { const retry: boolean = outcome.error.retryable; }
  if (outcome.kind === "deferred") { const deadline: Date = outcome.deadline; }
});
// @ts-expect-error completed tool output remains text
const badOutcome: AiToolOutcome = { kind: "completed", output: 42, provenance: null, files: [] };
// @ts-expect-error invocation inputs remain structured
runtime.invoke("invented");
declare const migration: PluginMigrationRecord;
const migrationVersion: number = migration.version;
void migrationVersion;
// @ts-expect-error reaction repository keeps its current method arities
reactions.listDeliveries("id", "invented");
`);
      const program = ts.createProgram([file], {
        noEmit: true,
        strict: true,
        skipLibCheck: false,
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.Preserve,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        types: ["bun"],
        typeRoots: [join(ROOT, "node_modules/@types")],
      });
      const diagnostics = ts.getPreEmitDiagnostics(program);
      const output = ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCurrentDirectory: () => ROOT,
        getCanonicalFileName: file => file,
        getNewLine: () => String.fromCharCode(10),
      });
      expect(diagnostics, output).toHaveLength(0);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 120_000);

  test("release metadata declares every external declaration dependency and resolves without hoisted fallback", async () => {
    const out = mkdtempSync(join(tmpdir(), "plugin-sdk-release-peers-"));
    try {
      await runRelease(out, () => {});
      const manifest = JSON.parse(readFileSync(join(out, "package.json"), "utf8")) as { peerDependencies?: Record<string, string>; dependencies?: Record<string, string> };
      const peers = manifest.peerDependencies ?? {};
      const dependencies = manifest.dependencies ?? {};
      const declaration = readFileSync(join(out, SDK_DECLARATION_FILE), "utf8");
      const external = declarationSpecifiers(declaration).filter(spec => !spec.startsWith("node:") && !spec.startsWith("bun:"));
      const packages = [...new Set(external.map(spec => spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]!))].sort();
      expect(packages).toEqual(["@deepseek-ai/cordis", "@modelcontextprotocol/sdk", "react", "zod"]);
      for (const pkg of packages) {
        const declared = pkg === "react" ? dependencies["@types/react"] : peers[pkg];
        expect(declared, `release metadata declares ${pkg}`).toBeDefined();
      }
      for (const pkg of packages) {
        if (pkg === "react") {
          const target = join(ROOT, "node_modules", "@types", "react");
          expect(existsSync(target), "installed @types/react").toBe(true);
          mkdirSync(join(out, "node_modules", "@types"), { recursive: true });
          symlinkSync(target, join(out, "node_modules", "@types", "react"), process.platform === "win32" ? "junction" : "dir");
          const runtime = join(ROOT, "node_modules", "react");
          if (existsSync(runtime)) symlinkSync(runtime, join(out, "node_modules", "react"), process.platform === "win32" ? "junction" : "dir");
          continue;
        }
        const target = join(ROOT, "node_modules", ...pkg.split("/"));
        expect(existsSync(target), `installed peer ${pkg}`).toBe(true);
        mkdirSync(dirname(join(out, "node_modules", pkg)), { recursive: true });
        symlinkSync(target, join(out, "node_modules", pkg), process.platform === "win32" ? "junction" : "dir");
      }
      const file = join(out, "peers-consumer.ts");
      writeFileSync(file, `import type { AgentHostBindings, McpHostBindings, ScriptToolsHostBindings, DataHostBindings, ToolsHostBindings, RunRequest, AiAgent, IAiMcpTransport } from "./index";
declare const agent: AgentHostBindings; declare const mcp: McpHostBindings; declare const scripts: ScriptToolsHostBindings;
declare const data: DataHostBindings; declare const tools: ToolsHostBindings; declare const request: RunRequest;
declare const agentInstance: AiAgent; declare const transport: IAiMcpTransport;
void agent; void mcp; void scripts; void data; void tools; void request; void agentInstance; void transport;
`);
      const program = ts.createProgram([file], {
        noEmit: true, strict: true, skipLibCheck: false, target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler,
        types: ["bun"], typeRoots: [join(ROOT, "node_modules/@types")],
      });
      const diagnostics = ts.getPreEmitDiagnostics(program);
      const output = ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCurrentDirectory: () => ROOT, getCanonicalFileName: file => file, getNewLine: () => String.fromCharCode(10),
      });
      expect(diagnostics, output).toHaveLength(0);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test("emitted declarations strictly type the Wave 6 Agent, MCP and Script Tools contracts", async () => {
    const out = mkdtempSync(join(tmpdir(), "plugin-sdk-wave6-types-"));
    try {
      await runRelease(out, () => {});
      linkCordis(out);
      const file = join(out, "consumer.ts");
      writeFileSync(file, `import type {
  AgentHostBindings, McpHostBindings, ScriptToolsHostBindings, IAiToolRuntime,
  RunRequest, RunResult, AiAgentConfigInput, AiAgent, AiGraph, AiEventSink,
  AiToolSpec, AiToolError, IToolEntry, HarnessRouter, ISkillFolderEntry, IAiRedactor, IAiMcpTransport,
  IAiHarnessServices, AiServeTools, IAiServedTools, ServeOptions,
} from "./index";
import { Context, AiAgentEventKind, OPERATIONS, definePlugin } from "./index";
import { z } from "zod";
declare const host: AgentHostBindings;
declare const mcp: McpHostBindings;
declare const scripts: ScriptToolsHostBindings;
declare const runtime: IAiToolRuntime;
declare const ctx: Context;
const compaction = host.operationSettings(undefined, OPERATIONS["compaction.context"].id);
const keepRecent: number | undefined = compaction.options.keep_recent_turns;
// @ts-expect-error operation-specific options do not accept arbitrary fields
compaction.options.invented;
// @ts-expect-error a different operation ID cannot be assigned
const wrongOperation: "title.generate" = OPERATIONS["compaction.context"].id;
definePlugin({ name: "script-tools-fixture", inject: ["turnTools"], apply(context) {
  context.turnTools.register("fixture", { factory: (session, services, signal) => ({ tools: runtime }) }, context);
  // @ts-expect-error factories must return a tool runtime
  context.turnTools.register("bad", { factory: () => ({ tools: 42 }) }, context);
} });
// @ts-expect-error service injection still rejects unknown keys
definePlugin({ name: "bad-service", inject: ["inventedService"], apply() {} });
const settings = host.AiAgentConfigSchema.parse({} as AiAgentConfigInput);
const agentStart: "agent_start" = host.AGENT_START;
// @ts-expect-error host constants retain their original literal type
const wrongAgentStart: "invented" = host.AGENT_START;
const graph: AiGraph = host.defaultGraph().before(host.GENERATE, new host.Compact({
  overRatio: host.OVER_RATIO, keepRecentTurns: host.KEEP_RECENT_TURNS,
  keepRecentBatches: host.KEEP_RECENT_BATCHES, applyCheckpoints: host.APPLY_CHECKPOINTS.OnThreshold,
})).named("wave6");
const client = host.registryClient(ctx);
const agent: AiAgent = new host.AiAgent("fixture", { model: "fixture/model", client, graph });
const sink: AiEventSink = event => {
  if (event.kind === AiAgentEventKind.ModelRequested) { const address: string = event.address; }
};
agent.onEvent(sink);
declare const services: IAiHarnessServices;
const serveTools: AiServeTools | null | undefined = services.serveTools;
if (serveTools) {
  const serveOptions: ServeOptions = { name: "fixture", tools: [], call: async () => host.aiToolCompleted("ok") };
  const served: Promise<IAiServedTools> = serveTools(serveOptions);
  const stop: Promise<void> = served.then(value => value.stop());
  // @ts-expect-error a tool endpoint needs the call handler
  serveTools({ name: "fixture", tools: [] });
  // @ts-expect-error serve result retains endpoint and stop
  const invalidServe: IAiServedTools = { stop: async () => {} };
  // @ts-expect-error host callback returns the served endpoint
  const invalidServer: AiServeTools = async () => ({ stop: async () => {} });
  void stop; void invalidServe; void invalidServer;
}
const provider: string = host.resolveModel(ctx, "fixture/model").providerId;
const checkToolInput = host.createToolInputValidator()({ type: "object" });
const problem: string | undefined = checkToolInput({});
// @ts-expect-error validator reports a string or undefined
const wrongProblem: number = checkToolInput({});
const findVersion = ctx.get("versions");
declare const redactor: IAiRedactor;
const screened: IAiToolRuntime = new host.ScreenedRuntime(runtime, redactor);
const union: IAiToolRuntime = new host.AiToolUnion([runtime]);
const own: IAiToolRuntime = new scripts.AiOwnTools(runtime, [runtime]);
const local: IAiToolRuntime = mcp.LocalRuntime.of({});
const declared = new mcp.LocalRuntime();
declared.tool({ name: "fixture", input: z.object({ count: z.number() }), run: input => {
  const count: number = input.count;
  // @ts-expect-error tool schema inference remains precise
  const bad: string = input.count;
  return String(count);
} });
// @ts-expect-error graph node remains typed
host.defaultGraph().before(host.GENERATE, 42);
// @ts-expect-error agent options retain required model
new host.AiAgent("fixture", {});
declare const spec: AiToolSpec;
const hosted: IAiToolRuntime = new scripts.HostedTool(spec, async (input, caller, where) => {
  const signal: AbortSignal = where.signal;
  return "answer";
});
const parsed: AiToolSpec = scripts.AiToolSpecSchema.parse({});
const schema: z.ZodType<AiToolSpec> = scripts.AiToolSpecSchema;
// @ts-expect-error schema retains its parse argument
scripts.AiToolSpecSchema.parse();
declare const error: AiToolError;
const failed: Error & { readonly error: AiToolError } = new host.ToolCallFailed(error);
const entry: IToolEntry = mcp.runtimeToolEntry(runtime, spec, { access: "read" });
mcp.registerRuntime(ctx, runtime, "mcp:", name => ({ description: name }));
// @ts-expect-error registry entry access remains closed
mcp.runtimeToolEntry(runtime, spec, { access: "invented" });
const transport: IAiMcpTransport = mcp.mcpHttp("https://example.invalid");
const stdio: IAiMcpTransport = mcp.mcpStdio(["fixture"], { env: {} });
const remote: IAiToolRuntime = new mcp.McpRuntime("fixture", transport, { trustAnnotations: true });
transport.open().then(async session => { await session.client.listTools(); await session.close(); });
// @ts-expect-error public MCP client methods remain typed
transport.open().then(session => session.client.listTools({ cursor: 42 }));
declare const request: RunRequest;
const run: Promise<RunResult> = scripts.runScript(request);
declare const result: RunResult;
if (result.status === "finished") { const text: string = result.text; }
// @ts-expect-error runner result discriminant remains closed
const bad: RunResult = { status: "invented" };
scripts.registerTurnTools(ctx, { id: "fixture", factory: session => ({ tools: runtime }) });
declare const router: HarnessRouter;
router.harnessFor("fixture", { model: "fixture/model" });
const routeId: string = router.route("fixture").id;
declare const folder: ISkillFolderEntry;
const directory: string = folder.directory;
// @ts-expect-error structural skill folder preserves its origin union
const origin: ISkillFolderEntry["origin"] = "invented";
void keepRecent; void wrongOperation; void settings; void agentStart; void wrongAgentStart; void provider;
void problem; void wrongProblem; void findVersion; void screened; void union; void own; void local; void declared;
void hosted; void parsed; void schema; void failed; void entry; void stdio; void remote; void run; void result;
void bad; void routeId; void directory; void origin; void serveTools;

`);
      const program = ts.createProgram([file], {
        noEmit: true, strict: true, skipLibCheck: false, target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler,
        types: ["bun"], typeRoots: [join(ROOT, "node_modules/@types")],
      });
      const diagnostics = ts.getPreEmitDiagnostics(program);
      const output = ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCurrentDirectory: () => ROOT, getCanonicalFileName: file => file, getNewLine: () => String.fromCharCode(10),
      });
      expect(diagnostics, output).toHaveLength(0);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 120_000);

  test("emitted declarations strictly type HostLimitBindings and reject invalid callbacks", async () => {
    const out = mkdtempSync(join(tmpdir(), "plugin-sdk-host-limits-types-"));
    try {
      await runRelease(out, () => {});
      linkCordis(out);
      const file = join(out, "consumer.ts");
      writeFileSync(file, `import { configureHostLimits, setDefaultRunningDelegates, setMaxModelStreams } from "./index";
import type { HostLimitBindings } from "./index";
const bindings: HostLimitBindings = { setDefaultRunningDelegates, setMaxModelStreams };
configureHostLimits(bindings);
setMaxModelStreams(undefined);
setDefaultRunningDelegates(3);
// @ts-expect-error both setters must be configured together
configureHostLimits({ setMaxModelStreams });
// @ts-expect-error setter must be callable
configureHostLimits({ ...bindings, setMaxModelStreams: 1 });
// @ts-expect-error setters retain numeric limit input
configureHostLimits({ ...bindings, setDefaultRunningDelegates: (limit: string) => {} });
// @ts-expect-error existing public API still rejects nonnumeric limits
setMaxModelStreams("3");
`);
      const program = ts.createProgram([file], {
        noEmit: true,
        strict: true,
        skipLibCheck: false,
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.Preserve,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        types: ["bun"],
        typeRoots: [join(ROOT, "node_modules/@types")],
      });
      const diagnostics = ts.getPreEmitDiagnostics(program);
      const output = ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCurrentDirectory: () => ROOT,
        getCanonicalFileName: file => file,
        getNewLine: () => String.fromCharCode(10),
      });
      expect(diagnostics, output).toHaveLength(0);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test("release metafile inspection rejects forbidden runtime inputs", () => {
    const problems = sdkBuildInputProblemsFromMetafile({
      inputs: {
        "packages/plugin-sdk/src/index.ts": {},
        "packages/agent/src/tools/Local.ts": {},
        "node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js": {},
        "packages/host/src/browser/Relay.ts": {},
        "packages/plugin-data/src/DataService.ts": {},
      },
    });
    expect(problems.map((problem) => problem.split(":")[0]).sort()).toEqual([
      "host agent/tool runtime",
      "host device/browser runtime",
      "MCP client implementation",
      "plugin implementation",
    ].sort());
    expect(problems.join("\n")).toContain("packages/agent/src/tools/Local.ts");
    expect(problems.join("\n")).toContain("@modelcontextprotocol/sdk");
    expect(sdkBuildInputProblemsFromMetafile(undefined)).toEqual(["Bun.build produced no metafile inputs; SDK isolation cannot be verified"]);
  });

  test("release writes declarations and a types + default exports map", async () => {
    const out = mkdtempSync(join(tmpdir(), "plugin-sdk-release-"));
    try {
      await runRelease(out, () => {});
      const manifest = JSON.parse(readFileSync(join(out, "package.json"), "utf8"));
      expect(manifest.exports["."]).toEqual({ types: `./${SDK_DECLARATION_FILE}`, default: "./index.js" });
      expect(readFileSync(join(out, SDK_DECLARATION_FILE), "utf8")).toBe(sdkDeclarations());
      expect(existsSync(join(out, "index.js"))).toBe(true);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test("the released runtime imports only Cordis and Node builtins and exports the harness surface", async () => {
    const out = mkdtempSync(join(tmpdir(), "plugin-sdk-release-imports-"));
    try {
      await runRelease(out, () => {});
      mkdirSync(join(out, "node_modules", "@deepseek-ai"), { recursive: true });
      symlinkSync(join(ROOT, "node_modules", "@deepseek-ai", "cordis"), join(out, "node_modules", "@deepseek-ai", "cordis"), process.platform === "win32" ? "junction" : "dir");
      const text = readFileSync(join(out, "index.js"), "utf8");
      const specifiers = [...text.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:[^;\n]*?\sfrom\s+)?["']([^"']+)["']/g)].map((match) => match[1]!);
      const external = [...new Set(specifiers.filter((specifier) => !specifier.startsWith("node:") && !specifier.startsWith("bun:") && !builtinModules.includes(specifier)))].sort();
      expect(external).toEqual([CORDIS]);
      expect(text.split(/\r?\n/).filter((line) => new RegExp(`from\\s+["']@${HARNESS_NAME}/`).test(line))).toEqual([]);
      const probe = join(out, "probe.mjs");
      const importPath = join(out, "index.js").replaceAll("\\", "/");
      writeFileSync(
        probe,
        `const calls = [];\n` +
          `const realSpawn = Bun.spawn, realSpawnSync = Bun.spawnSync;\n` +
          `Bun.spawn = (...args) => { calls.push(String(args[0])); return realSpawn.apply(Bun, args); };\n` +
          `Bun.spawnSync = (...args) => { calls.push(String(args[0])); return realSpawnSync.apply(Bun, args); };\n` +
          `const before = globalThis.onmessage;
` +
          `const mod = await import("${importPath}");\n` +
          `console.log(JSON.stringify({ keys: Object.keys(mod).length, calls, workerHandlerChanged: before !== globalThis.onmessage }));\n`,
      );
      const loaded = Bun.spawnSync([process.execPath, probe], { cwd: out, timeout: 30000, stdout: "pipe", stderr: "pipe" });
      expect(loaded.stderr.toString()).toBe("");
      const summary = JSON.parse(loaded.stdout.toString().trim()) as { keys: number; calls: string[]; workerHandlerChanged: boolean };
      expect(summary.keys).toBeGreaterThan(0);
      expect(summary.calls).toEqual([]);
      expect(summary.workerHandlerChanged).toBe(false);
      const runtime = await import(join(out, "index.js"));
      for (const name of [
        "HarnessId",
        "HarnessAvailability",
        "HarnessProbe",
        "AiHarnessRegistry",
        "CliHarness",
        "CLAUDE_CODE_CAPABILITIES",
        "CLI_CAPABILITIES",
        "CODEX_CAPABILITIES",
        "ClaudeCodeBinding",
        "CodexBinding",
        "PiBinding",
        "AcpHarness",
        "ANTIGRAVITY_DIALECT",
        "GROK_DIALECT",
        "antigravityDialect",
        "antigravityRuntime",
        "codexRuntime",
        "CodexAppServerHarness",
        "CodexModelRouteKind",
        "nativeCodexModelId",
        "aiHarnessCapabilities",
        "failedEnd",
        "INTERNAL_HARNESS_NAME",
        "INTERNAL_HARNESS_CAPABILITIES",
        "envSecretResolver",
        "FileExtractionCode",
        "FileExtractionError",
        "FileExtractors",
        "DEFAULT_FILE_LIMITS",
        "bareMediaType",
        "registerWorkerExtractors",
        "workerExtractorFor",
        "asExtractionError",
        "startExtractWorker",
        "OwnerOnly",
        "canConfigureTypes",
        "projectAllowed",
        "MemoryEmbeddingSchema",
        "LocalFileStore",
        "MemoryFileStore",
        "S3FileStore",
        "LocalTraceStore",
        "AiCallErrorKind",
        "aiCallError",
        "AnthropicAuth",
        "parseAnthropicModels",
        "OpenAiDialect",
        "AGENT_START",
        "AGENT_START_MAX",
        "AiRole",
        "AiStopReason",
        "BINDING_SHAPE_CHAT",
        "ChatFinishReason",
        "ReasoningDetailType",
        "AiFileMedium",
        "AiModelSource",
        "AiProviderSchema",
        "AiProviderModelSchema",
        "EMPTY_MODEL_FILES",
        "AiClient",
        "InMemoryCatalogue",
        "AiTurnSchema",
        "modelSettingsOf",
        "multimodalInEmbeddingOut",
        "multimodalInTextOut",
        "textInEmbeddingOut",
        "textInTextOut",
        "OPENAI_BASE_URL",
        "TRANSCRIBE_CPP",
        "OPENAI",
        "OPENROUTER",
        "ANTHROPIC_MESSAGES",
        "GEMINI_GENERATE_CONTENT",
        "ASK_USER_QUESTION",
        "setDefaultRunningDelegates",
        "setMaxModelStreams",
        "ModelsRegistry",
        "ProvidersRegistry",
        "configureHostLimits",
      ]) {
        expect(runtime[name], `the released runtime exports ${name}`).toBeDefined();
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test("typecheck the isolated 33 official plugin consumer sources against the released declarations", async () => {
    const result = await verifySdkTypes();
    expect(result.consumers.map((entry) => entry.name)).toEqual([
      "clock", "projects", "agents", "commands", "prompts", "skills", "auth", "secrets", "storage", "models", "trace",
      "harnesses", "code-graph", "issue-gate", "extractors", "providers", "seams", "data", "tools", "agent", "mcp",
      "script-tools", "ui", "marketplace", "council", "task-board", "browser-tools", "capability-sample", "code-review",
      "computer-tools", "computer-use-dictation", "dictation", "notes-data",
    ]);
    for (const consumer of result.consumers) {
      expect(consumer.ok, `${consumer.name}: ${consumer.lines.join(" | ")}`).toBe(true);
    }
    expect(result.ok, result.lines.join(" | ")).toBe(true);
  }, 120_000);
});
