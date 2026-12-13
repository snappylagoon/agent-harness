import { readFileSync } from "node:fs";
import { UI_SDK_COMPONENTS } from "./Components";
import { uiSdkIndexSource } from "./Template";

const HEADER = "// Generated from @agent-harness/ui-sdk; read only, do not edit.\n";

/** The pieces of the declaration file: the API types text and the component names. */
export type UiSdkTypeSources = { readonly api: string; readonly components: readonly string[] };

/** The API types of `src/index.ts` with their doc comments: no host object, no runtime helper, no component constants. */
function apiText(): string {
  const source = readFileSync(uiSdkIndexSource(), "utf8").replace(/\r\n/g, "\n");
  return source
    .replace(/^import type .*\n/m, "")
    .replace(/\/\*\*(?:(?!\*\/)[\s\S])*\*\/\nexport type UiHostObject = \{[\s\S]*?\n\};\n/, "")
    .replace(/function host\(\)[\s\S]*?\n\}\n/, "")
    .replace(/^const ui = .*\n/m, "")
    .replace(/^export const \w+: UiComponent = ui\(".*"\);\n/gm, "")
    .replace(/^export const defineUiModule = .*\n/m, "export declare const defineUiModule: (factory: UiModuleFactory) => UiModuleFactory;\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The pieces the docs tool reuses (topics `api` and `components`), read from the real sources. */
export function uiSdkTypeSources(): UiSdkTypeSources {
  return { api: apiText(), components: UI_SDK_COMPONENTS };
}

/** The text of ONE self-contained declaration file of the public types of `@agent-harness/ui-sdk`. */
export function uiSdkDeclarations(): string {
  const { api, components } = uiSdkTypeSources();
  const consts = components.map((name) => `export declare const ${name}: UiComponent;`).join("\n");
  return `${HEADER}import type { ComponentType, ReactNode } from "react";\n\n${api}\n\n${consts}\n`;
}
