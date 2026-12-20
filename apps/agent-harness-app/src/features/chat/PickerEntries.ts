import type { MethodResult } from "@agent-harness/client-sdk";

import { assertNever } from "@agent-harness/client-sdk";

import { MentionScope } from "./MentionSyntax";
import { scopeBadge } from "../settings/ScriptBadges";


export type CommandItem = MethodResult<"commands.list">["items"][number];
export type SkillItem = MethodResult<"skills.list">["items"][number];
export type ToolItem = MethodResult<"tools.list">["items"][number];
export type PluginItem = MethodResult<"plugins.list">["items"][number];

export const RowKind = { Command: "command", Skill: "skill", File: "file", Folder: "folder" } as const;
export type RowKind = (typeof RowKind)[keyof typeof RowKind];

export type PickerRow = {
  readonly id: string;
  readonly kind: RowKind;
  readonly name: string;
  readonly namespace: string | null;
  readonly description: string;
  readonly hint: string;
  readonly badge: CommandItem["kind"] | "";
  readonly origin: string;
  readonly scope?: string;
  readonly confirm: boolean;
  readonly path: string;
  readonly requiredArguments: number;
  readonly selectable: boolean;
  readonly reason: string | null;
};

type DisabledReason = NonNullable<CommandItem["disabledReason"]>;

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
    ...(scopeBadge(item.scope) === null ? {} : { scope: scopeBadge(item.scope)!.label }),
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

export type FileHit = MethodResult<"files.find">["items"][number];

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

export const mergedRows = (commands: readonly PickerRow[], skills: readonly PickerRow[]): readonly PickerRow[] => [...skills, ...commands];

export function rowsForScope(scope: MentionScope, lists: { readonly commands: readonly PickerRow[]; readonly skills: readonly PickerRow[]; readonly files: readonly PickerRow[] }): readonly PickerRow[] {
  switch (scope) {
    case MentionScope.All:
      return [...lists.skills, ...lists.commands, ...lists.files];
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
const KIND_ORDER = [RowKind.Skill, RowKind.Command, RowKind.File, RowKind.Folder] as const;

export function groupByKind(rows: readonly PickerRow[]): readonly { readonly kind: RowKind; readonly label: string; readonly rows: readonly PickerRow[] }[] {
  return KIND_ORDER.map((kind) => ({ kind, label: KIND_GROUP_LABEL[kind], rows: rows.filter((row) => row.kind === kind) })).filter((group) => group.rows.length > 0);
}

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

export const ORIGIN_ORDER = ["builtin", "plugin", "user", "workspace"] as const;
export const ORIGIN_LABEL: Readonly<Record<(typeof ORIGIN_ORDER)[number], string>> = { builtin: "Built in", plugin: "Plugins", user: "Your commands", workspace: "Working folder (untrusted)" };

export function groupByOrigin(rows: readonly PickerRow[]): readonly { readonly origin: (typeof ORIGIN_ORDER)[number]; readonly rows: readonly PickerRow[] }[] {
  return ORIGIN_ORDER.map((origin) => ({ origin, rows: rows.filter((row) => row.origin === origin) })).filter((group) => group.rows.length > 0);
}

export const usageOf = (row: Pick<PickerRow, "name" | "hint">): string => (row.hint === "" ? `/${row.name}` : `/${row.name} ${row.hint}`);

export const KIND_LABEL: Readonly<Record<CommandItem["kind"], string>> = { prompt: "prompt", action: "action", client: "app" };
