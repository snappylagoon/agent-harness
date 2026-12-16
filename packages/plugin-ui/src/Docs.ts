import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  UI_BADGE_METHODS,
  UI_PROTECTED_BUILTINS,
  UI_SLOT_IDS,
  UiKind,
  UiSlotId,
  uiAvailable,
  uiSlotCatalog,
} from "@agent-harness/protocol/wire";
import type { UiSlotCatalogRow } from "@agent-harness/protocol/wire";
import { uiSdkTypeSources } from "@agent-harness/ui-sdk/Declarations";
import { uiComposerTemplateDir, uiModuleTemplateDir } from "@agent-harness/ui-sdk/Template";

/**
 * The text of `ui_plugin_read` op `docs` and of `CONTRACT.md`. Everything is generated from the code that enforces the contract (the slot tables of the protocol, the SDK
 * sources, the component list, the real template files), never from a hand-written list, so the text cannot drift from what the validator accepts.
 */

/** The templates `ui_plugin_write` op `scaffold` takes, with the slot of the entry each one writes. */
export const UI_DOC_TEMPLATES = ["manifest", "module", "composer"] as const;

const templateDir = (template: string): string | undefined => (template === "module" ? uiModuleTemplateDir() : template === "composer" ? uiComposerTemplateDir() : undefined);
const NO_MODULE_NOTE = "A module reads the host through `api` (type `UiPluginApi`, see topic `api`).";

/** The slot a scaffold template puts its entry in: read from the template's own manifest (the manifest template uses `app.nav.item`). */
export function uiTemplateSlot(template: string): string {
  const dir = templateDir(template);
  if (dir === undefined) {
    return UiSlotId.AppNavItem;
  }
  const manifest = JSON.parse(readFileSync(join(dir, "ui.plugin.json"), "utf8")) as { entries: { slot: string }[] };
  return manifest.entries[0]?.slot ?? UiSlotId.AppNavItem;
}

/** The scaffold template that starts a plugin for `slot`. */
function templateFor(slot: string): string {
  return UI_DOC_TEMPLATES.find((template) => template !== "manifest" && uiTemplateSlot(template) === slot) ?? (slot === UiSlotId.AppNavItem ? "manifest" : "module");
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

/** A minimal valid entry for `slot`, built from the catalog (the first kind the slot takes). */
export function uiMinimalEntry(slot: UiSlotCatalogRow, id = "my_plugin", prefer?: string): Record<string, unknown> {
  const kind = prefer !== undefined && slot.kinds.includes(prefer) ? prefer : (slot.kinds[0] ?? UiKind.Panel);
  const common = { id: `${id}.${kind}`, slot: slot.id, order: 900, kind };
  const blocks = [{ kind: UiKind.Markdown, text: "Hello" }];
  switch (kind) {
    case UiKind.Link:
      return { ...common, label: "Hello", route: "/" };
    case UiKind.Button:
      return { ...common, label: "Hello", action: { type: "navigate", to: "/" } };
    case UiKind.Badge:
      return { ...common, label: "Plugins", source: { method: UI_BADGE_METHODS[0] }, reduce: "count" };
    case UiKind.Command:
      return { ...common, title: "Hello", action: { type: "navigate", to: "/" } };
    case UiKind.KeyValue:
      return { ...common, rows: [{ label: "Plugin", value: id }] };
    case UiKind.Table:
      return { ...common, columns: ["Name"], rows: [["one"]] };
    case UiKind.Markdown:
      return { ...common, text: "Hello" };
    case UiKind.Module:
      return { ...common, title: "Hello", entry: "module.js" };
    default:
      return { ...common, title: "Hello", blocks };
  }
}

/** The manifest of one entry for `slot`, with `key` and `requires.contract` when the slot needs them. */
function exampleManifest(slot: UiSlotCatalogRow, prefer?: string): string {
  const entry: Record<string, unknown> = { ...uiMinimalEntry(slot, "my_plugin", prefer), ...(slot.id === UiSlotId.TurnPartTool ? { key: "bash" } : {}), ...(slot.since > 1 ? { requires: { contract: slot.since, scope: [] } } : {}) };
  return json({ id: "my_plugin", name: "My plugin", version: "0.1.0", contract: slot.since, manifestVersion: 1, source: "workspace", entries: [entry] });
}

const json = (value: unknown): string => JSON.stringify(value, null, 2);
const fence = (language: string, text: string): string => `\`\`\`${language}\n${text.trimEnd()}\n\`\`\``;

function slotRow(slot: string): UiSlotCatalogRow | undefined {
  return uiSlotCatalog().find((each) => each.id === slot);
}

/** The contract of one slot: the text of `CONTRACT.md` and of topic `slot:<id>`. `template` is the scaffold template the plugin was (or would be) started from. */
export function uiPluginContractMarkdown(slot: string, template: string = templateFor(slot)): string {
  const found = slotRow(slot);
  if (found === undefined) {
    return `# Unknown slot "${slot}"\n\n${uiAvailable(slot, UI_SLOT_IDS)}`;
  }
  const isModule = template !== "manifest";
  const lines = [
    `# Contract of the slot ${code(found.id)}`,
    "",
    `- Manifest contract: ${found.since} or later (set ${code("contract")} and ${code("requires.contract")} to at least ${String(found.since)}).`,
    `- Kinds the slot takes: ${found.kinds.join(", ")}.`,
    `- Cardinality: ${found.cardinality}${found.cardinality === "one" ? " (one entry per cell; a second at the same order is refused)" : " (entries are sorted by order)"}. Scope: ${found.scope}.`,
    `- Context a ${code("when")} condition may test: ${found.context.join(", ")}.`,
    `- Bindings: ${found.bindings.length === 0 ? "none" : found.bindings.map((name) => code(`\${${name}}`)).join(", ")}.`,
    `- Replaceable built-ins: ${found.replaceable ? `yes, with ${code("replaces")}: "app/<id>" (never one of the protected surfaces)` : "no"}.`,
    `- Protected surfaces (no entry may replace or hide them, in any slot): ${UI_PROTECTED_BUILTINS.map(code).join(", ")}.`,
    `- Scaffold template: ${code(template)} (${code(`ui_plugin_write { op: "scaffold", template: "${template}" }`)}).`,
    "",
    "## Props",
    "",
    isModule
      ? `A module exports ${code("defineUiModule((api) => Component)")}. ${NO_MODULE_NOTE}${found.id === UiSlotId.ChatComposer ? " In this slot `api.composer` holds the draft, `send`, `stop`, `busy`, `model` and attachments." : ""} The types are in ${code("sdk.d.ts")}.`
      : "A manifest entry is data only: no props, no code. The fields of each kind are listed by the validator when one is wrong.",
    "",
    "## A worked example",
    "",
    fence("json", exampleManifest(found, isModule ? UiKind.Module : undefined)),
  ];
  if (template !== "manifest") {
    lines.push("", `The module source is ${code("src/index.tsx")}; the scaffold wrote a working one.`);
  }
  return `${lines.join("\n")}\n`;
}

/** The `CONTRACT.md` a scaffold writes: a read-only header and the contract of the template's slot. */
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

/** The topics the tool takes, as a list. */
export function uiPluginDocTopics(): string[] {
  return ["slots", "api", "components", ...UI_SLOT_IDS.map((id) => `slot:${id}`), ...UI_DOC_TEMPLATES.map((name) => `example:${name}`), ...UI_SLOT_IDS.map((id) => `example:${id}`)];
}

/** The docs of one topic; an empty or unknown topic answers with the topic list, `available: ...` and the closest topic. */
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
