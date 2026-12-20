import { join } from "node:path";

export const UI_SDK_DIR_ENV = "AGENT_HARNESS_UI_SDK_DIR";
const sdkDir = (): string => process.env[UI_SDK_DIR_ENV] ?? join(import.meta.dir, "..");

export const uiModuleTemplateDir = (): string => join(sdkDir(), "templates", "module");

export const uiComposerTemplateDir = (): string => join(sdkDir(), "templates", "composer");

export const uiSdkIndexSource = (): string => join(sdkDir(), "src", "index.ts");

export const uiModuleBuildCli = (): string => join(sdkDir(), "src", "BuildCli.ts");

export const UI_MODULE_PROBLEM_PREFIX = "problem: ";

export const UI_MODULE_SOURCE_ENTRIES: readonly string[] = ["src/index.tsx", "src/index.ts"];

export const UI_SDK_DECLARATION_FILE = "sdk.d.ts";
