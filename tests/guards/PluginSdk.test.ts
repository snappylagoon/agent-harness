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
    // IClockService, IPlugin, IToolCall, IToolEntry and IHookLookups are type-only
    // exports: they are erased, so they are not runtime keys. IssueState and
    // HookDecisionKind are both a const and a type, so their values appear here.
    expect(JSON.parse(done.stdout)).toEqual([
      "Context",
      "HookDecisionKind",
      "ISSUE_WRITE",
      "IssueState",
      "ManualClock",
      "PluginCapability",
      "SEARCH_SKIPPED",
      "Service",
      "SystemClock",
      "assertNever",
      "definePlugin",
      "holdsSecrets",
      "registerAssignmentOptions",
      "registerHook",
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

  test("bundles the SDK with Cordis external, not duplicated", async () => {
    const probe = join(project, "closure.ts");
    writeFileSync(
      probe,
      `import { Service, Context, definePlugin, SystemClock, ManualClock, PluginCapability, registerHook, registerAssignmentOptions, assertNever, yamlText, ISSUE_WRITE, IssueState, holdsSecrets, SEARCH_SKIPPED, HookDecisionKind } from "${scoped("plugin-sdk")}";\nconsole.log(Service, Context, definePlugin, SystemClock, ManualClock, PluginCapability, registerHook, registerAssignmentOptions, assertNever, yamlText, ISSUE_WRITE, IssueState, holdsSecrets, SEARCH_SKIPPED, HookDecisionKind);\n`,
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

  test("typecheck the isolated Clock source against the released declarations", async () => {
    const result = await verifySdkTypes();
    expect(result.ok, result.lines.join(" | ")).toBe(true);
  }, SPAWN_TIMEOUT_MS);
});
