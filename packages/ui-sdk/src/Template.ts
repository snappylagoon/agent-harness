import { join } from "node:path";

export const UI_SDK_DIR_ENV = "AGENT_HARNESS_UI_SDK_DIR";
export const uiSdkRoot = (): string => process.env[UI_SDK_DIR_ENV] ?? join(import.meta.dir, "..");

export const uiModuleTemplateDir = (): string => join(uiSdkRoot(), "templates", "module");

export const uiComposerTemplateDir = (): string => join(uiSdkRoot(), "templates", "composer");

export const uiSdkIndexSource = (): string => join(uiSdkRoot(), "src", "index.ts");

export const uiModuleBuildCli = (): string => join(uiSdkRoot(), "src", "BuildCli.ts");

export const UI_MODULE_PROBLEM_PREFIX = "problem: ";

export const UI_MODULE_SOURCE_ENTRIES: readonly string[] = ["src/index.tsx", "src/index.ts"];

export const UI_SDK_DECLARATION_FILE = "sdk.d.ts";
