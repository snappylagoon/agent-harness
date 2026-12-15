import type { MethodResult } from "@agent-harness/client-sdk";

import { assertNever } from "@agent-harness/client-sdk";

import { MentionScope } from "./MentionSyntax";

// What the pickers and the "+" menu's lists show, as plain data: a row for each command or skill, the words that say why one cannot be chosen,
// the order, and the search. Pure; the components only draw them.

export type CommandItem = MethodResult<"commands.list">["items"][number];
export type SkillItem = MethodResult<"skills.list">["items"][number];
export type ToolItem = MethodResult<"tools.list">["items"][number];
export type PluginItem = MethodResult<"plugins.list">["items"][number];

export const RowKind = { Command: "command", Skill: "skill", File: "file", Folder: "folder" } as const;
export type RowKind = (typeof RowKind)[keyof typeof RowKind];

/** A row of a picker or a list. `name` is what is typed after `/` or `$`. */
export type PickerRow = {
  readonly id: string;
  readonly kind: RowKind;
  readonly name: string;
  readonly namespace: string | null;
  readonly description: string;
  readonly hint: string;
  /** The command's kind (`prompt`, `action`, `client`); empty for a skill. */
  readonly badge: CommandItem["kind"] | "";
  /** Where it came from (`builtin`, `user`, `workspace`, `plugin`); empty for a skill. */
  readonly origin: string;
  readonly confirm: boolean;
  /** The absolute path of a file or folder row; empty for a command or a skill. */
  readonly path: string;
  readonly requiredArguments: number;
  /** Can be chosen. */
  readonly selectable: boolean;
  /** Why not, in words (the tooltip); null when it can be. */
  readonly reason: string | null;
};

type DisabledReason = NonNullable<CommandItem["disabledReason"]>;

/** The words for a command that is off. */
export function reasonText(reason: DisabledReason): string {
  switch (reason) {
    case "not_enabled":
      return "Not turned on for this session";
    case "disabled":
      return "Turned off in the settings";
    case "workspace_off":
      return "Commands of the working folder are off. Turn commands.workspace on in the session type to use them";
    case "colliding":
      return "Another command has the same name";
    case "shadowed":
      return "A file with override: true replaces it";
    case "malformed":
      return "The command file could not be read";
    default:
      return assertNever(reason, "disabled reason");
  }
}

export function commandRow(item: CommandItem): PickerRow {
  const reason = item.disabledReason !== null ? reasonText(item.disabledReason) : !item.enabled ? "Turned off" : !item.allowed ? "You are not allowed to run it here" : item.standing !== "active" ? reasonText(item.standing === "shadowed" ? "shadowed" : "colliding") : null;
  return {
    id: `command:${item.id}`,
    kind: RowKind.Command,
    name: item.name,
    namespace: item.namespace,
    description: item.description,
    hint: item.argumentHint,
    badge: item.kind,
    origin: item.origin,
    confirm: item.confirm,
    path: "",
    requiredArguments: item.arguments.filter((argument) => argument.required).length,
    selectable: reason === null,
    reason,
  };
}

export function skillRow(item: SkillItem): PickerRow {
  return {
    id: `skill:${item.name}`,
    kind: RowKind.Skill,
    name: item.name,
    namespace: null,
    description: item.description,
    hint: item.inputs.map((input) => `<${input.name}>`).join(" "),
    badge: "",
    origin: "",
    confirm: false,
    path: "",
    requiredArguments: 0,
    selectable: true,
    reason: null,
  };
}

/** A hit of `files.find` (defined here: the method is built elsewhere). */
export type FileHit = { readonly name: string; readonly path: string; readonly dir: string; readonly kind: "file" | "folder"; readonly root: string };

export function fileRow(hit: FileHit): PickerRow {
  return {
    id: `${hit.kind}:${hit.path}`,
    kind: hit.kind === "folder" ? RowKind.Folder : RowKind.File,
    name: hit.name,
    namespace: null,
    description: hit.dir,
    hint: "",
    badge: "",
    origin: "",
    confirm: false,
    path: hit.path,
    requiredArguments: 0,
    selectable: true,
    reason: null,
  };
}

/** The `/` list: the commands, then the skills (each already filtered, each in its own order). */
export const mergedRows = (commands: readonly PickerRow[], skills: readonly PickerRow[]): readonly PickerRow[] => [...commands, ...skills];

/** The rows a scope shows: commands, then skills, then files and folders as the list has them. */
export function rowsForScope(scope: MentionScope, lists: { readonly commands: readonly PickerRow[]; readonly skills: readonly PickerRow[]; readonly files: readonly PickerRow[] }): readonly PickerRow[] {
  switch (scope) {
    case MentionScope.All:
      return [...lists.commands, ...lists.skills, ...lists.files];
    case MentionScope.Commands:
      return lists.commands;
    case MentionScope.Skills:
      return lists.skills;
    case MentionScope.Files:
      return lists.files.filter((row) => row.kind === RowKind.File);
    case MentionScope.Folders:
      return lists.files.filter((row) => row.kind === RowKind.Folder);
    default:
      return assertNever(scope, "mention scope");
  }
}

export const KIND_GROUP_LABEL: Readonly<Record<RowKind, string>> = { command: "Commands", skill: "Skills", file: "Files", folder: "Folders" };
const KIND_ORDER = [RowKind.Command, RowKind.Skill, RowKind.File, RowKind.Folder] as const;

/** The rows grouped by kind in a fixed order, empty groups dropped. */
export function groupByKind(rows: readonly PickerRow[]): readonly { readonly kind: RowKind; readonly label: string; readonly rows: readonly PickerRow[] }[] {
  return KIND_ORDER.map((kind) => ({ kind, label: KIND_GROUP_LABEL[kind], rows: rows.filter((row) => row.kind === kind) })).filter((group) => group.rows.length > 0);
}

/** Headings are worth drawing only when more than one kind is present. */
export const showGroups = (rows: readonly PickerRow[]): boolean => new Set(rows.map((row) => row.kind)).size > 1;

/** 0 the name starts with the query, 1 holds it, 2 the namespace does, 3 the description does; null no match. */
function rank(row: PickerRow, query: string): number | null {
  const name = row.name.toLowerCase();
  if (name.startsWith(query)) {
    return 0;
  }
  if (name.includes(query)) {
    return 1;
  }
  if ((row.namespace ?? "").toLowerCase().includes(query)) {
    return 2;
  }
  return row.description.toLowerCase().includes(query) ? 3 : null;
}

/** The rows that match `query` (the name, the namespace or the description, any case), best first; the order of the list within a rank. */
export function filterRows(rows: readonly PickerRow[], query: string): readonly PickerRow[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") {
    return rows;
  }
  return rows
    .map((row, at) => ({ row, at, score: rank(row, needle) }))
    .filter((entry): entry is { row: PickerRow; at: number; score: number } => entry.score !== null)
    .sort((a, b) => a.score - b.score || a.at - b.at)
    .map((entry) => entry.row);
}

/** The groups of the "+" menu's Commands list, in this order. */
export const ORIGIN_ORDER = ["builtin", "plugin", "user", "workspace"] as const;
export const ORIGIN_LABEL: Readonly<Record<(typeof ORIGIN_ORDER)[number], string>> = { builtin: "Built in", plugin: "Plugins", user: "Your commands", workspace: "Working folder (untrusted)" };

export function groupByOrigin(rows: readonly PickerRow[]): readonly { readonly origin: (typeof ORIGIN_ORDER)[number]; readonly rows: readonly PickerRow[] }[] {
  return ORIGIN_ORDER.map((origin) => ({ origin, rows: rows.filter((row) => row.origin === origin) })).filter((group) => group.rows.length > 0);
}

/** The usage line of a command: `/name [title]`. */
export const usageOf = (row: Pick<PickerRow, "name" | "hint">): string => (row.hint === "" ? `/${row.name}` : `/${row.name} ${row.hint}`);

/** The one word that says what a command is, for its badge. */
export const KIND_LABEL: Readonly<Record<CommandItem["kind"], string>> = { prompt: "prompt", action: "action", client: "app" };
