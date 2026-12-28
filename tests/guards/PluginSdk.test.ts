import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
      "AgentScope",
      "AiCallerKind",
      "AiCallerSchema",
      "AiErrorCode",
      "AiPromptSchema",
      "AiSkillSchema",
      "CommandAccess",
      "CommandArgumentType",
      "CommandKind",
      "CommandOrigin",
      "CommandRequires",
      "Context",
      "DEFAULT_PROJECT_AGENT",
      "EXTERNAL_SKILL_ORIGINS",
      "HookDecisionKind",
      "ISSUE_WRITE",
      "IssueState",
      "LastGoodPhase",
      "LastGoodSet",
      "ManualClock",
      "OPERATIONS",
      "OPERATION_PROMPT_IDS",
      "PluginCapability",
      "ProjectRepoKind",
      "Prompts",
      "SEARCH_SKIPPED",
      "SecretError",
      "SecretScope",
      "Service",
      "SessionActionErrorCode",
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
      "aiSkillInvoke",
      "aiSkillRender",
      "assertNever",
      "canAdminTenant",
      "checkAgent",
      "commandNameMatchesAny",
      "definePlugin",
      "fnmatchCase",
      "holdsSecrets",
      "isSecretRef",
      "liveClock",
      "modulesOf",
      "newApiTokenRecord",
      "newSecretKeyRow",
      "newSecretRow",
      "openStorage",
      "parseAgentYaml",
      "parseRemoteUrl",
      "parseSecretRef",
      "probeGitAsync",
      "readRemotes",
      "registerAssignmentOptions",
      "registerHook",
      "runGitAsync",
      "skillArgumentWords",
      "syncCall",
      "watchFiles",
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

  test("typecheck the isolated Clock and Wave 2 consumer sources against the released declarations", async () => {
    const result = await verifySdkTypes();
    expect(result.consumers.map((entry) => entry.name)).toEqual(["clock", "projects", "agents", "commands", "prompts", "skills", "auth", "secrets", "storage"]);
    for (const consumer of result.consumers) {
      expect(consumer.ok, `${consumer.name}: ${consumer.lines.join(" | ")}`).toBe(true);
    }
    expect(result.ok, result.lines.join(" | ")).toBe(true);
  }, 120_000);
});
