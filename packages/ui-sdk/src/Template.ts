import { join } from "node:path";

/**
 * The folder of the SDK package (`templates/`, `src/BuildCli.ts`). From source it is this package; a compiled sidecar has no source tree
 * (`import.meta.dir` is inside the executable), so `AGENT_HARNESS_UI_SDK_DIR` names the folder of the SDK on disk.
 */
export const UI_SDK_DIR_ENV = "AGENT_HARNESS_UI_SDK_DIR";
const sdkDir = (): string => process.env[UI_SDK_DIR_ENV] ?? join(import.meta.dir, "..");

/** The folder a new UI module is scaffolded from (`ui.plugin.json`, `src/index.tsx`, `package.json`). */
export const uiModuleTemplateDir = (): string => join(sdkDir(), "templates", "module");

/** The folder a new composer module (slot `chat.composer`, contract 6) is scaffolded from: a working minimal composer on `api.composer`. */
export const uiComposerTemplateDir = (): string => join(sdkDir(), "templates", "composer");

/** The SDK source `src/index.ts` the declaration file is generated from (read from the SDK folder on disk, not the executable). */
export const uiSdkIndexSource = (): string => join(sdkDir(), "src", "index.ts");

/** The script a child `bun` runs to build and typecheck a module folder (`bun <this> <folder>`): problems are printed one per line as `problem: <sentence>`. */
export const uiModuleBuildCli = (): string => join(sdkDir(), "src", "BuildCli.ts");

/** The prefix of a problem line the build script prints. */
export const UI_MODULE_PROBLEM_PREFIX = "problem: ";

/** The module's source entry inside a plugin folder, first match wins. */
export const UI_MODULE_SOURCE_ENTRIES: readonly string[] = ["src/index.tsx", "src/index.ts"];

/** The read-only declaration file of the SDK written into a scaffolded plugin folder (`uiSdkDeclarations()`). */
export const UI_SDK_DECLARATION_FILE = "sdk.d.ts";
