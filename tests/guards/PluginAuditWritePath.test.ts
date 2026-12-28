import { expect, test } from "bun:test";
import { relative } from "node:path";

import { isPluginFolder, packageDir, pluginFolders, workspaceOfFile } from "./Imports";
import { ROOT, sourceFiles } from "./SourceScan";


const PUBLISH = /\bEventType\.PluginAudit\b/g;
const IMPORT = /\bPluginAudit\b/g;
const HOME = "packages/host/src/PluginAudit.ts";

const isPluginSource = (path: string): boolean => {
  const owner = workspaceOfFile(path);
  return owner !== undefined && isPluginFolder(owner);
};

const packageRelative = (pkg: string): string => relative(ROOT, packageDir(pkg)).replaceAll("\\", "/");

const withoutNoUiEffect = (code: string): string => code.replace(/export\s+const\s+NO_UI_EFFECT\b[\s\S]*?\];/g, "");

test("only the host publishes plugin.audit (the event-bus package only defines it)", () => {
  const strays = sourceFiles()
    .filter((file) => !file.path.startsWith("packages/host/src/") && !file.path.startsWith("packages/event-bus/src/") && [...withoutNoUiEffect(file.code).matchAll(PUBLISH)].length > 0)
    .map((file) => file.path);
  expect(strays).toEqual([]);
}, 120_000);

test.each([
  ["a plugin package", (path: string) => isPluginSource(path)],
  ["the kernel capability ctx", (path: string) => path.endsWith("packages/kernel/src/CapabilityCtx.ts")],
])("%s does not name the audit", (_name, scope) => {
  const strays = sourceFiles()
    .filter((file) => scope(file.path) && ([...file.code.matchAll(IMPORT)].length > 0 || [...file.code.matchAll(PUBLISH)].length > 0))
    .map((file) => file.path);
  expect(strays).toEqual([]);
});

test("the plugin audit scope covers every plugin package in either layout, including relocated Clock", () => {
  const scanned = new Set(sourceFiles().filter((file) => isPluginSource(file.path)).map((file) => workspaceOfFile(file.path)!));
  for (const pkg of pluginFolders()) {
    expect(scanned.has(pkg), `${pkg} has no source scanned by the audit guard`).toBe(true);
  }
  expect(packageRelative("plugin-clock")).toBe("plugins/clock");
  expect(scanned.has("plugin-clock")).toBe(true);
  expect(isPluginSource("packages/core/src/index.ts")).toBe(false);
});

test("the audit module has no update and no delete", () => {
  const home = sourceFiles().find((file) => file.path === HOME);
  expect(home).toBeDefined();
  const exported = [...(home?.code ?? "").matchAll(/^\s+(update|delete|remove|clear|reset|edit)\w*\s*[(=<]/gim)].map((match) => match[0].trim());
  expect(exported).toEqual([]);
});
