import type { UiHostBindings } from "@agent-harness/plugin-sdk";
export type { UiHostBindings } from "@agent-harness/plugin-sdk";

export const uiHostBindingNames = [
  "acceptsRisk",
  "PluginOrigin",
  "resolveUiBunExecutable",
  "SAFE_MODE_ENV",
  "UI_BADGE_METHODS",
  "UI_COMPOSER_PANEL_SINCE",
  "UI_CONTRACT",
  "UI_MODULE_PROBLEM_PREFIX",
  "UI_MODULE_SOURCE_ENTRIES",
  "UI_PLUGIN_MANIFEST_FILE",
  "UI_PLUGIN_READ_OPS",
  "UI_PLUGIN_TOOLS",
  "UI_PLUGIN_WRITE_OPS",
  "UI_PROTECTED_BUILTINS",
  "UI_SDK_DECLARATION_FILE",
  "UI_SLOT_IDS",
  "uiAvailable",
  "uiComposerTemplateDir",
  "uiEntryProblems",
  "UiKind",
  "uiModuleBuildCli",
  "uiModuleTemplateDir",
  "UiPluginReadOp",
  "UiPluginStatus",
  "uiPluginStructureProblems",
  "uiPluginUnmet",
  "uiPluginUnmetMessages",
  "UiPluginWriteOp",
  "uiSdkDeclarations",
  "uiSdkTypeSources",
  "uiSlotCatalog",
  "UiSlotId",
] as const satisfies readonly (keyof UiHostBindings)[];
export const uiHostFunctionNames = [
  "acceptsRisk",
  "resolveUiBunExecutable",
  "uiAvailable",
  "uiComposerTemplateDir",
  "uiEntryProblems",
  "uiModuleBuildCli",
  "uiModuleTemplateDir",
  "uiPluginStructureProblems",
  "uiPluginUnmet",
  "uiPluginUnmetMessages",
  "uiSdkDeclarations",
  "uiSdkTypeSources",
  "uiSlotCatalog",
] as const satisfies readonly (keyof UiHostBindings)[];

const objectBindingKeys = {
  UiSlotId: ["AppNavItem", "TurnAssistantActions", "TurnUserActions", "ChatHeaderActions", "TurnPartTool", "SettingsTab", "ChatThreadBefore", "ChatThreadAfter", "ChatThreadEmpty", "ChatAside", "TurnBefore", "TurnAfter", "TurnUserMessageBefore", "TurnUserMessageAfter", "TurnAssistantMessageBefore", "TurnAssistantMessageAfter", "TurnPanel", "TurnHistory", "TurnStateBadge", "TurnPartReasoning", "ChatComposerContextMenu", "AppSidebarRight", "AppFloating", "ChatComposer", "PaletteItem", "AppPane"],
  UiKind: ["Link", "Button", "Badge", "KeyValue", "Table", "Markdown", "Form", "Panel", "Screen", "List", "Stat", "Tabs", "Command", "Module"],
  UiPluginStatus: ["Preview", "Active", "Disabled", "Failed"],
  PluginOrigin: ["Builtin", "User", "SystemModified"],
  UiPluginReadOp: ["Docs", "List", "Validate"],
  UiPluginWriteOp: ["Scaffold", "Install", "Disable", "Restore", "Preview"],
  UI_PLUGIN_TOOLS: ["read", "write"],
} as const;

let bindings: Readonly<UiHostBindings> | undefined;
// Public primitive exports become live host values when configured.
export let SAFE_MODE_ENV: UiHostBindings["SAFE_MODE_ENV"];
export let UI_SCAFFOLD_CONTEXT_NOTE: string;

/** Capture original values atomically, retaining object and function identities. */
export function configureUiBindings(next: Readonly<UiHostBindings>): void {
  const captured = Object.fromEntries(uiHostBindingNames.map((name) => [name, next?.[name]]));
  for (const name of uiHostBindingNames) {
    const value: unknown = captured[name];
    const expected = (uiHostFunctionNames as readonly string[]).includes(name) ? "function"
      : name === "UI_CONTRACT" || name === "UI_COMPOSER_PANEL_SINCE" ? "number"
      : name === "SAFE_MODE_ENV" || name === "UI_MODULE_PROBLEM_PREFIX" || name === "UI_PLUGIN_MANIFEST_FILE" || name === "UI_SDK_DECLARATION_FILE" ? "string" : "object";
    const arrayName = ["UI_BADGE_METHODS", "UI_MODULE_SOURCE_ENTRIES", "UI_PLUGIN_READ_OPS", "UI_PLUGIN_WRITE_OPS", "UI_PROTECTED_BUILTINS", "UI_SLOT_IDS"].includes(name);
    const requiredKeys = objectBindingKeys[name as keyof typeof objectBindingKeys];
    const validShape = expected !== "object" || (arrayName
      ? Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string" && item.length > 0)
      : typeof value === "object" && value !== null && !Array.isArray(value) && requiredKeys !== undefined && requiredKeys.every((key) => Object.hasOwn(value, key)) && Object.values(value).every((item) => typeof item === "string" && item.length > 0));
    if (value === null || typeof value !== expected || !validShape || (expected === "string" && value === "") || (expected === "number" && !Number.isFinite(value))) throw new TypeError(`ui: host binding '${name}' must be a ${expected}`);
  }
  bindings = Object.freeze(captured) as unknown as Readonly<UiHostBindings>;
  SAFE_MODE_ENV = bindings.SAFE_MODE_ENV;
  UI_SCAFFOLD_CONTEXT_NOTE = `${bindings.UI_SDK_DECLARATION_FILE} (the SDK types) and CONTRACT.md (the slot's contract) are read only: read them, do not edit them`;
}

export function getUiBindings(): Readonly<UiHostBindings> {
  if (bindings === undefined) throw new Error("ui: configureUiBindings must be called by the host before using UI host values");
  return bindings;
}

export const acceptsRisk: UiHostBindings["acceptsRisk"] = (...args) => getUiBindings().acceptsRisk(...args);
export const resolveUiBunExecutable: UiHostBindings["resolveUiBunExecutable"] = (...args) => getUiBindings().resolveUiBunExecutable(...args);
export const uiAvailable: UiHostBindings["uiAvailable"] = (...args) => getUiBindings().uiAvailable(...args);
export const uiComposerTemplateDir: UiHostBindings["uiComposerTemplateDir"] = (...args) => getUiBindings().uiComposerTemplateDir(...args);
export const uiEntryProblems: UiHostBindings["uiEntryProblems"] = (...args) => getUiBindings().uiEntryProblems(...args);
export const uiModuleBuildCli: UiHostBindings["uiModuleBuildCli"] = (...args) => getUiBindings().uiModuleBuildCli(...args);
export const uiModuleTemplateDir: UiHostBindings["uiModuleTemplateDir"] = (...args) => getUiBindings().uiModuleTemplateDir(...args);
export const uiPluginStructureProblems: UiHostBindings["uiPluginStructureProblems"] = (...args) => getUiBindings().uiPluginStructureProblems(...args);
export const uiPluginUnmet: UiHostBindings["uiPluginUnmet"] = (...args) => getUiBindings().uiPluginUnmet(...args);
export const uiPluginUnmetMessages: UiHostBindings["uiPluginUnmetMessages"] = (...args) => getUiBindings().uiPluginUnmetMessages(...args);
export const uiSdkDeclarations: UiHostBindings["uiSdkDeclarations"] = (...args) => getUiBindings().uiSdkDeclarations(...args);
export const uiSdkTypeSources: UiHostBindings["uiSdkTypeSources"] = (...args) => getUiBindings().uiSdkTypeSources(...args);
export const uiSlotCatalog: UiHostBindings["uiSlotCatalog"] = (...args) => getUiBindings().uiSlotCatalog(...args);
