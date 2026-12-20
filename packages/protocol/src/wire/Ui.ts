import { z } from "zod";

import { OpenMap } from "./Primitives";
import { verbatim } from "./Verbatim";


export const UI_CONTRACT = 9;
export const UI_COMPOSER_PANEL_SINCE = 9;

export const UiReplaceablePane = { Chat: "chat", Terminal: "terminal", Browser: "browser", Tasks: "tasks" } as const;
export type UiReplaceablePane = (typeof UiReplaceablePane)[keyof typeof UiReplaceablePane];
export const UI_REPLACEABLE_PANES = Object.values(UiReplaceablePane) as [UiReplaceablePane, ...UiReplaceablePane[]];
export const UI_PANE_REPLACES_SINCE = 8;

export const UiSlotId = {
  AppNavItem: "app.nav.item",
  TurnAssistantActions: "chat.turn.assistant.actions",
  TurnUserActions: "chat.turn.user.actions",
  ChatHeaderActions: "chat.header.actions",
  TurnPartTool: "chat.turn.part.tool",
  SettingsTab: "settings.tab",
  ChatThreadBefore: "chat.thread.before",
  ChatThreadAfter: "chat.thread.after",
  ChatThreadEmpty: "chat.thread.empty",
  ChatAside: "chat.aside",
  TurnBefore: "chat.turn.before",
  TurnAfter: "chat.turn.after",
  TurnUserMessageBefore: "chat.turn.user.message.before",
  TurnUserMessageAfter: "chat.turn.user.message.after",
  TurnAssistantMessageBefore: "chat.turn.assistant.message.before",
  TurnAssistantMessageAfter: "chat.turn.assistant.message.after",
  TurnPanel: "chat.turn.panel",
  TurnHistory: "chat.turn.history",
  TurnStateBadge: "chat.turn.state.badge",
  TurnPartReasoning: "chat.turn.part.reasoning",
  ChatComposerContextMenu: "chat.composer.context_menu",
  AppSidebarRight: "app.sidebar.right",
  AppFloating: "app.floating",
  ChatComposer: "chat.composer",
  PaletteItem: "app.palette.item",
  AppPane: "app.pane",
} as const;
export type UiSlotId = (typeof UiSlotId)[keyof typeof UiSlotId];
export const UI_SLOT_IDS = Object.values(UiSlotId) as [UiSlotId, ...UiSlotId[]];

export const UiKind = {
  Link: "link",
  Button: "button",
  Badge: "badge",
  KeyValue: "key_value",
  Table: "table",
  Markdown: "markdown",
  Form: "form",
  Panel: "panel",
  Screen: "screen",
  List: "list",
  Stat: "stat",
  Tabs: "tabs",
  Command: "command",
  Module: "module",
} as const;
export type UiKind = (typeof UiKind)[keyof typeof UiKind];

const DATA_KINDS: readonly UiKind[] = [UiKind.KeyValue, UiKind.Table, UiKind.Markdown];
const TURN_KINDS: readonly UiKind[] = [...DATA_KINDS, UiKind.Button];
const THREAD_KINDS: readonly UiKind[] = [...TURN_KINDS, UiKind.Link];

export const UI_SLOT_KINDS: Readonly<Record<UiSlotId, readonly UiKind[]>> = {
  [UiSlotId.AppNavItem]: [UiKind.Link, UiKind.Panel, UiKind.Screen, UiKind.Command, UiKind.Module],
  [UiSlotId.TurnAssistantActions]: [UiKind.Button],
  [UiSlotId.TurnUserActions]: [UiKind.Button],
  [UiSlotId.ChatHeaderActions]: [UiKind.Button, UiKind.Badge],
  [UiSlotId.TurnPartTool]: [UiKind.KeyValue, UiKind.Table, UiKind.Markdown],
  [UiSlotId.SettingsTab]: [UiKind.Panel, UiKind.Screen, UiKind.Module],
  [UiSlotId.ChatThreadBefore]: THREAD_KINDS,
  [UiSlotId.ChatThreadAfter]: THREAD_KINDS,
  [UiSlotId.ChatThreadEmpty]: THREAD_KINDS,
  [UiSlotId.ChatAside]: [UiKind.Panel, UiKind.Module],
  [UiSlotId.TurnBefore]: TURN_KINDS,
  [UiSlotId.TurnAfter]: TURN_KINDS,
  [UiSlotId.TurnUserMessageBefore]: TURN_KINDS,
  [UiSlotId.TurnUserMessageAfter]: TURN_KINDS,
  [UiSlotId.TurnAssistantMessageBefore]: TURN_KINDS,
  [UiSlotId.TurnAssistantMessageAfter]: TURN_KINDS,
  [UiSlotId.TurnPanel]: DATA_KINDS,
  [UiSlotId.TurnHistory]: DATA_KINDS,
  [UiSlotId.TurnStateBadge]: [UiKind.Badge],
  [UiSlotId.TurnPartReasoning]: DATA_KINDS,
  [UiSlotId.ChatComposerContextMenu]: [...TURN_KINDS, UiKind.Module],
  [UiSlotId.AppSidebarRight]: [UiKind.Panel, UiKind.Module],
  [UiSlotId.AppFloating]: [UiKind.Panel, UiKind.Module],
  [UiSlotId.ChatComposer]: [UiKind.Panel, UiKind.Module],
  [UiSlotId.PaletteItem]: [UiKind.Command],
  [UiSlotId.AppPane]: [UiKind.Panel, UiKind.Module],
};

export const UI_SLOT_SINCE: Readonly<Record<UiSlotId, number>> = {
  [UiSlotId.AppNavItem]: 1,
  [UiSlotId.TurnAssistantActions]: 1,
  [UiSlotId.TurnUserActions]: 1,
  [UiSlotId.ChatHeaderActions]: 1,
  [UiSlotId.TurnPartTool]: 1,
  [UiSlotId.SettingsTab]: 1,
  [UiSlotId.ChatThreadBefore]: 2,
  [UiSlotId.ChatThreadAfter]: 2,
  [UiSlotId.ChatThreadEmpty]: 2,
  [UiSlotId.ChatAside]: 2,
  [UiSlotId.TurnBefore]: 2,
  [UiSlotId.TurnAfter]: 2,
  [UiSlotId.TurnUserMessageBefore]: 2,
  [UiSlotId.TurnUserMessageAfter]: 2,
  [UiSlotId.TurnAssistantMessageBefore]: 2,
  [UiSlotId.TurnAssistantMessageAfter]: 2,
  [UiSlotId.TurnPanel]: 2,
  [UiSlotId.TurnHistory]: 2,
  [UiSlotId.TurnStateBadge]: 2,
  [UiSlotId.TurnPartReasoning]: 2,
  [UiSlotId.ChatComposerContextMenu]: 3,
  [UiSlotId.AppSidebarRight]: 4,
  [UiSlotId.AppFloating]: 4,
  [UiSlotId.ChatComposer]: 4,
  [UiSlotId.PaletteItem]: 4,
  [UiSlotId.AppPane]: 7,
};

const SESSION = ["session.id", "session.type"] as const;
const TURN = ["turn.id", "turn.state", ...SESSION] as const;
export const UI_SLOT_BINDINGS: Readonly<Record<UiSlotId, readonly string[]>> = {
  [UiSlotId.AppNavItem]: [],
  [UiSlotId.TurnAssistantActions]: TURN,
  [UiSlotId.TurnUserActions]: TURN,
  [UiSlotId.ChatHeaderActions]: SESSION,
  [UiSlotId.TurnPartTool]: ["tool.name", "turn.id", "session.id"],
  [UiSlotId.SettingsTab]: [],
  [UiSlotId.ChatThreadBefore]: SESSION,
  [UiSlotId.ChatThreadAfter]: SESSION,
  [UiSlotId.ChatThreadEmpty]: SESSION,
  [UiSlotId.ChatAside]: SESSION,
  [UiSlotId.TurnBefore]: TURN,
  [UiSlotId.TurnAfter]: TURN,
  [UiSlotId.TurnUserMessageBefore]: TURN,
  [UiSlotId.TurnUserMessageAfter]: TURN,
  [UiSlotId.TurnAssistantMessageBefore]: TURN,
  [UiSlotId.TurnAssistantMessageAfter]: TURN,
  [UiSlotId.TurnPanel]: TURN,
  [UiSlotId.TurnHistory]: TURN,
  [UiSlotId.TurnStateBadge]: TURN,
  [UiSlotId.TurnPartReasoning]: TURN,
  [UiSlotId.ChatComposerContextMenu]: SESSION,
  [UiSlotId.AppSidebarRight]: [...SESSION, "project.id"],
  [UiSlotId.AppFloating]: [],
  [UiSlotId.ChatComposer]: SESSION,
  [UiSlotId.PaletteItem]: [],
  [UiSlotId.AppPane]: [],
};
export const TOOL_BINDING = /^tool\.(?:input|output)\.[a-z0-9_]+(?:\.[a-z0-9_]+)*$/;

export const UiCardinality = { Many: "many", One: "one" } as const;
export type UiCardinality = (typeof UiCardinality)[keyof typeof UiCardinality];

export const UiSlotScope = { App: "app", Chat: "chat", Settings: "settings" } as const;
export type UiSlotScope = (typeof UiSlotScope)[keyof typeof UiSlotScope];

export const UI_SLOT_CARDINALITY: Readonly<Record<UiSlotId, UiCardinality>> = Object.fromEntries(
  UI_SLOT_IDS.map((slot) => [slot, slot === UiSlotId.ChatComposer ? UiCardinality.One : UiCardinality.Many]),
) as Record<UiSlotId, UiCardinality>;

export const UI_SLOT_SCOPE: Readonly<Record<UiSlotId, UiSlotScope>> = Object.fromEntries(
  UI_SLOT_IDS.map((slot) => [slot, slot.startsWith("app.") ? UiSlotScope.App : slot.startsWith("settings.") ? UiSlotScope.Settings : UiSlotScope.Chat]),
) as Record<UiSlotId, UiSlotScope>;

export const UI_SLOT_PRIORITY = { defaultOrder: 100, sources: ["builtin", "plugin"] } as const;

const REPLACEABLE_SLOTS: readonly UiSlotId[] = [UiSlotId.ChatComposer, UiSlotId.AppNavItem, UiSlotId.SettingsTab, UiSlotId.PaletteItem, UiSlotId.AppPane];

export const UI_SLOT_REPLACEABLE: Readonly<Record<UiSlotId, boolean>> = Object.fromEntries(UI_SLOT_IDS.map((slot) => [slot, REPLACEABLE_SLOTS.includes(slot)])) as Record<UiSlotId, boolean>;

export const UI_PROTECTED_BUILTINS = ["app/approval", "app/send", "app/stop", "app/settings"] as const;

export const UiSlotCatalogRow = z.object({
  id: z.string().meta({ description: "The slot id" }),
  since: z.number().int().meta({ description: "The manifest contract the slot first appeared in" }),
  kinds: z.array(z.string()).meta({ description: "The entry kinds the slot takes" }),
  bindings: z.array(z.string()).meta({ description: "The `${name}` bindings the slot's context offers" }),
  cardinality: z.enum(["many", "one"]).meta({ description: "`many` sorts by order; `one` takes one entry per cell and a second at the same order is refused" }),
  scope: z.enum(["app", "chat", "settings"]).meta({ description: "The area that owns the slot" }),
  context: z.array(z.string()).meta({ description: "The facts a `when` condition may test in this slot" }),
  replaceable: z.boolean().meta({ description: "Whether a plugin may replace what the app shows there" }),
});
export type UiSlotCatalogRow = z.infer<typeof UiSlotCatalogRow>;

export function uiSlotCatalog(): UiSlotCatalogRow[] {
  return UI_SLOT_IDS.map((id) => ({
    id,
    since: UI_SLOT_SINCE[id],
    kinds: [...UI_SLOT_KINDS[id]],
    bindings: [...UI_SLOT_BINDINGS[id]],
    cardinality: UI_SLOT_CARDINALITY[id],
    scope: UI_SLOT_SCOPE[id],
    context: id === UiSlotId.TurnPartTool ? ["route", "session_type", "tool"] : UI_SLOT_BINDINGS[id].some((name) => name.startsWith("session.")) ? ["route", "session_type"] : ["route"],
    replaceable: UI_SLOT_REPLACEABLE[id],
  }));
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next.push(Math.min((next[j - 1] ?? 0) + 1, (row[j] ?? 0) + 1, (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

export function uiClosest(wanted: string, names: readonly string[]): string | undefined {
  const lower = wanted.toLowerCase();
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const name of names) {
    const found = distance(lower, name.toLowerCase());
    if (found < bestDistance) {
      best = name;
      bestDistance = found;
    }
  }
  return best !== undefined && bestDistance <= Math.max(2, Math.floor(Math.max(wanted.length, best.length) / 3)) ? best : undefined;
}

export function uiDidYouMean(wanted: unknown, names: readonly string[]): string {
  const near = typeof wanted === "string" || typeof wanted === "number" ? uiClosest(String(wanted), names) : undefined;
  return near === undefined ? "" : `; did you mean "${near}"?`;
}

export function uiAvailable(wanted: unknown, names: readonly string[]): string {
  return `available: ${names.join(", ")}${uiDidYouMean(wanted, names)}`;
}

export function uiUnknownSlotProblem(owner: string, slot: unknown): string {
  const wanted = String(slot);
  const near = [...UI_SLOT_IDS].sort((x, y) => distance(x, wanted) - distance(y, wanted)).slice(0, 3);
  return `plugin "${owner}" names slot "${wanted}", which does not exist (nearby: ${near.join(", ")}; ${uiAvailable(wanted, UI_SLOT_IDS)}; \`ui.slots.list\` lists them all)`;
}

const NO_SESSION_SLOTS: readonly UiSlotId[] = [UiSlotId.AppNavItem, UiSlotId.SettingsTab, UiSlotId.AppFloating, UiSlotId.PaletteItem, UiSlotId.AppPane];

const SESSION_SLOTS: readonly UiSlotId[] = UI_SLOT_IDS.filter((slot) => !NO_SESSION_SLOTS.includes(slot));

export const UI_APP_ACTIONS = [
  "new_session",
  "open_session",
  "open_settings",
  "open_memory",
  "open_labels",
  "open_cost",
  "open_usage",
  "open_files",
  "open_trace",
  "open_search",
  "open_skills",
  "open_tools",
  "open_plugins",
  "show_help",
] as const;

export const UI_BADGE_METHODS = ["plugins.list", "skills.list", "tools.list", "commands.list"] as const;

export const UI_DATA_METHODS = [...UI_BADGE_METHODS, "sessions.list", "projects.list", "files.tree"] as const;

export const UI_ICONS = [
  "bell", "book-open", "bookmark", "bug", "chart-bar", "circle-help", "clock", "code", "copy", "database", "download", "external-link", "file-text", "flag", "folder",
  "globe", "info", "layout-dashboard", "lightbulb", "link", "list", "pencil", "pin", "play", "plus", "puzzle", "search", "settings", "share", "sparkles", "star", "tag",
  "trash", "wrench", "zap",
] as const;

export const UI_LIMITS = { entriesPerOwner: 100, label: 80, text: 20_000, cell: 500, rows: 200, columns: 20, blocks: 10, fields: 20, args: 20, arg: 2_000, depth: 4, order: 100_000, sections: 10, tabs: 10, items: 200, position: 10_000, width: { min: 120, max: 2_000 }, refresh: { min: 5, max: 86_400 } } as const;

const str = z.string();
const label = str.min(1).max(UI_LIMITS.label);
const cell = str.max(UI_LIMITS.cell);
const icon = z.enum(UI_ICONS);


export type UiWhen =
  | { readonly route?: string; readonly session_type?: string; readonly tool?: string }
  | { readonly all: readonly UiWhen[] }
  | { readonly any: readonly UiWhen[] }
  | { readonly not: UiWhen };

const WhenLeaf = z.strictObject({ route: str.min(1).max(80).optional(), session_type: str.min(1).max(80).optional(), tool: str.min(1).max(120).optional() }).refine((leaf) => Object.keys(leaf).length > 0, "a condition names at least one field");
export const UiWhenSchema: z.ZodType<UiWhen> = z.lazy(() =>
  z.union([WhenLeaf, z.strictObject({ all: z.array(UiWhenSchema).min(1).max(10) }), z.strictObject({ any: z.array(UiWhenSchema).min(1).max(10) }), z.strictObject({ not: UiWhenSchema })]),
);

const whenDepth = (when: UiWhen): number => {
  if ("all" in when) {
    return 1 + Math.max(...when.all.map(whenDepth));
  }
  if ("any" in when) {
    return 1 + Math.max(...when.any.map(whenDepth));
  }
  return "not" in when ? 1 + whenDepth(when.not) : 1;
};


const args = z.record(str.min(1).max(60), str.max(UI_LIMITS.arg)).refine((record) => Object.keys(record).length <= UI_LIMITS.args, `at most ${UI_LIMITS.args} arguments`);
const params = z.record(str.min(1).max(60), z.union([str.max(UI_LIMITS.arg), z.number(), z.boolean()])).refine((record) => Object.keys(record).length <= UI_LIMITS.args, `at most ${UI_LIMITS.args} params`);
const routePath = str.regex(/^\/[A-Za-z0-9/_$.{}:-]*$/).max(200);

export const UiActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("app"), id: z.enum(UI_APP_ACTIONS), args: args.optional() }),
  z.strictObject({ type: z.literal("navigate"), to: routePath }),
  z.strictObject({ type: z.literal("command"), name: str.regex(/^[a-z0-9][a-z0-9_:.-]*$/).max(80), args: args.optional(), params: params.optional() }),
]);
export type UiAction = z.infer<typeof UiActionSchema>;


const dataSource = z.strictObject({
  method: str.refine((method) => (UI_DATA_METHODS as readonly string[]).includes(method), {
    error: (found) => `method "${String(found.input)}" is not a data method (allowed: ${UI_DATA_METHODS.join(", ")}; ${uiAvailable(found.input, UI_DATA_METHODS)})`,
  }),
  params: z.record(str, str.max(200)).optional(),
  refresh: z.union([z.literal("on_change"), z.number().int().min(UI_LIMITS.refresh.min).max(UI_LIMITS.refresh.max)]).optional(),
});
const fieldPath = str.regex(/^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/).max(120);

const KeyValueBlock = z.strictObject({
  kind: z.literal(UiKind.KeyValue),
  title: label.optional(),
  rows: z.array(z.strictObject({ label: label, value: cell })).min(1).max(UI_LIMITS.rows).optional(),
  source: dataSource.optional(),
  label_field: fieldPath.optional(),
  value_field: fieldPath.optional(),
});
const TableBlock = z.strictObject({
  kind: z.literal(UiKind.Table),
  title: label.optional(),
  columns: z.array(label).min(1).max(UI_LIMITS.columns),
  rows: z.array(z.array(cell).max(UI_LIMITS.columns)).max(UI_LIMITS.rows).optional(),
  source: dataSource.optional(),
  fields: z.array(fieldPath).min(1).max(UI_LIMITS.columns).optional(),
});
const MarkdownBlock = z.strictObject({ kind: z.literal(UiKind.Markdown), text: str.min(1).max(UI_LIMITS.text) });
const FormField = z.strictObject({
  name: str.regex(/^[a-z][a-z0-9_]*$/).max(60),
  label,
  type: z.enum(["string", "number", "boolean", "enum"]),
  choices: z.array(str.min(1).max(80)).min(1).max(50).optional(),
  required: z.boolean().optional(),
});
const FormBlock = z.strictObject({
  kind: z.literal(UiKind.Form),
  title: label.optional(),
  fields: z.array(FormField).min(1).max(UI_LIMITS.fields),
  submit: z.strictObject({ label, action: UiActionSchema }),
});
const ListBlock = z.strictObject({
  kind: z.literal(UiKind.List),
  title: label.optional(),
  items: z.array(z.strictObject({ title: cell.min(1), detail: cell.optional(), route: routePath.optional() })).min(1).max(UI_LIMITS.items).optional(),
  source: dataSource.optional(),
  title_field: fieldPath.optional(),
  detail_field: fieldPath.optional(),
  route_field: fieldPath.optional(),
});
const StatBlock = z.strictObject({
  kind: z.literal(UiKind.Stat),
  label,
  value: cell.optional(),
  source: dataSource.optional(),
  field: fieldPath.optional(),
  reduce: z.literal("count").optional(),
});
const LeafBlock = z.discriminatedUnion("kind", [KeyValueBlock, TableBlock, MarkdownBlock, FormBlock, ListBlock, StatBlock]);
const TabsBlock = z.strictObject({
  kind: z.literal(UiKind.Tabs),
  tabs: z.array(z.strictObject({ title: label, blocks: z.array(LeafBlock).min(1).max(UI_LIMITS.blocks) })).min(1).max(UI_LIMITS.tabs),
});
const AnyBlock = z.discriminatedUnion("kind", [KeyValueBlock, TableBlock, MarkdownBlock, FormBlock, ListBlock, StatBlock, TabsBlock]);

const placeEnum = z.enum(["start", "end", "options"]);
const builtinId = str.regex(/^app\/[a-z0-9][a-z0-9_.-]*$/).max(80);

const base = {
  slot: z.enum(UI_SLOT_IDS),
  key: str.min(1).max(120).optional(),
  order: z.number().int().min(0).max(UI_LIMITS.order),
  priority: z.number().int().min(-UI_LIMITS.order).max(UI_LIMITS.order).optional(),
  hidden: z.boolean().optional(),
  place: placeEnum.optional(),
  after: builtinId.optional(),
  replaces: str.max(80).optional(),
  when: UiWhenSchema.optional(),
  requires: z.strictObject({ contract: z.number().int().min(1).optional(), scope: z.array(str.min(1).max(60)).max(10).optional(), host_api: z.number().int().min(1).optional() }).optional(),
};

const Link = z.strictObject({ ...base, kind: z.literal(UiKind.Link), label, icon: icon.optional(), route: routePath.optional(), url: z.url({ protocol: /^https$/ }).max(500).optional() });
const Button = z.strictObject({ ...base, kind: z.literal(UiKind.Button), label, icon: icon.optional(), action: UiActionSchema });
const Badge = z.strictObject({
  ...base,
  kind: z.literal(UiKind.Badge),
  label,
  icon: icon.optional(),
  source: z.strictObject({ method: z.enum(UI_BADGE_METHODS), params: z.record(str, str.max(200)).optional() }),
  reduce: z.enum(["count", "present"]),
});
const Panel = z.strictObject({
  ...base,
  kind: z.literal(UiKind.Panel),
  title: label,
  icon: icon.optional(),
  blocks: z.array(AnyBlock).min(1).max(UI_LIMITS.blocks),
  default_position: z.strictObject({ x: z.number().int().min(0).max(UI_LIMITS.position), y: z.number().int().min(0).max(UI_LIMITS.position) }).optional(),
  width: z.number().int().min(UI_LIMITS.width.min).max(UI_LIMITS.width.max).optional(),
});
const Screen = z.strictObject({
  ...base,
  kind: z.literal(UiKind.Screen),
  title: label,
  icon: icon.optional(),
  layout: z.enum(["stack", "columns", "tabs"]),
  sections: z.array(z.strictObject({ title: label.optional(), blocks: z.array(AnyBlock).min(1).max(UI_LIMITS.blocks) })).min(1).max(UI_LIMITS.sections),
});
const Command = z.strictObject({
  ...base,
  kind: z.literal(UiKind.Command),
  title: label,
  icon: icon.optional(),
  action: UiActionSchema,
  shortcut: str.regex(/^(?:(?:mod|ctrl|alt|shift)\+)*[a-z0-9]$/).optional(),
});

const moduleFile = (extension: string) =>
  str
    .regex(new RegExp(`^[A-Za-z0-9_./-]+\\.${extension}$`))
    .max(120)
    .refine((path) => !path.startsWith("/") && !path.includes("//") && !path.split("/").includes(".."), "a module file is a relative path inside the plugin folder (no leading slash, no `..`)");
const Module = z.strictObject({
  ...base,
  kind: z.literal(UiKind.Module),
  title: label,
  icon: icon.optional(),
  entry: moduleFile("js"),
  css: moduleFile("css").optional(),
  export: str.regex(/^[A-Za-z_$][A-Za-z0-9_$]*$/).max(60).optional(),
  default_position: Panel.shape.default_position,
  width: Panel.shape.width,
});

const UiShapes = z.discriminatedUnion("kind", [
  Link,
  Button,
  Badge,
  Panel,
  Screen,
  Command,
  Module,
  z.strictObject({ ...base, ...KeyValueBlock.shape }),
  z.strictObject({ ...base, ...TableBlock.shape }),
  z.strictObject({ ...base, ...MarkdownBlock.shape }),
]);

function* strings(value: unknown, path: string): Generator<{ path: string; text: string }> {
  if (typeof value === "string") {
    yield { path, text: value };
  } else if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      yield* strings(item, `${path}[${index}]`);
    }
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      yield* strings(item, path === "" ? key : `${path}.${key}`);
    }
  }
}

function actionsOf(entry: { readonly [key: string]: unknown }): UiAction[] {
  const found: UiAction[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (typeof value === "object" && value !== null) {
      const record = value as { readonly [key: string]: unknown };
      if (record["type"] === "app" || record["type"] === "command" || record["type"] === "navigate") {
        found.push(record as UiAction);
      }
      Object.values(record).forEach(visit);
    }
  };
  visit(entry);
  return found;
}

type Block = z.infer<typeof AnyBlock>;

function blockProblems(block: Block): string[] {
  const found: string[] = [];
  const has = (...names: string[]): boolean => names.some((name) => (block as Record<string, unknown>)[name] !== undefined);
  const mapping = (names: string[]): void => {
    for (const name of names) {
      found.push(`${block.kind}: \`${name}\` needs a \`source\``);
    }
  };
  switch (block.kind) {
    case UiKind.Table:
      if ((block.rows === undefined) === (block.source === undefined)) {
        found.push("table: give `rows` or a `source`, not both and not neither");
      }
      if (block.source === undefined && block.fields !== undefined) {
        mapping(["fields"]);
      }
      if (block.source !== undefined && block.fields?.length !== block.columns.length) {
        found.push("table: a `source` needs `fields`, one path for each column");
      }
      break;
    case UiKind.KeyValue:
      if ((block.rows === undefined) === (block.source === undefined)) {
        found.push("key_value: give `rows` or a `source`, not both and not neither");
      }
      if (block.source === undefined ? has("label_field", "value_field") : block.label_field === undefined || block.value_field === undefined) {
        found.push("key_value: `label_field` and `value_field` go with a `source`, and a `source` needs both");
      }
      break;
    case UiKind.List:
      if ((block.items === undefined) === (block.source === undefined)) {
        found.push("list: give `items` or a `source`, not both and not neither");
      }
      if (block.source === undefined ? has("title_field", "detail_field", "route_field") : block.title_field === undefined) {
        found.push("list: `title_field`, `detail_field` and `route_field` go with a `source`, and a `source` needs `title_field`");
      }
      break;
    case UiKind.Stat:
      if ((block.value === undefined) === (block.source === undefined)) {
        found.push("stat: give `value` or a `source`, not both and not neither");
      }
      if (block.source === undefined ? has("field", "reduce") : (block.field === undefined) === (block.reduce === undefined)) {
        found.push("stat: a `source` needs `field` or `reduce: count`, one of them; neither goes without a `source`");
      }
      break;
    case UiKind.Form:
      for (const field of block.fields) {
        if ((field.type === "enum") !== (field.choices !== undefined)) {
          found.push(`field "${field.name}": choices belong to an enum, and an enum needs them`);
        }
      }
      break;
    case UiKind.Tabs:
      block.tabs.forEach((tab) => tab.blocks.forEach((inner) => found.push(...blockProblems(inner))));
      break;
    default:
      break;
  }
  return found;
}

function blocksOf(entry: UiEntryShape): { block: Block; path: (string | number)[] }[] {
  if (entry.kind === UiKind.Panel) {
    return entry.blocks.map((block, index) => ({ block, path: ["blocks", index] }));
  }
  if (entry.kind === UiKind.Screen) {
    return entry.sections.flatMap((section, s) => section.blocks.map((block, index) => ({ block, path: ["sections", s, "blocks", index] })));
  }
  if (entry.kind === UiKind.Table || entry.kind === UiKind.KeyValue) {
    return [{ block: entry as unknown as Block, path: [] }];
  }
  return [];
}

type UiEntryShape = z.infer<typeof UiShapes>;

export const UiEntry = UiShapes.superRefine((entry, context) => {
  const issue = (message: string, path: (string | number)[] = []): void => context.addIssue({ code: "custom", message, path });
  if (!UI_SLOT_KINDS[entry.slot].includes(entry.kind)) {
    issue(`slot "${entry.slot}" does not take kind "${entry.kind}" (it takes ${UI_SLOT_KINDS[entry.slot].join(", ")}; ${uiAvailable(entry.kind, UI_SLOT_KINDS[entry.slot])})`, ["kind"]);
  }
  if (entry.slot === UiSlotId.TurnPartTool && entry.key === undefined) {
    issue('slot "chat.turn.part.tool" needs a key: the tool name', ["key"]);
  }
  if (entry.slot !== UiSlotId.TurnPartTool && entry.key !== undefined) {
    issue(`slot "${entry.slot}" takes no key`, ["key"]);
  }
  if (entry.when !== undefined && whenDepth(entry.when) > UI_LIMITS.depth) {
    issue(`a condition nests at most ${UI_LIMITS.depth} deep`, ["when"]);
  }
  if (entry.kind === UiKind.Link && (entry.route === undefined) === (entry.url === undefined)) {
    issue("a link has a route or a url, not both and not neither", ["route"]);
  }
  if (entry.place !== undefined && entry.slot !== UiSlotId.AppNavItem) {
    issue(`\`place\` is for entries of "${UiSlotId.AppNavItem}"`, ["place"]);
  }
  if (entry.hidden === true && entry.replaces === undefined) {
    issue("`hidden` hides a built-in, so it needs `replaces` to name it", ["hidden"]);
  }
  if (entry.hidden === true && (entry.place !== undefined || entry.after !== undefined)) {
    issue("a hidden entry shows nothing, so it takes no `place` or `after`", ["hidden"]);
  }
  if (entry.replaces !== undefined && !UI_SLOT_REPLACEABLE[entry.slot]) {
    issue(`slot "${entry.slot}" is not replaceable: \`replaces\` is refused there`, ["replaces"]);
  }
  if (entry.replaces !== undefined && entry.slot === UiSlotId.AppPane) {
    if (!(UI_REPLACEABLE_PANES as readonly string[]).includes(entry.replaces)) {
      issue(`\`replaces\` in "${UiSlotId.AppPane}" names a pane kind: ${UI_REPLACEABLE_PANES.join(", ")}`, ["replaces"]);
    }
    if (entry.hidden === true) {
      issue("a pane entry that replaces a built-in pane kind is drawn in its place, so it cannot be `hidden`", ["hidden"]);
    }
    if ((entry.requires?.contract ?? 0) < UI_PANE_REPLACES_SINCE) {
      issue(`\`replaces\` in "${UiSlotId.AppPane}" needs requires.contract ${UI_PANE_REPLACES_SINCE} or higher`, ["requires", "contract"]);
    }
  } else if (entry.replaces !== undefined && UI_SLOT_REPLACEABLE[entry.slot] && !builtinId.safeParse(entry.replaces).success) {
    issue("`replaces` names a built-in as `app/<name>`", ["replaces"]);
  }
  if ((UI_PROTECTED_BUILTINS as readonly string[]).includes(entry.replaces ?? "")) {
    issue(`"${entry.replaces}" is a protected surface and is never replaced or hidden`, ["replaces"]);
  }
  if ((entry.kind === UiKind.Panel || entry.kind === UiKind.Module) && (entry.default_position !== undefined || entry.width !== undefined) && entry.slot !== UiSlotId.AppFloating) {
    issue(`\`default_position\` and \`width\` are for entries of "${UiSlotId.AppFloating}"`, ["default_position"]);
  }
  const moduleSince = entry.slot === UiSlotId.ChatComposerContextMenu ? UI_COMPOSER_PANEL_SINCE : 5;
  if (entry.kind === UiKind.Module && (entry.requires?.contract ?? 0) < moduleSince) {
    issue(`a module entry needs requires.contract ${moduleSince} or higher`, ["requires", "contract"]);
  }
  if (entry.kind === UiKind.Screen && entry.layout === "tabs" && entry.sections.some((section) => section.title === undefined)) {
    issue("a screen with the tabs layout titles every section: the title is the tab", ["sections"]);
  }
  for (const { block, path } of blocksOf(entry)) {
    for (const message of blockProblems(block)) {
      issue(message, path);
    }
  }
  const allowed = UI_SLOT_BINDINGS[entry.slot];
  for (const { path, text } of strings(entry, "")) {
    for (const [, name = ""] of text.matchAll(/\$\{([^}]*)\}/g)) {
      const known = allowed.includes(name) || (entry.slot === UiSlotId.TurnPartTool && TOOL_BINDING.test(name));
      if (!known) {
        issue(`"\${${name}}" is not a binding of slot "${entry.slot}" (${uiAvailable(name, allowed)}${entry.slot === UiSlotId.TurnPartTool ? ", tool.input.<path>, tool.output.<path>" : ""})`, path.split("."));
      }
    }
    if (path === "url" && text.includes("${")) {
      issue("a url takes no bindings", ["url"]);
    }
    if (/(?:^|\.)(?:route|to)$/.test(path)) {
      if (/\$\{tool\./.test(text)) {
        issue("a route takes no tool-produced binding", path.split("."));
      }
      if (text.includes("..") || text.includes("//")) {
        issue("a route is an app path with no `..`", path.split("."));
      }
    }
  }
  const runsCommand = actionsOf(entry).some((action) => action.type === "command");
  if (runsCommand && !SESSION_SLOTS.includes(entry.slot) && entry.kind !== UiKind.Screen && entry.slot !== UiSlotId.PaletteItem) {
    issue(`slot "${entry.slot}" has no session: its actions are app actions`, ["action"]);
  }
});
export type UiEntry = z.infer<typeof UiEntry>;

export const UiSlotsResult = z.object({
  contract: z.number().int().meta({ description: "The manifest contract this host serves" }),
  slots: z.array(UiSlotCatalogRow),
});

interface SchemaNode {
  _zod: { def: { type: string; innerType?: SchemaNode; in?: SchemaNode; element?: SchemaNode; shape?: Record<string, SchemaNode>; options?: SchemaNode[]; getter?: () => SchemaNode; discriminator?: string }; values?: Set<unknown> };
}

const unwrap = (node: SchemaNode): SchemaNode => {
  const def = node._zod.def;
  const inner = def.type === "lazy" ? def.getter?.() : (def.innerType ?? (def.type === "pipe" ? def.in : undefined));
  return inner === undefined ? node : unwrap(inner);
};

function fittingOptions(union: SchemaNode, input: unknown): SchemaNode[] {
  const { options = [], discriminator } = union._zod.def;
  const value = discriminator === undefined || typeof input !== "object" || input === null ? undefined : (input as Record<string, unknown>)[discriminator];
  const fit = discriminator === undefined ? [] : options.filter((option) => unwrap(option)._zod.def.shape?.[discriminator]?._zod.values?.has(value));
  return fit.length > 0 ? fit : options;
}

function nodesAt(roots: SchemaNode[], path: readonly PropertyKey[], input: unknown): SchemaNode[] {
  let nodes = roots.map(unwrap);
  let value = input;
  for (const key of path) {
    const next: SchemaNode[] = [];
    for (const node of nodes) {
      const def = node._zod.def;
      const options = def.type === "union" ? fittingOptions(node, value) : [node];
      for (const option of options.map(unwrap)) {
        const odef = option._zod.def;
        const child = odef.type === "object" ? odef.shape?.[String(key)] : odef.type === "array" ? odef.element : undefined;
        if (child !== undefined) {
          next.push(unwrap(child));
        }
      }
    }
    nodes = next;
    value = typeof value === "object" && value !== null ? (value as Record<PropertyKey, unknown>)[key] : undefined;
  }
  return nodes.flatMap((node) => (node._zod.def.type === "union" ? fittingOptions(node, value) : [node])).map(unwrap);
}

const valueAt = (input: unknown, path: readonly PropertyKey[]): unknown => path.reduce<unknown>((value, key) => (typeof value === "object" && value !== null ? (value as Record<PropertyKey, unknown>)[key] : undefined), input);

function keysAt(schema: unknown, path: readonly PropertyKey[], input: unknown): string[] {
  return [...new Set(nodesAt([schema as SchemaNode], path, input).flatMap((node) => Object.keys(node._zod.def.shape ?? {})))];
}

export function uiSchemaProblems(schema: unknown, input: unknown, issues: readonly z.core.$ZodIssue[], root: string): string[] {
  return issues.map((found) => {
    const where = found.path.join(".") || root;
    const wanted = valueAt(input, found.path);
    if (found.code === "invalid_value") {
      const names = found.values.map(String);
      return `${where}: Invalid option: ${JSON.stringify(wanted)} is not valid; ${uiAvailable(wanted, names)}`;
    }
    const options = (found as { note?: unknown; options?: unknown }).options;
    if (found.code === "invalid_union" && (found as { note?: unknown }).note === "No matching discriminator" && Array.isArray(options)) {
      const names = options.map(String);
      return `${where}: Invalid discriminator value ${JSON.stringify(wanted)}; ${uiAvailable(wanted, names)}`;
    }
    if (found.code === "unrecognized_keys") {
      const valid = keysAt(schema, found.path, input);
      if (valid.length > 0) {
        const hints = found.keys.map((key) => uiDidYouMean(key, valid).replace(/^; /, "")).filter((hint) => hint !== "");
        return `${where}: ${found.message}; available: ${valid.join(", ")}${hints.length > 0 ? `; ${hints.join("; ")}` : ""}`;
      }
    }
    return `${where}: ${found.message}`;
  });
}

export function uiEntryProblems(entry: unknown): string[] {
  const parsed = UiEntry.safeParse(entry);
  return parsed.success ? [] : uiSchemaProblems(UiEntry, entry, parsed.error.issues, "(entry)");
}


export const UiContributionView = z.object({
  id: str.meta({ description: "`<owner>/<id>`: the owner is the plugin row that registered it" }),
  owner: str,
  entry: verbatim(OpenMap, "E3: the validated manifest entry, keys as the manifest spells them (snake_case), nothing renamed"),
  module: z
    .strictObject({
      plugin: str.meta({ description: "The installed UI plugin (folder) that holds the files" }),
      file: str.meta({ description: "The module file, relative to the plugin folder" }),
      css: str.optional().meta({ description: "The stylesheet, relative to the plugin folder" }),
      scope: z.array(str).optional().meta({ description: "The scopes the entry declared in `requires.scope`: the only calls its `api.client` lets through (none when absent)" }),
      hash: str.regex(/^[0-9a-f]{16}$/).meta({ description: "The first 16 hex characters of the sha256 of the module file; the app puts it in the URL so a changed file is fetched again" }),
    })
    .optional()
    .meta({ description: "Only for a `module` entry: where the app loads its code from" }),
});

export const UI_MANIFEST_VERSION = 1;

export const UiContributionsResult = z.object({
  items: z.array(UiContributionView),
  revision: z.number().int().meta({ description: "Changes when the served set changes (a hash of it); a client that holds the same revision holds the same set" }),
  contract: z.number().int().meta({ description: "The manifest contract this host serves" }),
  manifestVersion: z.number().int().meta({ description: "The version of this result's shape (UI_MANIFEST_VERSION)" }),
  owners: z
    .array(
      z.object({
        owner: z.string().meta({ description: "The plugin row that owns the entries" }),
        rev: z.number().int().meta({ description: "A hash of this owner's served entries; changes only when they do" }),
      }),
    )
    .meta({ description: "One row per owner that has served entries, by owner" }),
  refusals: z
    .array(
      z.object({
        owner: z.string().meta({ description: "The plugin row that refused the file" }),
        path: z.string().meta({ description: "The manifest file (or folder) refused" }),
        message: z.string().meta({ description: "Why, with every problem named" }),
        plugin: z.string().optional().meta({ description: "The UI plugin (folder) the refusal is about, when it is one" }),
      }),
    )
    .meta({ description: "The manifest files refused now (a fixed file leaves the list); the last good version of each keeps serving" }),
});
