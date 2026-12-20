import { COMMAND_NAME } from "@agent-harness/core";
import { CommandAccess, CommandArgumentType, CommandKind, CommandRequires } from "@agent-harness/kernel";
import type { CommandOrigin, ICommandArgument, ICommandEntry } from "@agent-harness/kernel";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";


export class CommandRefused extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(`${path}: ${message}`);
    this.name = "CommandRefused";
  }
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export function parseCommandMarkdown(text: string, path = "command.md"): { readonly data: Readonly<Record<string, unknown>>; readonly body: string } {
  const found = FRONTMATTER.exec(text);
  if (found === null) {
    return { data: {}, body: text };
  }
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(found[1] ?? "");
  } catch (error) {
    throw new CommandRefused(path, `the front matter is not valid YAML: ${reason(error)}`);
  }
  const data = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  return { data, body: found[2] ?? "" };
}

const TYPES: readonly string[] = Object.values(CommandArgumentType);

function argumentOf(raw: unknown, path: string): ICommandArgument {
  if (typeof raw === "string" && raw !== "") {
    return { name: raw, description: "", required: false, type: CommandArgumentType.String };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new CommandRefused(path, "an argument is a name or a table with name, description, required, type and choices");
  }
  const one = raw as Record<string, unknown>;
  const name = one["name"];
  if (typeof name !== "string" || !/^[a-z][a-z0-9_-]*$/i.test(name)) {
    throw new CommandRefused(path, `an argument needs a name of letters, digits, _ and -, not ${JSON.stringify(name)}`);
  }
  const type = one["type"] ?? CommandArgumentType.String;
  if (typeof type !== "string" || !TYPES.includes(type)) {
    throw new CommandRefused(path, `argument ${name}: type is one of ${TYPES.join(", ")}`);
  }
  const choices = one["choices"];
  if (choices !== undefined && (!Array.isArray(choices) || choices.some((choice) => typeof choice !== "string"))) {
    throw new CommandRefused(path, `argument ${name}: choices is a list of strings`);
  }
  if (type === CommandArgumentType.Enum && (choices === undefined || choices.length === 0)) {
    throw new CommandRefused(path, `argument ${name}: an enum needs choices`);
  }
  return {
    name,
    description: typeof one["description"] === "string" ? one["description"] : "",
    required: one["required"] === true,
    type: type as ICommandArgument["type"],
    ...(choices === undefined ? {} : { choices: choices as string[] }),
  };
}

export interface ICommandFile {
  readonly name: string;
  readonly entry: ICommandEntry;
}

export function parseCommandFile(text: string, path: string, namespace: readonly string[], fallback: string, origin: CommandOrigin): ICommandFile {
  const { data, body } = parseCommandMarkdown(text, path);
  const own = data["name"] ?? fallback;
  if (typeof own !== "string") {
    throw new CommandRefused(path, "name is a string");
  }
  const name = [...namespace, own].join(":");
  if (!COMMAND_NAME.test(name)) {
    throw new CommandRefused(path, `"${name}" is not a command name: lower case letters, digits, - and _, joined by : for a namespace`);
  }
  const flag = (key: string): boolean => {
    const value = data[key];
    if (value !== undefined && typeof value !== "boolean") {
      throw new CommandRefused(path, `${key} is true or false`);
    }
    return value === true;
  };
  const description = data["description"];
  if (description !== undefined && typeof description !== "string") {
    throw new CommandRefused(path, "description is a string");
  }
  const declared = data["arguments"];
  if (declared !== undefined && !Array.isArray(declared)) {
    throw new CommandRefused(path, "arguments is a list");
  }
  const given = data["argument-hint"];
  const hint = Array.isArray(given) && given.every((one) => typeof one === "string" || typeof one === "number") ? `[${given.join(", ")}]` : given;
  if (hint !== undefined && typeof hint !== "string") {
    throw new CommandRefused(path, "argument-hint is a string");
  }
  const model = data["model"];
  if (model !== undefined && typeof model !== "string") {
    throw new CommandRefused(path, "model is a string");
  }
  const tools = data["allowed-tools"];
  const allowed = typeof tools === "string" ? tools.split(",").map((tool) => tool.trim()).filter((tool) => tool !== "") : tools;
  if (allowed !== undefined && (!Array.isArray(allowed) || allowed.some((tool) => typeof tool !== "string"))) {
    throw new CommandRefused(path, "allowed-tools is a list of tool names");
  }
  const template = body.trim();
  if (template === "") {
    throw new CommandRefused(path, "the file has no text after its front matter");
  }
  const confirm = flag("confirm");
  const override = flag("override");
  const entry: ICommandEntry = {
    kind: CommandKind.Prompt,
    description: description ?? template.split(/\r?\n/, 1)[0]!.slice(0, 120),
    access: CommandAccess.Write,
    requires: CommandRequires.Run,
    template,
    origin,
    file: path,
    ...((declared ?? []).length === 0 ? {} : { arguments: (declared as unknown[]).map((one) => argumentOf(one, path)) }),
    ...(hint === undefined ? {} : { argumentHint: hint }),
    ...(confirm ? { confirm } : {}),
    ...(override ? { override } : {}),
    ...(model === undefined ? {} : { model }),
    ...(allowed === undefined ? {} : { allowedTools: allowed as string[] }),
  };
  return { name, entry };
}

export interface ICommandPath {
  readonly path: string;
  readonly namespace: readonly string[];
  readonly base: string;
}

export function commandPaths(directory: string): ICommandPath[] {
  const root = resolve(directory);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    return [];
  }
  const found: ICommandPath[] = [];
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory() && !entry.name.startsWith(".")) {
        walk(path);
      } else if (entry.isFile() && entry.name.endsWith(".md") && entry.name !== "README.md") {
        found.push({ path, namespace: relative(root, folder).split(sep).filter((part) => part !== ""), base: entry.name.slice(0, -3) });
      }
    }
  };
  walk(root);
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

export function commandFolders(directory: string): string[] {
  const root = resolve(directory);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    return [];
  }
  return [root, ...new Set(commandPaths(root).map((one) => join(...[root, ...one.namespace])))].filter((folder, index, all) => all.indexOf(folder) === index);
}

export function readCommandText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    throw new CommandRefused(path, `cannot be read: ${reason(error)}`);
  }
}
