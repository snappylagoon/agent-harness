import { CommandErrorCode, CommandFileErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { CommandKind, CommandOrigin } from "@agent-harness/kernel";
import type { ICommandArgument, ICommandEntry } from "@agent-harness/kernel";
import { CommandRefused, parseCommandFile, parseCommandMarkdown } from "@agent-harness/plugin-commands";
import type { CommandsFiles } from "@agent-harness/plugin-commands/Directory";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused } from "@agent-harness/sessions/services";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";

import type { IHost } from "../Host";
import { writeFileAtomic } from "@agent-harness/plugin-prompts";
import { canEditCommand, listCommands } from "./Commands";
import type { CommandHolds, CommandListed } from "./Commands";

/**
 * The host's methods for the user's prompt commands (docs/COMMANDS.md, "Writing, importing and exporting"): one `<name>.md` file per command in the
 * `commandsDir` folder, which the `commands-directory` plugin reads. A text is checked with the plugin's own `parseCommandFile` before anything is
 * written, so the file the host writes is one the plugin accepts, and then with the rules below, which keep a file a person pastes from doing more than
 * a prompt may. A write or a removal re-reads the folder at once (`commandsFiles`), so the command is listed and runnable straight away.
 */

export type CommandDetailed = CommandListed & {
  /** The body of a prompt command: placeholders `$ARGUMENTS`, `$1` to `$9`, `$name`, `$$`. Empty for an action or a client command. */
  readonly template: string;
  /** The file as written (a command of the user's folder), or the file a prompt command would be written as (any other); empty for an action or a client command. */
  readonly fileText: string;
};

export type ImportCommandOutput = {
  readonly valid: boolean;
  readonly errors: readonly { readonly path: string; readonly message: string }[];
  readonly preview: {
    readonly name: string;
    readonly description: string;
    readonly arguments: readonly ICommandArgument[];
    readonly argumentHint: string;
    readonly template: string;
    readonly fileText: string;
  } | null;
  readonly exists: boolean;
  readonly saved: CommandDetailed | null;
};

export type CommandCallerInput = { readonly caller: AiCaller; readonly holds?: CommandHolds };
export type SaveCommandInput = CommandCallerInput & { readonly commandId?: string; readonly text: string };

const filesOf = (host: IHost): CommandsFiles | undefined => host.kernel.root.get("commandsFiles" as never) as CommandsFiles | undefined;

function folderOf(host: IHost): string {
  const folder = host.commandsDir;
  if (folder === null) {
    throw new SessionRefused(CommandFileErrorCode.NotConfigured, "this host keeps no folder for the user's commands: start it with a commands folder");
  }
  return folder;
}

type Registered = { readonly id: string; readonly entry: ICommandEntry };

const registered = (host: IHost): Registered[] => host.kernel.root.commands.list().map(({ id, entry }) => ({ id, entry }));
const nameOf = (one: Registered): string => one.entry.name ?? one.id;

/** The command a caller names: a registry id as `commands.list` gives it, else a name (`/name` is also taken). */
function find(host: IHost, key: string): Registered {
  const all = registered(host);
  const wanted = key.startsWith("/") ? key.slice(1) : key;
  const found = all.find((one) => one.id === key) ?? all.find((one) => nameOf(one) === wanted);
  if (found === undefined) {
    throw new SessionNotFound(CommandErrorCode.NotFound, `no command '${key}'`);
  }
  return found;
}

/** The file of a command of the user's folder, which a person may change: `command_read_only` for any other. */
function editable(host: IHost, found: Registered): string {
  if (!canEditCommand(host, found.entry) || found.entry.file === undefined) {
    throw new SessionForbidden(CommandFileErrorCode.ReadOnly, `'${nameOf(found)}' is not a file of the user's commands folder and cannot be changed or removed: copy its text into a new command to edit it`);
  }
  return found.entry.file;
}

// --- the text of a command file ---

const json = (value: unknown): string => JSON.stringify(value);

/** The file a prompt command would be written as: the keys a saved file may carry (`name`, `description`, `argument-hint`, `arguments`) and the template. Empty for a command with no template. */
export function commandFileText(name: string, entry: ICommandEntry): string {
  if (entry.kind !== CommandKind.Prompt || entry.template === undefined) {
    return "";
  }
  // JSON is YAML: a quoted string or a flow table is read back as it was written
  const lines = ["---", `name: ${json(name)}`, `description: ${json(entry.description)}`];
  if (entry.argumentHint !== undefined && entry.argumentHint !== "") {
    lines.push(`argument-hint: ${json(entry.argumentHint)}`);
  }
  if ((entry.arguments ?? []).length > 0) {
    lines.push("arguments:", ...(entry.arguments ?? []).map((one) => `  - ${json(one)}`));
  }
  lines.push("---", entry.template, "");
  return lines.join("\n");
}

const LABEL = "the command";

type Read = { readonly name: string; readonly entry: ICommandEntry };

/**
 * The command `text` reads as, or a `command_invalid` that says why not: the plugin's own refusals, then the rules of a saved file (a flat name; no `override`,
 * `confirm`, `model` or `allowed-tools`). `fallback` is the name a file without `name` has (the file being updated); null: `name` is needed.
 */
function checked(text: string, fallback: string | null): Read {
  const invalid = (why: string): SessionRefused => new SessionRefused(CommandFileErrorCode.Invalid, why);
  let read: Read;
  try {
    if (fallback === null && parseCommandMarkdown(text, LABEL).data["name"] === undefined) {
      throw invalid("name is needed: give the command a name in the front matter (name: my-command)");
    }
    read = parseCommandFile(text, LABEL, [], fallback ?? "", CommandOrigin.User);
  } catch (error) {
    if (error instanceof CommandRefused) {
      throw invalid(error.message.slice(`${LABEL}: `.length));
    }
    throw error;
  }
  const { name, entry } = read;
  if (name.includes(":")) {
    throw invalid(`"${name}" has a namespace: a saved command is a flat name (lower case letters, digits, - and _)`);
  }
  if (entry.override === true) {
    throw invalid("override: true is not allowed: a saved command may not replace a built-in such as /approve or /delete");
  }
  if (entry.confirm === true) {
    throw invalid("confirm: true is not supported in a saved command: remove it");
  }
  if (entry.model !== undefined) {
    throw invalid("model is not supported in a saved command (it is recorded but never applied): remove it");
  }
  if (entry.allowedTools !== undefined) {
    throw invalid("allowed-tools is not supported in a saved command (it is recorded but never applied): remove it");
  }
  return read;
}

// --- reading ---

/** The file as it is on disk for a command of the user's folder, else the file a prompt command would be written as. */
function fileTextOf(host: IHost, found: Registered): string {
  const path = canEditCommand(host, found.entry) ? found.entry.file : undefined;
  return path !== undefined && existsSync(path) ? readFileSync(path, "utf8") : commandFileText(nameOf(found), found.entry);
}

async function detailOf(host: IHost, input: CommandCallerInput, found: Registered): Promise<CommandDetailed> {
  const listed = (await listCommands(host, { caller: input.caller, holds: input.holds })).items.find((one) => one.id === found.id);
  if (listed === undefined) {
    throw new SessionNotFound(CommandErrorCode.NotFound, `no command '${found.id}'`);
  }
  return { ...listed, template: found.entry.template ?? "", fileText: fileTextOf(host, found) };
}

/** `commands.get`: one command as `commands.list` shows it, with its template and the text of its file. `command_not_found` when none has that id or name. */
export async function getCommand(host: IHost, input: CommandCallerInput & { readonly commandId: string }): Promise<CommandDetailed> {
  return await detailOf(host, input, find(host, input.commandId));
}

// --- writing ---

/**
 * `commands.save`: check `text` (the whole file), then write it atomically as `<name>.md` in the user's folder. With `commandId` the command is updated (a
 * changed `name` renames the file); only a file of the folder can be (`command_read_only`). Without it a new command is made, and a name that any command
 * already has is `command_exists`. A text that is refused is `command_invalid` and nothing is written.
 */
export async function saveCommand(host: IHost, input: SaveCommandInput): Promise<CommandDetailed> {
  const folder = folderOf(host);
  const replacing = input.commandId === undefined ? undefined : find(host, input.commandId);
  const replacingPath = replacing === undefined ? undefined : editable(host, replacing);
  const { name } = checked(input.text, replacingPath === undefined ? null : basename(replacingPath, ".md"));
  const target = resolve(join(folder, `${name}.md`));
  const taken = registered(host).some((one) => nameOf(one) === name && one.id !== replacing?.id) || (existsSync(target) && target !== resolve(replacingPath ?? ""));
  if (taken) {
    throw new SessionConflict(CommandFileErrorCode.Exists, `a command named '${name}' already exists`);
  }
  writeFileAtomic(target, input.text);
  if (replacingPath !== undefined && resolve(replacingPath) !== target) {
    rmSync(replacingPath, { force: true });
  }
  filesOf(host)?.refresh();
  const written = registered(host).find((one) => one.entry.file !== undefined && resolve(one.entry.file) === target);
  if (written === undefined) {
    throw new SessionNotFound(CommandErrorCode.NotFound, `the command '${name}' was written but is not listed: see the console for the file's refusal`);
  }
  return await detailOf(host, input, written);
}

/** `commands.delete`: remove the file of a command of the user's folder. */
export function deleteCommand(host: IHost, commandId: string): Record<string, never> {
  folderOf(host);
  rmSync(editable(host, find(host, commandId)), { force: true });
  filesOf(host)?.refresh();
  return {};
}

/** `commands.import`: check the text as `commands.save` does and say what it is, and write it only when `save` is true. It runs nothing. A text that does not read answers `valid: false`. */
export async function importCommand(host: IHost, input: CommandCallerInput & { readonly text: string; readonly save?: boolean }): Promise<ImportCommandOutput> {
  let read: Read;
  try {
    read = checked(input.text, null);
  } catch (error) {
    if (error instanceof SessionRefused) {
      return { valid: false, errors: [{ path: "", message: error.message }], preview: null, exists: false, saved: null };
    }
    throw error;
  }
  const { name, entry } = read;
  const exists = registered(host).some((one) => nameOf(one) === name);
  const saved = input.save === true ? await saveCommand(host, { caller: input.caller, holds: input.holds, text: input.text }) : null;
  const preview = { name, description: entry.description, arguments: entry.arguments ?? [], argumentHint: entry.argumentHint ?? "", template: entry.template ?? "", fileText: input.text };
  return { valid: true, errors: [], preview, exists, saved };
}

/** `commands.export`: the text of a prompt command to share, and a name for its file. A file of the user's folder is its text as written when it names itself, else the file it would be saved as. */
export function exportCommand(host: IHost, commandId: string): { readonly text: string; readonly fileName: string } {
  const found = find(host, commandId);
  const name = nameOf(found);
  const written = fileTextOf(host, found);
  const named = written !== "" && parseCommandMarkdown(written, LABEL).data["name"] !== undefined;
  return { text: named ? written : commandFileText(name, found.entry), fileName: `${name.replaceAll(":", "-")}.md` };
}
