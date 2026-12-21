
import type { MethodResult } from "@agent-harness/client-sdk";

export type PromptParameter = PromptCard["parameters"][number];

export function legendOf(parameters: readonly PromptParameter[]): string[] {
  return parameters.map((parameter) => `$${parameter.name} ${parameter.required ? "required" : "optional"}${parameter.description === "" ? "" : `: ${parameter.description}`}`);
}

const FRONT_MATTER = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m;
const DECLARED = /^\s*(?:-\s+)?name:\s*["']?([A-Za-z_]\w*)["']?\s*$/;
const USE = /\$(?:\$|([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/g;

export function splitPrompt(text: string): { readonly declared: string[]; readonly header: string; readonly body: string } | null {
  const found = FRONT_MATTER.exec(text);
  if (found?.index !== 0) {
    return null;
  }
  const [header, metadata = ""] = found;
  const declared = metadata.split(/\r?\n/).flatMap((line) => DECLARED.exec(line)?.[1] ?? []);
  return { declared, header, body: text.slice(header.length) };
}

export function usedNames(body: string): string[] {
  return [...new Set([...body.matchAll(USE)].flatMap((match) => match[1] ?? match[2] ?? []))];
}

const quoted = (names: readonly string[]): string => names.map((name) => `$${name}`).join(", ");

export function checkPrompt(text: string, builtin: readonly string[]): string[] {
  const split = splitPrompt(text);
  if (split === null) {
    return ["The file must start with a front matter between two --- lines."];
  }
  const used = usedNames(split.body);
  const problems: string[] = [];
  const undeclared = used.filter((name) => !split.declared.includes(name));
  if (undeclared.length > 0) {
    problems.push(`Used but not declared: ${quoted(undeclared)}.`);
  }
  const unused = split.declared.filter((name) => !used.includes(name));
  if (unused.length > 0) {
    problems.push(`Declared but not used: ${quoted(unused)}.`);
  }
  const missing = builtin.filter((name) => !split.declared.includes(name));
  const added = split.declared.filter((name) => !builtin.includes(name));
  if (missing.length > 0) {
    problems.push(`The built-in prompt declares ${quoted(missing)}: keep it.`);
  }
  if (added.length > 0) {
    problems.push(`The built-in prompt has no ${quoted(added)}: remove it.`);
  }
  return problems;
}

export type PromptRow = MethodResult<"prompts.list">["items"][number];
export type PromptDetail = MethodResult<"prompts.get">;
export type PromptCard = PromptDetail["builtin"];
