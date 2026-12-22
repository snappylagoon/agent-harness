import { USER_PROMPT_NAME } from "@agent-harness/core";
import { CommandArgumentType } from "@agent-harness/kernel";
import type { ICommandArgument, IUserPromptEntry, UserPromptOrigin } from "@agent-harness/kernel";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

export class UserPromptRefused extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(`${path}: ${message}`);
    this.name = "UserPromptRefused";
  }
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export function parseUserPromptMarkdown(text: string, path = "prompt.md"): { readonly data: Readonly<Record<string, unknown>>; readonly body: string } {
  const found = FRONTMATTER.exec(text);
  if (found === null) {
    return { data: {}, body: text };
  }
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(found[1] ?? "");
  } catch (error) {
    throw new UserPromptRefused(path, `the front matter is not valid YAML: ${reason(error)}`);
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
    throw new UserPromptRefused(path, "an argument is a name or a table with name, description, required, type and choices");
  }
  const one = raw as Record<string, unknown>;
  const name = one["name"];
  if (typeof name !== "string" || !/^[a-z][a-z0-9_-]*$/i.test(name)) {
    throw new UserPromptRefused(path, `an argument needs a name of letters, digits, _ and -, not ${JSON.stringify(name)}`);
  }
  const type = one["type"] ?? CommandArgumentType.String;
  if (typeof type !== "string" || !TYPES.includes(type)) {
    throw new UserPromptRefused(path, `argument ${name}: type is one of ${TYPES.join(", ")}`);
  }
  const choices = one["choices"];
  if (choices !== undefined && (!Array.isArray(choices) || choices.some((choice) => typeof choice !== "string"))) {
    throw new UserPromptRefused(path, `argument ${name}: choices is a list of strings`);
  }
  if (type === CommandArgumentType.Enum && (choices === undefined || choices.length === 0)) {
    throw new UserPromptRefused(path, `argument ${name}: an enum needs choices`);
  }
  return {
    name,
    description: typeof one["description"] === "string" ? one["description"] : "",
    required: one["required"] === true,
    type: type as ICommandArgument["type"],
    ...(choices === undefined ? {} : { choices: choices as string[] }),
  };
}

export interface IUserPromptFile {
  readonly name: string;
  readonly entry: IUserPromptEntry;
  readonly rawData: Readonly<Record<string, unknown>>;
}

export function parseUserPromptFile(
  text: string,
  path: string,
  namespace: readonly string[],
  fallback: string,
  origin: UserPromptOrigin,
): IUserPromptFile {
  const { data, body } = parseUserPromptMarkdown(text, path);
  const own = data["name"] ?? fallback;
  if (typeof own !== "string") {
    throw new UserPromptRefused(path, "name is a string");
  }
  const name = [...namespace, own].join(":");
  if (!USER_PROMPT_NAME.test(name)) {
    throw new UserPromptRefused(path, `"${name}" is not a prompt name: lower case letters, digits, - and _, joined by : for a namespace`);
  }
  const flag = (key: string): boolean => {
    const value = data[key];
    if (value !== undefined && typeof value !== "boolean") {
      throw new UserPromptRefused(path, `${key} is true or false`);
    }
    return value === true;
  };
  const description = data["description"];
  if (description !== undefined && typeof description !== "string") {
    throw new UserPromptRefused(path, "description is a string");
  }
  const declared = data["arguments"];
  if (declared !== undefined && !Array.isArray(declared)) {
    throw new UserPromptRefused(path, "arguments is a list");
  }
  const given = data["argument-hint"];
  const hint = Array.isArray(given) && given.every((one) => typeof one === "string" || typeof one === "number") ? `[${given.join(", ")}]` : given;
  if (hint !== undefined && typeof hint !== "string") {
    throw new UserPromptRefused(path, "argument-hint is a string");
  }
  const template = body.trim();
  if (template === "") {
    throw new UserPromptRefused(path, "the file has no text after its front matter");
  }
  const override = flag("override");
  const entry: IUserPromptEntry = {
    description: description ?? template.split(/\r?\n/, 1)[0]!.slice(0, 120),
    template,
    origin,
    file: path,
    ...((declared ?? []).length === 0 ? {} : { arguments: (declared as unknown[]).map((one) => argumentOf(one, path)) }),
    ...(hint === undefined ? {} : { argumentHint: hint }),
    ...(override ? { override } : {}),
  };
  return { name, entry, rawData: data };
}

export interface IUserPromptPath {
  readonly path: string;
  readonly namespace: readonly string[];
  readonly base: string;
}

export function userPromptPaths(directory: string): IUserPromptPath[] {
  const root = resolve(directory);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    return [];
  }
  const found: IUserPromptPath[] = [];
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

export function userPromptFolders(directory: string): string[] {
  const root = resolve(directory);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    return [];
  }
  return [root, ...new Set(userPromptPaths(root).map((one) => join(...[root, ...one.namespace])))].filter((folder, index, all) => all.indexOf(folder) === index);
}

export function readUserPromptText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    throw new UserPromptRefused(path, `cannot be read: ${reason(error)}`);
  }
}
