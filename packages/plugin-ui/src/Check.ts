import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { UI_CONTRACT } from "@agent-harness/kernel";
import { UI_PLUGIN_MANIFEST_FILE, uiPluginUnmetMessages } from "@agent-harness/protocol/wire";
import type { UiPluginIncompatible, UiPluginValidateResult } from "@agent-harness/protocol/wire";
import { resolveUiBunExecutable } from "@agent-harness/ui-sdk/BuildCli";
import { UI_MODULE_PROBLEM_PREFIX, UI_MODULE_SOURCE_ENTRIES, uiModuleBuildCli } from "@agent-harness/ui-sdk/Template";

import { moduleFilesOf, validateFolder } from "./Store";
import type { IHostFacts } from "./Store";

export interface IUiToolRun {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
}

export type UiToolRunResult =
  | { readonly status: "done"; readonly code: number; readonly output: string }
  | { readonly status: "missing" }
  | { readonly status: "timeout" };

export type UiToolRunner = (run: IUiToolRun) => Promise<UiToolRunResult>;

export const spawnRunner: UiToolRunner = (run) =>
  new Promise((done) => {
    let output = "";
    let settled = false;
    const finish = (result: UiToolRunResult): void => {
      if (!settled) {
        settled = true;
        done(result);
      }
    };
    const child = spawn(run.command, [...run.args], { cwd: run.cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const timer = setTimeout(() => {
      child.kill();
      finish({ status: "timeout" });
    }, run.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      finish(error.code === "ENOENT" ? { status: "missing" } : { status: "done", code: 1, output: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish({ status: "done", code: code ?? 1, output });
    });
  });

export const UI_MODULE_BUILD_TIMEOUT_MS = 60_000;
const FALLBACK_HOST_VERSION = "0.1.0";
const NO_BUN = "a module is built with Bun and `bun` is not on the PATH: install Bun in the workspace, then call ui_plugin_read op validate again";

export const defaultUiHostFacts = (hostVersion?: string): IHostFacts => ({
  hostContract: UI_CONTRACT,
  hostVersion: hostVersion ?? process.env["AGENT_HARNESS_VERSION"] ?? FALLBACK_HOST_VERSION,
});

export const uiPluginEntriesSummary = (manifest: Readonly<Record<string, unknown>> | null | undefined): UiPluginValidateResult["entries"] =>
  (Array.isArray(manifest?.["entries"]) ? (manifest["entries"] as Record<string, unknown>[]) : []).map((entry) => ({
    id: String(entry["id"]),
    slot: String(entry["slot"]),
    kind: String(entry["kind"]),
    ...(typeof entry["label"] === "string" ? { label: entry["label"] } : typeof entry["title"] === "string" ? { label: entry["title"] } : {}),
  }));

export function findUiModuleSource(folder: string): string | undefined {
  const root = resolve(folder);
  return UI_MODULE_SOURCE_ENTRIES.find((file) => existsSync(join(root, file)));
}

export interface IRunUiModuleBuildOptions {
  readonly runner?: UiToolRunner;
  readonly bun?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
}

export async function buildUiPluginModule(folder: string, options: IRunUiModuleBuildOptions = {}): Promise<string[]> {
  const root = resolve(folder);
  const runner = options.runner ?? spawnRunner;
  const timeoutMs = options.timeoutMs ?? UI_MODULE_BUILD_TIMEOUT_MS;
  const command = options.bun ?? resolveUiBunExecutable(options.env);
  const run = await runner({ command, args: [uiModuleBuildCli(), root], cwd: root, timeoutMs });
  if (run.status === "missing") {
    return [NO_BUN];
  }
  if (run.status === "timeout") {
    return [`the module build did not finish in ${timeoutMs / 1000} seconds and was stopped`];
  }
  const lines = run.output
    .split(/\r?\n/)
    .filter((line) => line.startsWith(UI_MODULE_PROBLEM_PREFIX))
    .map((line) => line.slice(UI_MODULE_PROBLEM_PREFIX.length));
  return run.code === 0 || lines.length > 0 ? lines : [`the module build failed (exit ${run.code}): ${run.output.trim().slice(0, 500)}`];
}

export type UiCheckFinding = {
  readonly level: "error" | "warning";
  readonly path: string;
  readonly text: string;
};

export interface ICheckUiPluginOptions extends IRunUiModuleBuildOptions {
  readonly host?: IHostFacts;
  readonly build?: boolean;
}

export interface ICheckUiPluginResult {
  readonly ok: boolean;
  readonly folder: string;
  readonly built: boolean;
  readonly problems: readonly string[];
  readonly findings: readonly UiCheckFinding[];
  readonly refusal?: UiPluginIncompatible;
  readonly plugin?: string;
  readonly version?: string;
  readonly entries: UiPluginValidateResult["entries"];
  readonly hasModule: boolean;
}

function findingPathOf(folder: string, message: string, sourceFile: string | undefined): string {
  const rootPrefix = folder.replace(/\\/g, "/");
  const normalized = message.replace(/\\/g, "/");
  const tsMatch = /^typecheck\s+([^(:\s]+)\(\d+,\d+\):/.exec(normalized);
  if (tsMatch?.[1] !== undefined) {
    const raw = tsMatch[1];
    return raw.startsWith(`${rootPrefix}/`) ? raw.slice(rootPrefix.length + 1) : raw;
  }
  const buildMatch = /^([^\s:]+):\d+\s/.exec(normalized);
  if (buildMatch?.[1] !== undefined) {
    const raw = buildMatch[1];
    return raw.startsWith(`${rootPrefix}/`) ? raw.slice(rootPrefix.length + 1) : raw;
  }
  if (normalized.startsWith("typecheck ") || normalized.startsWith("the module ") || normalized.startsWith("a module is built ")) {
    return sourceFile ?? "src/index.tsx";
  }
  if (!existsSync(folder) || !statSync(folder).isDirectory()) {
    return ".";
  }
  return UI_PLUGIN_MANIFEST_FILE;
}

export async function buildAndCheckUiPluginFolder(folder: string, options: ICheckUiPluginOptions = {}): Promise<ICheckUiPluginResult> {
  const root = resolve(folder);
  const host = options.host ?? defaultUiHostFacts();
  let check = validateFolder(root, host);
  const buildProblems: string[] = [];
  const source = findUiModuleSource(root);
  let built = false;
  const shouldBuild =
    options.build !== false &&
    source !== undefined &&
    (check.manifest === undefined ? existsSync(join(root, UI_PLUGIN_MANIFEST_FILE)) : moduleFilesOf(check.manifest).length > 0);
  if (shouldBuild && check.manifest !== undefined && moduleFilesOf(check.manifest).length > 0) {
    built = true;
    buildProblems.push(...(await buildUiPluginModule(root, options)));
    check = validateFolder(root, host);
  }
  const problems = [...buildProblems, ...check.problems, ...(check.unmet === null ? [] : uiPluginUnmetMessages(check.unmet))];
  const findings: UiCheckFinding[] = problems.map((text) => ({
    level: "error",
    path: findingPathOf(root, text, source),
    text,
  }));
  const hasModule = check.manifest !== undefined && moduleFilesOf(check.manifest).length > 0;
  return {
    ok: problems.length === 0,
    folder: root,
    built,
    problems,
    findings,
    ...(check.unmet === null ? {} : { refusal: { code: "incompatible" as const, unmet: check.unmet } }),
    ...(typeof check.manifest?.["id"] === "string" ? { plugin: check.manifest["id"] } : {}),
    ...(typeof check.manifest?.["version"] === "string" ? { version: check.manifest["version"] } : {}),
    entries: uiPluginEntriesSummary(check.manifest),
    hasModule,
  };
}

export async function ensureUiPluginModuleBuilt(folder: string, options: IRunUiModuleBuildOptions = {}): Promise<{ readonly built: boolean; readonly problems: readonly string[] }> {
  const root = resolve(folder);
  const source = findUiModuleSource(root);
  if (source === undefined || !existsSync(join(root, UI_PLUGIN_MANIFEST_FILE))) {
    return { built: false, problems: [] };
  }
  const check = validateFolder(root, defaultUiHostFacts());
  if (check.manifest === undefined || moduleFilesOf(check.manifest).length === 0) {
    return { built: false, problems: [] };
  }
  const problems = await buildUiPluginModule(root, options);
  return { built: true, problems };
}
