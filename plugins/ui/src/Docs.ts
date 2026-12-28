import { getUiBindings } from "./HostBindings";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { uiAvailable, uiSlotCatalog } from "./HostBindings";
import type { UiSlotCatalogRow } from "@agent-harness/plugin-sdk";
import { uiSdkTypeSources } from "./HostBindings";
import { uiComposerTemplateDir, uiModuleTemplateDir } from "./HostBindings";


export const UI_DOC_TEMPLATES = ["manifest", "module", "composer"] as const;

const templateDir = (template: string): string | undefined => (template === "module" ? uiModuleTemplateDir() : template === "composer" ? uiComposerTemplateDir() : undefined);
const NO_MODULE_NOTE = "A module reads the host through `api` (type `UiPluginApi`, see topic `api`).";

export function uiTemplateSlot(template: string): string {
  const dir = templateDir(template);
  if (dir === undefined) {
    return getUiBindings().UiSlotId.AppNavItem;
  }
  const manifest = JSON.parse(readFileSync(join(dir, "ui.plugin.json"), "utf8")) as { entries: { slot: string }[] };
  return manifest.entries[0]?.slot ?? getUiBindings().UiSlotId.AppNavItem;
}

function templateFor(slot: string): string {
  return UI_DOC_TEMPLATES.find((template) => template !== "manifest" && uiTemplateSlot(template) === slot) ?? (slot === getUiBindings().UiSlotId.AppNavItem ? "manifest" : "module");
}

const row = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;
const code = (text: string): string => `\`${text}\``;

function slotTable(): string {
  const lines = [row(["slot", "since", "kinds", "cardinality", "scope", "replaceable", "bindings"]), row(["---", "---", "---", "---", "---", "---", "---"])];
  for (const slot of uiSlotCatalog()) {
    lines.push(row([code(slot.id), String(slot.since), slot.kinds.join(", "), slot.cardinality, slot.scope, slot.replaceable ? "yes" : "no", slot.bindings.map(code).join(" ") || "-"]));
  }
  return `# Slots (generated from the slot tables)\n\n${lines.join("\n")}\n\nTopic \`slot:<id>\` gives one slot's contract; \`example:<id>\` a worked example.`;
}

function componentsText(): string {
  return `# Components of @agent-harness/ui-sdk\n\nImport any of these from "@agent-harness/ui-sdk" (each is a \`UiComponent\`):\n\n${uiSdkTypeSources().components.join(", ")}`;
}

function apiText(): string {
  return `# The SDK types (UiPluginApi, UiComposerApi, UiChatApi, PluginStore, ...)\n\n\`\`\`ts\n${uiSdkTypeSources().api}\n\`\`\``;
}

export function uiMinimalEntry(slot: UiSlotCatalogRow, id = "my_plugin", prefer?: string): Record<string, unknown> {
  const kind = prefer !== undefined && slot.kinds.includes(prefer) ? prefer : (slot.kinds[0] ?? getUiBindings().UiKind.Panel);
  const common = { id: `${id}.${kind}`, slot: slot.id, order: 900, kind };
  const blocks = [{ kind: getUiBindings().UiKind.Markdown, text: "Hello" }];
  switch (kind) {
    case getUiBindings().UiKind.Link:
      return { ...common, label: "Hello", route: "/" };
    case getUiBindings().UiKind.Button:
      return { ...common, label: "Hello", action: { type: "navigate", to: "/" } };
    case getUiBindings().UiKind.Badge:
      return { ...common, label: "Plugins", source: { method: getUiBindings().UI_BADGE_METHODS[0] }, reduce: "count" };
    case getUiBindings().UiKind.Command:
      return { ...common, title: "Hello", action: { type: "navigate", to: "/" } };
    case getUiBindings().UiKind.KeyValue:
      return { ...common, rows: [{ label: "Plugin", value: id }] };
    case getUiBindings().UiKind.Table:
      return { ...common, columns: ["Name"], rows: [["one"]] };
    case getUiBindings().UiKind.Markdown:
      return { ...common, text: "Hello" };
    case getUiBindings().UiKind.Module:
      return { ...common, title: "Hello", entry: "module.js" };
    default:
      return { ...common, title: "Hello", blocks };
  }
}

function exampleManifest(slot: UiSlotCatalogRow, prefer?: string): string {
  const minimal = uiMinimalEntry(slot, "my_plugin", prefer);
  const contract = minimal.kind === getUiBindings().UiKind.Module ? Math.max(slot.since, slot.id === getUiBindings().UiSlotId.ChatComposerContextMenu ? getUiBindings().UI_COMPOSER_PANEL_SINCE : 5) : slot.since;
  const entry = { ...minimal, ...(slot.id === getUiBindings().UiSlotId.TurnPartTool ? { key: "bash" } : {}), ...(contract > 1 ? { requires: { contract, scope: [] } } : {}) };
  return json({ id: "my_plugin", name: "My plugin", version: "0.1.0", contract, manifestVersion: 1, source: "workspace", entries: [entry] });
}

const json = (value: unknown): string => JSON.stringify(value, null, 2);
const fence = (language: string, text: string): string => `\`\`\`${language}\n${text.trimEnd()}\n\`\`\``;

function slotRow(slot: string): UiSlotCatalogRow | undefined {
  return uiSlotCatalog().find((each) => each.id === slot);
}

export function uiPluginContractMarkdown(slot: string, template: string = templateFor(slot)): string {
  const found = slotRow(slot);
  if (found === undefined) {
    return `# Unknown slot "${slot}"\n\n${uiAvailable(slot, getUiBindings().UI_SLOT_IDS)}`;
  }
  const isModule = template !== "manifest" && found.kinds.includes(getUiBindings().UiKind.Module);
  const composerPanel = found.id === getUiBindings().UiSlotId.ChatComposerContextMenu;
  const lines = [
    `# Contract of the slot ${code(found.id)}`,
    "",
    `- Manifest contract: ${found.since} or later (set ${code("contract")} and ${code("requires.contract")} to at least ${String(found.since)}).`,
    ...(composerPanel ? [`- Composer panel modules require contract ${getUiBindings().UI_COMPOSER_PANEL_SINCE}. The app opens the module in the shared panel when someone selects its title. The module can use ${code("api.composer")} for the current draft. In a new chat its ${code("sessionId")} is null.`] : []),
    `- Kinds the slot takes: ${found.kinds.join(", ")}.`,
    `- Cardinality: ${found.cardinality}${found.cardinality === "one" ? " (one entry per cell; a second at the same order is refused)" : " (entries are sorted by order)"}. Scope: ${found.scope}.`,
    `- Context a ${code("when")} condition may test: ${found.context.join(", ")}.`,
    `- Bindings: ${found.bindings.length === 0 ? "none" : found.bindings.map((name) => code(`\${${name}}`)).join(", ")}.`,
    `- Replaceable built-ins: ${found.replaceable ? `yes, with ${code("replaces")}: "app/<id>" (never one of the protected surfaces)` : "no"}.`,
    `- Protected surfaces (no entry may replace or hide them, in any slot): ${getUiBindings().UI_PROTECTED_BUILTINS.map(code).join(", ")}.`,
    `- Scaffold template: ${code(template)} (${code(`ui_plugin_write { op: "scaffold", template: "${template}" }`)}).`,
    "",
    "## Props",
    "",
    isModule
      ? `A module exports ${code("defineUiModule((api) => Component)")}. ${NO_MODULE_NOTE}${found.id === getUiBindings().UiSlotId.ChatComposer ? " In this slot `api.composer` holds the draft, `send`, `stop`, `busy`, `model` and attachments." : ""} The types are in ${code("sdk.d.ts")}.`
      : "A manifest entry is data only: no props, no code. The fields of each kind are listed by the validator when one is wrong.",
    "",
    "## A worked example",
    "",
    fence("json", exampleManifest(found, isModule ? getUiBindings().UiKind.Module : undefined)),
  ];
  if (template !== "manifest") {
    lines.push("", `The module source is ${code("src/index.tsx")}; the scaffold wrote a working one.`);
  }
  return `${lines.join("\n")}\n`;
}

export function uiScaffoldContract(template: string): string {
  return `<!-- Generated by ui_plugin_write op scaffold; read only: do not edit. Call ui_plugin_read op docs for the rest. -->\n\n${uiPluginContractMarkdown(uiTemplateSlot(template), template)}`;
}

function templateExample(template: string): string {
  const dir = templateDir(template);
  const slot = uiTemplateSlot(template);
  if (dir === undefined) {
    const found = slotRow(slot)!;
    return `# Example: the manifest template\n\nData only, no code. A nav item and a Settings tab are what ${code("ui_plugin_write op scaffold")} writes; the nav entry's slot is ${code(slot)}.\n\n${fence("json", exampleManifest(found))}`;
  }
  const manifest = readFileSync(join(dir, "ui.plugin.json"), "utf8");
  const source = readFileSync(join(dir, "src", "index.tsx"), "utf8");
  return `# Example: the ${template} template (slot ${code(slot)})\n\nThe real files ${code("ui_plugin_write op scaffold")} copies.\n\n## ui.plugin.json\n\n${fence("json", manifest)}\n\n## src/index.tsx\n\n${fence("tsx", source)}`;
}

export function uiPluginDocTopics(): string[] {
  return ["slots", "api", "components", ...getUiBindings().UI_SLOT_IDS.map((id) => `slot:${id}`), ...UI_DOC_TEMPLATES.map((name) => `example:${name}`), ...getUiBindings().UI_SLOT_IDS.map((id) => `example:${id}`)];
}

export function uiPluginDocs(topic: string): string {
  const wanted = topic.trim();
  if (wanted === "slots") {
    return slotTable();
  }
  if (wanted === "api") {
    return apiText();
  }
  if (wanted === "components") {
    return componentsText();
  }
  if (wanted.startsWith("slot:") && slotRow(wanted.slice(5)) !== undefined) {
    return uiPluginContractMarkdown(wanted.slice(5));
  }
  if (wanted.startsWith("example:")) {
    const name = wanted.slice(8);
    if ((UI_DOC_TEMPLATES as readonly string[]).includes(name)) {
      return templateExample(name);
    }
    const found = slotRow(name);
    if (found !== undefined) {
      return `# Example: an entry for ${code(found.id)}\n\n${fence("json", exampleManifest(found))}`;
    }
  }
  return `${wanted === "" ? "ui_plugin_read op docs needs a topic" : `no topic "${wanted}"`}; ${uiAvailable(wanted, uiPluginDocTopics())}`;
}
