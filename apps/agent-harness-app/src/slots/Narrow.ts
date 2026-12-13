import { SLOT_KINDS as ContractKinds, UiKind } from "./Mirror.generated";
import { UiSlot, isUiSlot } from "./Slots";
import type { When } from "./Slots";
import { isManifestAction } from "../features/chat/ActionIds";

// A manifest entry as the app reads it (docs/specs/UI_SLOTS.md). The host validated it, but the app does not trust that: every field is
// narrowed here by hand (the app imports neither the protocol nor core) and an entry that is not what it expects is skipped with one warning,
// never thrown. The safety rules are kept here too: https links only, actions from a short list, no kind a slot does not take.

export { UiKind };

/** The kinds each slot accepts: the contract's table. A `command` is also projected into the palette slot (`slots/Manifest.tsx`). */
export const SLOT_KINDS: Readonly<Record<UiSlot, readonly UiKind[]>> = ContractKinds;

/** The read-only lists a badge may count (the contract's `UI_BADGE_METHODS`). */
export const BADGE_METHODS = ["plugins.list", "skills.list", "tools.list", "commands.list"] as const;
export type BadgeMethod = (typeof BADGE_METHODS)[number];

/** The read-only methods a block's `source` may call (the contract's `UI_DATA_METHODS`). */
export const DATA_METHODS = [...BADGE_METHODS, "sessions.list", "projects.list", "files.tree"] as const;
export type DataMethod = (typeof DATA_METHODS)[number];

/** The contract's `UI_LIMITS` the app enforces again when it draws (it imports neither the protocol nor core). */
export const LIMITS = { rows: 200, columns: 20, items: 200, cell: 500, blocks: 10, tabs: 10, sections: 10, refresh: { min: 5, max: 86_400 } } as const;

export type Args = Readonly<Record<string, string>>;
export type Params = Readonly<Record<string, string | number | boolean>>;
export type UiAction =
  | { readonly type: "app"; readonly id: string; readonly args: Args }
  | { readonly type: "navigate"; readonly to: string }
  | { readonly type: "command"; readonly name: string; readonly args: Args; readonly params: Params };

/** Where a block reads its data: one read-only method, its parameters (bound text) and when to read again. */
export type Source = { readonly method: DataMethod; readonly params: Args; readonly refresh: "on_change" | number };

export type KeyValueBlock = {
  readonly kind: typeof UiKind.KeyValue;
  readonly title: string | null;
  readonly rows: readonly { readonly label: string; readonly value: string }[];
  readonly source: Source | null;
  readonly labelField: string | null;
  readonly valueField: string | null;
};
export type TableBlock = {
  readonly kind: typeof UiKind.Table;
  readonly title: string | null;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly source: Source | null;
  readonly fields: readonly string[];
};
export type MarkdownBlock = { readonly kind: typeof UiKind.Markdown; readonly text: string };
export type FormField = { readonly name: string; readonly label: string; readonly type: "string" | "number" | "boolean" | "enum"; readonly choices: readonly string[]; readonly required: boolean };
export type FormBlock = { readonly kind: typeof UiKind.Form; readonly title: string | null; readonly fields: readonly FormField[]; readonly submit: { readonly label: string; readonly action: UiAction } };
export type ListItem = { readonly title: string; readonly detail: string | null; readonly route: string | null };
export type ListBlock = {
  readonly kind: typeof UiKind.List;
  readonly title: string | null;
  readonly items: readonly ListItem[];
  readonly source: Source | null;
  readonly titleField: string | null;
  readonly detailField: string | null;
  readonly routeField: string | null;
};
export type StatBlock = { readonly kind: typeof UiKind.Stat; readonly label: string; readonly value: string | null; readonly source: Source | null; readonly field: string | null; readonly reduce: "count" | null };
export type LeafBlock = KeyValueBlock | TableBlock | MarkdownBlock | FormBlock | ListBlock | StatBlock;
export type TabsBlock = { readonly kind: typeof UiKind.Tabs; readonly tabs: readonly { readonly title: string; readonly blocks: readonly LeafBlock[] }[] };
export type Block = LeafBlock | TabsBlock;

export type Place = "start" | "end" | "options";
export type Position = { readonly x: number; readonly y: number };

type Common = {
  readonly slot: UiSlot;
  readonly key: string | null;
  readonly order: number;
  readonly when: When | undefined;
  readonly contract: number | undefined;
  readonly priority: number | undefined;
  readonly hidden: boolean;
  readonly place: Place | undefined;
  readonly after: string | undefined;
  readonly replaces: string | undefined;
};
export type LinkEntry = Common & { readonly kind: typeof UiKind.Link; readonly label: string; readonly icon: string | undefined; readonly route: string | null; readonly url: string | null };
export type ButtonEntry = Common & { readonly kind: typeof UiKind.Button; readonly label: string; readonly icon: string | undefined; readonly action: UiAction };
export type BadgeEntry = Common & { readonly kind: typeof UiKind.Badge; readonly label: string; readonly icon: string | undefined; readonly method: BadgeMethod; readonly reduce: "count" | "present" };
export type PanelEntry = Common & {
  readonly kind: typeof UiKind.Panel;
  readonly title: string;
  readonly icon: string | undefined;
  readonly blocks: readonly Block[];
  readonly defaultPosition: Position | undefined;
  readonly width: number | undefined;
};
export type Layout = "stack" | "columns" | "tabs";
export type Section = { readonly title: string | null; readonly blocks: readonly Block[] };
export type ScreenEntry = Common & { readonly kind: typeof UiKind.Screen; readonly title: string; readonly icon: string | undefined; readonly layout: Layout; readonly sections: readonly Section[] };
export type CommandEntry = Common & { readonly kind: typeof UiKind.Command; readonly title: string; readonly icon: string | undefined; readonly action: UiAction; readonly shortcut: string | undefined };
export type BlockEntry = Common & (KeyValueBlock | TableBlock | MarkdownBlock);
/** A code module (contract 5): the files live in the plugin folder; the served view's `module` descriptor says which plugin, file and hash. */
export type ModuleEntry = Common & {
  readonly kind: typeof UiKind.Module;
  readonly title: string;
  readonly icon: string | undefined;
  readonly entry: string;
  readonly css: string | undefined;
  readonly exportName: string;
  readonly defaultPosition: Position | undefined;
  readonly width: number | undefined;
};
export type Entry = LinkEntry | ButtonEntry | BadgeEntry | PanelEntry | ScreenEntry | CommandEntry | BlockEntry | ModuleEntry;

/** The served `module` descriptor of a view: which plugin, which file, and the file's hash (it keys the cache). */
export type ModuleView = { readonly plugin: string; readonly file: string; readonly css?: string | undefined; readonly hash: string;
  /** The scopes the entry declared in `requires.scope`: the module's `api.client` is narrowed to them. */
  readonly scope: readonly string[];
};

const MODULE_PATH = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;
/** The served module descriptor, read defensively; null when it is absent or not what the app builds an address from. */
export function readModuleView(value: unknown): ModuleView | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const raw = value as Record<string, unknown>;
  const plugin = raw["plugin"];
  const file = raw["file"];
  const css = raw["css"];
  const hash = raw["hash"];
  const safe = (path: unknown): path is string => typeof path === "string" && MODULE_PATH.test(path) && !path.includes("..");
  if (typeof plugin !== "string" || !/^[a-z0-9][a-z0-9_-]*$/.test(plugin) || !safe(file) || typeof hash !== "string" || !/^[0-9a-f]{1,64}$/.test(hash) || (css !== undefined && !safe(css))) {
    return null;
  }
  const scope = Array.isArray(raw["scope"]) ? (raw["scope"] as unknown[]).filter((name): name is string => typeof name === "string") : [];
  return css === undefined ? { plugin, file, hash, scope } : { plugin, file, css, hash, scope };
}

type Raw = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (raw: Raw, name: string): string | null => (typeof raw[name] === "string" ? (raw[name] as string) : null);
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const FIELD_PATH = /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/;
/** A dotted field path, or null when absent or not one. */
const fieldPath = (raw: Raw, name: string): string | null => {
  const value = text(raw, name);
  return value !== null && FIELD_PATH.test(value) ? value : null;
};

/** An https address, or null: the scheme is checked again here, whatever the host said. */
export function httpsUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** An app path: it starts at the root, never leaves it, and is neither an address (`//host`) nor a scheme. */
export const isAppPath = (value: string): boolean => /^\/[A-Za-z0-9/_$.{}:?=&%-]*$/.test(value) && !value.startsWith("//") && !value.includes("..");

function readArgs(value: unknown): Args | null {
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    return null;
  }
  const out: Record<string, string> = {};
  for (const [name, item] of Object.entries(value)) {
    if (typeof item !== "string") {
      return null;
    }
    out[name] = item;
  }
  return out;
}

function readParams(value: unknown): Params | null {
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    return null;
  }
  const out: Record<string, string | number | boolean> = {};
  for (const [name, item] of Object.entries(value)) {
    if (typeof item !== "string" && typeof item !== "number" && typeof item !== "boolean") {
      return null;
    }
    out[name] = item;
  }
  return out;
}

export function readAction(value: unknown): UiAction | null {
  if (!isRecord(value)) {
    return null;
  }
  const args = readArgs(value["args"]);
  if (args === null) {
    return null;
  }
  const id = text(value, "id");
  const name = text(value, "name");
  const to = text(value, "to");
  if (value["type"] === "app" && id !== null && isManifestAction(id)) {
    return { type: "app", id, args };
  }
  if (value["type"] === "navigate") {
    return to !== null && isAppPath(to) ? { type: "navigate", to } : null;
  }
  const params = readParams(value["params"]);
  return value["type"] === "command" && name !== null && params !== null && /^[a-z0-9][a-z0-9_:.-]*$/.test(name) ? { type: "command", name, args, params } : null;
}

export function readWhen(value: unknown, depth = 0): When | null {
  if (!isRecord(value) || depth > 6) {
    return null;
  }
  for (const combinator of ["all", "any"] as const) {
    if (combinator in value) {
      const parts = list(value[combinator]).map((part) => readWhen(part, depth + 1));
      return parts.length === 0 || parts.includes(null) ? null : ({ [combinator]: parts } as When);
    }
  }
  if ("not" in value) {
    const inner = readWhen(value["not"], depth + 1);
    return inner === null ? null : { not: inner };
  }
  const leaf = { ...(text(value, "route") === null ? {} : { route: text(value, "route")! }), ...(text(value, "session_type") === null ? {} : { session_type: text(value, "session_type")! }), ...(text(value, "tool") === null ? {} : { tool: text(value, "tool")! }) };
  return Object.keys(leaf).length === 0 ? null : leaf;
}

/** A block's `source`: null when absent, `undefined` when present but not one this app may run (the block is then refused). */
function readSource(value: unknown): Source | null | undefined {
  if (value === undefined) {
    return null;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const method = DATA_METHODS.find((one) => one === value["method"]);
  const params = readArgs(value["params"]);
  const refresh = value["refresh"] === undefined || value["refresh"] === "on_change" ? "on_change" : value["refresh"];
  const interval = typeof refresh === "number" && Number.isFinite(refresh) ? Math.min(LIMITS.refresh.max, Math.max(LIMITS.refresh.min, Math.round(refresh))) : null;
  if (method === undefined || params === null || (refresh !== "on_change" && interval === null)) {
    return undefined;
  }
  return { method, params, refresh: refresh === "on_change" ? "on_change" : interval! };
}

function readLeaf(value: unknown): LeafBlock | null {
  if (!isRecord(value)) {
    return null;
  }
  const title = text(value, "title");
  const source = readSource(value["source"]);
  if (source === undefined) {
    return null;
  }
  switch (value["kind"]) {
    case UiKind.KeyValue: {
      const rows = list(value["rows"])
        .flatMap((row) => (isRecord(row) && text(row, "label") !== null && text(row, "value") !== null ? [{ label: text(row, "label")!, value: text(row, "value")! }] : []))
        .slice(0, LIMITS.rows);
      return { kind: UiKind.KeyValue, title, rows, source, labelField: fieldPath(value, "label_field"), valueField: fieldPath(value, "value_field") };
    }
    case UiKind.Table: {
      const columns = list(value["columns"])
        .filter((column): column is string => typeof column === "string")
        .slice(0, LIMITS.columns);
      const rows = list(value["rows"])
        .slice(0, LIMITS.rows)
        .map((row) => list(row).map((cell) => (typeof cell === "string" ? cell : "")));
      const fields = list(value["fields"])
        .filter((field): field is string => typeof field === "string" && FIELD_PATH.test(field))
        .slice(0, LIMITS.columns);
      return { kind: UiKind.Table, title, columns, rows, source, fields };
    }
    case UiKind.Markdown:
      return text(value, "text") === null ? null : { kind: UiKind.Markdown, text: text(value, "text")! };
    case UiKind.Form: {
      const submit = isRecord(value["submit"]) ? value["submit"] : null;
      const action = submit === null ? null : readAction(submit["action"]);
      const label = submit === null ? null : text(submit, "label");
      const fields = list(value["fields"]).flatMap((field): FormField[] => {
        const type = isRecord(field) ? text(field, "type") : null;
        if (!isRecord(field) || text(field, "name") === null || text(field, "label") === null || (type !== "string" && type !== "number" && type !== "boolean" && type !== "enum")) {
          return [];
        }
        return [{ name: text(field, "name")!, label: text(field, "label")!, type, choices: list(field["choices"]).filter((choice): choice is string => typeof choice === "string"), required: field["required"] === true }];
      });
      return action === null || label === null ? null : { kind: UiKind.Form, title, fields, submit: { label, action } };
    }
    case UiKind.List: {
      const items = list(value["items"])
        .slice(0, LIMITS.items)
        .flatMap((item): ListItem[] => {
          const route = isRecord(item) ? text(item, "route") : null;
          return isRecord(item) && text(item, "title") !== null && (route === null || isAppPath(route)) ? [{ title: text(item, "title")!, detail: text(item, "detail"), route }] : [];
        });
      return { kind: UiKind.List, title, items, source, titleField: fieldPath(value, "title_field"), detailField: fieldPath(value, "detail_field"), routeField: fieldPath(value, "route_field") };
    }
    case UiKind.Stat: {
      const label = text(value, "label");
      return label === null ? null : { kind: UiKind.Stat, label, value: text(value, "value"), source, field: fieldPath(value, "field"), reduce: value["reduce"] === "count" ? "count" : null };
    }
    default:
      return null;
  }
}

function readBlock(value: unknown): Block | null {
  if (!isRecord(value) || value["kind"] !== UiKind.Tabs) {
    return readLeaf(value);
  }
  const tabs = list(value["tabs"])
    .slice(0, LIMITS.tabs)
    .map((tab) => {
      const title = isRecord(tab) ? text(tab, "title") : null;
      const blocks = isRecord(tab) ? list(tab["blocks"]).slice(0, LIMITS.blocks).map(readLeaf) : [];
      return title === null || blocks.length === 0 || blocks.includes(null) ? null : { title, blocks: blocks as LeafBlock[] };
    });
  return tabs.length === 0 || tabs.includes(null) ? null : { kind: UiKind.Tabs, tabs: tabs as { title: string; blocks: LeafBlock[] }[] };
}

const readBlocks = (value: unknown): readonly Block[] | null => {
  const blocks = list(value).slice(0, LIMITS.blocks).map(readBlock);
  return blocks.length === 0 || blocks.includes(null) ? null : (blocks as Block[]);
};

const readPosition = (value: unknown): Position | undefined => (isRecord(value) && typeof value["x"] === "number" && typeof value["y"] === "number" ? { x: value["x"], y: value["y"] } : undefined);

/** Read one served entry, or null (and a warning) when it is not one this app can show. */
export function readEntry(value: unknown, warn: (message: string) => void = (message) => console.warn(message)): Entry | null {
  const refuse = (why: string): null => {
    warn(`UI entry skipped: ${why}`);
    return null;
  };
  if (!isRecord(value)) {
    return refuse("it is not an object");
  }
  const slot = text(value, "slot");
  if (slot === null || !isUiSlot(slot)) {
    return refuse(`unknown slot "${String(value["slot"])}"`);
  }
  const kind = text(value, "kind") as UiKind | null;
  if (kind === null || !SLOT_KINDS[slot].includes(kind)) {
    return refuse(`slot "${slot}" does not take kind "${String(value["kind"])}"`);
  }
  if (typeof value["order"] !== "number" || !Number.isFinite(value["order"])) {
    return refuse("the order is not a number");
  }
  const key = text(value, "key");
  if (slot === UiSlot.TurnPartTool && key === null) {
    return refuse("a tool renderer needs a key");
  }
  const when = value["when"] === undefined ? undefined : readWhen(value["when"]);
  if (when === null) {
    return refuse("the condition is not one this app reads");
  }
  const requires = isRecord(value["requires"]) ? value["requires"] : null;
  const place = value["place"] === "start" || value["place"] === "end" || value["place"] === "options" ? value["place"] : undefined;
  const common: Common = {
    slot,
    key,
    order: value["order"],
    when,
    contract: requires !== null && typeof requires["contract"] === "number" ? requires["contract"] : undefined,
    priority: typeof value["priority"] === "number" && Number.isFinite(value["priority"]) ? value["priority"] : undefined,
    hidden: value["hidden"] === true,
    place,
    after: text(value, "after") ?? undefined,
    replaces: text(value, "replaces") ?? undefined,
  };
  const label = text(value, "label");
  const icon = text(value, "icon") ?? undefined;
  switch (kind) {
    case UiKind.Link: {
      const url = text(value, "url");
      const route = text(value, "route");
      if (label === null || (url === null) === (route === null)) {
        return refuse("a link needs a label and a url or a route");
      }
      if (url !== null && httpsUrl(url) === null) {
        return refuse("a link goes to an https address");
      }
      if (route !== null && !isAppPath(route)) {
        return refuse("a route is an app path");
      }
      return { ...common, kind, label, icon, route, url: url === null ? null : httpsUrl(url) };
    }
    case UiKind.Button: {
      const action = readAction(value["action"]);
      return label === null || action === null ? refuse("a button needs a label and an action from the list") : { ...common, kind, label, icon, action };
    }
    case UiKind.Badge: {
      const source = isRecord(value["source"]) ? text(value["source"], "method") : null;
      const method = BADGE_METHODS.find((one) => one === source);
      const reduce = value["reduce"] === "count" || value["reduce"] === "present" ? value["reduce"] : null;
      return label === null || method === undefined || reduce === null ? refuse("a badge needs a label, a listed method and a reduce") : { ...common, kind, label, icon, method, reduce };
    }
    case UiKind.Panel: {
      const title = text(value, "title");
      const blocks = readBlocks(value["blocks"]);
      const width = typeof value["width"] === "number" && Number.isFinite(value["width"]) ? value["width"] : undefined;
      return title === null || blocks === null ? refuse("a panel needs a title and blocks it can read") : { ...common, kind, title, icon, blocks, defaultPosition: readPosition(value["default_position"]), width };
    }
    case UiKind.Screen: {
      const title = text(value, "title");
      const layout = value["layout"] === "stack" || value["layout"] === "columns" || value["layout"] === "tabs" ? value["layout"] : null;
      const sections = list(value["sections"])
        .slice(0, LIMITS.sections)
        .map((section) => {
          const blocks = isRecord(section) ? readBlocks(section["blocks"]) : null;
          return blocks === null || !isRecord(section) ? null : { title: text(section, "title"), blocks };
        });
      return title === null || layout === null || sections.length === 0 || sections.includes(null) ? refuse("a screen needs a title, a layout and sections it can read") : { ...common, kind, title, icon, layout, sections: sections as Section[] };
    }
    case UiKind.Command: {
      const title = text(value, "title");
      const action = readAction(value["action"]);
      return title === null || action === null ? refuse("a command needs a title and an action from the list") : { ...common, kind, title, icon, action, shortcut: text(value, "shortcut") ?? undefined };
    }
    case UiKind.KeyValue:
    case UiKind.Table:
    case UiKind.Markdown: {
      const block = readLeaf(value);
      return block === null || (block.kind !== UiKind.KeyValue && block.kind !== UiKind.Table && block.kind !== UiKind.Markdown) ? refuse(`the ${kind} is not readable`) : ({ ...common, ...block } as BlockEntry);
    }
    case UiKind.Module: {
      const title = text(value, "title");
      const file = text(value, "entry");
      const width = typeof value["width"] === "number" && Number.isFinite(value["width"]) ? value["width"] : undefined;
      return title === null || file === null
        ? refuse("a module needs a title and an entry file")
        : { ...common, kind, title, icon, entry: file, css: text(value, "css") ?? undefined, exportName: text(value, "export") ?? "default", defaultPosition: readPosition(value["default_position"]), width };
    }
    case UiKind.Form:
    case UiKind.List:
    case UiKind.Stat:
    case UiKind.Tabs:
      return refuse(`a ${kind} lives in a panel or a screen`);
    default:
      return refuse(`unknown kind "${String(kind)}"`);
  }
}

// ── bindings ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** What `${...}` can name: the context of the slot, as plain data. */
export type Bindings = {
  readonly sessionId?: string;
  readonly projectId?: string;
  readonly sessionType?: string | null;
  readonly turnId?: string;
  readonly turnState?: string;
  readonly toolName?: string;
  readonly input?: unknown;
  readonly output?: unknown;
};

/** A JSON value by dotted path; a missing step is undefined. A string that holds JSON is read as JSON (a tool's output is text). */
function byPath(root: unknown, path: readonly string[]): unknown {
  let current = root;
  if (typeof current === "string") {
    try {
      current = JSON.parse(current);
    } catch {
      return path.length === 0 ? current : undefined;
    }
  }
  for (const step of path) {
    if (!isRecord(current) || !Object.hasOwn(current, step)) {
      return undefined;
    }
    current = current[step];
  }
  return current;
}

export const asText = (value: unknown): string => (value === undefined || value === null ? "" : typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : JSON.stringify(value));

function valueOf(name: string, given: Bindings): string {
  const [head, ...rest] = name.split(".");
  switch (`${head}.${rest[0] ?? ""}`) {
    case "session.id":
      return given.sessionId ?? "";
    case "project.id":
      return given.projectId ?? "";
    case "session.type":
      return given.sessionType ?? "";
    case "turn.id":
      return given.turnId ?? "";
    case "turn.state":
      return given.turnState ?? "";
    case "tool.name":
      return given.toolName ?? "";
    case "tool.input":
      return asText(byPath(given.input, rest.slice(1)));
    case "tool.output":
      return asText(byPath(given.output, rest.slice(1)));
    default:
      return "";
  }
}

/** A field of one result item by dotted path (`workspace.path`); each step is tried as written, then in camelCase (the client reads `session_id` as `sessionId`). Text is never evaluated. */
export function fieldOf(item: unknown, path: string): unknown {
  let current = item;
  for (const step of path.split(".")) {
    if (!isRecord(current)) {
      return undefined;
    }
    const camel = step.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
    current = Object.hasOwn(current, step) ? current[step] : Object.hasOwn(current, camel) ? current[camel] : undefined;
  }
  return current;
}

/** Substitute `${name}`. A name the slot does not offer, or a missing path, is the empty string: the text is data, never evaluated. */
export const bind = (template: string, given: Bindings): string => template.replace(/\$\{([^}]*)\}/g, (_match, name: string) => valueOf(name, given));

export const bindArgs = (args: Args, given: Bindings): Args => Object.fromEntries(Object.entries(args).map(([name, value]) => [name, bind(value, given)]));
