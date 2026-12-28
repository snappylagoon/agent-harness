import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";

import { declarationSpecifiers, sdkDeclarations, SDK_DECLARATION_FILE } from "../../scripts/PluginSdkDeclarations";
import { CORDIS, runRelease } from "../../scripts/PluginSdkRelease";
import { verifySdkTypes } from "../../scripts/PluginSdkTypesCheck";

import { packageFolders, readPackageJson } from "./Imports";
import { ROOT } from "./SourceScan";

const scoped = (rest: string): string => `@agent-harness/${rest}`;
const SPAWN_TIMEOUT_MS = 60_000;

describe("the plugin SDK", () => {
  // A consumer outside the repository (no `repo` condition) links the packages and
  // imports the SDK through its public entry only.
  const project = mkdtempSync(join(tmpdir(), "plugin-sdk-consumer-"));
  for (const pkg of packageFolders()) {
    const name = readPackageJson(pkg).name;
    mkdirSync(dirname(join(project, "node_modules", name)), { recursive: true });
    symlinkSync(join(ROOT, "packages", pkg), join(project, "node_modules", name), "junction");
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
      "ANTIGRAVITY_DIALECT",
      "AcpHarness",
      "AgentScope",
      "AiAgentEventKind",
      "AiCallerKind",
      "AiCallerSchema",
      "AiContextCompactedExtension",
      "AiErrorCode",
      "AiHarnessRegistry",
      "AiMemoryRecalledExtension",
      "AiPromptSchema",
      "AiSkillSchema",
      "BEDROCK_CONVERSE",
      "CLAUDE_CODE_CAPABILITIES",
      "CLI_CAPABILITIES",
      "CODEX_CAPABILITIES",
      "ClaudeCodeBinding",
      "CliHarness",
      "CodexAppServerHarness",
      "CodexBinding",
      "CodexModelRouteKind",
      "CommandAccess",
      "CommandArgumentType",
      "CommandKind",
      "CommandOrigin",
      "CommandRequires",
      "Context",
      "DEFAULT_PROJECT_AGENT",
      "EXTERNAL_SKILL_ORIGINS",
      "FLAT_LISTS",
      "GROK_DIALECT",
      "HarnessAvailability",
      "HarnessId",
      "HarnessProbe",
      "HookDecisionKind",
      "INTERNAL_HARNESS_CAPABILITIES",
      "INTERNAL_HARNESS_NAME",
      "ISSUE_WRITE",
      "IssueState",
      "LastGoodPhase",
      "LastGoodSet",
      "MODEL_LABS_FILE",
      "MODEL_PROVIDERS_FILE",
      "ManualClock",
      "ModelCatalogueErrorCode",
      "OLLAMA",
      "OPERATIONS",
      "OPERATION_PROMPT_IDS",
      "PiBinding",
      "PluginCapability",
      "ProjectRepoKind",
      "Prompts",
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
      "USER_PROMPT_NAME",
      "UserPromptOrigin",
      "agentToYaml",
      "aiHarnessCapabilities",
      "aiMessageExtensions",
      "aiSkillInvoke",
      "aiSkillRender",
      "antigravityDialect",
      "antigravityRuntime",
      "assertNever",
      "cacheHitRate",
      "canAdminTenant",
      "checkAgent",
      "codexRuntime",
      "commandNameMatchesAny",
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
      "modulesOf",
      "nativeCodexModelId",
      "newApiTokenRecord",
      "newSecretKeyRow",
      "newSecretRow",
      "normalise",
      "openStorage",
      "parseAgentYaml",
      "parseModelFiles",
      "parseRemoteUrl",
      "parseSecretRef",
      "probeGitAsync",
      "providerModelAddress",
      "readModelFiles",
      "readRemotes",
      "registerAssignmentOptions",
      "registerHook",
      "resolve",
      "runGitAsync",
      "skillArgumentWords",
      "streamTurnTrace",
      "strictCapabilities",
      "sumUsd",
      "syncCall",
      "userRowsOf",
      "watchFiles",
      "withLocalSpeech",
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
});

describe("the plugin SDK declarations", () => {
  test("are syntactically valid and self-contained", () => {
    const text = sdkDeclarations();
    // Syntactic validity: the declarations parse as TypeScript.
    expect(new Bun.Transpiler({ loader: "ts" }).transformSync(text)).toEqual(expect.any(String));

    const specifiers = declarationSpecifiers(text);
    // Self-contained: never an engine/private package, only the shared Cordis peer.
    expect(specifiers.filter((spec) => spec.startsWith("@agent-harness/"))).toEqual([]);
    expect(specifiers).toEqual([CORDIS, CORDIS]);
  });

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
      expect(text.split(/\r?\n/).filter((line) => /from\s+["']@agent-harness\//.test(line))).toEqual([]);
      const probe = join(out, "probe.mjs");
      const importPath = join(out, "index.js").replaceAll("\\", "/");
      writeFileSync(
        probe,
        `const calls = [];\n` +
          `const realSpawn = Bun.spawn, realSpawnSync = Bun.spawnSync;\n` +
          `Bun.spawn = (...args) => { calls.push(String(args[0])); return realSpawn.apply(Bun, args); };\n` +
          `Bun.spawnSync = (...args) => { calls.push(String(args[0])); return realSpawnSync.apply(Bun, args); };\n` +
          `const mod = await import("${importPath}");\n` +
          `console.log(JSON.stringify({ keys: Object.keys(mod).length, calls }));\n`,
      );
      const loaded = Bun.spawnSync([process.execPath, probe], { cwd: out, timeout: 30000, stdout: "pipe", stderr: "pipe" });
      expect(loaded.stderr.toString()).toBe("");
      const summary = JSON.parse(loaded.stdout.toString().trim()) as { keys: number; calls: string[] };
      expect(summary.keys).toBeGreaterThan(0);
      expect(summary.calls).toEqual([]);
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
      ]) {
        expect(runtime[name], `the released runtime exports ${name}`).toBeDefined();
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  test("typecheck the isolated Clock and Wave 2 consumer sources against the released declarations", async () => {
    const result = await verifySdkTypes();
    expect(result.consumers.map((entry) => entry.name)).toEqual(["clock", "projects", "agents", "commands", "prompts", "skills", "auth", "secrets", "storage", "models", "trace", "harnesses", "code-graph", "issue-gate"]);
    for (const consumer of result.consumers) {
      expect(consumer.ok, `${consumer.name}: ${consumer.lines.join(" | ")}`).toBe(true);
    }
    expect(result.ok, result.lines.join(" | ")).toBe(true);
  }, 120_000);
});
