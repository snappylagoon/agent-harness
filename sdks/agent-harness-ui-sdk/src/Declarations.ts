import { readFileSync } from "node:fs";
import { UI_SDK_COMPONENTS } from "./Components";
import { uiSdkIndexSource } from "./Template";

const HEADER = "// Generated from @agent-harness/ui-sdk; read only, do not edit.\n";

export type UiSdkTypeSources = { readonly api: string; readonly components: readonly string[] };

function apiText(): string {
  const source = readFileSync(uiSdkIndexSource(), "utf8").replace(/\r\n/g, "\n");
  return source
    .replace(/^import (?:type |[{] defineUiModule as ).*\n/gm, "")
    .replace(/\/\*\*(?:(?!\*\/)[\s\S])*\*\/\nexport type UiHostObject = \{[\s\S]*?\n\};\n/, "")
    .replace(/function host\(\)[\s\S]*?\n\}\n/, "")
    .replace(/^const ui = .*\n/m, "")
    .replace(/^export const \w+: UiComponent = ui\(".*"\);\n/gm, "")
    .replace(/^export const defineUiModule = .*\n/m, "export declare const defineUiModule: (factory: UiModuleFactory) => UiModuleFactory;\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function uiSdkTypeSources(): UiSdkTypeSources {
  return { api: apiText(), components: UI_SDK_COMPONENTS };
}

export function uiSdkDeclarations(): string {
  const { api, components } = uiSdkTypeSources();
  const consts = components.map((name) => `export declare const ${name}: UiComponent;`).join("\n");
  return `${HEADER}import type { ComponentType, ReactNode } from "react";\n\n${api}\n\n${consts}\n`;
}
