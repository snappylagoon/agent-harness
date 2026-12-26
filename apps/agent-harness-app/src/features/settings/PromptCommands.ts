import type { MethodResult } from "@agent-harness/client-sdk";

import { parseYaml, toYaml } from "../../lib/Yaml";
import { matchesSearch } from "./Collection";


export type PromptRow = MethodResult<"user_prompts.list">["items"][number];

export const ARGUMENT_TYPES = ["string", "number", "boolean", "enum", "session", "file"] as const;
export type ArgumentType = (typeof ARGUMENT_TYPES)[number];

export type PromptArgumentForm = { name: string; description: string; required: boolean; type: ArgumentType; choices: string };

export type PromptForm = { name: string; description: string; argumentHint: string; arguments: PromptArgumentForm[]; body: string };

export const NEW_PROMPT: PromptForm = { name: "", description: "", argumentHint: "", arguments: [], body: "" };
export const NEW_ARGUMENT: PromptArgumentForm = { name: "", description: "", required: false, type: "string", choices: "" };


export const choicesOf = (text: string): string[] => text.split(/[,\n]/).map((choice) => choice.trim()).filter((choice) => choice !== "");

export function serializePrompt(form: PromptForm): string {
  const head: Record<string, unknown> = { name: form.name.trim() };
  if (form.description.trim() !== "") {
    head["description"] = form.description.trim();
  }
  if (form.arguments.length > 0) {
    head["arguments"] = form.arguments.map((argument) => ({
      name: argument.name.trim(),
      ...(argument.description.trim() === "" ? {} : { description: argument.description.trim() }),
      ...(argument.required ? { required: true } : {}),
      ...(argument.type === "string" ? {} : { type: argument.type }),
      ...(choicesOf(argument.choices).length === 0 ? {} : { choices: choicesOf(argument.choices) }),
    }));
  }
  if (form.argumentHint.trim() !== "") {
    head["argument-hint"] = form.argumentHint.trim();
  }
  return `---\n${toYaml(head)}---\n${form.body.trim()}\n`;
}

export type ParsedPrompt = {
  readonly form: PromptForm | null;
  readonly errors: readonly string[];
};

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

const REFUSED_KEYS: readonly { readonly key: string; readonly on: (value: unknown) => boolean }[] = [
  { key: "override", on: (value) => value === true },
  { key: "confirm", on: (value) => value === true },
  { key: "model", on: (value) => value !== undefined },
  { key: "allowed-tools", on: (value) => value !== undefined },
];

const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

export function parsePrompt(text: string): ParsedPrompt {
  const found = FRONT_MATTER.exec(text);
  let data: Record<string, unknown> = {};
  if (found !== null) {
    try {
      data = record(parseYaml(found[1] ?? ""));
    } catch (error) {
      return { form: null, errors: [`The front matter is not valid YAML: ${error instanceof Error ? error.message : String(error)}`] };
    }
  }
  const errors: string[] = [];
  const stringOf = (key: string): string => {
    const value = data[key];
    if (value === undefined || value === null) {
      return "";
    }
    if (typeof value !== "string") {
      errors.push(`${key} is a string.`);
      return "";
    }
    return value;
  };
  const declared = data["arguments"];
  if (declared !== undefined && declared !== null && !Array.isArray(declared)) {
    errors.push("arguments is a list.");
  }
  const args: PromptArgumentForm[] = (Array.isArray(declared) ? declared : []).map((raw: unknown): PromptArgumentForm => {
    if (typeof raw === "string" && raw !== "") {
      return { ...NEW_ARGUMENT, name: raw };
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      errors.push("An argument is a name or a table with name, description, required, type and choices.");
      return { ...NEW_ARGUMENT };
    }
    const one = raw as Record<string, unknown>;
    const name = typeof one["name"] === "string" ? one["name"] : "";
    const type = one["type"] ?? "string";
    if (typeof type !== "string" || !ARGUMENT_TYPES.some((known) => known === type)) {
      errors.push(`Argument ${name}: type is one of ${ARGUMENT_TYPES.join(", ")}.`);
    }
    const choices = one["choices"];
    if (choices !== undefined && (!Array.isArray(choices) || choices.some((choice) => typeof choice !== "string"))) {
      errors.push(`Argument ${name}: choices is a list of strings.`);
    }
    return {
      name,
      description: typeof one["description"] === "string" ? one["description"] : "",
      required: one["required"] === true,
      type: ARGUMENT_TYPES.find((known) => known === type) ?? "string",
      choices: Array.isArray(choices) ? choices.filter((choice): choice is string => typeof choice === "string").join(", ") : "",
    };
  });
  const given = data["argument-hint"];
  const hint = Array.isArray(given) && given.every((one) => typeof one === "string" || typeof one === "number") ? `[${given.join(", ")}]` : given;
  if (hint !== undefined && hint !== null && typeof hint !== "string") {
    errors.push("argument-hint is a string.");
  }
  for (const refused of REFUSED_KEYS) {
    if (refused.on(data[refused.key])) {
      errors.push(`${refused.key} is not allowed in a prompt of your own.`);
    }
  }
  const form: PromptForm = { name: stringOf("name"), description: stringOf("description"), argumentHint: typeof hint === "string" ? hint : "", arguments: args, body: (found === null ? text : (found[2] ?? "")).trim() };
  return { form, errors };
}


export const PROMPT_NAME = /^[a-z][a-z0-9_-]*$/;
const ARGUMENT_NAME = /^[a-z][a-z0-9_-]*$/i;

export type PromptCheck = {
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
};

export function namedPlaceholders(body: string): string[] {
  const names = [...body.matchAll(/\$(\$|ARGUMENTS|[A-Za-z_][A-Za-z0-9_]*)/g)].map((found) => found[1]!).filter((name) => name !== "$" && name !== "ARGUMENTS");
  return [...new Set(names)];
}

export function checkPrompt(form: PromptForm): PromptCheck {
  const errors: string[] = [];
  const name = form.name.trim();
  if (name === "") {
    errors.push("Give the prompt a name.");
  } else if (!PROMPT_NAME.test(name)) {
    errors.push(`"${name}" is not a name: lowercase letters, digits, - and _, starting with a letter. A name with : is a folder's.`);
  }
  if (form.body.trim() === "") {
    errors.push("The text of the prompt is empty.");
  }
  const used = namedPlaceholders(form.body);
  const seen = new Set<string>();
  form.arguments.forEach((argument, index) => {
    const label = argument.name.trim() === "" ? `Argument ${index + 1}` : `Argument ${argument.name.trim()}`;
    if (!ARGUMENT_NAME.test(argument.name.trim())) {
      errors.push(`${label} needs a name of letters, digits, _ and -.`);
    } else if (seen.has(argument.name.trim())) {
      errors.push(`${label} is declared twice.`);
    } else if (argument.required && !used.includes(argument.name.trim())) {
      const key = argument.name.trim();
      errors.push(key.includes("-") || key.startsWith("ARGUMENTS")
        ? `Rename required argument ${key}. Placeholders cannot contain hyphens or start with ARGUMENTS.`
        : `Add $${key} to the prompt text or make it optional.`);
    }
    seen.add(argument.name.trim());
    if (argument.type === "enum" && choicesOf(argument.choices).length === 0) {
      errors.push(`${label} is an enum and needs choices.`);
    }
  });
  const warnings = used
    .filter((placeholder) => !form.arguments.some((argument) => argument.name.trim() === placeholder))
    .map((placeholder) => `$${placeholder} is not declared as an argument, so it stays as written.`);
  return { errors, warnings };
}

export function checkPromptText(text: string): PromptCheck {
  const parsed = parsePrompt(text);
  const rest = parsed.form === null ? { errors: [], warnings: [] } : checkPrompt(parsed.form);
  return { errors: [...parsed.errors, ...rest.errors], warnings: rest.warnings };
}


export type PromptOrigin = "mine" | "shipped" | "workspace";
export type OriginFilter = "all" | PromptOrigin;

export const ORIGIN_FILTERS: readonly { readonly value: OriginFilter; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "mine", label: "Mine" },
  { value: "shipped", label: "Shipped" },
  { value: "workspace", label: "Workspace" },
];

export const originOf = (row: Pick<PromptRow, "origin">): PromptOrigin => (row.origin === "user" ? "mine" : row.origin === "workspace" ? "workspace" : "shipped");

export const originLabel = (row: Pick<PromptRow, "origin">): string => ORIGIN_FILTERS.find((one) => one.value === originOf(row))?.label ?? "";

export const promptsOf = (items: readonly PromptRow[]): PromptRow[] => [...items];

export const searchTexts = (row: PromptRow): string[] => [row.name, row.description, ...row.arguments.map((argument) => argument.name)];

export const visiblePrompts = (rows: readonly PromptRow[], origin: OriginFilter, search: string): PromptRow[] => rows.filter((row) => (origin === "all" || originOf(row) === origin) && matchesSearch(search, ...searchTexts(row)));

export function duplicateOf(form: PromptForm, taken: readonly string[]): PromptForm {
  const base = form.name.trim().replaceAll(":", "-") || "prompt";
  let name = `${base}-copy`;
  for (let count = 2; taken.includes(name); count += 1) {
    name = `${base}-copy-${count}`;
  }
  return { ...form, name };
}
